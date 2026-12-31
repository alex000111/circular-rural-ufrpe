// Shared API core for Onde? — Circular UFRPE.
// Both the Node server (server.mjs) and the Netlify Function (netlify/functions/api.mjs) are thin adapters
// around this module, so business rules, validation and anti-abuse protections live in ONE place.
//
// The core never touches the network or the filesystem by itself: adapters load the state, call
// `handle()`, persist the state when `mutated` is true and broadcast/start side effects (`effect`).

import crypto from 'node:crypto';
import { promisify } from 'node:util';
import {
  UFRPE_CAMPUS,
  UFRPE_STOPS,
  UFRPE_LOOP_POLYLINE,
  UFRPE_EVENING_POLYLINE,
  UFRPE_NIGHT_POLYLINE
} from '../public/shared/ufrpe-route.js';
import {
  LIMITS,
  XP_RULES,
  REWARDS_CATALOG,
  levelForXp,
  validateDisplayName,
  deriveInstitutionalName,
  prepareLoopRoute,
  recifeClock,
  getHistoricalSlotKey,
  partitionStopsByShift,
  validateBeaconFix,
  computeBusSnapshot
} from '../public/shared/geo-engine.js';
import { routeInternalCampusLoop } from '../public/shared/internal-router.js';
import {
  migrateBackoffice,
  handleBackoffice,
  voucherRecord,
  VOUCHER_CATEGORIES,
  bumpStat,
  markActiveDevice,
  isBlocked
} from './backoffice.mjs';

const scryptAsync = promisify(crypto.scrypt);

export const SECURITY = {
  SESSION_TTL_MS: 30 * 24 * 60 * 60 * 1000,
  VERIFY_CODE_TTL_MS: 30 * 60 * 1000,
  VERIFY_MAX_ATTEMPTS: 5,
  LOGIN_MAX_FAILS: 5,
  LOGIN_LOCK_MS: 15 * 60 * 1000,
  DAILY_XP_CAP_GUEST: 150,
  DAILY_XP_CAP_ACCOUNT: 300,
  DAILY_XP_CAP_NETWORK: 900,
  AUTHOR_PAID_CONFIRMATIONS: 3,
  BEACON_XP_EVERY_MS: 60 * 1000,
  MIN_DEVICE_ID_LENGTH: 6
};

const CROWD = ['tranquilo', 'enchendo', 'lotado'];
const A11Y = ['rampa_ok', 'rampa_indisponivel'];
const ALERT_KINDS = ['quebrou', 'bloqueio', 'sem_circular', 'normalizou'];
const FORBIDDEN_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'tostring',
  'valueof',
  'hasownproperty',
  'isprototypeof',
  'propertyisenumerable',
  'tolocalestring'
]);

function hasOwn(obj, key) {
  return Boolean(obj && typeof key === 'string' && !FORBIDDEN_KEYS.has(key.toLowerCase()) && Object.prototype.hasOwnProperty.call(obj, key));
}

export function sha256(text) {
  return crypto.createHash('sha256').update(String(text)).digest('hex');
}

function randomToken(prefix, bytes = 18) {
  return `${prefix}_${crypto.randomBytes(bytes).toString('hex')}`;
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export function emptyState() {
  return {
    sightings: [],
    beacons: [],
    ondePings: [],
    alerts: [],
    feedbacks: [],
    history: {},
    contributors: {},
    accounts: {},
    sessions: {},
    authThrottle: {},
    xpDaily: { day: '', byKey: {} },
    route: null,
    shiftOverride: 'auto',
    demoActive: false,
    serverSecret: ''
  };
}

/** Small in-memory sliding-window limiter with automatic cleanup (no unbounded growth). */
export function createLimiter() {
  const buckets = new Map();
  let lastSweep = Date.now();
  return {
    /** Returns true when allowed. `max` hits per `windowMs`. */
    hit(key, windowMs, max = 1, now = Date.now()) {
      if (now - lastSweep > 60_000 || buckets.size > 20_000) {
        for (const [k, v] of buckets) {
          if (now - v.start > v.windowMs) buckets.delete(k);
        }
        lastSweep = now;
      }
      const cur = buckets.get(key);
      if (!cur || now - cur.start > windowMs) {
        buckets.set(key, { start: now, count: 1, windowMs });
        return true;
      }
      if (cur.count >= max) return false;
      cur.count += 1;
      return true;
    },
    size: () => buckets.size
  };
}

function defaultRoute() {
  return {
    campus: { ...UFRPE_CAMPUS },
    stops: UFRPE_STOPS.map(s => ({ ...s })),
    dayPolyline: UFRPE_LOOP_POLYLINE.map(p => [...p]),
    eveningPolyline: (UFRPE_EVENING_POLYLINE || UFRPE_LOOP_POLYLINE).map(p => [...p]),
    nightPolyline: (UFRPE_NIGHT_POLYLINE || UFRPE_LOOP_POLYLINE).map(p => [...p])
  };
}

function routeVersionOf(cfg) {
  return sha256(JSON.stringify([cfg.stops, cfg.dayPolyline, cfg.eveningPolyline || null, cfg.nightPolyline])).slice(0, 12);
}

export function createApiCore({
  adminKey = '',
  adminEmails = '',
  mailer = null,
  exposeDevCodes = false,
  logger = console,
  limiter = createLimiter()
} = {}) {
  const adminEmailSet = new Set(
    String(adminEmails || '')
      .split(',')
      .map(s => s.trim().toLowerCase())
      .filter(Boolean)
  );
  const serverAdminKey = String(adminKey || '').trim();
  const routeCache = new Map(); // version -> { prepared day/night, nightPart }

  // ───────────────────────────── State helpers ─────────────────────────────

  function migrateState(raw) {
    const state = { ...emptyState(), ...(raw || {}) };
    for (const k of ['sightings', 'beacons', 'ondePings', 'alerts', 'feedbacks']) {
      if (!Array.isArray(state[k])) state[k] = [];
    }
    for (const k of ['history', 'contributors', 'accounts', 'sessions', 'authThrottle']) {
      if (!state[k] || typeof state[k] !== 'object') state[k] = {};
    }
    if (!state.xpDaily || typeof state.xpDaily !== 'object') state.xpDaily = { day: '', byKey: {} };
    if (!['auto', 'day', 'evening', 'night'].includes(state.shiftOverride)) state.shiftOverride = 'auto';
    if (!state.serverSecret) state.serverSecret = crypto.randomBytes(32).toString('hex');

    // Legacy sessions were stored as { rawToken: email } forever. Re-key them by SHA-256 with an expiry.
    const now = Date.now();
    for (const [key, value] of Object.entries(state.sessions)) {
      if (typeof value === 'string') {
        delete state.sessions[key];
        state.sessions[sha256(key)] = { email: value, exp: now + SECURITY.SESSION_TTL_MS };
      }
    }
    // Legacy accounts: e-mail ownership was never verified.
    for (const acc of Object.values(state.accounts)) {
      if (acc.emailVerified === undefined) acc.emailVerified = false;
      if (!Array.isArray(acc.deviceIds)) acc.deviceIds = [];
    }
    // Legacy saved routes (before Pesca moved to 18:00): backfill per-stop closesAtHour and eveningPolyline.
    if (state.route && Array.isArray(state.route.stops)) {
      let routeMigrated = false;
      for (const st of state.route.stops) {
        if (st.id === 'pesca' && st.dayOnly && st.closesAtHour == null) {
          st.closesAtHour = 18;
          if (typeof st.sector === 'string') st.sector = st.sector.replace(/07h às 19h/gi, '07h às 18h');
          routeMigrated = true;
        } else if (st.id === 'zootecnia' && st.dayOnly && st.closesAtHour == null) {
          st.closesAtHour = 19;
          routeMigrated = true;
        }
      }
      if (routeMigrated || !Array.isArray(state.route.eveningPolyline)) {
        const eveningPart = partitionStopsByShift(state.route.stops, 'evening');
        state.route.eveningPolyline = buildRoadPolyline(eveningPart.activeStops, true).polyline;
        state.route.version = routeVersionOf(state.route);
      }
    }
    return migrateBackoffice(state);
  }

  function routeOf(state) {
    const cfg = state.route && Array.isArray(state.route.stops) ? state.route : defaultRoute();
    const version = cfg.version || routeVersionOf(cfg);
    let cached = routeCache.get(version);
    if (!cached) {
      const eveningPart = partitionStopsByShift(cfg.stops, 'evening');
      const nightPart = partitionStopsByShift(cfg.stops, 'night');
      const eveningPoly =
        cfg.eveningPolyline ||
        (eveningPart.closedStops.length > 0 ? buildRoadPolyline(eveningPart.activeStops, true).polyline : cfg.dayPolyline);
      cached = {
        cfg,
        version,
        day: prepareLoopRoute(cfg.dayPolyline, cfg.stops),
        evening: prepareLoopRoute(eveningPoly, eveningPart.activeStops),
        night: prepareLoopRoute(cfg.nightPolyline || cfg.dayPolyline, nightPart.activeStops)
      };
      if (routeCache.size > 8) routeCache.clear();
      routeCache.set(version, cached);
    }
    return cached;
  }

  function activeContext(state, now = Date.now(), forcedShift = null) {
    const r = routeOf(state);
    const clock = recifeClock(now);
    const override = state.shiftOverride;
    const validShifts = ['day', 'evening', 'night'];
    const shift = validShifts.includes(forcedShift)
      ? forcedShift
      : validShifts.includes(override)
        ? override
        : clock.autoShift;
    const part = partitionStopsByShift(r.cfg.stops, shift);
    const prepared = shift === 'night' ? r.night : shift === 'evening' ? r.evening : r.day;
    return { shift, prepared, closedStops: part.closedStops, route: r };
  }

  function prune(state, now = Date.now()) {
    state.sightings = state.sightings.filter(s => now - s.ts <= LIMITS.SIGHTING_TTL_MS).slice(0, 80);
    state.beacons = state.beacons.filter(b => now - b.lastTs <= LIMITS.BEACON_TTL_MS);
    state.ondePings = state.ondePings.filter(p => now - p.ts <= LIMITS.ONDE_TTL_MS).slice(-100);
    state.alerts = state.alerts.filter(a => now - a.ts <= LIMITS.ALERT_TTL_MS).slice(0, 40);
    state.feedbacks = state.feedbacks.filter(f => now - f.ts <= 35 * 60 * 1000).slice(0, 40);
    for (const [k, s] of Object.entries(state.sessions)) {
      if (!s || typeof s !== 'object' || s.exp < now) delete state.sessions[k];
    }
    for (const [k, t] of Object.entries(state.authThrottle)) {
      if (!t || now - (t.last || 0) > 24 * 60 * 60 * 1000) delete state.authThrottle[k];
    }
    // Prune stale low-activity guest contributors so state & readmodel never grow unbounded.
    const GUEST_TTL_MS = 90 * 24 * 60 * 60 * 1000;
    const guestEntries = [];
    for (const [k, c] of Object.entries(state.contributors)) {
      if (String(k).startsWith('acc_')) continue;
      if (c?.lastSeen && now - c.lastSeen > GUEST_TTL_MS && (c.xp || 0) <= 20) {
        delete state.contributors[k];
      } else {
        guestEntries.push([k, c]);
      }
    }
    if (guestEntries.length > 2000) {
      guestEntries.sort((a, b) => (a[1]?.lastSeen || 0) - (b[1]?.lastSeen || 0));
      for (const [k] of guestEntries.slice(0, guestEntries.length - 2000)) delete state.contributors[k];
    }
  }

  function snapshot(state, now = Date.now(), forcedShift = null) {
    prune(state, now);
    const ctx = activeContext(state, now, forcedShift);
    const snap = computeBusSnapshot(ctx.prepared, state, now, ctx.route.cfg.campus, {
      shift: ctx.shift,
      mode: forcedShift || state.shiftOverride,
      closedStops: ctx.closedStops,
      allStops: ctx.route.cfg.stops
    });
    snap.route.version = ctx.route.version;
    return snap;
  }

  /** Same snapshot without the large static parts (route geometry, stops list, rewards catalog). */
  function slimSnapshot(snap) {
    const { allStops, rewardsCatalog, ...rest } = snap;
    return { ...rest, slim: true, route: { ...snap.route, polyline: undefined } };
  }

  // ───────────────────────────── Identity helpers ─────────────────────────────

  function netKey(state, ip) {
    if (!ip) return null;
    return crypto.createHmac('sha256', state.serverSecret).update(String(ip)).digest('hex').slice(0, 16);
  }

  function sanitizeNick(raw, opts = {}) {
    const cleaned = String(raw || '').trim().replace(/[<>"'`]/g, '').slice(0, 24);
    if (!cleaned) return 'Estudante Rural';
    const check = validateDisplayName(cleaned, opts);
    return check.ok ? check.value : 'Estudante Rural';
  }

  function sanitizeDeviceId(raw) {
    const cleaned = String(raw || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
    if (cleaned.length < SECURITY.MIN_DEVICE_ID_LENGTH) return null;
    if (FORBIDDEN_KEYS.has(cleaned.toLowerCase())) return null;
    return cleaned;
  }

  function normalizeEmail(raw) {
    return String(raw || '').trim().toLowerCase().slice(0, 96);
  }

  function isValidEmail(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  }

  async function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
    const buf = await scryptAsync(String(password), salt, 32);
    return { salt, hash: buf.toString('hex') };
  }

  async function verifyPassword(password, salt, expectedHash) {
    if (!salt || !expectedHash) return false;
    const derived = await scryptAsync(String(password), salt, 32);
    const expected = Buffer.from(expectedHash, 'hex');
    return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
  }

  function createSession(state, email, now) {
    const token = randomToken('tok', 24);
    state.sessions[sha256(token)] = { email, exp: now + SECURITY.SESSION_TTL_MS };
    return token;
  }

  function findAccountByToken(state, token, now = Date.now()) {
    if (!token) return null;
    const hash = sha256(String(token).trim());
    const s = hasOwn(state.sessions, hash) ? state.sessions[hash] : null;
    if (!s || s.exp < now) return null;
    return hasOwn(state.accounts, s.email) ? state.accounts[s.email] : null;
  }

  function findAccountByDevice(state, deviceId) {
    if (!deviceId) return null;
    return Object.values(state.accounts).find(a => a.deviceIds?.includes(deviceId)) || null;
  }

  function isAccountAdmin(account) {
    if (!account) return false;
    return account.role === 'admin' || (account.emailVerified && adminEmailSet.has(String(account.email).toLowerCase()));
  }

  function isValidAdminKey(raw) {
    if (!raw || !serverAdminKey) return false;
    return safeEqual(String(raw).trim(), serverAdminKey);
  }

  function isUfrpeAddress(email) {
    return /(@|\.)ufrpe\.br$/i.test(email);
  }

  function syncAccountContributor(state, account) {
    const existing = hasOwn(state.contributors, account.id) ? state.contributors[account.id] : {};
    state.contributors[account.id] = {
      ...existing,
      deviceId: account.id,
      nickname: account.nickname,
      xp: account.xp || 0,
      reports: account.reports || 0,
      badges: account.badges || [],
      isUfrpeEmail: Boolean(account.isUfrpeEmail && account.emailVerified),
      lastSeen: Date.now()
    };
  }

  function publicAccountView(state, account) {
    if (!account) return null;
    const sorted = Object.values(state.contributors).sort((a, b) => (b.xp || 0) - (a.xp || 0));
    const rankIdx = sorted.findIndex(c => c.deviceId === account.id);
    const isAdmin = isAccountAdmin(account);
    const verifiedUfrpe = Boolean(account.isUfrpeEmail && account.emailVerified);
    let badges = (account.badges || []).filter(b => verifiedUfrpe || b !== '🎓 UFRPE');
    if (isAdmin && !badges.includes('🛡️ Admin')) badges = ['🛡️ Admin', ...badges];
    return {
      id: account.id,
      email: account.email,
      nickname: account.nickname,
      course: account.course || '',
      isUfrpeEmail: verifiedUfrpe,
      emailVerified: Boolean(account.emailVerified),
      pendingVerification: !account.emailVerified && !account.builtin,
      isAdmin,
      role: isAdmin ? 'admin' : 'student',
      xp: account.xp || 0,
      pointsBalance: account.pointsBalance || 0,
      reports: account.reports || 0,
      badges,
      redemptions: (account.redemptions || []).slice(0, 25),
      level: levelForXp(account.xp || 0),
      rank: rankIdx >= 0 ? rankIdx + 1 : null,
      createdAt: account.createdAt
    };
  }

  // ───────────────────────────── Points (with anti-farming caps) ─────────────────────────────

  function dailyBudget(state, key, cap, now) {
    const day = new Date(now - 3 * 3600 * 1000).toISOString().slice(0, 10); // Recife (UTC-3) calendar day
    if (state.xpDaily.day !== day) state.xpDaily = { day, byKey: {} };
    const used = hasOwn(state.xpDaily.byKey, key) ? state.xpDaily.byKey[key] : 0;
    return { left: Math.max(0, cap - used), use: n => (state.xpDaily.byKey[key] = used + n) };
  }

  function awardXp(state, { deviceId, nickname, action, account = null, net = null, now = Date.now() }) {
    const base = XP_RULES[action] || 0;
    if (!base || !deviceId || FORBIDDEN_KEYS.has(String(deviceId).toLowerCase())) return 0;
    const linked = account || findAccountByDevice(state, deviceId);
    const who = linked ? `acc:${linked.id}` : `dev:${deviceId}`;
    const own = dailyBudget(state, who, linked ? SECURITY.DAILY_XP_CAP_ACCOUNT : SECURITY.DAILY_XP_CAP_GUEST, now);
    const network = net ? dailyBudget(state, `net:${net}`, SECURITY.DAILY_XP_CAP_NETWORK, now) : null;
    const delta = Math.min(base, own.left, network ? network.left : Infinity);
    if (delta <= 0) return 0;
    own.use(delta);
    network?.use(delta);
    const countsAsReport = action !== 'onde' && action !== 'whatsapp_share' && action !== 'beacon_tick';

    if (linked) {
      linked.xp = (linked.xp || 0) + delta;
      linked.pointsBalance = (linked.pointsBalance || 0) + delta;
      if (countsAsReport) linked.reports = (linked.reports || 0) + 1;
      syncAccountContributor(state, linked);
      return delta;
    }
    const cur = hasOwn(state.contributors, deviceId)
      ? state.contributors[deviceId]
      : { deviceId, nickname: sanitizeNick(nickname), xp: 0, pointsBalance: 0, reports: 0 };
    cur.nickname = sanitizeNick(nickname || cur.nickname);
    cur.xp = (cur.xp || 0) + delta;
    cur.pointsBalance = (cur.pointsBalance || 0) + delta;
    if (countsAsReport) cur.reports = (cur.reports || 0) + 1;
    cur.lastSeen = now;
    state.contributors[deviceId] = cur;
    return delta;
  }

  function recordTrustOutcome(state, authorDeviceId, authorNickname, outcome) {
    if (!authorDeviceId || FORBIDDEN_KEYS.has(String(authorDeviceId).toLowerCase())) return;
    const cur = hasOwn(state.contributors, authorDeviceId)
      ? state.contributors[authorDeviceId]
      : {
          deviceId: authorDeviceId,
          nickname: sanitizeNick(authorNickname),
          xp: 0,
          reports: 0
        };
    if (outcome === 'confirmed') cur.confirmedCount = (cur.confirmedCount || 0) + 1;
    if (outcome === 'dismissed') cur.dismissedCount = (cur.dismissedCount || 0) + 1;
    state.contributors[authorDeviceId] = cur;
  }

  function recordHistorySample(state, now, crowding) {
    if (!crowding) return;
    const slotKey = getHistoricalSlotKey(recifeClock(now));
    if (!hasOwn(state.history, slotKey)) {
      state.history[slotKey] = { crowding: { tranquilo: 0, enchendo: 0, lotado: 0 }, tripSamples: 0, loopMinSum: 0 };
    }
    if (hasOwn(state.history[slotKey].crowding, crowding)) state.history[slotKey].crowding[crowding] += 1;
  }

  // ───────────────────────────── E-mail verification ─────────────────────────────

  async function issueVerificationCode(account, now, { defer = false } = {}) {
    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    account.verify = { hash: sha256(`${account.email}:${code}`), exp: now + SECURITY.VERIFY_CODE_TTL_MS, attempts: 0, sentAt: now };
    const mailMessage = {
      to: account.email,
      subject: 'Seu código de verificação — Onde? Circular UFRPE',
      text:
        `Olá, ${account.nickname}!\n\nSeu código de verificação do Onde? é: ${code}\n\n` +
        'Ele expira em 30 minutos. Se você não criou esta conta, ignore este e-mail.'
    };
    const sendNow = async () => {
      if (mailer) {
        try {
          await mailer.send(mailMessage);
          return true;
        } catch (err) {
          logger.error?.('[mail] falha ao enviar código:', err?.message || err);
          return false;
        }
      }
      logger.log?.(`[mail:dev] Código de verificação para ${account.email}: ${code} (configure BREVO_API_KEY ou RESEND_API_KEY para enviar de verdade)`);
      return false;
    };
    if (defer) {
      return { delivered: Boolean(mailer), devCode: exposeDevCodes ? code : undefined, afterSave: sendNow };
    }
    const delivered = await sendNow();
    return { delivered, devCode: exposeDevCodes ? code : undefined, afterSave: null };
  }

  // ───────────────────────────── Route editor helpers ─────────────────────────────

  function slugStopId(name, idx, used) {
    const base =
      String(name || `parada_${idx + 1}`)
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 24) || `parada_${idx + 1}`;
    let id = base;
    let n = 2;
    while (used.has(id)) id = `${base}_${n++}`;
    used.add(id);
    return id;
  }

  function normalizeRouteStops(rawStops) {
    if (!Array.isArray(rawStops) || rawStops.length < 2) throw new Error('Marque pelo menos 2 paradas no mapa.');
    if (rawStops.length > 25) throw new Error('Limite máximo de 25 paradas no trajeto.');
    const usedIds = new Set();
    return rawStops.map((st, idx) => {
      const lat = Number(st.lat);
      const lng = Number(st.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
        throw new Error(`Coordenadas inválidas na parada ${idx + 1}.`);
      }
      const clean = v => String(v || '').replace(/[<>"'`]/g, '').trim();
      const shortName = clean(st.shortName || st.name).slice(0, 42) || `Parada ${idx + 1}`;
      const longStop = Boolean(st.longStop);
      const existingId = String(st.id || '').trim().replace(/[^a-z0-9_-]/gi, '').toLowerCase();
      const id = existingId && !usedIds.has(existingId) ? (usedIds.add(existingId), existingId) : slugStopId(shortName, idx, usedIds);
      const rawCloseH = Number(st.closesAtHour);
      const closesAtHour =
        Number.isFinite(rawCloseH) && rawCloseH >= 12 && rawCloseH <= 22
          ? Math.round(rawCloseH)
          : st.dayOnly
            ? 19
            : null;
      return {
        id,
        order: idx + 1,
        shortName,
        name: clean(st.name || shortName).slice(0, 72) || shortName,
        sector: clean(st.sector || 'Campus Dois Irmãos · UFRPE').slice(0, 80),
        lat: +lat.toFixed(6),
        lng: +lng.toFixed(6),
        dwellMin: Number.isFinite(Number(st.dwellMin)) ? Math.max(0.5, Math.min(10, Number(st.dwellMin))) : longStop ? 2.5 : 1.3,
        longStop,
        dayOnly: Boolean(st.dayOnly || closesAtHour != null),
        ...(closesAtHour != null ? { closesAtHour } : {})
      };
    });
  }

  function buildRoadPolyline(stops, snapToRoads = true) {
    if (!snapToRoads) {
      return { polyline: [...stops.map(s => [s.lat, s.lng]), [stops[0].lat, stops[0].lng]], snapped: false };
    }
    return routeInternalCampusLoop(stops);
  }

  // ───────────────────────────── Request handler ─────────────────────────────

  const reply = (status, data, extra = {}) => ({ status, data, mutated: false, publicMutated: false, ...extra });

  /**
   * Checks admin authentication (account role OR adminKey) with rate-limiting + persistent lockout
   * whenever `body.adminKey` is attempted.
   */
  function verifyAdminAuth(state, body = {}, { account = null, ip = '', deviceId = null, now = Date.now(), lim = limiter } = {}) {
    if (isAccountAdmin(account)) return { isAdmin: true };
    const rawKey = typeof body.adminKey === 'string' ? body.adminKey.trim() : '';
    if (!rawKey) return { isAdmin: false };
    const net = netKey(state, ip);
    if (
      (net && !lim.hit(`admin:net:${net}`, 10 * 60 * 1000, 10, now)) ||
      !lim.hit(`admin:dev:${deviceId || net || 'anon'}`, 60_000, 5, now)
    ) {
      return { isAdmin: false, errorReply: reply(429, { error: 'Aguarde alguns segundos antes de tentar novamente.' }) };
    }
    const throttleKey = `admin:key:${net || 'local'}`;
    const t = hasOwn(state.authThrottle, throttleKey) ? state.authThrottle[throttleKey] : null;
    if (t?.lockedUntil > now) {
      const min = Math.ceil((t.lockedUntil - now) / 60000);
      return { isAdmin: false, errorReply: reply(429, { error: `Muitas tentativas de chave admin. Tente de novo em ${min} min.` }) };
    }
    if (!isValidAdminKey(rawKey)) {
      const cur = t || { fails: 0 };
      cur.fails += 1;
      cur.last = now;
      if (cur.fails >= SECURITY.LOGIN_MAX_FAILS) {
        cur.lockedUntil = now + SECURITY.LOGIN_LOCK_MS;
        cur.fails = 0;
      }
      state.authThrottle[throttleKey] = cur;
      return { isAdmin: false, errorReply: reply(403, { error: 'Chave de administrador inválida.' }, { mutated: true, publicMutated: false }) };
    }
    if (t) delete state.authThrottle[throttleKey];
    return { isAdmin: true };
  }

  /**
   * @param state  mutable state object (already migrated)
   * @param req    { method, path, body, ip, now, query, skipRateLimits, deferEffects }
   * @returns      { status, data, mutated, publicMutated, effect?, afterSave? }
   */
  async function handle(state, { method, path, body = {}, ip = '', now = Date.now(), query = null, skipRateLimits = false, deferEffects = false }) {
    // Adapters that retry a request after a write conflict must not be throttled by their own first attempt.
    const lim = skipRateLimits ? { hit: () => true } : limiter;
    if (method === 'GET' && path === '/api/health') {
      return reply(200, { ok: true, service: 'circular-rural-ufrpe', now });
    }
    if (method === 'GET' && path === '/api/state') {
      const qShift = query?.get?.('shift');
      const forcedShift = ['day', 'evening', 'night'].includes(qShift) ? qShift : null;
      const snap = snapshot(state, now, forcedShift);
      const since = query?.get?.('since');
      return reply(200, since && since === snap.route.version ? slimSnapshot(snap) : snap);
    }
    if (method !== 'POST') return reply(405, { error: 'Método não permitido.' });

    body = body && typeof body === 'object' ? body : {};
    prune(state, now);
    const net = netKey(state, ip);
    const rawToken = typeof body.accountToken === 'string' ? body.accountToken.trim() : '';
    const account = findAccountByToken(state, rawToken, now);
    const deviceId = sanitizeDeviceId(body.deviceId);
    const nickname = account ? account.nickname : sanitizeNick(body.nickname);
    const ctx = activeContext(state, now);
    const prepared = ctx.prepared;
    const withSnap = data => ({ ...data, snapshot: snapshot(state, now) });
    const ok = (data, extra) => reply(200, withSnap({ ok: true, ...data }), { mutated: true, publicMutated: true, ...extra });
    const tooMany = msg => reply(429, { error: msg || 'Muitas tentativas. Aguarde um pouco e tente de novo.' });
    const netLimit = (scope, max, windowMs = 10 * 60 * 1000) => !net || lim.hit(`${scope}:net:${net}`, windowMs, max, now);
    const adminCheck = verifyAdminAuth(state, body, { account, ip, deviceId, now, lim });
    if (adminCheck.errorReply) return adminCheck.errorReply;
    const isAdmin = adminCheck.isAdmin;

    // ── Accounts ──────────────────────────────────────────────
    if (path === '/api/auth/register') {
      if (!netLimit('register', 6)) return tooMany();
      const email = normalizeEmail(body.email);
      const password = String(body.password || '');
      const course = String(body.course || '').trim().replace(/[<>"'`]/g, '').slice(0, 48);
      if (!isValidEmail(email)) return reply(400, { error: 'Informe um e-mail válido (ex.: nome@ufrpe.br).' });
      const nameCheck = validateDisplayName(String(body.nickname || '').trim() || deriveInstitutionalName(email), { email });
      if (!nameCheck.ok) return reply(400, { error: nameCheck.error, suggestedName: nameCheck.suggestedName || '' });
      if (password.length < 8) return reply(400, { error: 'A senha precisa ter pelo menos 8 caracteres.' });
      if (hasOwn(state.accounts, email)) return reply(409, { error: 'Este e-mail já está cadastrado. Use a aba Entrar!' });

      const { salt, hash } = await hashPassword(password);
      const guest = deviceId && hasOwn(state.contributors, deviceId) ? state.contributors[deviceId] : null;
      const welcomeBonus = 20;
      const acc = {
        id: `acc_${crypto.randomBytes(6).toString('hex')}`,
        email,
        nickname: nameCheck.value,
        course,
        isUfrpeEmail: isUfrpeAddress(email),
        emailVerified: false,
        role: 'student',
        salt,
        passwordHash: hash,
        xp: (guest?.xp || 0) + welcomeBonus,
        pointsBalance: (guest?.pointsBalance ?? guest?.xp ?? 0) + welcomeBonus,
        reports: guest?.reports || 0,
        badges: [],
        redemptions: [],
        deviceIds: deviceId ? [deviceId] : [],
        createdAt: now
      };
      state.accounts[email] = acc;
      bumpStat(state, 'registrations', now);
      if (guest) delete state.contributors[deviceId];
      syncAccountContributor(state, acc);
      const verification = await issueVerificationCode(acc, now, { defer: deferEffects });
      const token = createSession(state, email, now);
      return ok(
        {
          token,
          welcomeBonus,
          needsVerification: true,
          verificationEmailSent: verification.delivered,
          devCode: verification.devCode,
          account: publicAccountView(state, acc)
        },
        { afterSave: verification.afterSave }
      );
    }

    if (path === '/api/auth/verify') {
      if (!account) return reply(401, { error: 'Entre na sua conta para confirmar o e-mail.' });
      if (account.emailVerified) return reply(200, { ok: true, account: publicAccountView(state, account) });
      const v = account.verify;
      if (!v || v.exp < now) return reply(400, { error: 'Código expirado. Peça um novo código.' });
      if (v.attempts >= SECURITY.VERIFY_MAX_ATTEMPTS) return reply(429, { error: 'Muitas tentativas. Peça um novo código.' });
      const code = String(body.code || '').replace(/\D/g, '');
      if (!safeEqual(sha256(`${account.email}:${code}`), v.hash)) {
        v.attempts += 1;
        return reply(400, { error: 'Código incorreto.' }, { mutated: true, publicMutated: false });
      }
      account.emailVerified = true;
      delete account.verify;
      account.badges = account.badges || [];
      if (account.isUfrpeEmail && !account.badges.includes('🎓 UFRPE')) account.badges.unshift('🎓 UFRPE');
      if (adminEmailSet.has(account.email)) account.role = 'admin';
      syncAccountContributor(state, account);
      return ok({ account: publicAccountView(state, account) });
    }

    if (path === '/api/auth/resend') {
      if (!account) return reply(401, { error: 'Entre na sua conta primeiro.' });
      if (account.emailVerified) return reply(200, { ok: true, account: publicAccountView(state, account) });
      if (account.verify?.sentAt && now - account.verify.sentAt < 60_000) {
        return tooMany('Aguarde 1 minuto para pedir outro código.');
      }
      const verification = await issueVerificationCode(account, now, { defer: deferEffects });
      return reply(
        200,
        { ok: true, verificationEmailSent: verification.delivered, devCode: verification.devCode },
        { mutated: true, publicMutated: false, afterSave: verification.afterSave }
      );
    }

    if (path === '/api/auth/login') {
      if (!netLimit('login', 30)) return tooMany();
      const email = normalizeEmail(body.email);
      const throttleKey = `login:${sha256(email).slice(0, 16)}`;
      const t = hasOwn(state.authThrottle, throttleKey) ? state.authThrottle[throttleKey] : null;
      if (t?.lockedUntil > now) {
        const min = Math.ceil((t.lockedUntil - now) / 60000);
        return tooMany(`Muitas tentativas para este e-mail. Tente de novo em ${min} min.`);
      }
      const acc = hasOwn(state.accounts, email) ? state.accounts[email] : null;
      const valid = acc ? await verifyPassword(String(body.password || ''), acc.salt, acc.passwordHash) : false;
      if (!valid) {
        const cur = t || { fails: 0 };
        cur.fails += 1;
        cur.last = now;
        if (cur.fails >= SECURITY.LOGIN_MAX_FAILS) {
          cur.lockedUntil = now + SECURITY.LOGIN_LOCK_MS;
          cur.fails = 0;
        }
        state.authThrottle[throttleKey] = cur;
        return reply(401, { error: 'E-mail ou senha incorretos.' }, { mutated: true, publicMutated: false });
      }
      delete state.authThrottle[throttleKey];
      if (deviceId && !acc.deviceIds.includes(deviceId)) {
        acc.deviceIds.push(deviceId);
        if (acc.deviceIds.length > 10) acc.deviceIds = acc.deviceIds.slice(-10);
      }
      const guest = deviceId && hasOwn(state.contributors, deviceId) ? state.contributors[deviceId] : null;
      let publicMutated = false;
      if (guest && guest.xp > 0) {
        acc.xp += guest.xp;
        acc.pointsBalance += guest.pointsBalance ?? guest.xp;
        acc.reports += guest.reports || 0;
        delete state.contributors[deviceId];
        publicMutated = true;
      }
      syncAccountContributor(state, acc);
      const token = createSession(state, email, now);
      return ok({ token, account: publicAccountView(state, acc) }, { publicMutated });
    }

    if (path === '/api/auth/logout') {
      if (!netLimit('logout', 60, 60_000)) return tooMany();
      const hash = rawToken ? sha256(rawToken) : '';
      const existed = Boolean(hash && hasOwn(state.sessions, hash));
      if (existed) delete state.sessions[hash];
      return reply(200, { ok: true }, { mutated: existed, publicMutated: false });
    }

    if (path === '/api/account/me') {
      return reply(200, {
        ok: true,
        authenticated: Boolean(account),
        account: publicAccountView(state, account),
        rewardsCatalog: REWARDS_CATALOG
      });
    }

    // LGPD: the student can permanently delete the account and every personal datum tied to it.
    if (path === '/api/account/delete') {
      if (!account) return reply(401, { error: 'Entre na sua conta primeiro.' });
      if (!account.builtin && !(await verifyPassword(String(body.password || ''), account.salt, account.passwordHash))) {
        return reply(401, { error: 'Senha incorreta.' });
      }
      const devs = new Set(account.deviceIds || []);
      for (const [k, s] of Object.entries(state.sessions)) if (s.email === account.email) delete state.sessions[k];
      delete state.contributors[account.id];
      for (const d of devs) delete state.contributors[d];
      state.sightings = state.sightings.filter(s => !devs.has(s.deviceId));
      state.ondePings = state.ondePings.filter(p => !devs.has(p.deviceId));
      state.alerts = state.alerts.filter(a => !devs.has(a.deviceId));
      state.feedbacks = state.feedbacks.filter(f => !devs.has(f.deviceId));
      state.beacons = state.beacons.filter(b => !devs.has(b.deviceId));
      for (const [code, v] of Object.entries(state.vouchers)) if (v.email === account.email) delete state.vouchers[code];
      delete state.accounts[account.email];
      return ok({ deleted: true });
    }

    // One-time upgrade of short legacy device IDs to long random ones (guest points move along).
    if (path === '/api/device/rotate') {
      const next = sanitizeDeviceId(body.newDeviceId);
      if (!deviceId || !next || next.length < 24) return reply(400, { error: 'Identificador inválido.' });
      if (isBlocked(state, deviceId, account)) {
        return reply(403, { error: 'Este aparelho foi bloqueado por uso indevido. Se achar que é um engano, fale com a equipe do Onde?.' });
      }
      if (hasOwn(state.contributors, next) || findAccountByDevice(state, next)) return reply(409, { error: 'Identificador já em uso.' });
      if (!netLimit('rotate', 10)) return tooMany();
      let changed = false;
      let publicMutated = false;
      if (hasOwn(state.contributors, deviceId)) {
        state.contributors[next] = { ...state.contributors[deviceId], deviceId: next };
        delete state.contributors[deviceId];
        changed = true;
        publicMutated = true;
      }
      for (const acc of Object.values(state.accounts)) {
        if ((acc.deviceIds || []).includes(deviceId)) {
          acc.deviceIds = acc.deviceIds.map(d => (d === deviceId ? next : d));
          changed = true;
        }
      }
      return reply(200, { ok: true }, { mutated: changed, publicMutated });
    }

    if (path === '/api/rewards/redeem') {
      if (!account) return reply(401, { error: 'Entre ou crie sua conta grátis para resgatar recompensas.' });
      if (isBlocked(state, deviceId, account)) return reply(403, { error: 'Conta bloqueada por uso indevido. Fale com a equipe do Onde?.' });
      const reward = REWARDS_CATALOG.find(r => r.id === body.rewardId);
      if (!reward) return reply(404, { error: 'Recompensa não encontrada.' });
      if (reward.category !== 'comunidade' && !account.emailVerified) {
        return reply(403, { error: 'Confirme seu e-mail para resgatar vouchers de parceiros.' });
      }
      const alreadyOwned = (account.redemptions || []).some(r => r.rewardId === reward.id);
      if (!reward.repeatable && alreadyOwned) return reply(400, { error: 'Você já desbloqueou esta recompensa no seu perfil!' });
      if ((account.pointsBalance || 0) < reward.cost) {
        return reply(400, { error: `Faltam ${reward.cost - (account.pointsBalance || 0)} pts para resgatar "${reward.title}".` });
      }
      account.pointsBalance -= reward.cost;
      const hex = () => crypto.randomBytes(2).toString('hex').toUpperCase();
      const redemption = {
        id: `rd_${crypto.randomBytes(4).toString('hex')}`,
        code: `ONDE-UFRPE-${hex()}-${hex()}`,
        rewardId: reward.id,
        title: reward.title,
        icon: reward.icon,
        cost: reward.cost,
        tag: reward.tag,
        note: String(body.note || '').trim().replace(/[<>"'`]/g, '').slice(0, 140),
        redeemedAt: now,
        status: reward.category === 'comunidade' ? 'ativo' : 'voucher_emitido'
      };
      account.redemptions = [redemption, ...(account.redemptions || [])];
      if (VOUCHER_CATEGORIES.has(reward.category)) state.vouchers[redemption.code] = voucherRecord(account, redemption);
      bumpStat(state, 'redemptions', now);
      account.badges = account.badges || [];
      if (reward.id === 'selo_transrural' && !account.badges.includes('🏅 Embaixador')) account.badges.push('🏅 Embaixador');
      if (reward.id === 'moldura_ufrpe' && !account.badges.includes('✨ Ouro UFRPE')) account.badges.push('✨ Ouro UFRPE');
      syncAccountContributor(state, account);
      return ok({ redemption, account: publicAccountView(state, account) });
    }

    // ── Administration ────────────────────────────────────────
    if (path === '/api/admin/unlock' || path === '/api/admin/login') {
      if (!isAdmin) return reply(403, { error: 'Chave de administrador inválida.' });
      if (account) {
        account.role = 'admin';
        account.badges = account.badges || [];
        if (!account.badges.includes('🛡️ Admin')) account.badges.unshift('🛡️ Admin');
        syncAccountContributor(state, account);
        return ok({ token: rawToken, account: publicAccountView(state, account) });
      }
      const adminEmail = 'admin@onde.ufrpe.br';
      if (!hasOwn(state.accounts, adminEmail)) {
        const { salt, hash } = await hashPassword(crypto.randomBytes(24).toString('hex'));
        state.accounts[adminEmail] = {
          id: 'acc_admin_ufrpe',
          email: adminEmail,
          nickname: 'Equipe Admin UFRPE',
          course: 'Coordenação · Onde? UFRPE',
          isUfrpeEmail: true,
          emailVerified: true,
          builtin: true,
          role: 'admin',
          salt,
          passwordHash: hash,
          xp: 0,
          pointsBalance: 0,
          reports: 0,
          badges: ['🛡️ Admin'],
          redemptions: [],
          deviceIds: [],
          createdAt: now
        };
      }
      const adminAcc = state.accounts[adminEmail];
      const token = createSession(state, adminEmail, now);
      return ok({ token, account: publicAccountView(state, adminAcc) }, { publicMutated: false });
    }

    const backoffice = handleBackoffice({ state, path, body, now, isAdmin, reply, lim, net, account, publicAccountView: acc => publicAccountView(state, acc) });
    if (backoffice) return backoffice;

    if (path === '/api/demo') {
      if (!isAdmin) return reply(403, { error: 'Apenas administradores podem ligar o simulador para todos.' });
      const enable = body.enabled !== undefined ? Boolean(body.enabled) : !state.demoActive;
      return ok({ demoActive: enable }, { effect: enable ? 'demo:on' : 'demo:off' });
    }

    if (path === '/api/shift') {
      if (!isAdmin) return reply(403, { error: 'Apenas administradores podem trocar o turno para todos.' });
      state.shiftOverride = ['auto', 'day', 'evening', 'night'].includes(body.mode) ? body.mode : 'auto';
      return ok({ mode: state.shiftOverride }, { effect: 'shift' });
    }

    if (path === '/api/route/preview' || path === '/api/route') {
      if (!isAdmin) {
        return reply(403, { error: 'Acesso restrito: apenas administradores podem editar as paradas oficiais.' });
      }
      try {
        const stops = normalizeRouteStops(body.stops);
        const snapToRoads = body.snapToRoads !== false;
        const { polyline: dayPolyline, snapped } = buildRoadPolyline(stops, snapToRoads);
        const dayPrep = prepareLoopRoute(dayPolyline, stops);
        if (path === '/api/route/preview') {
          return reply(200, { ok: true, snapped, stops: dayPrep.stops, polyline: dayPolyline, loopDistanceMeters: Math.round(dayPrep.length) });
        }
        const eveningPart = partitionStopsByShift(stops, 'evening');
        const { polyline: eveningPolyline } = buildRoadPolyline(eveningPart.activeStops, snapToRoads);
        const eveningPrep = prepareLoopRoute(eveningPolyline, eveningPart.activeStops);
        const nightPart = partitionStopsByShift(stops, 'night');
        const { polyline: nightPolyline } = buildRoadPolyline(nightPart.activeStops, snapToRoads);
        const nightPrep = prepareLoopRoute(nightPolyline, nightPart.activeStops);
        const loopMinutes = Number.isFinite(Number(body.typicalLoopMinutes))
          ? Math.max(5, Math.min(90, Math.round(Number(body.typicalLoopMinutes))))
          : Math.max(8, Math.min(45, Math.round(dayPrep.length / 170)));
        const eveningMinutes = Math.max(6, Math.round(loopMinutes * (eveningPrep.length / Math.max(1, dayPrep.length))));
        const nightMinutes = Math.max(6, Math.round(loopMinutes * (nightPrep.length / Math.max(1, dayPrep.length))));
        const cfg = {
          campus: {
            ...routeOf(state).cfg.campus,
            loopDistanceMeters: Math.round(dayPrep.length),
            typicalLoopMinutes: loopMinutes,
            eveningLoopMinutes: eveningMinutes,
            nightLoopMinutes: nightMinutes
          },
          stops,
          dayPolyline,
          eveningPolyline,
          nightPolyline,
          updatedAt: now
        };
        cfg.version = routeVersionOf(cfg);
        state.route = cfg;
        const validIds = new Set(stops.map(s => s.id));
        state.sightings = state.sightings.filter(s => validIds.has(s.stopId));
        state.ondePings = state.ondePings.filter(p => validIds.has(p.stopId));
        return ok(
          {
            snapped,
            persisted: true,
            stopsCount: stops.length,
            nightStopsCount: nightPart.activeStops.length,
            loopDistanceMeters: Math.round(dayPrep.length),
            nightLoopDistanceMeters: Math.round(nightPrep.length),
            typicalLoopMinutes: loopMinutes,
            nightLoopMinutes: nightMinutes
          },
          { effect: 'route' }
        );
      } catch (err) {
        return reply(400, { error: err.message });
      }
    }

    // ── Crowdsourcing (anonymous device ID required) ──────────
    if (!deviceId) return reply(400, { error: 'Identificador do aparelho ausente. Recarregue o app.' });
    if (path !== '/api/beacon/stop' && isBlocked(state, deviceId, account)) {
      return reply(403, { error: 'Este aparelho foi bloqueado por uso indevido. Se achar que é um engano, fale com a equipe do Onde?.' });
    }
    markActiveDevice(state, deviceId, now);
    const accountView = () => publicAccountView(state, account);
    const xp = action => awardXp(state, { deviceId, nickname, action, account, net, now });

    if (path === '/api/sighting') {
      if (!lim.hit(`sight:${deviceId}`, 4000, 1, now) || !netLimit('sight', 40)) {
        return tooMany('Aguarde alguns segundos antes de enviar outro avistamento.');
      }
      const stop = prepared.stops.find(st => st.id === body.stopId);
      if (!stop) return reply(400, { error: 'Parada inválida.' });
      const sighting = {
        id: `sg_${crypto.randomBytes(5).toString('hex')}`,
        stopId: stop.id,
        stopName: stop.shortName,
        status: body.status === 'parado' ? 'parado' : 'passou',
        crowding: CROWD.includes(body.crowding) ? body.crowding : null,
        accessibility: A11Y.includes(body.accessibility) ? body.accessibility : null,
        note: String(body.note || '').trim().slice(0, 120),
        deviceId,
        ipKey: net,
        nickname,
        ts: now,
        confirmations: [],
        dismissals: [],
        voteNets: {},
        paidNets: []
      };
      state.sightings.unshift(sighting);
      recordHistorySample(state, now, sighting.crowding);
      const xpEarned = xp('sighting');
      bumpStat(state, 'sightings', now);
      return ok({ sighting: { id: sighting.id, stopId: sighting.stopId, ts: sighting.ts }, xpEarned, account: accountView() });
    }

    if (path === '/api/confirm' || path === '/api/dismiss') {
      const isConfirm = path === '/api/confirm';
      if (!lim.hit(`vote:${deviceId}`, 2000, 1, now) || !netLimit('vote', 60)) return tooMany();
      const target = state.sightings.find(s => s.id === body.sightingId);
      if (!target) return reply(404, { error: 'Relato não encontrado ou já expirou.' });
      if (isConfirm && target.deviceId === deviceId) {
        return reply(400, { error: 'Você já enviou este relato; outros alunos podem confirmá-lo.' });
      }
      target.confirmations = target.confirmations || [];
      target.dismissals = target.dismissals || [];
      target.voteNets = target.voteNets || {};
      target.paidNets = target.paidNets || [];
      const mine = isConfirm ? target.confirmations : target.dismissals;
      const other = isConfirm ? 'dismissals' : 'confirmations';
      target[other] = target[other].filter(id => id !== deviceId);
      const countKey = isConfirm ? 'confirmations' : 'dismissals';
      if (mine.includes(deviceId)) {
        return reply(200, withSnap({ ok: true, [countKey]: mine.length, xpEarned: 0 }));
      }
      const netAlreadyVoted = net ? Object.entries(target.voteNets).some(([dev, n]) => n === net && dev !== deviceId) : false;
      mine.push(deviceId);
      if (net) target.voteNets[deviceId] = net;
      const sameNetAsAuthor = net && target.ipKey && net === target.ipKey;
      const peer = target.deviceId !== deviceId && !sameNetAsAuthor;

      if (isConfirm) {
        if (peer && !netAlreadyVoted) recordTrustOutcome(state, target.deviceId, target.nickname, 'confirmed');
        // The author earns for at most N confirmations, each from a different network.
        if (peer && !netAlreadyVoted && target.paidNets.length < SECURITY.AUTHOR_PAID_CONFIRMATIONS) {
          target.paidNets.push(net || `dev:${deviceId}`);
          awardXp(state, { deviceId: target.deviceId, nickname: target.nickname, action: 'confirm', now });
        }
      } else if (peer && !netAlreadyVoted) {
        const freshMoving = now - target.ts < 5 * 60 * 1000 && target.status !== 'parado';
        if (freshMoving || target.dismissals.length >= 2) {
          recordTrustOutcome(state, target.deviceId, target.nickname, 'dismissed');
        }
      }
      const xpEarned = netAlreadyVoted ? 0 : xp(isConfirm ? 'confirm' : 'dismiss');
      bumpStat(state, isConfirm ? 'confirmations' : 'dismissals', now);
      return ok({ [countKey]: mine.length, xpEarned, account: accountView() });
    }

    if (path === '/api/feedback') {
      if (!lim.hit(`fb:${deviceId}`, 4000, 1, now) || !netLimit('fb', 40)) {
        return tooMany('Feedback já registrado há instantes. Obrigado!');
      }
      const crowding = CROWD.includes(body.crowding) ? body.crowding : null;
      const accessibility = A11Y.includes(body.accessibility) ? body.accessibility : null;
      if (!crowding && !accessibility) return reply(400, { error: 'Selecione a lotação ou situação da rampa.' });
      const feedback = { id: `fb_${crypto.randomBytes(4).toString('hex')}`, crowding, accessibility, deviceId, nickname, ts: now };
      state.feedbacks.unshift(feedback);
      recordHistorySample(state, now, crowding);
      const xpEarned = xp('feedback');
      bumpStat(state, 'feedback', now);
      return ok({ feedback: { id: feedback.id }, xpEarned, account: accountView() });
    }

    if (path === '/api/onde') {
      if (!lim.hit(`onde:${deviceId}`, 5000, 1, now) || !netLimit('onde', 60)) {
        return tooMany('Seu pedido de "Onde?" já está ativo no radar!');
      }
      const stop = prepared.stops.find(st => st.id === body.stopId) || prepared.stops[0];
      state.ondePings = state.ondePings.filter(p => p.deviceId !== deviceId);
      state.ondePings.push({ id: `on_${crypto.randomBytes(4).toString('hex')}`, stopId: stop.id, stopName: stop.shortName, deviceId, nickname, ts: now });
      const xpEarned = xp('onde');
      bumpStat(state, 'onde', now);
      return ok({ xpEarned, account: accountView() });
    }

    if (path === '/api/alert') {
      if (!lim.hit(`alert:${deviceId}`, 5000, 1, now) || !netLimit('alert', 20)) {
        return tooMany('Aguarde alguns segundos antes de enviar outro aviso.');
      }
      if (!ALERT_KINDS.includes(body.kind)) return reply(400, { error: 'Tipo de alerta inválido.' });
      const stop = prepared.stops.find(st => st.id === body.stopId) || null;
      const alert = {
        id: `al_${crypto.randomBytes(4).toString('hex')}`,
        kind: body.kind,
        stopId: stop?.id || null,
        stopName: stop?.shortName || 'Campus Dois Irmãos',
        note: String(body.note || '').trim().slice(0, 140),
        deviceId,
        nickname,
        ts: now
      };
      state.alerts.unshift(alert);
      const xpEarned = xp('alert');
      bumpStat(state, 'alerts', now);
      return ok({ alert: { id: alert.id, kind: alert.kind }, xpEarned, account: accountView() });
    }

    if (path === '/api/beacon') {
      if (!lim.hit(`beacon:${deviceId}`, 1500, 1, now) || !netLimit('beacon', 120, 60_000)) {
        return tooMany('GPS enviando rápido demais.');
      }
      const prev = state.beacons.find(b => b.deviceId === deviceId && !b.demo);
      const others = state.beacons.filter(b => b.deviceId !== deviceId && !b.demo);
      if (!prev && others.filter(b => b.status === 'verified').length >= LIMITS.MAX_BEACON_SLOTS) {
        return reply(200, withSnap({
          ok: true,
          accepted: false,
          status: 'full',
          message: `Já existem ${LIMITS.MAX_BEACON_SLOTS} estudantes transmitindo ao vivo! Você assume automaticamente se alguém descer.`
        }));
      }
      const result = validateBeaconFix(
        prepared,
        prev,
        { deviceId, nickname, lat: Number(body.lat), lng: Number(body.lng), accuracy: Number(body.accuracy || 25), demo: false },
        others,
        now
      );
      let xpEarned = 0;
      let mutated = false;
      if (result.accepted) {
        const session = { ...result.session, lastXpAt: prev?.lastXpAt || 0 };
        if (result.status === 'verified' && now - session.lastXpAt >= SECURITY.BEACON_XP_EVERY_MS) {
          xpEarned = xp('beacon_tick');
          bumpStat(state, 'gpsMinutes', now);
          session.lastXpAt = now;
        }
        state.beacons = state.beacons.filter(b => b.deviceId !== deviceId);
        state.beacons.push(session);
        mutated = true;
      } else if ((result.status === 'paused' || result.status === 'off_route') && prev) {
        state.beacons = state.beacons.filter(b => b.deviceId !== deviceId);
        mutated = true;
      }
      return reply(
        200,
        withSnap({ ok: true, accepted: result.accepted, status: result.status, message: result.message, xpEarned }),
        { mutated, publicMutated: mutated }
      );
    }

    if (path === '/api/beacon/stop') {
      if (!netLimit('beacon_stop', 60, 60_000)) return tooMany();
      const before = state.beacons.length;
      state.beacons = state.beacons.filter(b => b.deviceId !== deviceId);
      const changed = state.beacons.length !== before;
      return reply(200, withSnap({ ok: true, status: 'stopped' }), { mutated: changed, publicMutated: changed });
    }

    return reply(404, { error: 'Endpoint não encontrado.' });
  }

  /** For adapter-level admin routes (backups): same rules & rate limits as the core's own admin checks. */
  function checkAdminRequest(state, body = {}, { ip = '', now = Date.now(), skipRateLimits = false } = {}) {
    const token = typeof body.accountToken === 'string' ? body.accountToken.trim() : '';
    const account = findAccountByToken(state, token, now);
    const deviceId = sanitizeDeviceId(body.deviceId);
    const lim = skipRateLimits ? { hit: () => true } : limiter;
    return verifyAdminAuth(state, body, { account, ip, deviceId, now, lim });
  }

  function isAdminRequest(state, body = {}, now = Date.now()) {
    const token = typeof body.accountToken === 'string' ? body.accountToken.trim() : '';
    return isAccountAdmin(findAccountByToken(state, token, now)) || isValidAdminKey(body.adminKey);
  }

  return {
    handle,
    checkAdminRequest,
    isAdminRequest,
    snapshot,
    slimSnapshot,
    migrateState,
    activeContext,
    prune,
    publicAccountView,
    isValidAdminKey,
    limiter
  };
}

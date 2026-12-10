// Zero-dependency realtime HTTP + SSE server for Circular Rural (UFRPE - Campus Dois Irmãos)
// Run with: node server.mjs (default http://localhost:3456)

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  UFRPE_CAMPUS,
  UFRPE_STOPS,
  UFRPE_LOOP_POLYLINE,
  UFRPE_NIGHT_POLYLINE
} from './public/shared/ufrpe-route.js';
import {
  LIMITS,
  XP_RULES,
  REWARDS_CATALOG,
  levelForXp,
  validateDisplayName,
  deriveInstitutionalName,
  prepareLoopRoute,
  pointAtDistance,
  recifeClock,
  getHistoricalSlotKey,
  partitionStopsByShift,
  validateBeaconFix,
  computeBusSnapshot
} from './public/shared/geo-engine.js';
import { routeInternalCampusLoop } from './public/shared/internal-router.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = path.join(__dirname, 'data');
const STATE_FILE = path.join(DATA_DIR, 'live-state.json');
const ROUTE_MODULE_FILE = path.join(PUBLIC_DIR, 'shared', 'ufrpe-route.js');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon'
};

export function createCircularServer({
  dataFile = STATE_FILE,
  routeFile = ROUTE_MODULE_FILE,
  persistRouteFile = true,
  adminKey = process.env.ONDE_ADMIN_KEY || '',
  adminEmails = process.env.ONDE_ADMIN_EMAILS || '',
  port = Number(process.env.PORT || 3456)
} = {}) {
  const adminEmailSet = new Set(
    String(adminEmails || '')
      .split(',')
      .map(s => s.trim().toLowerCase())
      .filter(Boolean)
  );

  function resolveAdminKey() {
    if (adminKey && String(adminKey).trim()) return String(adminKey).trim();
    if (!dataFile) return crypto.randomBytes(12).toString('hex');
    const keyFile = path.join(path.dirname(dataFile), 'admin.key');
    try {
      if (fs.existsSync(keyFile)) {
        const saved = fs.readFileSync(keyFile, 'utf8').trim();
        if (saved.length >= 8) return saved;
      }
      fs.mkdirSync(path.dirname(keyFile), { recursive: true });
      const generated = `ADMIN-${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
      fs.writeFileSync(keyFile, `${generated}\n`, { encoding: 'utf8', mode: 0o600 });
      return generated;
    } catch {
      return `ADMIN-${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
    }
  }
  const serverAdminKey = resolveAdminKey();
  let routeConfig = {
    campus: { ...UFRPE_CAMPUS },
    stops: UFRPE_STOPS.map(s => ({ ...s })),
    dayPolyline: UFRPE_LOOP_POLYLINE.map(p => [...p]),
    nightPolyline: (UFRPE_NIGHT_POLYLINE || UFRPE_LOOP_POLYLINE).map(p => [...p])
  };
  let preparedDay = prepareLoopRoute(routeConfig.dayPolyline, routeConfig.stops);
  let nightPart = partitionStopsByShift(routeConfig.stops, 'night');
  let preparedNight = prepareLoopRoute(routeConfig.nightPolyline, nightPart.activeStops);
  let shiftMode = 'auto'; // 'auto' | 'day' | 'night'
  const sseClients = new Set();
  const rateBuckets = new Map();

  let state = loadState(dataFile);
  let demoInterval = null;
  let demoS = 0;
  let demoStopIndex = 0;
  let demoPauseTicks = 0; // pauses at each stop so testers clearly see static "Parado (~10 min)" vs "Em movimento"!

  function activeContext(now = Date.now(), forcedShift = null) {
    const clock = recifeClock(now);
    const shift = forcedShift === 'day' || forcedShift === 'night'
      ? forcedShift
      : shiftMode === 'day' || shiftMode === 'night'
        ? shiftMode
        : clock.autoShift;
    const part = partitionStopsByShift(routeConfig.stops, shift);
    const prepared = shift === 'night' ? preparedNight : preparedDay;
    return { shift, prepared, closedStops: part.closedStops };
  }

  function slugStopId(name, idx, used) {
    const base = String(name || `parada_${idx + 1}`)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 24) || `parada_${idx + 1}`;
    let id = base;
    let n = 2;
    while (used.has(id)) {
      id = `${base}_${n++}`;
    }
    used.add(id);
    return id;
  }

  function normalizeRouteStops(rawStops) {
    if (!Array.isArray(rawStops) || rawStops.length < 2) {
      throw new Error('Marque pelo menos 2 paradas no mapa.');
    }
    if (rawStops.length > 25) {
      throw new Error('Limite máximo de 25 paradas no trajeto.');
    }
    const usedIds = new Set();
    return rawStops.map((st, idx) => {
      const lat = Number(st.lat);
      const lng = Number(st.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
        throw new Error(`Coordenadas inválidas na parada ${idx + 1}.`);
      }
      const shortName = String(st.shortName || st.name || `Parada ${idx + 1}`).trim().slice(0, 42) || `Parada ${idx + 1}`;
      const sector = String(st.sector || 'Campus Dois Irmãos · UFRPE').trim().slice(0, 80);
      const longStop = Boolean(st.longStop);
      const dayOnly = Boolean(st.dayOnly);
      const dwellMin = Number.isFinite(Number(st.dwellMin))
        ? Math.max(0.5, Math.min(10, Number(st.dwellMin)))
        : longStop ? 2.5 : 1.3;
      const existingId = String(st.id || '').trim().replace(/[^a-z0-9_-]/gi, '').toLowerCase();
      const id = existingId && !usedIds.has(existingId)
        ? (usedIds.add(existingId), existingId)
        : slugStopId(shortName, idx, usedIds);
      return {
        id,
        order: idx + 1,
        shortName,
        name: String(st.name || shortName).trim().slice(0, 72) || shortName,
        sector,
        lat: +lat.toFixed(6),
        lng: +lng.toFixed(6),
        dwellMin,
        longStop,
        dayOnly
      };
    });
  }

  function buildRoadPolyline(stops, { snapToRoads = true } = {}) {
    if (!snapToRoads) {
      const straight = [...stops.map(s => [s.lat, s.lng]), [stops[0].lat, stops[0].lng]];
      return { polyline: straight, snapped: false };
    }
    // 100% internal UFRPE campus road graph (Transrural + internal lanes — NEVER exits onto Rua Manuel de Medeiros!)
    return routeInternalCampusLoop(stops);
  }

  function writeRouteModule(cfg) {
    if (!persistRouteFile || !routeFile) return;
    const content = `// 100% internal UFRPE Campus Dois Irmãos (Transrural) route geometry — ZERO external Rua Manuel de Medeiros!\n` +
      `// Customized via interactive map editor · Day: ${Math.round(cfg.campus.loopDistanceMeters)} m (${cfg.dayPolyline.length} pts) · Night: ${cfg.nightPolyline.length} pts\n\n` +
      `export const UFRPE_CAMPUS = ${JSON.stringify(cfg.campus, null, 2)};\n\n` +
      `export const UFRPE_STOPS = ${JSON.stringify(cfg.stops, null, 2)};\n\n` +
      `export const UFRPE_LOOP_POLYLINE = ${JSON.stringify(cfg.dayPolyline)};\n\n` +
      `export const UFRPE_NIGHT_POLYLINE = ${JSON.stringify(cfg.nightPolyline)};\n`;
    const tmp = `${routeFile}.tmp`;
    fs.writeFileSync(tmp, content, 'utf8');
    fs.renameSync(tmp, routeFile);
  }

  function emptyState() {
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
      demoActive: false
    };
  }

  function loadState(file) {
    try {
      if (file && fs.existsSync(file)) {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        return { ...emptyState(), ...parsed };
      }
    } catch {
      // Fall back to fresh state if file is unreadable
    }
    return emptyState();
  }

  function saveState() {
    if (!dataFile) return;
    try {
      fs.mkdirSync(path.dirname(dataFile), { recursive: true });
      const tmp = `${dataFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(state), 'utf8');
      fs.renameSync(tmp, dataFile);
    } catch {
      // Non-fatal on read-only FS
    }
  }

  function pruneState(now = Date.now()) {
    state.sightings = state.sightings.filter(s => now - s.ts <= LIMITS.SIGHTING_TTL_MS).slice(-80);
    state.beacons = state.beacons.filter(b => now - b.lastTs <= LIMITS.BEACON_TTL_MS);
    state.ondePings = state.ondePings.filter(p => now - p.ts <= LIMITS.ONDE_TTL_MS).slice(-100);
    state.alerts = state.alerts.filter(a => now - a.ts <= LIMITS.ALERT_TTL_MS).slice(-40);
    state.feedbacks = (state.feedbacks || []).filter(f => now - f.ts <= 35 * 60 * 1000).slice(-40);
    if (!state.history || typeof state.history !== 'object') state.history = {};
    if (!state.accounts || typeof state.accounts !== 'object') state.accounts = {};
    if (!state.sessions || typeof state.sessions !== 'object') state.sessions = {};
  }

  function normalizeEmail(raw) {
    return String(raw || '').trim().toLowerCase().slice(0, 96);
  }

  function isValidEmail(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  }

  function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
    const hash = crypto.scryptSync(String(password), salt, 32).toString('hex');
    return { salt, hash };
  }

  function verifyPassword(password, salt, expectedHash) {
    if (!salt || !expectedHash) return false;
    const derived = crypto.scryptSync(String(password), salt, 32);
    const expected = Buffer.from(expectedHash, 'hex');
    return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
  }

  function findAccountByToken(token) {
    if (!token || !state.sessions) return null;
    const email = state.sessions[String(token).trim()];
    if (!email) return null;
    return state.accounts?.[email] || null;
  }

  function findAccountByDevice(deviceId) {
    if (!deviceId || !state.accounts) return null;
    return Object.values(state.accounts).find(a => Array.isArray(a.deviceIds) && a.deviceIds.includes(deviceId)) || null;
  }

  function syncAccountContributor(account) {
    const existing = state.contributors[account.id] || {};
    state.contributors[account.id] = {
      ...existing,
      deviceId: account.id,
      nickname: account.nickname,
      xp: account.xp || 0,
      reports: account.reports || 0,
      badges: account.badges || [],
      isUfrpeEmail: Boolean(account.isUfrpeEmail),
      lastSeen: Date.now()
    };
  }

  function isAccountAdmin(account) {
    if (!account) return false;
    return account.role === 'admin' || adminEmailSet.has(String(account.email || '').toLowerCase());
  }

  function isValidAdminKey(rawKey) {
    if (!rawKey || !serverAdminKey) return false;
    const a = Buffer.from(String(rawKey).trim());
    const b = Buffer.from(serverAdminKey);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  function publicAccountView(account) {
    if (!account) return null;
    const sorted = Object.values(state.contributors || {}).sort((a, b) => (b.xp || 0) - (a.xp || 0));
    const rankIdx = sorted.findIndex(c => c.deviceId === account.id);
    const isAdmin = isAccountAdmin(account);
    return {
      id: account.id,
      email: account.email,
      nickname: account.nickname,
      course: account.course || '',
      isUfrpeEmail: Boolean(account.isUfrpeEmail),
      isAdmin,
      role: isAdmin ? 'admin' : 'student',
      xp: account.xp || 0,
      pointsBalance: account.pointsBalance || 0,
      reports: account.reports || 0,
      badges: isAdmin && !(account.badges || []).includes('🛡️ Admin')
        ? ['🛡️ Admin', ...(account.badges || [])]
        : (account.badges || []),
      redemptions: (account.redemptions || []).slice(0, 25),
      level: levelForXp(account.xp || 0),
      rank: rankIdx >= 0 ? rankIdx + 1 : null,
      createdAt: account.createdAt
    };
  }

  function recordHistorySample(now, { crowding = null, loopMin = null } = {}) {
    const slotKey = getHistoricalSlotKey(recifeClock(now));
    if (!state.history[slotKey]) {
      state.history[slotKey] = {
        crowding: { tranquilo: 0, enchendo: 0, lotado: 0 },
        tripSamples: 0,
        loopMinSum: 0
      };
    }
    const slot = state.history[slotKey];
    if (crowding && slot.crowding[crowding] != null) {
      slot.crowding[crowding] += 1;
    }
    if (typeof loopMin === 'number' && loopMin >= 15 && loopMin <= 90) {
      slot.tripSamples += 1;
      slot.loopMinSum += Math.round(loopMin);
    }
  }

  function recordTrustOutcome(authorDeviceId, authorNickname, outcome) {
    if (!authorDeviceId) return;
    const cur = state.contributors[authorDeviceId] || {
      deviceId: authorDeviceId,
      nickname: sanitizeNick(authorNickname),
      xp: 0,
      reports: 0,
      confirmedCount: 0,
      dismissedCount: 0
    };
    if (outcome === 'confirmed') cur.confirmedCount = (cur.confirmedCount || 0) + 1;
    if (outcome === 'dismissed') cur.dismissedCount = (cur.dismissedCount || 0) + 1;
    state.contributors[authorDeviceId] = cur;
  }

  function checkRateLimit(key, minGapMs = 2500) {
    const now = Date.now();
    const last = rateBuckets.get(key) || 0;
    if (now - last < minGapMs) return false;
    rateBuckets.set(key, now);
    return true;
  }

  function sanitizeNick(raw, opts = {}) {
    const cleaned = String(raw || '').trim().replace(/[<>"'`]/g, '').slice(0, 24);
    if (!cleaned) return 'Estudante Rural';
    const check = validateDisplayName(cleaned, opts);
    return check.ok ? check.value : 'Estudante Rural';
  }

  function sanitizeDeviceId(raw) {
    const cleaned = String(raw || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);
    return cleaned || `anon_${crypto.randomBytes(6).toString('hex')}`;
  }

  function awardXp(deviceId, nickname, action, accountToken = null) {
    const delta = XP_RULES[action] || 0;
    if (!delta) return 0;
    const linked = findAccountByToken(accountToken) || findAccountByDevice(deviceId);
    if (linked) {
      linked.xp = (linked.xp || 0) + delta;
      linked.pointsBalance = (linked.pointsBalance || 0) + delta;
      if (action !== 'onde' && action !== 'whatsapp_share') linked.reports = (linked.reports || 0) + 1;
      syncAccountContributor(linked);
      return delta;
    }
    const cur = state.contributors[deviceId] || { deviceId, nickname: sanitizeNick(nickname), xp: 0, pointsBalance: 0, reports: 0 };
    cur.nickname = sanitizeNick(nickname || cur.nickname);
    cur.xp += delta;
    cur.pointsBalance = (cur.pointsBalance || 0) + delta;
    if (action !== 'onde' && action !== 'whatsapp_share') cur.reports += 1;
    cur.lastSeen = Date.now();
    state.contributors[deviceId] = cur;
    return delta;
  }

  function getSnapshot(now = Date.now(), forcedShift = null) {
    pruneState(now);
    const ctx = activeContext(now, forcedShift);
    return computeBusSnapshot(ctx.prepared, state, now, routeConfig.campus, {
      shift: ctx.shift,
      mode: forcedShift || shiftMode,
      closedStops: ctx.closedStops,
      allStops: routeConfig.stops
    });
  }

  function broadcast(eventName = 'state') {
    if (sseClients.size === 0) return;
    const payload = `event: ${eventName}\ndata: ${JSON.stringify(getSnapshot())}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(payload);
      } catch {
        sseClients.delete(res);
      }
    }
  }

  function stopDemo() {
    if (demoInterval) {
      clearInterval(demoInterval);
      demoInterval = null;
    }
    state.demoActive = false;
    state.beacons = state.beacons.filter(b => !b.demo);
    saveState();
    broadcast();
  }

  function startDemo() {
    if (demoInterval) clearInterval(demoInterval);
    state.demoActive = true;
    const initCtx = activeContext(Date.now());
    demoStopIndex = Math.min(1, initCtx.prepared.stops.length - 1);
    demoS = initCtx.prepared.stops[demoStopIndex]?.s || 0;
    demoPauseTicks = 4; // Start clearly parked at CEGOE (~12s dwell preview) before departing!

    const tick = () => {
      const now = Date.now();
      const ctx = activeContext(now);
      const stops = ctx.prepared.stops;
      let isStopped = false;
      let dwellRemainingSec = 0;

      if (demoPauseTicks > 0) {
        isStopped = true;
        dwellRemainingSec = demoPauseTicks * 3;
        demoPauseTicks -= 1;
      } else {
        const nextStopIdx = (demoStopIndex + 1) % stops.length;
        const targetS = stops[nextStopIdx].s;
        const distToNext = ((targetS - demoS) % ctx.prepared.length + ctx.prepared.length) % ctx.prepared.length;
        if (distToNext <= 45) {
          demoS = targetS;
          demoStopIndex = nextStopIdx;
          demoPauseTicks = 4; // Dwell at each stop (4 ticks × 3s = 12s accelerated representation of ~10-min wait)
          isStopped = true;
          dwellRemainingSec = demoPauseTicks * 3;
        } else {
          demoS = (demoS + 42) % ctx.prepared.length;
          isStopped = false;
        }
      }

      const pt = pointAtDistance(ctx.prepared, demoS);
      const prev = state.beacons.find(b => b.deviceId === 'demo_sim_bus');
      const res = validateBeaconFix(
        ctx.prepared,
        prev,
        {
          deviceId: 'demo_sim_bus',
          nickname: 'Simulador Piloto',
          lat: pt.lat,
          lng: pt.lng,
          accuracy: 8,
          demo: true,
          isStopped,
          dwellRemainingSec
        },
        [],
        now
      );
      if (res.accepted) {
        state.beacons = state.beacons.filter(b => b.deviceId !== 'demo_sim_bus');
        state.beacons.push(res.session);
      }
      broadcast();
    };
    tick();
    demoInterval = setInterval(tick, 3000);
    saveState();
  }

  function sendJson(res, code, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(code, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*'
    });
    res.end(body);
  }

  function readJsonBody(req) {
    return new Promise((resolve, reject) => {
      let data = '';
      req.on('data', chunk => {
        data += chunk;
        if (data.length > 64 * 1024) {
          reject(new Error('Payload too large'));
          req.destroy();
        }
      });
      req.on('end', () => {
        if (!data.trim()) return resolve({});
        try {
          resolve(JSON.parse(data));
        } catch {
          reject(new Error('Invalid JSON'));
        }
      });
      req.on('error', reject);
    });
  }

  async function handleApi(req, res, url) {
    const now = Date.now();

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type'
      });
      res.end();
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, service: 'circular-rural-ufrpe', now, clients: sseClients.size });
    }

    if (req.method === 'GET' && url.pathname === '/api/state') {
      const qShift = url.searchParams.get('shift');
      return sendJson(res, 200, getSnapshot(now, qShift === 'day' || qShift === 'night' ? qShift : null));
    }

    if (req.method === 'GET' && url.pathname === '/api/stream') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'Access-Control-Allow-Origin': '*'
      });
      res.write(`event: state\ndata: ${JSON.stringify(getSnapshot(now))}\n\n`);
      sseClients.add(res);
      const keepAlive = setInterval(() => {
        try { res.write(': ping\n\n'); } catch { clearInterval(keepAlive); }
      }, 20000);
      req.on('close', () => {
        clearInterval(keepAlive);
        sseClients.delete(res);
      });
      return;
    }

    if (req.method !== 'POST') {
      return sendJson(res, 405, { error: 'Método não permitido.' });
    }

    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }

    const deviceId = sanitizeDeviceId(body.deviceId);
    const accountToken = typeof body.accountToken === 'string' ? body.accountToken.trim() : null;
    const activeAccount = findAccountByToken(accountToken);
    const nickname = activeAccount ? activeAccount.nickname : sanitizeNick(body.nickname);
    pruneState(now);
    const ctx = activeContext(now);
    const prepared = ctx.prepared;

    // 0a. Optional Student Account Registration (with @ufrpe.br pairing, strict name moderation & +20 pts bonus)
    if (url.pathname === '/api/auth/register') {
      const email = normalizeEmail(body.email);
      const password = String(body.password || '');
      const course = String(body.course || '').trim().replace(/[<>"'`]/g, '').slice(0, 48);

      if (!isValidEmail(email)) {
        return sendJson(res, 400, { error: 'Informe um e-mail válido (ex.: nome@ufrpe.br).' });
      }
      const rawNick = String(body.nickname || '').trim() || deriveInstitutionalName(email);
      const nameCheck = validateDisplayName(rawNick, { email });
      if (!nameCheck.ok) {
        return sendJson(res, 400, { error: nameCheck.error, suggestedName: nameCheck.suggestedName || '' });
      }
      const nick = nameCheck.value;
      if (password.length < 6) {
        return sendJson(res, 400, { error: 'A senha precisa ter pelo menos 6 caracteres.' });
      }
      if (state.accounts[email]) {
        return sendJson(res, 409, { error: 'Este e-mail já está cadastrado. Use a aba Entrar!' });
      }

      const { salt, hash } = hashPassword(password);
      const isUfrpeEmail = /(@|\.)ufrpe\.br$/i.test(email);
      const guest = state.contributors[deviceId];
      const migratedXp = guest?.xp || 0;
      const migratedReports = guest?.reports || 0;
      const welcomeBonus = 20;

      const account = {
        id: `acc_${crypto.randomBytes(6).toString('hex')}`,
        email,
        nickname: nick,
        course,
        isUfrpeEmail,
        role: adminEmailSet.has(email) ? 'admin' : 'student',
        salt,
        passwordHash: hash,
        xp: migratedXp + welcomeBonus,
        pointsBalance: (guest?.pointsBalance ?? migratedXp) + welcomeBonus,
        reports: migratedReports,
        badges: isUfrpeEmail ? ['🎓 UFRPE'] : [],
        redemptions: [],
        deviceIds: [deviceId],
        createdAt: now
      };
      state.accounts[email] = account;
      if (guest) delete state.contributors[deviceId];
      syncAccountContributor(account);

      const token = `tok_${crypto.randomBytes(18).toString('hex')}`;
      state.sessions[token] = email;
      saveState();
      broadcast();
      return sendJson(res, 200, {
        ok: true,
        token,
        welcomeBonus,
        account: publicAccountView(account),
        snapshot: getSnapshot(now)
      });
    }

    // 0b. Student Account Login
    if (url.pathname === '/api/auth/login') {
      const email = normalizeEmail(body.email);
      const password = String(body.password || '');
      const account = state.accounts[email];
      if (!account || !verifyPassword(password, account.salt, account.passwordHash)) {
        return sendJson(res, 401, { error: 'E-mail ou senha incorretos.' });
      }
      if (!account.deviceIds.includes(deviceId)) account.deviceIds.push(deviceId);
      // Merge any unlinked guest points from this device into the account cleanly
      const guest = state.contributors[deviceId];
      if (guest && guest.xp > 0) {
        account.xp += guest.xp;
        account.pointsBalance += (guest.pointsBalance ?? guest.xp);
        account.reports += (guest.reports || 0);
        delete state.contributors[deviceId];
        syncAccountContributor(account);
      }
      const token = `tok_${crypto.randomBytes(18).toString('hex')}`;
      state.sessions[token] = email;
      saveState();
      broadcast();
      return sendJson(res, 200, {
        ok: true,
        token,
        account: publicAccountView(account),
        snapshot: getSnapshot(now)
      });
    }

    // 0c. Logout
    if (url.pathname === '/api/auth/logout') {
      if (accountToken && state.sessions[accountToken]) {
        delete state.sessions[accountToken];
        saveState();
      }
      return sendJson(res, 200, { ok: true });
    }

    // 0d. Fetch current student account & score dashboard
    if (url.pathname === '/api/account/me') {
      if (!activeAccount) {
        return sendJson(res, 200, {
          ok: true,
          authenticated: false,
          account: null,
          rewardsCatalog: REWARDS_CATALOG
        });
      }
      return sendJson(res, 200, {
        ok: true,
        authenticated: true,
        account: publicAccountView(activeAccount),
        rewardsCatalog: REWARDS_CATALOG
      });
    }

    // 0e. Redeem points for community badge or verifiable UFRPE pilot voucher
    if (url.pathname === '/api/rewards/redeem') {
      if (!activeAccount) {
        return sendJson(res, 401, { error: 'Entre ou crie sua conta grátis para resgatar recompensas.' });
      }
      const reward = REWARDS_CATALOG.find(r => r.id === body.rewardId);
      if (!reward) return sendJson(res, 404, { error: 'Recompensa não encontrada.' });

      const alreadyOwned = (activeAccount.redemptions || []).some(r => r.rewardId === reward.id);
      if (!reward.repeatable && alreadyOwned) {
        return sendJson(res, 400, { error: 'Você já desbloqueou esta recompensa no seu perfil!' });
      }
      if ((activeAccount.pointsBalance || 0) < reward.cost) {
        const missing = reward.cost - (activeAccount.pointsBalance || 0);
        return sendJson(res, 400, { error: `Faltam ${missing} pts para resgatar "${reward.title}".` });
      }

      activeAccount.pointsBalance -= reward.cost;
      const code = `ONDE-UFRPE-${crypto.randomBytes(2).toString('hex').toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
      const note = String(body.note || '').trim().replace(/[<>"'`]/g, '').slice(0, 140);
      const redemption = {
        id: `rd_${crypto.randomBytes(4).toString('hex')}`,
        code,
        rewardId: reward.id,
        title: reward.title,
        icon: reward.icon,
        cost: reward.cost,
        tag: reward.tag,
        note,
        redeemedAt: now,
        status: reward.category === 'comunidade' ? 'ativo' : 'voucher_emitido'
      };
      activeAccount.redemptions = activeAccount.redemptions || [];
      activeAccount.redemptions.unshift(redemption);

      activeAccount.badges = activeAccount.badges || [];
      if (reward.id === 'selo_transrural' && !activeAccount.badges.includes('🏅 Embaixador')) {
        activeAccount.badges.push('🏅 Embaixador');
      }
      if (reward.id === 'moldura_ufrpe' && !activeAccount.badges.includes('✨ Ouro UFRPE')) {
        activeAccount.badges.push('✨ Ouro UFRPE');
      }
      syncAccountContributor(activeAccount);
      saveState();
      broadcast();
      return sendJson(res, 200, {
        ok: true,
        redemption,
        account: publicAccountView(activeAccount),
        snapshot: getSnapshot(now)
      });
    }

    // 0f. Promote logged-in team member OR log in directly as Administrator (works logged in OR logged out!)
    if (url.pathname === '/api/admin/unlock' || url.pathname === '/api/admin/login') {
      if (!checkRateLimit(`admin:${deviceId}`, 2500)) {
        return sendJson(res, 429, { error: 'Aguarde alguns segundos antes de tentar novamente.' });
      }
      if (!isValidAdminKey(body.adminKey)) {
        return sendJson(res, 403, { error: 'Chave de administrador inválida.' });
      }

      if (activeAccount) {
        activeAccount.role = 'admin';
        activeAccount.badges = activeAccount.badges || [];
        if (!activeAccount.badges.includes('🛡️ Admin')) {
          activeAccount.badges.unshift('🛡️ Admin');
        }
        syncAccountContributor(activeAccount);
        saveState();
        broadcast();
        return sendJson(res, 200, {
          ok: true,
          token: accountToken,
          account: publicAccountView(activeAccount),
          snapshot: getSnapshot(now)
        });
      }

      // Direct Admin session when logged out (no need to register a student account first!)
      const adminEmail = 'admin@onde.ufrpe.br';
      if (!state.accounts[adminEmail]) {
        const { salt, hash } = hashPassword(crypto.randomBytes(24).toString('hex'));
        state.accounts[adminEmail] = {
          id: 'acc_admin_ufrpe',
          email: adminEmail,
          nickname: 'Equipe Admin UFRPE',
          course: 'Coordenação · Onde? UFRPE',
          isUfrpeEmail: true,
          role: 'admin',
          salt,
          passwordHash: hash,
          xp: 0,
          pointsBalance: 0,
          reports: 0,
          badges: ['🛡️ Admin', '🎓 UFRPE'],
          redemptions: [],
          deviceIds: [deviceId],
          createdAt: now
        };
      }
      const adminAcc = state.accounts[adminEmail];
      adminAcc.role = 'admin';
      if (!adminAcc.deviceIds.includes(deviceId)) adminAcc.deviceIds.push(deviceId);
      const token = `tok_${crypto.randomBytes(18).toString('hex')}`;
      state.sessions[token] = adminEmail;
      saveState();
      broadcast();
      return sendJson(res, 200, {
        ok: true,
        token,
        account: publicAccountView(adminAcc),
        snapshot: getSnapshot(now)
      });
    }

    // 1. Report sighting ("Vi o Circular aqui!")
    if (url.pathname === '/api/sighting') {
      if (!checkRateLimit(`sight:${deviceId}`, 4000)) {
        return sendJson(res, 429, { error: 'Aguarde alguns segundos antes de enviar outro avistamento.' });
      }
      const stop = prepared.stops.find(st => st.id === body.stopId);
      if (!stop) return sendJson(res, 400, { error: 'Parada inválida.' });

      const status = body.status === 'parado' ? 'parado' : 'passou';
      const allowedCrowd = ['tranquilo', 'enchendo', 'lotado'];
      const crowding = allowedCrowd.includes(body.crowding) ? body.crowding : null;
      const allowedA11y = ['rampa_ok', 'rampa_indisponivel'];
      const accessibility = allowedA11y.includes(body.accessibility) ? body.accessibility : null;
      const note = String(body.note || '').trim().slice(0, 120);

      const sighting = {
        id: `sg_${crypto.randomBytes(5).toString('hex')}`,
        stopId: stop.id,
        stopName: stop.shortName,
        status,
        crowding,
        accessibility,
        note,
        deviceId,
        nickname,
        ts: now,
        confirmations: [],
        dismissals: []
      };
      state.sightings.unshift(sighting);
      if (crowding) recordHistorySample(now, { crowding });
      const xpEarned = awardXp(deviceId, nickname, 'sighting', accountToken);
      saveState();
      broadcast();
      return sendJson(res, 200, { ok: true, sighting, xpEarned, account: publicAccountView(activeAccount), snapshot: getSnapshot(now) });
    }

    // 2. Peer confirmation ("👍 Ainda está lá / +1 Também vi!")
    if (url.pathname === '/api/confirm') {
      const target = state.sightings.find(s => s.id === body.sightingId);
      if (!target) return sendJson(res, 404, { error: 'Relato não encontrado ou já expirou.' });
      if (target.deviceId === deviceId) {
        return sendJson(res, 400, { error: 'Você já enviou este relato; outros alunos podem confirmá-lo.' });
      }
      target.confirmations = target.confirmations || [];
      target.dismissals = (target.dismissals || []).filter(id => id !== deviceId);
      if (!target.confirmations.includes(deviceId)) {
        target.confirmations.push(deviceId);
        recordTrustOutcome(target.deviceId, target.nickname, 'confirmed');
        const xpEarned = awardXp(deviceId, nickname, 'confirm', accountToken);
        awardXp(target.deviceId, target.nickname, 'confirm');
        saveState();
        broadcast();
        return sendJson(res, 200, { ok: true, confirmations: target.confirmations.length, xpEarned, account: publicAccountView(activeAccount), snapshot: getSnapshot(now) });
      }
      return sendJson(res, 200, { ok: true, confirmations: target.confirmations.length, xpEarned: 0, snapshot: getSnapshot(now) });
    }

    // 2b. Waze-style bilateral dismissal ("💨 Já saiu / Não está mais lá")
    if (url.pathname === '/api/dismiss') {
      const target = state.sightings.find(s => s.id === body.sightingId);
      if (!target) return sendJson(res, 404, { error: 'Relato não encontrado ou já expirou.' });
      target.dismissals = target.dismissals || [];
      target.confirmations = (target.confirmations || []).filter(id => id !== deviceId);
      if (!target.dismissals.includes(deviceId)) {
        target.dismissals.push(deviceId);
        // Only count toward author's silent trust score when a different peer contradicts an older/wrong report
        if (target.deviceId !== deviceId && now - target.ts < 5 * 60 * 1000 && target.status !== 'parado') {
          recordTrustOutcome(target.deviceId, target.nickname, 'dismissed');
        } else if (target.deviceId !== deviceId && target.dismissals.length >= 2) {
          recordTrustOutcome(target.deviceId, target.nickname, 'dismissed');
        }
        const xpEarned = awardXp(deviceId, nickname, 'dismiss', accountToken);
        saveState();
        broadcast();
        return sendJson(res, 200, { ok: true, dismissals: target.dismissals.length, xpEarned, account: publicAccountView(activeAccount), snapshot: getSnapshot(now) });
      }
      return sendJson(res, 200, { ok: true, dismissals: target.dismissals.length, xpEarned: 0, snapshot: getSnapshot(now) });
    }

    // 2c. Google Maps-style 1-tap post-trip crowding & wheelchair ramp feedback
    if (url.pathname === '/api/feedback') {
      if (!checkRateLimit(`fb:${deviceId}`, 4000)) {
        return sendJson(res, 429, { error: 'Feedback já registrado há instantes. Obrigado!' });
      }
      const allowedCrowd = ['tranquilo', 'enchendo', 'lotado'];
      const crowding = allowedCrowd.includes(body.crowding) ? body.crowding : null;
      const allowedA11y = ['rampa_ok', 'rampa_indisponivel'];
      const accessibility = allowedA11y.includes(body.accessibility) ? body.accessibility : null;
      if (!crowding && !accessibility) {
        return sendJson(res, 400, { error: 'Selecione a lotação ou situação da rampa.' });
      }
      const feedback = {
        id: `fb_${crypto.randomBytes(4).toString('hex')}`,
        crowding,
        accessibility,
        deviceId,
        nickname,
        ts: now
      };
      state.feedbacks = state.feedbacks || [];
      state.feedbacks.unshift(feedback);
      if (crowding) recordHistorySample(now, { crowding });
      const xpEarned = awardXp(deviceId, nickname, 'feedback', accountToken);
      saveState();
      broadcast();
      return sendJson(res, 200, { ok: true, feedback, xpEarned, account: publicAccountView(activeAccount), snapshot: getSnapshot(now) });
    }

    // 3. "Onde?" collaborative demand radar ping
    if (url.pathname === '/api/onde') {
      if (!checkRateLimit(`onde:${deviceId}`, 5000)) {
        return sendJson(res, 429, { error: 'Seu pedido de "Onde?" já está ativo no radar!' });
      }
      const stop = prepared.stops.find(st => st.id === body.stopId) || prepared.stops[0];
      // Replace previous ping from same device so one student doesn't inflate count
      state.ondePings = state.ondePings.filter(p => p.deviceId !== deviceId);
      state.ondePings.push({
        id: `on_${crypto.randomBytes(4).toString('hex')}`,
        stopId: stop.id,
        stopName: stop.shortName,
        deviceId,
        nickname,
        ts: now
      });
      const xpEarned = awardXp(deviceId, nickname, 'onde', accountToken);
      saveState();
      broadcast();
      return sendJson(res, 200, { ok: true, xpEarned, account: publicAccountView(activeAccount), snapshot: getSnapshot(now) });
    }

    // 4. Operational alert (breakdown, blocked road, no bus, normalized)
    if (url.pathname === '/api/alert') {
      if (!checkRateLimit(`alert:${deviceId}`, 5000)) {
        return sendJson(res, 429, { error: 'Aguarde alguns segundos antes de enviar outro aviso.' });
      }
      const allowedKinds = ['quebrou', 'bloqueio', 'sem_circular', 'normalizou'];
      if (!allowedKinds.includes(body.kind)) {
        return sendJson(res, 400, { error: 'Tipo de alerta inválido.' });
      }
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
      const xpEarned = awardXp(deviceId, nickname, 'alert', accountToken);
      saveState();
      broadcast();
      return sendJson(res, 200, { ok: true, alert, xpEarned, account: publicAccountView(activeAccount), snapshot: getSnapshot(now) });
    }

    // 5. Voluntary GPS Beacon ("Estou no Circular")
    if (url.pathname === '/api/beacon') {
      const prev = state.beacons.find(b => b.deviceId === deviceId && !b.demo);
      const others = state.beacons.filter(b => b.deviceId !== deviceId && !b.demo);
      if (!prev && others.filter(b => b.status === 'verified').length >= LIMITS.MAX_BEACON_SLOTS) {
        return sendJson(res, 200, {
          ok: true,
          accepted: false,
          status: 'full',
          message: `Já existem ${LIMITS.MAX_BEACON_SLOTS} estudantes transmitindo ao vivo! Você assume automaticamente se alguém descer.`,
          snapshot: getSnapshot(now)
        });
      }

      const result = validateBeaconFix(
        prepared,
        prev,
        {
          deviceId,
          nickname,
          lat: Number(body.lat),
          lng: Number(body.lng),
          accuracy: Number(body.accuracy || 25),
          demo: false
        },
        others,
        now
      );

      let xpEarned = 0;
      if (result.accepted) {
        state.beacons = state.beacons.filter(b => b.deviceId !== deviceId);
        state.beacons.push(result.session);
        if (result.status === 'verified') {
          xpEarned = awardXp(deviceId, nickname, 'beacon_tick', accountToken);
        }
        saveState();
        broadcast();
      } else if (result.status === 'paused' || result.status === 'off_route') {
        state.beacons = state.beacons.filter(b => b.deviceId !== deviceId);
        saveState();
        broadcast();
      }

      return sendJson(res, 200, {
        ok: true,
        accepted: result.accepted,
        status: result.status,
        message: result.message,
        xpEarned,
        snapshot: getSnapshot(now)
      });
    }

    if (url.pathname === '/api/beacon/stop') {
      state.beacons = state.beacons.filter(b => b.deviceId !== deviceId);
      saveState();
      broadcast();
      return sendJson(res, 200, { ok: true, status: 'stopped', snapshot: getSnapshot(now) });
    }

    // 6. Toggle clearly labeled Pilot Demo Simulator
    if (url.pathname === '/api/demo') {
      const enable = body.enabled !== undefined ? Boolean(body.enabled) : !state.demoActive;
      if (enable) startDemo();
      else stopDemo();
      return sendJson(res, 200, { ok: true, demoActive: state.demoActive, snapshot: getSnapshot(now) });
    }

    // 7. Switch shift view / preview ('auto' | 'day' | 'night')
    if (url.pathname === '/api/shift') {
      const mode = ['auto', 'day', 'night'].includes(body.mode) ? body.mode : 'auto';
      shiftMode = mode;
      demoS = 0;
      broadcast();
      return sendJson(res, 200, { ok: true, mode: shiftMode, snapshot: getSnapshot(now) });
    }

    // 8. Interactive Route & Stop Editor (ADMIN ONLY): preview 100% internal Transrural loop
    if (url.pathname === '/api/route/preview') {
      if (!isAccountAdmin(activeAccount) && !isValidAdminKey(body.adminKey)) {
        return sendJson(res, 403, { error: 'Acesso restrito: apenas administradores podem editar as paradas oficiais.' });
      }
      try {
        const stops = normalizeRouteStops(body.stops);
        const { polyline, snapped } = buildRoadPolyline(stops, { snapToRoads: body.snapToRoads !== false });
        const previewPrep = prepareLoopRoute(polyline, stops);
        return sendJson(res, 200, {
          ok: true,
          snapped,
          stops: previewPrep.stops,
          polyline,
          loopDistanceMeters: Math.round(previewPrep.length)
        });
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }

    // 9. Interactive Route & Stop Editor (ADMIN ONLY): save official day + night internal loops permanently
    if (url.pathname === '/api/route') {
      if (!isAccountAdmin(activeAccount) && !isValidAdminKey(body.adminKey)) {
        return sendJson(res, 403, { error: 'Acesso restrito: apenas administradores podem alterar a rota oficial.' });
      }
      try {
        const stops = normalizeRouteStops(body.stops);
        const snapToRoads = body.snapToRoads !== false;
        const { polyline: dayPolyline, snapped } = buildRoadPolyline(stops, { snapToRoads });
        const nextDayPrep = prepareLoopRoute(dayPolyline, stops);

        const nextNightPart = partitionStopsByShift(stops, 'night');
        const { polyline: nightPolyline } = buildRoadPolyline(nextNightPart.activeStops, { snapToRoads });
        const nextNightPrep = prepareLoopRoute(nightPolyline, nextNightPart.activeStops);

        const loopMinutes = Number.isFinite(Number(body.typicalLoopMinutes))
          ? Math.max(5, Math.min(90, Math.round(Number(body.typicalLoopMinutes))))
          : Math.max(8, Math.min(45, Math.round(nextDayPrep.length / 170)));
        const nightMinutes = Math.max(6, Math.round(loopMinutes * (nextNightPrep.length / Math.max(1, nextDayPrep.length))));

        const nextCampus = {
          ...routeConfig.campus,
          loopDistanceMeters: Math.round(nextDayPrep.length),
          typicalLoopMinutes: loopMinutes,
          nightLoopMinutes: nightMinutes
        };
        routeConfig = { campus: nextCampus, stops, dayPolyline, nightPolyline };
        preparedDay = nextDayPrep;
        nightPart = nextNightPart;
        preparedNight = nextNightPrep;
        demoS = 0;

        const validIds = new Set(stops.map(s => s.id));
        state.sightings = state.sightings.filter(s => validIds.has(s.stopId));
        state.ondePings = state.ondePings.filter(p => validIds.has(p.stopId));

        writeRouteModule(routeConfig);
        saveState();
        broadcast();
        return sendJson(res, 200, {
          ok: true,
          snapped,
          persisted: persistRouteFile,
          stopsCount: stops.length,
          nightStopsCount: nextNightPart.activeStops.length,
          loopDistanceMeters: Math.round(nextDayPrep.length),
          nightLoopDistanceMeters: Math.round(nextNightPrep.length),
          typicalLoopMinutes: loopMinutes,
          nightLoopMinutes: nightMinutes,
          snapshot: getSnapshot(now)
        });
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }

    return sendJson(res, 404, { error: 'Endpoint não encontrado.' });
  }

  function serveStatic(req, res, url) {
    let relPath = decodeURIComponent(url.pathname);
    if (relPath === '/') relPath = '/index.html';
    const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
    const fullPath = path.join(PUBLIC_DIR, safePath);

    if (!fullPath.startsWith(PUBLIC_DIR)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    fs.stat(fullPath, (err, stat) => {
      if (err || !stat.isFile()) {
        // SPA fallback for client routes
        const fallback = path.join(PUBLIC_DIR, 'index.html');
        fs.readFile(fallback, (e2, content) => {
          if (e2) {
            res.writeHead(404);
            res.end('Not found');
            return;
          }
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(content);
        });
        return;
      }

      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': ['.html', '.js', '.mjs', '.css', '.webmanifest'].includes(ext)
          ? 'no-cache'
          : 'public, max-age=3600'
      });
      fs.createReadStream(fullPath).pipe(res);
    });
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname.startsWith('/api/')) {
      handleApi(req, res, url).catch(err => {
        console.error('[api error]', err);
        sendJson(res, 500, { error: 'Erro interno no servidor.' });
      });
      return;
    }
    serveStatic(req, res, url);
  });

  server.on('close', () => {
    if (demoInterval) clearInterval(demoInterval);
    for (const c of sseClients) {
      try { c.end(); } catch { /* ignore */ }
    }
    sseClients.clear();
  });

  return {
    server,
    port,
    adminKey: serverAdminKey,
    start: () =>
      new Promise(resolve => {
        server.listen(port, '0.0.0.0', () => resolve(server.address()));
      }),
    stop: () =>
      new Promise(resolve => {
        stopDemo();
        server.close(() => resolve());
      })
  };
}

// Direct CLI execution
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const instance = createCircularServer();
  instance.start().then(addr => {
    console.log(`\n🚌 Onde? — Circular UFRPE (Dois Irmãos) rodando!`);
    console.log(`   Local:   http://localhost:${addr.port}`);
    console.log(`   API:     http://localhost:${addr.port}/api/state`);
    console.log(`   Stream:  http://localhost:${addr.port}/api/stream`);
    console.log(`   Admin:   chave salva em data/admin.key (ou configure ONDE_ADMIN_KEY / ONDE_ADMIN_EMAILS)\n`);
  });
}

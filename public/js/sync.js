// Hybrid Realtime + Offline Sync Client for Circular Rural (UFRPE)
// Connects to /api/state + SSE /api/stream; transparently falls back to localStorage + BroadcastChannel offline.

import {
  UFRPE_STOPS,
  UFRPE_LOOP_POLYLINE,
  UFRPE_EVENING_POLYLINE,
  UFRPE_NIGHT_POLYLINE
} from '../shared/ufrpe-route.js';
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
} from '../shared/geo-engine.js';
import { routeInternalCampusLoop } from '../shared/internal-router.js';
import { sha256Hex } from '../shared/pid.js';

const STORAGE_KEYS = {
  PROFILE: 'circular_ufrpe:profile',
  AUTH_TOKEN: 'circular_ufrpe:auth_token',
  TOUR_DONE: 'circular_ufrpe:tour_done',
  SERVER_URL: 'circular_ufrpe:server_url',
  LOCAL_STATE: 'circular_ufrpe:local_state',
  LOCAL_ROUTE: 'circular_ufrpe:local_route',
  MY_STOP: 'circular_ufrpe:my_stop',
  THEME: 'circular_ufrpe:theme',
  A11Y: 'circular_ufrpe:a11y'
};

let localStops = UFRPE_STOPS.map(s => ({ ...s }));
let localDayPoly = UFRPE_LOOP_POLYLINE.map(p => [...p]);
let localEveningPoly = (UFRPE_EVENING_POLYLINE || UFRPE_LOOP_POLYLINE).map(p => [...p]);
let localNightPoly = (UFRPE_NIGHT_POLYLINE || UFRPE_LOOP_POLYLINE).map(p => [...p]);
let prepared = prepareLoopRoute(localDayPoly, localStops);
let localCampusOverride = null;
let localShiftMode = 'auto';

function loadLocalRouteIfAny() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEYS.LOCAL_ROUTE) || 'null');
    if (saved?.stops?.length >= 2 && saved?.dayPolyline?.length >= 2) {
      let migrated = false;
      for (const st of saved.stops) {
        if (st.id === 'pesca' && st.dayOnly && st.closesAtHour == null) {
          st.closesAtHour = 18;
          if (typeof st.sector === 'string') st.sector = st.sector.replace(/07h às 19h/gi, '07h às 18h');
          migrated = true;
        } else if (st.id === 'zootecnia' && st.dayOnly && st.closesAtHour == null) {
          st.closesAtHour = 19;
          migrated = true;
        }
      }
      localStops = saved.stops;
      localDayPoly = saved.dayPolyline;
      if (migrated || !Array.isArray(saved.eveningPolyline)) {
        const eveningPart = partitionStopsByShift(localStops, 'evening');
        localEveningPoly = routeInternalCampusLoop(eveningPart.activeStops).polyline;
      } else {
        localEveningPoly = saved.eveningPolyline;
      }
      localNightPoly = saved.nightPolyline || saved.dayPolyline;
      prepared = prepareLoopRoute(localDayPoly, localStops);
      localCampusOverride = saved.campus || null;
    }
  } catch { /* ignore */ }
}
loadLocalRouteIfAny();

function getLocalActiveCtx(now = Date.now()) {
  const clock = recifeClock(now);
  const shift = ['day', 'evening', 'night'].includes(localShiftMode) ? localShiftMode : clock.autoShift;
  const part = partitionStopsByShift(localStops, shift);
  const poly = shift === 'night' ? localNightPoly : shift === 'evening' ? localEveningPoly : localDayPoly;
  return {
    shift,
    prepared: prepareLoopRoute(poly, part.activeStops),
    closedStops: part.closedStops
  };
}

function randomId(prefix, size = 6) {
  const bytes = new Uint8Array(size);
  crypto.getRandomValues(bytes);
  return `${prefix}_${Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')}`;
}

// Offline-only accounts never store the plain password in localStorage (salted SHA-256 instead).
function hashLocalPassword(password, salt = randomId('s', 12)) {
  return { pwSalt: salt, pwHash: sha256Hex(`${salt}:${password}`) };
}

function checkLocalPassword(acc, password) {
  if (acc.pwHash) return sha256Hex(`${acc.pwSalt}:${password}`) === acc.pwHash;
  if (typeof acc.password === 'string' && acc.password === password) {
    Object.assign(acc, hashLocalPassword(password)); // migrate legacy plain-text entry
    delete acc.password;
    return true;
  }
  return false;
}

export function loadProfile() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEYS.PROFILE) || 'null');
    if (raw && raw.deviceId) return raw;
  } catch { /* ignore */ }
  const created = {
    deviceId: randomId('ufrpe', 16), // 128-bit private device secret (never shown to other students)
    nickname: 'Estudante Rural',
    xp: 0,
    reports: 0
  };
  saveProfile(created);
  return created;
}

export function saveProfile(profile) {
  try {
    localStorage.setItem(STORAGE_KEYS.PROFILE, JSON.stringify(profile));
  } catch { /* ignore */ }
}

export function loadMyStop() {
  try { return localStorage.getItem(STORAGE_KEYS.MY_STOP) || 'cegoe'; } catch { return 'cegoe'; }
}

export function saveMyStop(stopId) {
  try { localStorage.setItem(STORAGE_KEYS.MY_STOP, stopId); } catch { /* ignore */ }
}

export function loadTheme() {
  try { return localStorage.getItem(STORAGE_KEYS.THEME) || 'light'; } catch { return 'light'; }
}

export function saveTheme(theme) {
  try { localStorage.setItem(STORAGE_KEYS.THEME, theme); } catch { /* ignore */ }
}

export function loadAuthToken() {
  try { return localStorage.getItem(STORAGE_KEYS.AUTH_TOKEN) || ''; } catch { return ''; }
}

export function saveAuthToken(token) {
  try {
    if (token) localStorage.setItem(STORAGE_KEYS.AUTH_TOKEN, token);
    else localStorage.removeItem(STORAGE_KEYS.AUTH_TOKEN);
  } catch { /* ignore */ }
}

export function loadTourDone() {
  try { return localStorage.getItem(STORAGE_KEYS.TOUR_DONE) === 'v1'; } catch { return false; }
}

export function saveTourDone(done = true) {
  try {
    if (done) localStorage.setItem(STORAGE_KEYS.TOUR_DONE, 'v1');
    else localStorage.removeItem(STORAGE_KEYS.TOUR_DONE);
  } catch { /* ignore */ }
}

export function isAndroidBundledOrigin() {
  return typeof location !== 'undefined' && location.hostname === 'appassets.androidplatform.net';
}

export function normalizeServerUrl(raw) {
  const s = String(raw || '').trim().replace(/\/+$/, '');
  if (!s) return '';
  if (!/^https?:\/\/[^/\s]+/i.test(s)) return '';
  return s;
}

export const DEFAULT_LIVE_SERVER = 'https://onde-ufrpe.netlify.app';

export function loadServerUrl() {
  try {
    const saved = normalizeServerUrl(localStorage.getItem(STORAGE_KEYS.SERVER_URL) || '');
    if (saved) return saved;
  } catch { /* ignore */ }
  const injected = normalizeServerUrl(typeof window !== 'undefined' ? window.ONDE_CONFIG?.apiBaseUrl : '');
  if (injected) return injected;
  // The Android app's offline copy talks to the official server unless the student picked another one.
  return isAndroidBundledOrigin() ? DEFAULT_LIVE_SERVER : '';
}

export function saveServerUrl(raw) {
  const norm = normalizeServerUrl(raw);
  try {
    if (norm) localStorage.setItem(STORAGE_KEYS.SERVER_URL, norm);
    else localStorage.removeItem(STORAGE_KEYS.SERVER_URL);
  } catch { /* ignore */ }
  return norm;
}

export const DEFAULT_A11Y = {
  fontScale: 100,        // 100 | 115 | 130 | 150
  highContrast: false,
  colorblindSafe: false,
  easyRead: false,       // Atkinson Hyperlegible + extra letter/line spacing
  reducedMotion: false,
  largeTargets: false,   // Generous touch targets + simplified rhythm
  autoSpeak: false,      // Auto-announce live updates & approaching bus via Web Speech API (pt-BR)
  vlibras: false         // Official Brazilian Federal Gov LIBRAS translator widget (loaded on demand)
};

export function loadA11y() {
  const prefersReduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const prefersHighContrast = typeof window !== 'undefined' && window.matchMedia?.('(prefers-contrast: more)').matches;
  const base = {
    ...DEFAULT_A11Y,
    reducedMotion: Boolean(prefersReduced),
    highContrast: Boolean(prefersHighContrast)
  };
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEYS.A11Y) || 'null');
    if (saved && typeof saved === 'object') return { ...base, ...saved };
  } catch { /* ignore */ }
  return base;
}

export function saveA11y(prefs) {
  try {
    localStorage.setItem(STORAGE_KEYS.A11Y, JSON.stringify(prefs));
  } catch { /* ignore */ }
}

export class CircularSyncClient {
  constructor({ onSnapshot, onConnectionChange, onAccount }) {
    this.onSnapshot = onSnapshot;
    this.onConnectionChange = onConnectionChange;
    this.onAccount = onAccount;
    this.mode = 'connecting'; // 'live' | 'poll' | 'local'
    this.eventSource = null;
    this.pollTimer = null;
    this.sseFallbackTimer = null;
    this.offlineRetryTimer = null;
    this.offlineRetries = 0;
    this.localDemoTimer = null;
    this.localDemoS = 420;
    this.viewShift = 'auto'; // per-viewer preview of the day/night route (never changes it for others)
    this.staticCache = null; // route geometry, stops and catalog (server omits them while unchanged)
    this.previewTimer = null;
    this.channel = typeof BroadcastChannel !== 'undefined'
      ? new BroadcastChannel('circular-rural-ufrpe')
      : null;

    if (this.channel) {
      this.channel.onmessage = ev => {
        if (this.mode === 'local' && ev.data?.type === 'local-update') {
          this.emitLocalSnapshot();
        }
      };
    }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('online', () => {
        if (this.mode === 'local') this.reconnect();
      });
    }
  }

  /** Single entry point for server snapshots: re-hydrates slim payloads and honours the shift preview. */
  deliver(snap) {
    if (!snap) return;
    if (snap.slim) {
      if (!this.staticCache || this.staticCache.version !== snap.route?.version) {
        this.refreshFull();
        return;
      }
      snap = {
        ...snap,
        route: { ...snap.route, polyline: this.staticCache.polyline },
        allStops: this.staticCache.allStops,
        rewardsCatalog: this.staticCache.rewardsCatalog
      };
    } else if (snap.route?.polyline) {
      this.staticCache = {
        version: snap.route.version,
        polyline: snap.route.polyline,
        allStops: snap.allStops,
        rewardsCatalog: snap.rewardsCatalog
      };
    }
    if (this.viewShift !== 'auto' && snap.schedule?.shift !== this.viewShift) {
      this.schedulePreviewFetch();
      return;
    }
    this.lastSnapshot = snap;
    this.onSnapshot?.(snap);
  }

  stateUrl({ allowSlim = false } = {}) {
    const params = new URLSearchParams();
    if (this.viewShift !== 'auto') params.set('shift', this.viewShift);
    if (allowSlim && this.staticCache?.version && this.viewShift === 'auto') params.set('since', this.staticCache.version);
    const qs = params.toString();
    return this.apiUrl(`/api/state${qs ? `?${qs}` : ''}`);
  }

  async refreshFull() {
    try {
      const resp = await fetch(this.stateUrl(), { cache: 'no-store' });
      if (resp.ok) this.deliver(await resp.json());
    } catch { /* next tick will retry */ }
  }

  schedulePreviewFetch() {
    if (this.previewTimer) return;
    this.previewTimer = setTimeout(() => {
      this.previewTimer = null;
      this.refreshFull();
    }, 400);
  }

  /** Upgrades short legacy device IDs (48-bit) to 128-bit secrets, moving guest points along. */
  async upgradeDeviceIdIfNeeded() {
    const profile = loadProfile();
    if (!profile.deviceId || profile.deviceId.length >= 30 || this.mode === 'local') return;
    const next = randomId('ufrpe', 16);
    try {
      const resp = await fetch(this.apiUrl('/api/device/rotate'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId: profile.deviceId, newDeviceId: next })
      });
      if (resp.ok) {
        profile.deviceId = next;
        saveProfile(profile);
      }
    } catch { /* try again next launch */ }
  }

  setMode(mode) {
    if (this.mode === mode) return;
    this.mode = mode;
    this.onConnectionChange?.(mode);
  }

  apiUrl(endpoint) {
    const base = loadServerUrl();
    return base ? `${base}${endpoint}` : endpoint;
  }

  disconnect() {
    if (this.sseFallbackTimer) {
      clearTimeout(this.sseFallbackTimer);
      this.sseFallbackTimer = null;
    }
    if (this.offlineRetryTimer) {
      clearTimeout(this.offlineRetryTimer);
      this.offlineRetryTimer = null;
    }
    if (this.eventSource) {
      try { this.eventSource.close(); } catch { /* ignore */ }
      this.eventSource = null;
    }
    this.stopPolling();
  }

  scheduleOfflineReconnect() {
    if (this.offlineRetryTimer) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    const delay = Math.min(60_000, 8_000 * 2 ** Math.min(this.offlineRetries, 3));
    this.offlineRetries += 1;
    this.offlineRetryTimer = setTimeout(() => {
      this.offlineRetryTimer = null;
      if (this.mode === 'local') this.connect();
    }, delay);
  }

  async reconnect() {
    this.offlineRetries = 0;
    this.disconnect();
    this.setMode('connecting');
    await this.connect();
  }

  async connect() {
    const base = loadServerUrl();
    if (isAndroidBundledOrigin() && !base) {
      this.setMode('local');
      this.emitLocalSnapshot();
      return;
    }
    try {
      const resp = await fetch(this.stateUrl(), { cache: 'no-store' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const snapshot = await resp.json();
      this.offlineRetries = 0;
      this.deliver(snapshot);
      this.startRealtimeOrPolling();
      this.upgradeDeviceIdIfNeeded();
    } catch {
      this.setMode('local');
      this.emitLocalSnapshot();
      this.scheduleOfflineReconnect();
    }
  }

  startRealtimeOrPolling() {
    if (this.sseFallbackTimer) {
      clearTimeout(this.sseFallbackTimer);
      this.sseFallbackTimer = null;
    }
    if (typeof EventSource !== 'undefined') {
      try {
        const es = new EventSource(this.apiUrl('/api/stream'));
        let gotSse = false;
        es.addEventListener('state', ev => {
          gotSse = true;
          if (this.sseFallbackTimer) {
            clearTimeout(this.sseFallbackTimer);
            this.sseFallbackTimer = null;
          }
          this.setMode('live');
          try {
            this.deliver(JSON.parse(ev.data));
          } catch { /* ignore */ }
        });
        es.onerror = () => {
          if (this.sseFallbackTimer) {
            clearTimeout(this.sseFallbackTimer);
            this.sseFallbackTimer = null;
          }
          es.close();
          if (this.eventSource === es) this.eventSource = null;
          if (!gotSse) {
            // Serverless hosts (e.g., Netlify Functions) fall back gracefully to fast polling
            this.startPolling();
          } else {
            this.setMode('poll');
            this.startPolling();
          }
        };
        this.eventSource = es;
        // Fallback safety if SSE doesn't open within 4s
        this.sseFallbackTimer = setTimeout(() => {
          this.sseFallbackTimer = null;
          if (!gotSse && this.eventSource === es && this.mode === 'connecting') {
            es.close();
            this.eventSource = null;
            this.startPolling();
          }
        }, 4000);
        return;
      } catch {
        // Fallback to polling
      }
    }
    this.startPolling();
  }

  /**
   * How long to wait before the next poll (serverless hosts bill every request):
   *  - live GPS / simulator → 8 s (the bus is really moving on the map)
   *  - estimate from a recent report → 15 s
   *  - no recent info, inside operating hours → 30 s
   *  - outside operating hours → 2 min
   * Errors back off up to 60 s. Hidden tabs don't poll at all (see visibility handler).
   */
  nextPollDelay(snap) {
    if (this.pollFailures > 0) return Math.min(60_000, 8_000 * 2 ** (this.pollFailures - 1));
    const source = snap?.bus?.source;
    if (source === 'gps' || source === 'demo') return 8_000;
    if (source === 'sighting') return 15_000;
    if (snap?.clock && snap.clock.inOperatingWindow === false) return 120_000;
    return 30_000;
  }

  startPolling() {
    this.stopPolling();
    this.setMode('poll');
    this.pollFailures = this.pollFailures || 0;
    const schedule = delay => {
      this.stopPolling();
      if (typeof document !== 'undefined' && document.hidden) return; // resumes on visibilitychange
      this.pollTimer = setTimeout(poll, delay);
    };
    const poll = async () => {
      this.pollTimer = null;
      try {
        const resp = await fetch(this.stateUrl({ allowSlim: true }), { cache: 'no-store' });
        if (!resp.ok) throw new Error('offline');
        const snap = await resp.json();
        this.pollFailures = 0;
        if (this.mode !== 'poll') this.setMode('poll');
        this.deliver(snap);
        schedule(this.nextPollDelay(this.lastSnapshot || snap));
      } catch {
        this.pollFailures += 1;
        if (this.pollFailures >= 2) {
          this.setMode('local');
          this.emitLocalSnapshot();
        }
        schedule(this.nextPollDelay(null));
      }
    };
    this.pollNow = () => {
      this.stopPolling();
      poll();
    };
    if (!this.visibilityHooked && typeof document !== 'undefined') {
      this.visibilityHooked = true;
      document.addEventListener('visibilitychange', () => {
        if (this.mode !== 'poll' && this.mode !== 'local') return;
        if (document.hidden) this.stopPolling();
        else this.pollNow?.(); // fresh data the moment the student comes back
      });
    }
    schedule(this.nextPollDelay(this.lastSnapshot));
  }

  stopPolling() {
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = null;
  }

  readLocalRaw() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEYS.LOCAL_STATE) || 'null');
      if (saved) return saved;
    } catch { /* ignore */ }
    return { sightings: [], beacons: [], ondePings: [], alerts: [], feedbacks: [], history: {}, contributors: {}, accounts: {}, sessions: {}, demoActive: false };
  }

  writeLocalRaw(raw) {
    const now = Date.now();
    raw.sightings = (raw.sightings || []).filter(s => now - s.ts <= LIMITS.SIGHTING_TTL_MS).slice(0, 80);
    raw.beacons = (raw.beacons || []).filter(b => now - b.lastTs <= LIMITS.BEACON_TTL_MS);
    raw.ondePings = (raw.ondePings || []).filter(p => now - p.ts <= LIMITS.ONDE_TTL_MS).slice(-100);
    raw.alerts = (raw.alerts || []).filter(a => now - a.ts <= LIMITS.ALERT_TTL_MS).slice(0, 40);
    raw.feedbacks = (raw.feedbacks || []).filter(f => now - f.ts <= 35 * 60 * 1000).slice(0, 40);
    try {
      localStorage.setItem(STORAGE_KEYS.LOCAL_STATE, JSON.stringify(raw));
    } catch { /* ignore QuotaExceededError / private mode */ }
    this.channel?.postMessage({ type: 'local-update' });
    this.emitLocalSnapshot();
  }

  emitLocalSnapshot() {
    const raw = this.readLocalRaw();
    const now = Date.now();
    const ctx = getLocalActiveCtx(now);
    const snap = computeBusSnapshot(ctx.prepared, raw, now, localCampusOverride, {
      shift: ctx.shift,
      mode: localShiftMode,
      closedStops: ctx.closedStops,
      allStops: localStops
    });
    this.onSnapshot?.(snap);
    return snap;
  }

  async post(endpoint, payload) {
    const profile = loadProfile();
    const accountToken = loadAuthToken();
    const body = { deviceId: profile.deviceId, nickname: profile.nickname, accountToken: accountToken || undefined, ...payload };

    // Day/evening/night preview is personal: it only changes what THIS viewer sees.
    if (endpoint === '/api/shift' && this.mode !== 'local') {
      this.viewShift = ['auto', 'day', 'evening', 'night'].includes(body.mode) ? body.mode : 'auto';
      await this.refreshFull();
      return { ok: true, mode: this.viewShift };
    }

    if (this.mode !== 'local') {
      try {
        const resp = await fetch(this.apiUrl(endpoint), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        });
        const data = await resp.json();
        if (!resp.ok) return { ok: false, error: data.error || 'Falha ao enviar.' };
        if (data.account) {
          profile.nickname = data.account.nickname || profile.nickname;
          profile.xp = data.account.xp ?? profile.xp;
          profile.pointsBalance = data.account.pointsBalance ?? profile.pointsBalance;
          profile.reports = data.account.reports ?? profile.reports;
          saveProfile(profile);
          this.onAccount?.(data.account);
        } else if (data.xpEarned) {
          profile.xp = (profile.xp || 0) + data.xpEarned;
          profile.pointsBalance = (profile.pointsBalance || 0) + data.xpEarned;
          if (endpoint !== '/api/onde') profile.reports = (profile.reports || 0) + 1;
          saveProfile(profile);
        }
        if (data.snapshot) this.deliver(data.snapshot);
        return data;
      } catch {
        this.setMode('local');
      }
    }

    // Seamless local fallback when offline or opened statically without backend
    return this.handleLocalMutation(endpoint, body, profile);
  }

  handleLocalMutation(endpoint, body, profile) {
    const raw = this.readLocalRaw();
    const now = Date.now();
    const award = action => {
      const delta = XP_RULES[action] || 0;
      profile.xp = (profile.xp || 0) + delta;
      profile.pointsBalance = (profile.pointsBalance ?? profile.xp) + delta;
      if (action !== 'onde') profile.reports = (profile.reports || 0) + 1;
      saveProfile(profile);
      raw.accounts = raw.accounts || {};
      raw.sessions = raw.sessions || {};
      const email = body.accountToken ? raw.sessions[body.accountToken] : null;
      const acc = email ? raw.accounts[email] : null;
      if (acc) {
        acc.xp = (acc.xp || 0) + delta;
        acc.pointsBalance = (acc.pointsBalance || 0) + delta;
        if (action !== 'onde') acc.reports = (acc.reports || 0) + 1;
        raw.contributors[acc.id] = {
          deviceId: acc.id,
          nickname: acc.nickname,
          xp: acc.xp,
          reports: acc.reports,
          badges: acc.badges || [],
          isUfrpeEmail: acc.isUfrpeEmail
        };
      } else {
        raw.contributors[profile.deviceId] = {
          deviceId: profile.deviceId,
          nickname: profile.nickname,
          xp: profile.xp,
          reports: profile.reports
        };
      }
      return delta;
    };

    raw.accounts = raw.accounts || {};
    raw.sessions = raw.sessions || {};
    const localPublicAcc = acc => acc ? ({
      id: acc.id,
      email: acc.email,
      nickname: acc.nickname,
      course: acc.course || '',
      isUfrpeEmail: Boolean(acc.isUfrpeEmail),
      xp: acc.xp || 0,
      pointsBalance: acc.pointsBalance || 0,
      reports: acc.reports || 0,
      badges: acc.badges || [],
      redemptions: acc.redemptions || [],
      level: levelForXp(acc.xp || 0),
      rank: 1
    }) : null;

    if (endpoint === '/api/auth/register') {
      const email = String(body.email || '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, error: 'Informe um e-mail válido.' };
      const nCheck = validateDisplayName(String(body.nickname || '').trim() || deriveInstitutionalName(email), { email });
      if (!nCheck.ok) return { ok: false, error: nCheck.error, suggestedName: nCheck.suggestedName || '' };
      if (String(body.password || '').length < 8) return { ok: false, error: 'A senha precisa ter pelo menos 8 caracteres.' };
      if (raw.accounts[email]) return { ok: false, error: 'Este e-mail já está cadastrado.' };
      const isUfrpeEmail = /(@|\.)ufrpe\.br$/i.test(email);
      const welcomeBonus = 20;
      const acc = {
        id: randomId('acc'),
        email,
        nickname: nCheck.value,
        course: String(body.course || '').slice(0, 48),
        isUfrpeEmail,
        ...hashLocalPassword(String(body.password)),
        xp: (profile.xp || 0) + welcomeBonus,
        pointsBalance: (profile.pointsBalance ?? profile.xp ?? 0) + welcomeBonus,
        reports: profile.reports || 0,
        badges: isUfrpeEmail ? ['🎓 UFRPE'] : [],
        redemptions: [],
        createdAt: now
      };
      raw.accounts[email] = acc;
      const token = randomId('tok');
      raw.sessions[token] = email;
      this.writeLocalRaw(raw);
      return { ok: true, token, welcomeBonus, account: localPublicAcc(acc) };
    }

    if (endpoint === '/api/auth/login') {
      const email = String(body.email || '').trim().toLowerCase();
      const acc = raw.accounts[email];
      if (!acc || !checkLocalPassword(acc, String(body.password || ''))) return { ok: false, error: 'E-mail ou senha incorretos.' };
      const token = randomId('tok');
      raw.sessions[token] = email;
      this.writeLocalRaw(raw);
      return { ok: true, token, account: localPublicAcc(acc) };
    }

    if (endpoint === '/api/auth/logout') {
      if (body.accountToken) delete raw.sessions[body.accountToken];
      this.writeLocalRaw(raw);
      return { ok: true };
    }

    if (endpoint === '/api/account/me') {
      const email = body.accountToken ? raw.sessions[body.accountToken] : null;
      const acc = email ? raw.accounts[email] : null;
      return { ok: true, authenticated: Boolean(acc), account: localPublicAcc(acc), rewardsCatalog: REWARDS_CATALOG };
    }

    if (endpoint === '/api/account/delete') {
      const email = body.accountToken ? raw.sessions[body.accountToken] : null;
      const acc = email ? raw.accounts[email] : null;
      if (!acc) return { ok: false, error: 'Entre na sua conta primeiro.' };
      if (!checkLocalPassword(acc, String(body.password || ''))) return { ok: false, error: 'Senha incorreta.' };
      delete raw.accounts[email];
      for (const [tok, em] of Object.entries(raw.sessions)) if (em === email) delete raw.sessions[tok];
      this.writeLocalRaw(raw);
      return { ok: true, deleted: true };
    }

    if (endpoint === '/api/auth/verify' || endpoint === '/api/auth/resend') {
      return { ok: false, error: 'A confirmação de e-mail precisa de conexão com o servidor.' };
    }

    if (endpoint === '/api/rewards/redeem') {
      const email = body.accountToken ? raw.sessions[body.accountToken] : null;
      const acc = email ? raw.accounts[email] : null;
      if (!acc) return { ok: false, error: 'Entre ou crie sua conta grátis para resgatar recompensas.' };
      const reward = REWARDS_CATALOG.find(r => r.id === body.rewardId);
      if (!reward) return { ok: false, error: 'Recompensa não encontrada.' };
      if (!reward.repeatable && (acc.redemptions || []).some(r => r.rewardId === reward.id)) {
        return { ok: false, error: 'Você já desbloqueou esta recompensa!' };
      }
      if ((acc.pointsBalance || 0) < reward.cost) {
        return { ok: false, error: `Faltam ${reward.cost - (acc.pointsBalance || 0)} pts para resgatar.` };
      }
      acc.pointsBalance -= reward.cost;
      const code = `ONDE-UFRPE-${randomId('').replace('_', '').slice(0, 4).toUpperCase()}-${randomId('').replace('_', '').slice(0, 4).toUpperCase()}`;
      const redemption = {
        id: randomId('rd'),
        code,
        rewardId: reward.id,
        title: reward.title,
        icon: reward.icon,
        cost: reward.cost,
        tag: reward.tag,
        note: String(body.note || '').slice(0, 140),
        redeemedAt: now,
        status: reward.category === 'comunidade' ? 'ativo' : 'voucher_emitido'
      };
      acc.redemptions = acc.redemptions || [];
      acc.redemptions.unshift(redemption);
      acc.badges = acc.badges || [];
      if (reward.id === 'selo_transrural' && !acc.badges.includes('🏅 Embaixador')) acc.badges.push('🏅 Embaixador');
      if (reward.id === 'moldura_ufrpe' && !acc.badges.includes('✨ Ouro UFRPE')) acc.badges.push('✨ Ouro UFRPE');
      this.writeLocalRaw(raw);
      return { ok: true, redemption, account: localPublicAcc(acc) };
    }

    if (endpoint === '/api/sighting') {
      const activePrep = getLocalActiveCtx(now).prepared;
      const stop = activePrep.stops.find(st => st.id === body.stopId) || activePrep.stops[0];
      raw.sightings.unshift({
        id: randomId('sg'),
        stopId: stop.id,
        stopName: stop.shortName,
        status: body.status === 'parado' ? 'parado' : 'passou',
        crowding: body.crowding || null,
        accessibility: ['rampa_ok', 'rampa_indisponivel'].includes(body.accessibility) ? body.accessibility : null,
        note: String(body.note || '').slice(0, 120),
        deviceId: profile.deviceId,
        nickname: profile.nickname,
        ts: now,
        confirmations: [],
        dismissals: []
      });
      if (body.crowding) {
        raw.history = raw.history || {};
        const sk = getHistoricalSlotKey(recifeClock(now));
        if (!raw.history[sk]) raw.history[sk] = { crowding: { tranquilo: 0, enchendo: 0, lotado: 0 }, tripSamples: 0, loopMinSum: 0 };
        if (raw.history[sk].crowding[body.crowding] != null) raw.history[sk].crowding[body.crowding] += 1;
      }
      const xpEarned = award('sighting');
      this.writeLocalRaw(raw);
      return { ok: true, xpEarned };
    }

    if (endpoint === '/api/confirm') {
      const t = raw.sightings.find(s => s.id === body.sightingId);
      if (t) {
        t.confirmations = t.confirmations || [];
        t.dismissals = (t.dismissals || []).filter(id => id !== profile.deviceId);
        if (!t.confirmations.includes(profile.deviceId)) {
          t.confirmations.push(profile.deviceId);
          const xpEarned = award('confirm');
          this.writeLocalRaw(raw);
          return { ok: true, xpEarned };
        }
      }
      return { ok: false, error: 'Relato já confirmado ou expirado.' };
    }

    if (endpoint === '/api/dismiss') {
      const t = raw.sightings.find(s => s.id === body.sightingId);
      if (t) {
        t.dismissals = t.dismissals || [];
        t.confirmations = (t.confirmations || []).filter(id => id !== profile.deviceId);
        if (!t.dismissals.includes(profile.deviceId)) {
          t.dismissals.push(profile.deviceId);
          const xpEarned = award('dismiss');
          this.writeLocalRaw(raw);
          return { ok: true, dismissals: t.dismissals.length, xpEarned };
        }
      }
      return { ok: false, error: 'Relato já atualizado ou expirado.' };
    }

    if (endpoint === '/api/feedback') {
      const crowding = ['tranquilo', 'enchendo', 'lotado'].includes(body.crowding) ? body.crowding : null;
      const accessibility = ['rampa_ok', 'rampa_indisponivel'].includes(body.accessibility) ? body.accessibility : null;
      if (!crowding && !accessibility) return { ok: false, error: 'Selecione lotação ou rampa.' };
      raw.feedbacks = raw.feedbacks || [];
      raw.feedbacks.unshift({ id: randomId('fb'), crowding, accessibility, deviceId: profile.deviceId, nickname: profile.nickname, ts: now });
      if (crowding) {
        raw.history = raw.history || {};
        const sk = getHistoricalSlotKey(recifeClock(now));
        if (!raw.history[sk]) raw.history[sk] = { crowding: { tranquilo: 0, enchendo: 0, lotado: 0 }, tripSamples: 0, loopMinSum: 0 };
        raw.history[sk].crowding[crowding] += 1;
      }
      const xpEarned = award('feedback');
      this.writeLocalRaw(raw);
      return { ok: true, xpEarned };
    }

    if (endpoint === '/api/onde') {
      const activePrep = getLocalActiveCtx(now).prepared;
      const stop = activePrep.stops.find(st => st.id === body.stopId) || activePrep.stops[0];
      raw.ondePings = raw.ondePings.filter(p => p.deviceId !== profile.deviceId);
      raw.ondePings.push({
        id: randomId('on'),
        stopId: stop.id,
        stopName: stop.shortName,
        deviceId: profile.deviceId,
        nickname: profile.nickname,
        ts: now
      });
      const xpEarned = award('onde');
      this.writeLocalRaw(raw);
      return { ok: true, xpEarned };
    }

    if (endpoint === '/api/alert') {
      const activePrep = getLocalActiveCtx(now).prepared;
      const stop = activePrep.stops.find(st => st.id === body.stopId) || null;
      raw.alerts.unshift({
        id: randomId('al'),
        kind: body.kind,
        stopId: stop?.id || null,
        stopName: stop?.shortName || 'Campus Dois Irmãos',
        note: String(body.note || '').slice(0, 140),
        deviceId: profile.deviceId,
        nickname: profile.nickname,
        ts: now
      });
      const xpEarned = award('alert');
      this.writeLocalRaw(raw);
      return { ok: true, xpEarned };
    }

    if (endpoint === '/api/beacon') {
      const activePrep = getLocalActiveCtx(now).prepared;
      const prev = raw.beacons.find(b => b.deviceId === profile.deviceId && !b.demo);
      const others = raw.beacons.filter(b => b.deviceId !== profile.deviceId && !b.demo);
      const res = validateBeaconFix(activePrep, prev, body, others, now);
      let xpEarned = 0;
      if (res.accepted) {
        raw.beacons = raw.beacons.filter(b => b.deviceId !== profile.deviceId);
        raw.beacons.push(res.session);
        if (res.status === 'verified') xpEarned = award('beacon_tick');
        this.writeLocalRaw(raw);
      }
      return { ok: true, accepted: res.accepted, status: res.status, message: res.message, xpEarned };
    }

    if (endpoint === '/api/beacon/stop') {
      raw.beacons = raw.beacons.filter(b => b.deviceId !== profile.deviceId);
      this.writeLocalRaw(raw);
      return { ok: true, status: 'stopped' };
    }

    if (endpoint === '/api/demo') {
      const enable = body.enabled !== undefined ? Boolean(body.enabled) : !raw.demoActive;
      raw.demoActive = enable;
      if (this.localDemoTimer) {
        clearInterval(this.localDemoTimer);
        this.localDemoTimer = null;
      }
      if (!enable) {
        raw.beacons = raw.beacons.filter(b => !b.demo);
        this.writeLocalRaw(raw);
      } else {
        const initCtx = getLocalActiveCtx(Date.now());
        this.localDemoStopIdx = Math.min(1, initCtx.prepared.stops.length - 1);
        this.localDemoS = initCtx.prepared.stops[this.localDemoStopIdx]?.s || 0;
        this.localDemoPauseTicks = 4;
        const tick = () => {
          const cur = this.readLocalRaw();
          const ctx = getLocalActiveCtx(Date.now());
          const stops = ctx.prepared.stops;
          let isStopped = false;
          let dwellRemainingSec = 0;
          if (this.localDemoPauseTicks > 0) {
            isStopped = true;
            dwellRemainingSec = this.localDemoPauseTicks * 3;
            this.localDemoPauseTicks -= 1;
          } else {
            const nextIdx = (this.localDemoStopIdx + 1) % stops.length;
            const targetS = stops[nextIdx].s;
            const distToNext = ((targetS - this.localDemoS) % ctx.prepared.length + ctx.prepared.length) % ctx.prepared.length;
            if (distToNext <= 45) {
              this.localDemoS = targetS;
              this.localDemoStopIdx = nextIdx;
              this.localDemoPauseTicks = 4;
              isStopped = true;
              dwellRemainingSec = this.localDemoPauseTicks * 3;
            } else {
              this.localDemoS = (this.localDemoS + 42) % ctx.prepared.length;
            }
          }
          const pt = pointAtDistance(ctx.prepared, this.localDemoS);
          const v = validateBeaconFix(ctx.prepared, null, {
            deviceId: 'demo_sim_bus',
            nickname: 'Simulador Piloto',
            lat: pt.lat,
            lng: pt.lng,
            accuracy: 8,
            demo: true,
            isStopped,
            dwellRemainingSec
          }, [], Date.now());
          cur.demoActive = true;
          cur.beacons = cur.beacons.filter(b => !b.demo);
          if (v.accepted) cur.beacons.push(v.session);
          this.writeLocalRaw(cur);
        };
        tick();
        this.localDemoTimer = setInterval(tick, 3000);
      }
      return { ok: true, demoActive: enable };
    }

    if (endpoint === '/api/shift') {
      localShiftMode = ['auto', 'day', 'evening', 'night'].includes(body.mode) ? body.mode : 'auto';
      this.emitLocalSnapshot();
      return { ok: true, mode: localShiftMode };
    }

    if (endpoint === '/api/route/preview') {
      const email = body.accountToken ? raw.sessions[body.accountToken] : null;
      const acc = email ? raw.accounts[email] : null;
      if (!acc || acc.role !== 'admin') {
        return { ok: false, error: 'Acesso restrito: apenas administradores podem editar as paradas oficiais.' };
      }
      const stops = body.stops || [];
      if (stops.length < 2) return { ok: false, error: 'Marque pelo menos 2 paradas.' };
      const routed = routeInternalCampusLoop(stops);
      const prev = prepareLoopRoute(routed.polyline, stops);
      return { ok: true, snapped: routed.snapped, stops: prev.stops, polyline: routed.polyline, loopDistanceMeters: Math.round(prev.length) };
    }

    if (endpoint === '/api/route') {
      const email = body.accountToken ? raw.sessions[body.accountToken] : null;
      const acc = email ? raw.accounts[email] : null;
      if (!acc || acc.role !== 'admin') {
        return { ok: false, error: 'Acesso restrito: apenas administradores podem alterar a rota oficial.' };
      }
      const stops = (body.stops || []).map((st, idx) => ({
        id: st.id || `parada_${idx + 1}`,
        order: idx + 1,
        shortName: String(st.shortName || `Parada ${idx + 1}`).slice(0, 42),
        name: String(st.name || st.shortName || `Parada ${idx + 1}`).slice(0, 72),
        sector: String(st.sector || 'Campus Dois Irmãos · UFRPE').slice(0, 80),
        lat: +Number(st.lat).toFixed(6),
        lng: +Number(st.lng).toFixed(6),
        dwellMin: st.longStop ? 2.5 : 1.3,
        longStop: Boolean(st.longStop),
        dayOnly: Boolean(st.dayOnly || st.closesAtHour != null),
        ...(st.closesAtHour != null ? { closesAtHour: Number(st.closesAtHour) } : {})
      }));
      if (stops.length < 2) return { ok: false, error: 'Marque pelo menos 2 paradas.' };
      const dayRouted = routeInternalCampusLoop(stops);
      const eveningPart = partitionStopsByShift(stops, 'evening');
      const eveningRouted = routeInternalCampusLoop(eveningPart.activeStops);
      const nightPart = partitionStopsByShift(stops, 'night');
      const nightRouted = routeInternalCampusLoop(nightPart.activeStops);
      localStops = stops;
      localDayPoly = dayRouted.polyline;
      localEveningPoly = eveningRouted.polyline;
      localNightPoly = nightRouted.polyline;
      prepared = prepareLoopRoute(localDayPoly, localStops);
      localCampusOverride = {
        loopDistanceMeters: Math.round(prepared.length),
        typicalLoopMinutes: Number(body.typicalLoopMinutes) || 25
      };
      try {
        localStorage.setItem(STORAGE_KEYS.LOCAL_ROUTE, JSON.stringify({
          stops,
          dayPolyline: localDayPoly,
          eveningPolyline: localEveningPoly,
          nightPolyline: localNightPoly,
          campus: localCampusOverride
        }));
      } catch { /* ignore QuotaExceededError */ }
      this.writeLocalRaw(raw);
      return { ok: true, snapped: dayRouted.snapped, persisted: false, stopsCount: stops.length, loopDistanceMeters: Math.round(prepared.length) };
    }

    return { ok: false, error: 'Ação desconhecida.' };
  }
}

export { LIMITS };

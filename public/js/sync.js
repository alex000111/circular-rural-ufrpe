// Hybrid Realtime + Offline Sync Client for Circular Rural (UFRPE)
// Connects to /api/state + SSE /api/stream; transparently falls back to localStorage + BroadcastChannel offline.

import {
  UFRPE_STOPS,
  UFRPE_LOOP_POLYLINE,
  UFRPE_NIGHT_POLYLINE
} from '../shared/ufrpe-route.js';
import {
  LIMITS,
  XP_RULES,
  prepareLoopRoute,
  pointAtDistance,
  recifeClock,
  partitionStopsByShift,
  validateBeaconFix,
  computeBusSnapshot
} from '../shared/geo-engine.js';
import { routeInternalCampusLoop } from '../shared/internal-router.js';

const STORAGE_KEYS = {
  PROFILE: 'circular_ufrpe:profile',
  LOCAL_STATE: 'circular_ufrpe:local_state',
  LOCAL_ROUTE: 'circular_ufrpe:local_route',
  MY_STOP: 'circular_ufrpe:my_stop',
  THEME: 'circular_ufrpe:theme',
  A11Y: 'circular_ufrpe:a11y'
};

let localStops = UFRPE_STOPS.map(s => ({ ...s }));
let localDayPoly = UFRPE_LOOP_POLYLINE.map(p => [...p]);
let localNightPoly = (UFRPE_NIGHT_POLYLINE || UFRPE_LOOP_POLYLINE).map(p => [...p]);
let prepared = prepareLoopRoute(localDayPoly, localStops);
let localCampusOverride = null;
let localShiftMode = 'auto';

function loadLocalRouteIfAny() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEYS.LOCAL_ROUTE) || 'null');
    if (saved?.stops?.length >= 2 && saved?.dayPolyline?.length >= 2) {
      localStops = saved.stops;
      localDayPoly = saved.dayPolyline;
      localNightPoly = saved.nightPolyline || saved.dayPolyline;
      prepared = prepareLoopRoute(localDayPoly, localStops);
      localCampusOverride = saved.campus || null;
    }
  } catch { /* ignore */ }
}
loadLocalRouteIfAny();

function getLocalActiveCtx(now = Date.now()) {
  const clock = recifeClock(now);
  const shift = localShiftMode === 'day' || localShiftMode === 'night' ? localShiftMode : clock.autoShift;
  const part = partitionStopsByShift(localStops, shift);
  const poly = shift === 'night' ? localNightPoly : localDayPoly;
  return {
    shift,
    prepared: prepareLoopRoute(poly, part.activeStops),
    closedStops: part.closedStops
  };
}

function randomId(prefix) {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return `${prefix}_${Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')}`;
}

export function loadProfile() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEYS.PROFILE) || 'null');
    if (raw && raw.deviceId) return raw;
  } catch { /* ignore */ }
  const created = {
    deviceId: randomId('ufrpe'),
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
  return localStorage.getItem(STORAGE_KEYS.MY_STOP) || 'cegoe';
}

export function saveMyStop(stopId) {
  localStorage.setItem(STORAGE_KEYS.MY_STOP, stopId);
}

export function loadTheme() {
  return localStorage.getItem(STORAGE_KEYS.THEME) || 'light';
}

export function saveTheme(theme) {
  localStorage.setItem(STORAGE_KEYS.THEME, theme);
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
  constructor({ onSnapshot, onConnectionChange }) {
    this.onSnapshot = onSnapshot;
    this.onConnectionChange = onConnectionChange;
    this.mode = 'connecting'; // 'live' | 'poll' | 'local'
    this.eventSource = null;
    this.pollTimer = null;
    this.localDemoTimer = null;
    this.localDemoS = 420;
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
  }

  setMode(mode) {
    if (this.mode === mode) return;
    this.mode = mode;
    this.onConnectionChange?.(mode);
  }

  async connect() {
    try {
      const resp = await fetch('/api/state', { cache: 'no-store' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const snapshot = await resp.json();
      this.onSnapshot?.(snapshot);
      this.startRealtimeOrPolling();
    } catch {
      this.setMode('local');
      this.emitLocalSnapshot();
    }
  }

  startRealtimeOrPolling() {
    if (typeof EventSource !== 'undefined') {
      try {
        const es = new EventSource('/api/stream');
        let gotSse = false;
        es.addEventListener('state', ev => {
          gotSse = true;
          this.setMode('live');
          try {
            this.onSnapshot?.(JSON.parse(ev.data));
          } catch { /* ignore */ }
        });
        es.onerror = () => {
          es.close();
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
        setTimeout(() => {
          if (!gotSse && this.mode === 'connecting') {
            es.close();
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

  startPolling() {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.setMode('poll');
    const poll = async () => {
      try {
        const resp = await fetch('/api/state', { cache: 'no-store' });
        if (!resp.ok) throw new Error('offline');
        const snap = await resp.json();
        this.onSnapshot?.(snap);
      } catch {
        this.setMode('local');
        this.emitLocalSnapshot();
      }
    };
    this.pollTimer = setInterval(poll, 8000);
  }

  readLocalRaw() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEYS.LOCAL_STATE) || 'null');
      if (saved) return saved;
    } catch { /* ignore */ }
    return { sightings: [], beacons: [], ondePings: [], alerts: [], contributors: {}, demoActive: false };
  }

  writeLocalRaw(raw) {
    localStorage.setItem(STORAGE_KEYS.LOCAL_STATE, JSON.stringify(raw));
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
    const body = { deviceId: profile.deviceId, nickname: profile.nickname, ...payload };

    if (this.mode !== 'local') {
      try {
        const resp = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        });
        const data = await resp.json();
        if (!resp.ok) return { ok: false, error: data.error || 'Falha ao enviar.' };
        if (data.xpEarned) {
          profile.xp = (profile.xp || 0) + data.xpEarned;
          if (endpoint !== '/api/onde') profile.reports = (profile.reports || 0) + 1;
          saveProfile(profile);
        }
        if (data.snapshot) this.onSnapshot?.(data.snapshot);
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
      if (action !== 'onde') profile.reports = (profile.reports || 0) + 1;
      saveProfile(profile);
      raw.contributors[profile.deviceId] = {
        deviceId: profile.deviceId,
        nickname: profile.nickname,
        xp: profile.xp,
        reports: profile.reports
      };
      return delta;
    };

    if (endpoint === '/api/sighting') {
      const stop = prepared.stops.find(st => st.id === body.stopId) || prepared.stops[0];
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
        confirmations: []
      });
      const xpEarned = award('sighting');
      this.writeLocalRaw(raw);
      return { ok: true, xpEarned };
    }

    if (endpoint === '/api/confirm') {
      const t = raw.sightings.find(s => s.id === body.sightingId);
      if (t && !t.confirmations.includes(profile.deviceId)) {
        t.confirmations.push(profile.deviceId);
        const xpEarned = award('confirm');
        this.writeLocalRaw(raw);
        return { ok: true, xpEarned };
      }
      return { ok: false, error: 'Relato já confirmado ou expirado.' };
    }

    if (endpoint === '/api/onde') {
      const stop = prepared.stops.find(st => st.id === body.stopId) || prepared.stops[0];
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
      const stop = prepared.stops.find(st => st.id === body.stopId) || null;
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
      const prev = raw.beacons.find(b => b.deviceId === profile.deviceId && !b.demo);
      const others = raw.beacons.filter(b => b.deviceId !== profile.deviceId && !b.demo);
      const res = validateBeaconFix(prepared, prev, body, others, now);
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
      localShiftMode = ['auto', 'day', 'night'].includes(body.mode) ? body.mode : 'auto';
      this.emitLocalSnapshot();
      return { ok: true, mode: localShiftMode };
    }

    if (endpoint === '/api/route/preview') {
      const stops = body.stops || [];
      if (stops.length < 2) return { ok: false, error: 'Marque pelo menos 2 paradas.' };
      const routed = routeInternalCampusLoop(stops);
      const prev = prepareLoopRoute(routed.polyline, stops);
      return { ok: true, snapped: routed.snapped, stops: prev.stops, polyline: routed.polyline, loopDistanceMeters: Math.round(prev.length) };
    }

    if (endpoint === '/api/route') {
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
        dayOnly: Boolean(st.dayOnly)
      }));
      if (stops.length < 2) return { ok: false, error: 'Marque pelo menos 2 paradas.' };
      const dayRouted = routeInternalCampusLoop(stops);
      const nightPart = partitionStopsByShift(stops, 'night');
      const nightRouted = routeInternalCampusLoop(nightPart.activeStops);
      localStops = stops;
      localDayPoly = dayRouted.polyline;
      localNightPoly = nightRouted.polyline;
      prepared = prepareLoopRoute(localDayPoly, localStops);
      localCampusOverride = {
        loopDistanceMeters: Math.round(prepared.length),
        typicalLoopMinutes: Number(body.typicalLoopMinutes) || 25
      };
      localStorage.setItem(STORAGE_KEYS.LOCAL_ROUTE, JSON.stringify({
        stops,
        dayPolyline: localDayPoly,
        nightPolyline: localNightPoly,
        campus: localCampusOverride
      }));
      this.writeLocalRaw(raw);
      return { ok: true, snapped: dayRouted.snapped, persisted: false, stopsCount: stops.length, loopDistanceMeters: Math.round(prepared.length) };
    }

    return { ok: false, error: 'Ação desconhecida.' };
  }
}

export { LIMITS };

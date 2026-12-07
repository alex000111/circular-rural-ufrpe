// Netlify Functions + Netlify Blobs drop-in serverless backend for Circular Rural (UFRPE)
// Deploys free with zero external database setup. Uses the exact same geo-engine as server.mjs.

import {
  UFRPE_STOPS,
  UFRPE_LOOP_POLYLINE,
  UFRPE_NIGHT_POLYLINE
} from '../../public/shared/ufrpe-route.js';
import {
  LIMITS,
  XP_RULES,
  prepareLoopRoute,
  recifeClock,
  partitionStopsByShift,
  validateBeaconFix,
  computeBusSnapshot
} from '../../public/shared/geo-engine.js';

const preparedDay = prepareLoopRoute(UFRPE_LOOP_POLYLINE, UFRPE_STOPS);
const nightPart = partitionStopsByShift(UFRPE_STOPS, 'night');
const preparedNight = prepareLoopRoute(UFRPE_NIGHT_POLYLINE || UFRPE_LOOP_POLYLINE, nightPart.activeStops);

function activeNetContext(now) {
  const shift = recifeClock(now).autoShift;
  const part = partitionStopsByShift(UFRPE_STOPS, shift);
  return {
    shift,
    prepared: shift === 'night' ? preparedNight : preparedDay,
    closedStops: part.closedStops
  };
}
let memoryFallback = { sightings: [], beacons: [], ondePings: [], alerts: [], contributors: {}, demoActive: false };

async function loadState() {
  try {
    const { getStore } = await import('@netlify/blobs');
    const store = getStore('circular-ufrpe-live');
    const saved = await store.get('state', { type: 'json' });
    if (saved) return { ...memoryFallback, ...saved };
  } catch {
    // Runs in-memory when @netlify/blobs is not installed locally
  }
  return memoryFallback;
}

async function saveState(state) {
  memoryFallback = state;
  try {
    const { getStore } = await import('@netlify/blobs');
    const store = getStore('circular-ufrpe-live');
    await store.setJSON('state', state);
  } catch {
    // Fallback already updated
  }
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*'
    }
  });
}

function awardXp(state, deviceId, nickname, action) {
  const delta = XP_RULES[action] || 0;
  if (!delta) return 0;
  const cur = state.contributors[deviceId] || { deviceId, nickname, xp: 0, reports: 0 };
  cur.nickname = nickname || cur.nickname;
  cur.xp += delta;
  if (action !== 'onde') cur.reports += 1;
  state.contributors[deviceId] = cur;
  return delta;
}

export default async function handler(req) {
  const url = new URL(req.url);
  const route = url.pathname.replace(/^\/(\.netlify\/functions\/api|api)/, '') || '/';
  const now = Date.now();

  if (req.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type'
      }
    });
  }

  const state = await loadState();
  state.sightings = state.sightings.filter(s => now - s.ts <= LIMITS.SIGHTING_TTL_MS).slice(-80);
  state.beacons = state.beacons.filter(b => now - b.lastTs <= LIMITS.BEACON_TTL_MS);
  state.ondePings = state.ondePings.filter(p => now - p.ts <= LIMITS.ONDE_TTL_MS).slice(-100);
  state.alerts = state.alerts.filter(a => now - a.ts <= LIMITS.ALERT_TTL_MS).slice(-40);

  const ctx = activeNetContext(now);
  const prepared = ctx.prepared;
  const snapMeta = { shift: ctx.shift, mode: 'auto', closedStops: ctx.closedStops, allStops: UFRPE_STOPS };

  if (req.method === 'GET' && (route === '/state' || route === '/')) {
    return json(computeBusSnapshot(prepared, state, now, null, snapMeta));
  }
  if (req.method === 'GET' && route === '/health') {
    return json({ ok: true, service: 'circular-rural-ufrpe-netlify', now });
  }
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const body = await req.json().catch(() => ({}));
  const deviceId = String(body.deviceId || 'anon').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);
  const nickname = String(body.nickname || 'Estudante Rural').trim().slice(0, 24);

  if (route === '/sighting') {
    const stop = prepared.stops.find(st => st.id === body.stopId);
    if (!stop) return json({ error: 'Parada inválida.' }, 400);
    const sighting = {
      id: `sg_${Math.random().toString(36).slice(2, 10)}`,
      stopId: stop.id,
      stopName: stop.shortName,
      status: body.status === 'parado' ? 'parado' : 'passou',
      crowding: ['tranquilo', 'enchendo', 'lotado'].includes(body.crowding) ? body.crowding : null,
      accessibility: ['rampa_ok', 'rampa_indisponivel'].includes(body.accessibility) ? body.accessibility : null,
      note: String(body.note || '').trim().slice(0, 120),
      deviceId,
      nickname,
      ts: now,
      confirmations: []
    };
    state.sightings.unshift(sighting);
    const xpEarned = awardXp(state, deviceId, nickname, 'sighting');
    await saveState(state);
    return json({ ok: true, sighting, xpEarned, snapshot: computeBusSnapshot(prepared, state, now, null, snapMeta) });
  }

  if (route === '/confirm') {
    const target = state.sightings.find(s => s.id === body.sightingId);
    if (!target) return json({ error: 'Relato expirado.' }, 404);
    let xpEarned = 0;
    if (target.deviceId !== deviceId && !target.confirmations.includes(deviceId)) {
      target.confirmations.push(deviceId);
      xpEarned = awardXp(state, deviceId, nickname, 'confirm');
      awardXp(state, target.deviceId, target.nickname, 'confirm');
      await saveState(state);
    }
    return json({ ok: true, xpEarned, snapshot: computeBusSnapshot(prepared, state, now, null, snapMeta) });
  }

  if (route === '/onde') {
    const stop = prepared.stops.find(st => st.id === body.stopId) || prepared.stops[0];
    state.ondePings = state.ondePings.filter(p => p.deviceId !== deviceId);
    state.ondePings.push({ id: `on_${Date.now()}`, stopId: stop.id, stopName: stop.shortName, deviceId, nickname, ts: now });
    const xpEarned = awardXp(state, deviceId, nickname, 'onde');
    await saveState(state);
    return json({ ok: true, xpEarned, snapshot: computeBusSnapshot(prepared, state, now, null, snapMeta) });
  }

  if (route === '/alert') {
    const stop = prepared.stops.find(st => st.id === body.stopId) || null;
    state.alerts.unshift({
      id: `al_${Date.now()}`,
      kind: body.kind,
      stopId: stop?.id || null,
      stopName: stop?.shortName || 'Campus Dois Irmãos',
      note: String(body.note || '').trim().slice(0, 140),
      deviceId,
      nickname,
      ts: now
    });
    const xpEarned = awardXp(state, deviceId, nickname, 'alert');
    await saveState(state);
    return json({ ok: true, xpEarned, snapshot: computeBusSnapshot(prepared, state, now, null, snapMeta) });
  }

  if (route === '/beacon') {
    const prev = state.beacons.find(b => b.deviceId === deviceId && !b.demo);
    const others = state.beacons.filter(b => b.deviceId !== deviceId && !b.demo);
    const res = validateBeaconFix(
      prepared,
      prev,
      { deviceId, nickname, lat: Number(body.lat), lng: Number(body.lng), accuracy: Number(body.accuracy || 25) },
      others,
      now
    );
    let xpEarned = 0;
    if (res.accepted) {
      state.beacons = state.beacons.filter(b => b.deviceId !== deviceId);
      state.beacons.push(res.session);
      if (res.status === 'verified') xpEarned = awardXp(state, deviceId, nickname, 'beacon_tick');
      await saveState(state);
    }
    return json({ ok: true, accepted: res.accepted, status: res.status, message: res.message, xpEarned, snapshot: computeBusSnapshot(prepared, state, now, null, snapMeta) });
  }

  if (route === '/beacon/stop') {
    state.beacons = state.beacons.filter(b => b.deviceId !== deviceId);
    await saveState(state);
    return json({ ok: true, status: 'stopped', snapshot: computeBusSnapshot(prepared, state, now, null, snapMeta) });
  }

  return json({ error: 'Not found' }, 404);
}

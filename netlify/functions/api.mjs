// Netlify Functions + Netlify Blobs drop-in serverless backend for Circular Rural (UFRPE)
// Deploys free with zero external database setup. Uses the exact same geo-engine as server.mjs.

import crypto from 'node:crypto';
import {
  UFRPE_STOPS,
  UFRPE_LOOP_POLYLINE,
  UFRPE_NIGHT_POLYLINE
} from '../../public/shared/ufrpe-route.js';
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
let memoryFallback = { sightings: [], beacons: [], ondePings: [], alerts: [], feedbacks: [], history: {}, contributors: {}, accounts: {}, sessions: {}, demoActive: false };

function recordHistory(state, now, crowding) {
  if (!crowding) return;
  state.history = state.history || {};
  const slotKey = getHistoricalSlotKey(recifeClock(now));
  if (!state.history[slotKey]) {
    state.history[slotKey] = { crowding: { tranquilo: 0, enchendo: 0, lotado: 0 }, tripSamples: 0, loopMinSum: 0 };
  }
  if (state.history[slotKey].crowding[crowding] != null) {
    state.history[slotKey].crowding[crowding] += 1;
  }
}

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
  state.feedbacks = (state.feedbacks || []).filter(f => now - f.ts <= 35 * 60 * 1000).slice(-40);
  state.history = state.history || {};
  state.accounts = state.accounts || {};
  state.sessions = state.sessions || {};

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
  const accountToken = typeof body.accountToken === 'string' ? body.accountToken.trim() : '';
  const activeEmail = accountToken ? state.sessions[accountToken] : null;
  const activeAccount = activeEmail ? state.accounts[activeEmail] : null;
  const rawNick = String(body.nickname || '').trim();
  const checkedNick = validateDisplayName(rawNick);
  const nickname = activeAccount ? activeAccount.nickname : (checkedNick.ok ? checkedNick.value : 'Estudante Rural');

  const adminEmails = new Set(
    String(process.env.ONDE_ADMIN_EMAILS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
  );
  const envAdminKey = String(process.env.ONDE_ADMIN_KEY || '').trim();
  const isAdminAcc = acc => Boolean(acc && (acc.role === 'admin' || adminEmails.has(String(acc.email || '').toLowerCase())));

  const publicAcc = acc => {
    if (!acc) return null;
    const isAdmin = isAdminAcc(acc);
    return {
      id: acc.id,
      email: acc.email,
      nickname: acc.nickname,
      course: acc.course || '',
      isUfrpeEmail: Boolean(acc.isUfrpeEmail),
      isAdmin,
      role: isAdmin ? 'admin' : 'student',
      xp: acc.xp || 0,
      pointsBalance: acc.pointsBalance || 0,
      reports: acc.reports || 0,
      badges: isAdmin && !(acc.badges || []).includes('🛡️ Admin') ? ['🛡️ Admin', ...(acc.badges || [])] : (acc.badges || []),
      redemptions: (acc.redemptions || []).slice(0, 25),
      level: levelForXp(acc.xp || 0),
      rank: 1
    };
  };

  if (route === '/auth/register') {
    const email = String(body.email || '').trim().toLowerCase().slice(0, 96);
    const password = String(body.password || '');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: 'E-mail inválido.' }, 400);
    const nCheck = validateDisplayName(String(body.nickname || '').trim() || deriveInstitutionalName(email), { email });
    if (!nCheck.ok) return json({ error: nCheck.error, suggestedName: nCheck.suggestedName || '' }, 400);
    if (password.length < 6) return json({ error: 'Senha mínima de 6 caracteres.' }, 400);
    if (state.accounts[email]) return json({ error: 'E-mail já cadastrado.' }, 409);
    const salt = crypto.randomBytes(16).toString('hex');
    const passwordHash = crypto.scryptSync(password, salt, 32).toString('hex');
    const isUfrpeEmail = /(@|\.)ufrpe\.br$/i.test(email);
    const acc = {
      id: `acc_${crypto.randomBytes(6).toString('hex')}`,
      email,
      nickname: nCheck.value,
      course: String(body.course || '').trim().slice(0, 48),
      isUfrpeEmail,
      salt,
      passwordHash,
      xp: 20,
      pointsBalance: 20,
      reports: 0,
      badges: isUfrpeEmail ? ['🎓 UFRPE'] : [],
      redemptions: [],
      deviceIds: [deviceId],
      createdAt: now
    };
    state.accounts[email] = acc;
    state.contributors[acc.id] = { deviceId: acc.id, nickname: acc.nickname, xp: acc.xp, reports: 0, badges: acc.badges, isUfrpeEmail };
    const token = `tok_${crypto.randomBytes(18).toString('hex')}`;
    state.sessions[token] = email;
    await saveState(state);
    return json({ ok: true, token, welcomeBonus: 20, account: publicAcc(acc), snapshot: computeBusSnapshot(prepared, state, now, null, snapMeta) });
  }

  if (route === '/auth/login') {
    const email = String(body.email || '').trim().toLowerCase();
    const acc = state.accounts[email];
    if (!acc) return json({ error: 'E-mail ou senha incorretos.' }, 401);
    const derived = crypto.scryptSync(String(body.password || ''), acc.salt, 32);
    const expected = Buffer.from(acc.passwordHash, 'hex');
    if (derived.length !== expected.length || !crypto.timingSafeEqual(derived, expected)) {
      return json({ error: 'E-mail ou senha incorretos.' }, 401);
    }
    const token = `tok_${crypto.randomBytes(18).toString('hex')}`;
    state.sessions[token] = email;
    await saveState(state);
    return json({ ok: true, token, account: publicAcc(acc), snapshot: computeBusSnapshot(prepared, state, now, null, snapMeta) });
  }

  if (route === '/auth/logout') {
    if (accountToken) delete state.sessions[accountToken];
    await saveState(state);
    return json({ ok: true });
  }

  if (route === '/account/me') {
    return json({ ok: true, authenticated: Boolean(activeAccount), account: publicAcc(activeAccount), rewardsCatalog: REWARDS_CATALOG });
  }

  if (route === '/admin/unlock' || route === '/admin/login') {
    if (!envAdminKey || String(body.adminKey || '').trim() !== envAdminKey) {
      return json({ error: 'Chave de administrador inválida.' }, 403);
    }
    if (activeAccount) {
      activeAccount.role = 'admin';
      await saveState(state);
      return json({ ok: true, token: accountToken, account: publicAcc(activeAccount), snapshot: computeBusSnapshot(prepared, state, now, null, snapMeta) });
    }
    const adminEmail = 'admin@onde.ufrpe.br';
    if (!state.accounts[adminEmail]) {
      const salt = crypto.randomBytes(16).toString('hex');
      const passwordHash = crypto.scryptSync(crypto.randomBytes(24).toString('hex'), salt, 32).toString('hex');
      state.accounts[adminEmail] = { id: 'acc_admin_ufrpe', email: adminEmail, nickname: 'Equipe Admin UFRPE', course: 'Coordenação · Onde? UFRPE', isUfrpeEmail: true, role: 'admin', salt, passwordHash, xp: 0, pointsBalance: 0, reports: 0, badges: ['🛡️ Admin', '🎓 UFRPE'], redemptions: [], deviceIds: [deviceId], createdAt: now };
    }
    const token = `tok_${crypto.randomBytes(18).toString('hex')}`;
    state.sessions[token] = adminEmail;
    await saveState(state);
    return json({ ok: true, token, account: publicAcc(state.accounts[adminEmail]), snapshot: computeBusSnapshot(prepared, state, now, null, snapMeta) });
  }

  if (route === '/route' || route === '/route/preview') {
    if (!isAdminAcc(activeAccount)) {
      return json({ error: 'Acesso restrito: apenas administradores podem editar as paradas oficiais.' }, 403);
    }
    return json({ error: 'Edição persistente de rota disponível no servidor dedicado (Node).' }, 501);
  }

  if (route === '/rewards/redeem') {
    if (!activeAccount) return json({ error: 'Entre ou crie sua conta para resgatar recompensas.' }, 401);
    const reward = REWARDS_CATALOG.find(r => r.id === body.rewardId);
    if (!reward) return json({ error: 'Recompensa não encontrada.' }, 404);
    if ((activeAccount.pointsBalance || 0) < reward.cost) return json({ error: 'Saldo insuficiente.' }, 400);
    activeAccount.pointsBalance -= reward.cost;
    const code = `ONDE-UFRPE-${crypto.randomBytes(2).toString('hex').toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const redemption = { id: `rd_${Date.now()}`, code, rewardId: reward.id, title: reward.title, icon: reward.icon, cost: reward.cost, tag: reward.tag, redeemedAt: now, status: reward.category === 'comunidade' ? 'ativo' : 'voucher_emitido' };
    activeAccount.redemptions = activeAccount.redemptions || [];
    activeAccount.redemptions.unshift(redemption);
    await saveState(state);
    return json({ ok: true, redemption, account: publicAcc(activeAccount), snapshot: computeBusSnapshot(prepared, state, now, null, snapMeta) });
  }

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
      confirmations: [],
      dismissals: []
    };
    state.sightings.unshift(sighting);
    if (sighting.crowding) recordHistory(state, now, sighting.crowding);
    const xpEarned = awardXp(state, deviceId, nickname, 'sighting');
    await saveState(state);
    return json({ ok: true, sighting, xpEarned, snapshot: computeBusSnapshot(prepared, state, now, null, snapMeta) });
  }

  if (route === '/confirm') {
    const target = state.sightings.find(s => s.id === body.sightingId);
    if (!target) return json({ error: 'Relato expirado.' }, 404);
    let xpEarned = 0;
    target.confirmations = target.confirmations || [];
    target.dismissals = (target.dismissals || []).filter(id => id !== deviceId);
    if (target.deviceId !== deviceId && !target.confirmations.includes(deviceId)) {
      target.confirmations.push(deviceId);
      const author = state.contributors[target.deviceId] || { deviceId: target.deviceId, nickname: target.nickname, xp: 0, reports: 0 };
      author.confirmedCount = (author.confirmedCount || 0) + 1;
      state.contributors[target.deviceId] = author;
      xpEarned = awardXp(state, deviceId, nickname, 'confirm');
      awardXp(state, target.deviceId, target.nickname, 'confirm');
      await saveState(state);
    }
    return json({ ok: true, xpEarned, snapshot: computeBusSnapshot(prepared, state, now, null, snapMeta) });
  }

  if (route === '/dismiss') {
    const target = state.sightings.find(s => s.id === body.sightingId);
    if (!target) return json({ error: 'Relato expirado.' }, 404);
    let xpEarned = 0;
    target.dismissals = target.dismissals || [];
    target.confirmations = (target.confirmations || []).filter(id => id !== deviceId);
    if (!target.dismissals.includes(deviceId)) {
      target.dismissals.push(deviceId);
      if (target.deviceId !== deviceId && target.dismissals.length >= 2) {
        const author = state.contributors[target.deviceId] || { deviceId: target.deviceId, nickname: target.nickname, xp: 0, reports: 0 };
        author.dismissedCount = (author.dismissedCount || 0) + 1;
        state.contributors[target.deviceId] = author;
      }
      xpEarned = awardXp(state, deviceId, nickname, 'dismiss');
      await saveState(state);
    }
    return json({ ok: true, dismissals: target.dismissals.length, xpEarned, snapshot: computeBusSnapshot(prepared, state, now, null, snapMeta) });
  }

  if (route === '/feedback') {
    const crowding = ['tranquilo', 'enchendo', 'lotado'].includes(body.crowding) ? body.crowding : null;
    const accessibility = ['rampa_ok', 'rampa_indisponivel'].includes(body.accessibility) ? body.accessibility : null;
    if (!crowding && !accessibility) return json({ error: 'Selecione lotação ou rampa.' }, 400);
    state.feedbacks = state.feedbacks || [];
    state.feedbacks.unshift({ id: `fb_${Date.now()}`, crowding, accessibility, deviceId, nickname, ts: now });
    if (crowding) recordHistory(state, now, crowding);
    const xpEarned = awardXp(state, deviceId, nickname, 'feedback');
    await saveState(state);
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

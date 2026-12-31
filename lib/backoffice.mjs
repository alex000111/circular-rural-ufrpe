// Back-office for Onde? — Circular UFRPE: partner voucher validation + admin moderation.
// Called by lib/core.mjs; pure functions over the same state object (no I/O).

import crypto from 'node:crypto';
import { REWARDS_CATALOG } from '../public/shared/geo-engine.js';
import { publicIdFor } from '../public/shared/pid.js';

const STATS_DAYS = 30;
export const VOUCHER_CATEGORIES = new Set(['parceiros', 'extensao']);
const PARTNER_MAX_FAILS = 10;
const PARTNER_LOCK_MS = 15 * 60 * 1000;

const hasOwn = (obj, key) => Boolean(obj && typeof key === 'string' && Object.prototype.hasOwnProperty.call(obj, key));

function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export function recifeDay(now = Date.now()) {
  return new Date(now - 3 * 3600 * 1000).toISOString().slice(0, 10);
}

export function normalizeVoucherCode(raw) {
  const clean = String(raw || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  // Accept "ONDEUFRPEAB12CD34", "AB12CD34" or the formatted code.
  const tail = clean.startsWith('ONDEUFRPE') ? clean.slice(9) : clean;
  if (!/^[0-9A-F]{8}$/.test(tail)) return null;
  return `ONDE-UFRPE-${tail.slice(0, 4)}-${tail.slice(4)}`;
}

/** Ensures back-office collections exist and indexes vouchers issued before this feature. */
export function migrateBackoffice(state) {
  if (!state.vouchers || typeof state.vouchers !== 'object') state.vouchers = {};
  if (!state.partners || typeof state.partners !== 'object') state.partners = {};
  if (!state.blocked || typeof state.blocked !== 'object') state.blocked = {};
  if (!state.dailyStats || typeof state.dailyStats !== 'object') state.dailyStats = {};
  if (!state.todayDevices || typeof state.todayDevices !== 'object') state.todayDevices = { day: '', ids: {} };
  for (const acc of Object.values(state.accounts || {})) {
    for (const rd of acc.redemptions || []) {
      const reward = REWARDS_CATALOG.find(r => r.id === rd.rewardId);
      if (!reward || !VOUCHER_CATEGORIES.has(reward.category) || state.vouchers[rd.code]) continue;
      state.vouchers[rd.code] = voucherRecord(acc, rd);
    }
  }
  return state;
}

export function voucherRecord(account, redemption) {
  return {
    code: redemption.code,
    email: account.email,
    accountId: account.id,
    nickname: account.nickname,
    redemptionId: redemption.id,
    rewardId: redemption.rewardId,
    title: redemption.title,
    icon: redemption.icon,
    issuedAt: redemption.redeemedAt,
    status: redemption.status === 'usado' ? 'usado' : 'emitido',
    usedAt: redemption.usedAt || null,
    usedBy: redemption.usedBy || null
  };
}

// ── Usage statistics (aggregated per Recife day, no personal data) ─────────────
export function bumpStat(state, key, now = Date.now(), amount = 1) {
  const day = recifeDay(now);
  const s = (state.dailyStats[day] ||= {});
  s[key] = (s[key] || 0) + amount;
  const days = Object.keys(state.dailyStats).sort();
  while (days.length > STATS_DAYS) delete state.dailyStats[days.shift()];
}

export function markActiveDevice(state, deviceId, now = Date.now()) {
  if (!deviceId) return;
  const day = recifeDay(now);
  if (state.todayDevices.day !== day) state.todayDevices = { day, ids: {} };
  const key = publicIdFor(deviceId).slice(1, 11);
  if (!state.todayDevices.ids[key]) {
    state.todayDevices.ids[key] = 1;
    bumpStat(state, 'activeDevices', now);
  }
}

// ── Blocking ───────────────────────────────────────────────────────────────────
export function isBlocked(state, deviceId, account) {
  if (account?.blocked) return true;
  return Boolean(deviceId && hasOwn(state.blocked, publicIdFor(deviceId)));
}

// ── Partners ───────────────────────────────────────────────────────────────────
function pinHash(state, pin) {
  return crypto.createHmac('sha256', state.serverSecret).update(`partner:${String(pin).trim().toUpperCase()}`).digest('hex');
}

function newPin() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I
  const bytes = crypto.randomBytes(10);
  let pin = '';
  for (const b of bytes) pin += alphabet[b % alphabet.length];
  return `${pin.slice(0, 5)}-${pin.slice(5)}`;
}

function findPartner(state, pin) {
  if (!pin) return null;
  const h = pinHash(state, pin);
  let match = null;
  for (const p of Object.values(state.partners)) {
    if (p?.active && safeEqualHex(p.pinHash, h)) match = p;
  }
  return match;
}

const partnerView = p => ({
  id: p.id,
  name: p.name,
  rewardIds: p.rewardIds,
  rewards: p.rewardIds.map(id => REWARDS_CATALOG.find(r => r.id === id)?.title || id),
  active: p.active,
  validations: p.validations || 0,
  createdAt: p.createdAt,
  lastUsedAt: p.lastUsedAt || null
});

const voucherView = (v, partners) => ({
  code: v.code,
  title: v.title,
  icon: v.icon,
  rewardId: v.rewardId,
  nickname: v.nickname,
  issuedAt: v.issuedAt,
  status: v.status,
  usedAt: v.usedAt,
  usedByName: v.usedBy ? partners[v.usedBy]?.name || 'Parceiro removido' : null
});

/**
 * Handles /api/partner/* and /api/admin/* (except unlock/login, kept in core).
 * Returns a reply object or null when the path is not a back-office route.
 */
export function handleBackoffice(ctx) {
  const { state, path, body, now, isAdmin, reply, lim, net, publicAccountView } = ctx;

  // ── Partner (cafeteria, copy shop, project team) ─────────────────────────────
  if (path.startsWith('/api/partner/')) {
    if (net && !lim.hit(`partner:net:${net}`, 10 * 60 * 1000, 60, now)) {
      return reply(429, { error: 'Muitas tentativas. Aguarde alguns minutos.' });
    }
    const throttleKey = `partner:pin:${net || 'local'}`;
    const t = hasOwn(state.authThrottle, throttleKey) ? state.authThrottle[throttleKey] : null;
    if (t?.lockedUntil > now) {
      const min = Math.ceil((t.lockedUntil - now) / 60000);
      return reply(429, { error: `Muitas tentativas de PIN. Tente de novo em ${min} min.` });
    }
    const partner = findPartner(state, body.partnerPin);
    if (!partner) {
      const cur = t || { fails: 0 };
      cur.fails += 1;
      cur.last = now;
      if (cur.fails >= PARTNER_MAX_FAILS) {
        cur.lockedUntil = now + PARTNER_LOCK_MS;
        cur.fails = 0;
      }
      state.authThrottle[throttleKey] = cur;
      return reply(401, { error: 'PIN de parceiro inválido ou desativado.' }, { mutated: true, publicMutated: false });
    }
    if (t) delete state.authThrottle[throttleKey];
    if (path === '/api/partner/login') return reply(200, { ok: true, partner: partnerView(partner) }, { mutated: Boolean(t), publicMutated: false });

    if (path === '/api/partner/check' || path === '/api/partner/redeem') {
      const code = normalizeVoucherCode(body.code);
      if (!code) return reply(400, { error: 'Código inválido. Formato: ONDE-UFRPE-XXXX-XXXX.' });
      const v = hasOwn(state.vouchers, code) ? state.vouchers[code] : null;
      if (!v) return reply(404, { error: 'Voucher não encontrado. Confira o código com o estudante.' });
      const allowed = partner.rewardIds.includes(v.rewardId);
      const view = { ...voucherView(v, state.partners), allowed };
      if (path === '/api/partner/check') return reply(200, { ok: true, voucher: view });

      if (!allowed) return reply(403, { error: `Este voucher (${v.title}) não é aceito por ${partner.name}.`, voucher: view });
      if (v.status === 'usado') {
        return reply(409, { error: 'Este voucher já foi usado.', voucher: view });
      }
      v.status = 'usado';
      v.usedAt = now;
      v.usedBy = partner.id;
      partner.validations = (partner.validations || 0) + 1;
      partner.lastUsedAt = now;
      const acc = hasOwn(state.accounts, v.email) ? state.accounts[v.email] : null;
      const rd = acc?.redemptions?.find(r => r.id === v.redemptionId);
      if (rd) {
        rd.status = 'usado';
        rd.usedAt = now;
        rd.usedBy = partner.id;
        rd.usedByName = partner.name;
      }
      bumpStat(state, 'vouchersUsed', now);
      return reply(200, { ok: true, voucher: { ...voucherView(v, state.partners), allowed: true } }, { mutated: true, publicMutated: false });
    }
    return reply(404, { error: 'Endpoint não encontrado.' });
  }

  if (!path.startsWith('/api/admin/') || path === '/api/admin/unlock' || path === '/api/admin/login') return null;
  if (!isAdmin) return reply(403, { error: 'Acesso restrito a administradores.' });

  // ── Admin: overview ───────────────────────────────────────────────────────────
  if (path === '/api/admin/overview') {
    const accounts = Object.values(state.accounts);
    const vouchers = Object.values(state.vouchers).sort((a, b) => b.issuedAt - a.issuedAt);
    const contributors = Object.values(state.contributors).sort((a, b) => (b.xp || 0) - (a.xp || 0));
    const days = Object.keys(state.dailyStats).sort().slice(-14);
    const pidOwner = new Map(); // pid -> account (to show blocked accounts)
    for (const a of accounts) for (const d of a.deviceIds || []) pidOwner.set(publicIdFor(d), a);
    return reply(200, {
      ok: true,
      now,
      totals: {
        accounts: accounts.length,
        verifiedAccounts: accounts.filter(a => a.emailVerified).length,
        ufrpeAccounts: accounts.filter(a => a.emailVerified && a.isUfrpeEmail).length,
        guests: contributors.filter(c => !String(c.deviceId).startsWith('acc_')).length,
        activeSightings: state.sightings.length,
        activeAlerts: state.alerts.length,
        liveBeacons: state.beacons.filter(b => !b.demo).length,
        waitingNow: state.ondePings.length,
        vouchersIssued: vouchers.length,
        vouchersUsed: vouchers.filter(v => v.status === 'usado').length,
        blocked: Object.keys(state.blocked).length
      },
      daily: days.map(day => ({ day, ...state.dailyStats[day] })),
      sightings: state.sightings.map(s => ({
        id: s.id,
        authorId: publicIdFor(s.deviceId),
        nickname: s.nickname,
        stopName: s.stopName,
        status: s.status,
        crowding: s.crowding,
        note: s.note,
        ts: s.ts,
        confirmations: (s.confirmations || []).length,
        dismissals: (s.dismissals || []).length,
        hasAccount: Boolean(pidOwner.get(publicIdFor(s.deviceId)))
      })),
      alerts: state.alerts.map(a => ({
        id: a.id,
        authorId: publicIdFor(a.deviceId),
        nickname: a.nickname,
        kind: a.kind,
        stopName: a.stopName,
        note: a.note,
        ts: a.ts
      })),
      blocked: Object.entries(state.blocked).map(([authorId, b]) => ({ authorId, ...b })),
      partners: Object.values(state.partners).map(partnerView),
      vouchers: vouchers.slice(0, 200).map(v => voucherView(v, state.partners)),
      topContributors: contributors.slice(0, 10).map(c => ({ nickname: c.nickname, xp: c.xp || 0, reports: c.reports || 0 })),
      rewards: REWARDS_CATALOG.filter(r => VOUCHER_CATEGORIES.has(r.category)).map(r => ({ id: r.id, title: r.title, icon: r.icon }))
    });
  }

  // ── Admin: moderation ─────────────────────────────────────────────────────────
  if (path === '/api/admin/report/delete') {
    const kind = body.kind === 'alert' ? 'alerts' : 'sightings';
    const before = state[kind].length;
    state[kind] = state[kind].filter(x => x.id !== body.id);
    if (state[kind].length === before) return reply(404, { error: 'Relato não encontrado (pode ter expirado).' });
    bumpStat(state, 'moderated', now);
    return reply(200, { ok: true }, { mutated: true, publicMutated: true, broadcast: true });
  }

  if (path === '/api/admin/block') {
    const authorId = String(body.authorId || '').trim();
    if (!/^p[0-9a-f]{16}$/.test(authorId)) return reply(400, { error: 'Identificador de autor inválido.' });
    const reason = String(body.reason || '').replace(/[<>"'`]/g, '').trim().slice(0, 140) || 'Uso indevido';
    const owns = id => publicIdFor(id) === authorId;
    state.blocked[authorId] = { reason, at: now };
    let blockedAccount = null;
    for (const acc of Object.values(state.accounts)) {
      if ((acc.deviceIds || []).some(owns) && acc.role !== 'admin') {
        acc.blocked = true;
        blockedAccount = acc.nickname;
      }
    }
    state.blocked[authorId].account = blockedAccount;
    if (body.removeContent !== false) {
      state.sightings = state.sightings.filter(s => !owns(s.deviceId));
      state.alerts = state.alerts.filter(a => !owns(a.deviceId));
      state.ondePings = state.ondePings.filter(p => !owns(p.deviceId));
      state.beacons = state.beacons.filter(b => !owns(b.deviceId));
      state.feedbacks = state.feedbacks.filter(f => !owns(f.deviceId));
    }
    bumpStat(state, 'moderated', now);
    return reply(200, { ok: true, blockedAccount }, { mutated: true, publicMutated: true, broadcast: true });
  }

  if (path === '/api/admin/unblock') {
    const authorId = String(body.authorId || '').trim();
    if (!hasOwn(state.blocked, authorId)) return reply(404, { error: 'Este aparelho não está bloqueado.' });
    delete state.blocked[authorId];
    for (const acc of Object.values(state.accounts)) {
      if ((acc.deviceIds || []).some(id => publicIdFor(id) === authorId)) delete acc.blocked;
    }
    return reply(200, { ok: true }, { mutated: true, publicMutated: true });
  }

  // ── Admin: partners ───────────────────────────────────────────────────────────
  if (path === '/api/admin/partner/create') {
    const name = String(body.name || '').replace(/[<>"'`]/g, '').trim().slice(0, 60);
    const valid = new Set(REWARDS_CATALOG.filter(r => VOUCHER_CATEGORIES.has(r.category)).map(r => r.id));
    const rewardIds = [...new Set((Array.isArray(body.rewardIds) ? body.rewardIds : []).filter(id => valid.has(id)))];
    if (name.length < 3) return reply(400, { error: 'Dê um nome ao parceiro (ex.: Cantina do CEGOE).' });
    if (!rewardIds.length) return reply(400, { error: 'Escolha pelo menos um tipo de voucher que este parceiro aceita.' });
    if (Object.values(state.partners).filter(p => p.active).length >= 50) return reply(400, { error: 'Limite de 50 parceiros ativos.' });
    const pin = newPin();
    const partner = {
      id: `pt_${crypto.randomBytes(5).toString('hex')}`,
      name,
      rewardIds,
      pinHash: pinHash(state, pin),
      active: true,
      validations: 0,
      createdAt: now
    };
    state.partners[partner.id] = partner;
    // The PIN is shown ONCE; only its hash is stored.
    return reply(200, { ok: true, pin, partner: partnerView(partner) }, { mutated: true, publicMutated: false });
  }

  if (path === '/api/admin/partner/revoke') {
    const partnerId = typeof body.partnerId === 'string' ? body.partnerId : '';
    const p = hasOwn(state.partners, partnerId) ? state.partners[partnerId] : null;
    if (!p) return reply(404, { error: 'Parceiro não encontrado.' });
    p.active = false;
    return reply(200, { ok: true, partner: partnerView(p) }, { mutated: true, publicMutated: false });
  }

  if (path === '/api/admin/me') {
    return reply(200, { ok: true, account: publicAccountView(ctx.account) });
  }

  return reply(404, { error: 'Endpoint não encontrado.' });
}

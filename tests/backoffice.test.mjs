// Partner voucher validation + admin moderation panel.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiCore } from '../lib/core.mjs';
import { normalizeVoucherCode } from '../lib/backoffice.mjs';
import { publicIdFor } from '../public/shared/pid.js';

const ADMIN_KEY = 'ADMIN-TEST-KEY-0123456789';

function setup() {
  const core = createApiCore({ adminKey: ADMIN_KEY, exposeDevCodes: true, logger: { log() {}, error() {} } });
  const state = core.migrateState(null);
  let t = Date.now();
  const call = (path, body = {}, ip = '10.0.0.1') => core.handle(state, { method: 'POST', path, body, ip, now: (t += 5000) });
  return { core, state, call };
}

async function studentWithVoucher(call, state, rewardId = 'cafe_cantina') {
  const reg = await call('/api/auth/register', {
    deviceId: 'ufrpe_dev_student_0001',
    email: 'lara.ramos@ufrpe.br',
    nickname: 'Lara Ramos',
    password: 'senha-forte-123'
  });
  await call('/api/auth/verify', { accountToken: reg.data.token, code: reg.data.devCode });
  state.accounts['lara.ramos@ufrpe.br'].pointsBalance = 2000;
  const red = await call('/api/rewards/redeem', { accountToken: reg.data.token, rewardId });
  assert.equal(red.status, 200);
  return { token: reg.data.token, code: red.data.redemption.code };
}

test('voucher codes are normalized from loose input', () => {
  assert.equal(normalizeVoucherCode('onde-ufrpe-ab12-cd34'), 'ONDE-UFRPE-AB12-CD34');
  assert.equal(normalizeVoucherCode('AB12 CD34'), 'ONDE-UFRPE-AB12-CD34');
  assert.equal(normalizeVoucherCode('xyz'), null);
});

test('partner flow: admin creates partner, partner checks and redeems once', async () => {
  const { state, call } = setup();
  const { token, code } = await studentWithVoucher(call, state);

  const anon = await call('/api/admin/partner/create', { name: 'Cantina CEGOE', rewardIds: ['cafe_cantina'] });
  assert.equal(anon.status, 403, 'only admins create partners');

  const created = await call('/api/admin/partner/create', { adminKey: ADMIN_KEY, name: 'Cantina CEGOE', rewardIds: ['cafe_cantina', 'nao_existe'] });
  assert.equal(created.status, 200);
  const pin = created.data.pin;
  assert.match(pin, /^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
  assert.deepEqual(created.data.partner.rewardIds, ['cafe_cantina']);
  assert.ok(!JSON.stringify(state.partners).includes(pin), 'PIN must be stored only as a hash');

  assert.equal((await call('/api/partner/login', { partnerPin: 'WRONG-PIN00' })).status, 401);
  const login = await call('/api/partner/login', { partnerPin: pin.toLowerCase() });
  assert.equal(login.data.partner.name, 'Cantina CEGOE');

  const check = await call('/api/partner/check', { partnerPin: pin, code: code.toLowerCase() });
  assert.equal(check.data.voucher.status, 'emitido');
  assert.equal(check.data.voucher.allowed, true);
  assert.equal(check.data.voucher.nickname, 'Lara Ramos');
  assert.equal(check.data.voucher.email, undefined, 'partners never see the student e-mail');

  const used = await call('/api/partner/redeem', { partnerPin: pin, code });
  assert.equal(used.status, 200);
  assert.equal(used.data.voucher.status, 'usado');
  assert.equal(used.data.voucher.usedByName, 'Cantina CEGOE');

  const again = await call('/api/partner/redeem', { partnerPin: pin, code });
  assert.equal(again.status, 409, 'a voucher can only be used once');

  const me = await call('/api/account/me', { accountToken: token });
  assert.equal(me.data.account.redemptions[0].status, 'usado', 'the student sees it as used');

  await call('/api/admin/partner/revoke', { adminKey: ADMIN_KEY, partnerId: created.data.partner.id });
  assert.equal((await call('/api/partner/login', { partnerPin: pin })).status, 401, 'revoked PIN stops working');
});

test('a partner cannot redeem voucher types it does not accept', async () => {
  const { state, call } = setup();
  const { code } = await studentWithVoucher(call, state, 'xerox_20');
  const created = await call('/api/admin/partner/create', { adminKey: ADMIN_KEY, name: 'Cantina', rewardIds: ['cafe_cantina'] });
  const r = await call('/api/partner/redeem', { partnerPin: created.data.pin, code });
  assert.equal(r.status, 403);
  assert.equal(state.vouchers[code].status, 'emitido');
});

test('vouchers issued before this feature are indexed on migration', () => {
  const core = createApiCore({ logger: { log() {}, error() {} } });
  const state = core.migrateState({
    accounts: {
      'a@ufrpe.br': {
        id: 'acc_a',
        email: 'a@ufrpe.br',
        nickname: 'Ana',
        redemptions: [
          { id: 'rd1', code: 'ONDE-UFRPE-AAAA-BBBB', rewardId: 'cafe_cantina', title: 'Café', redeemedAt: 1, status: 'voucher_emitido' },
          { id: 'rd2', code: 'ONDE-UFRPE-CCCC-DDDD', rewardId: 'selo_transrural', title: 'Selo', redeemedAt: 1, status: 'ativo' }
        ]
      }
    }
  });
  assert.ok(state.vouchers['ONDE-UFRPE-AAAA-BBBB']);
  assert.equal(state.vouchers['ONDE-UFRPE-CCCC-DDDD'], undefined, 'profile badges are not vouchers');
});

test('admin moderation: overview, delete report, block and unblock a device', async () => {
  const { state, call } = setup();
  const troll = 'ufrpe_troll_device_00000001';
  const s1 = await call('/api/sighting', { deviceId: troll, stopId: 'cegoe', note: 'spam' }, '10.0.0.9');
  await call('/api/alert', { deviceId: troll, kind: 'bloqueio' }, '10.0.0.9');
  await call('/api/sighting', { deviceId: 'ufrpe_honest_device_0001', stopId: 'reitoria' }, '10.0.0.8');

  assert.equal((await call('/api/admin/overview', {})).status, 403);
  const ov = await call('/api/admin/overview', { adminKey: ADMIN_KEY });
  assert.equal(ov.status, 200);
  assert.equal(ov.data.totals.activeSightings, 2);
  assert.ok(ov.data.daily.at(-1).sightings >= 2);
  assert.ok(ov.data.daily.at(-1).activeDevices >= 2);
  assert.ok(!JSON.stringify(ov.data).includes(troll), 'admin panel uses public IDs only');

  const del = await call('/api/admin/report/delete', { adminKey: ADMIN_KEY, kind: 'sighting', id: s1.data.sighting.id });
  assert.equal(del.status, 200);
  assert.equal(state.sightings.length, 1);

  const pid = publicIdFor(troll);
  const blk = await call('/api/admin/block', { adminKey: ADMIN_KEY, authorId: pid, reason: 'spam' });
  assert.equal(blk.status, 200);
  assert.equal(state.alerts.length, 0, 'blocking removes the device content');
  const tryAgain = await call('/api/sighting', { deviceId: troll, stopId: 'cegoe' }, '10.0.0.9');
  assert.equal(tryAgain.status, 403);

  await call('/api/admin/unblock', { adminKey: ADMIN_KEY, authorId: pid });
  const ok = await call('/api/sighting', { deviceId: troll, stopId: 'cegoe' }, '10.0.0.9');
  assert.equal(ok.status, 200);
});

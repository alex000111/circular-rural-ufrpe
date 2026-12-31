// Regression tests for the security / anti-abuse fixes (one test per vulnerability found in the audit).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { createCircularServer } from '../server.mjs';
import { createApiCore } from '../lib/core.mjs';
import { createNetlifyHandler } from '../netlify/functions/api.mjs';
import { publicIdFor, sha256Hex } from '../public/shared/pid.js';
import {
  prepareLoopRoute,
  pointAtDistance,
  validateBeaconFix,
  pickPrimaryBeacon,
  computeBusSnapshot
} from '../public/shared/geo-engine.js';

const quietLogger = { log() {}, error() {}, warn() {} };

async function withServer(fn, opts = {}) {
  const dataFile = path.join(os.tmpdir(), `onde-sec-${process.pid}-${crypto.randomBytes(4).toString('hex')}.json`);
  const app = createCircularServer({ dataFile, port: 0, logger: quietLogger, exposeDevCodes: true, ...opts });
  const addr = await app.start();
  const base = `http://127.0.0.1:${addr.port}`;
  const post = (p, body) =>
    fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async r => ({
      status: r.status,
      body: await r.json()
    }));
  try {
    await fn({ app, base, post, port: addr.port, dataFile });
  } finally {
    await app.stop();
    const dbBase = dataFile.replace(/\.json$/, '');
    for (const f of [dataFile, `${dbBase}.db`, `${dbBase}.db-wal`, `${dbBase}.db-shm`]) fs.rmSync(f, { force: true });
  }
}

function rawRequest(port, line) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1', () => sock.write(`${line}\r\nHost: x\r\nConnection: close\r\n\r\n`));
    let data = '';
    sock.on('data', d => (data += d));
    sock.on('end', () => resolve(data.split('\r\n')[0]));
    sock.on('error', reject);
  });
}

test('pure-JS SHA-256 matches node:crypto (same public IDs in browser and server)', () => {
  for (const s of ['', 'abc', 'ufrpe_0123456789ab', 'ção😀'.repeat(40), 'x'.repeat(1000)]) {
    assert.equal(sha256Hex(s), crypto.createHash('sha256').update(s).digest('hex'));
  }
  assert.match(publicIdFor('ufrpe_abc'), /^p[0-9a-f]{16}$/);
});

test('malformed URLs and path traversal never crash or leak files', async () => {
  await withServer(async ({ base, port }) => {
    assert.equal(await rawRequest(port, 'GET /%E0%A4%A HTTP/1.1'), 'HTTP/1.1 400 Bad Request');
    assert.equal(await rawRequest(port, 'GET /..%2f..%2fserver.mjs HTTP/1.1'), 'HTTP/1.1 404 Not Found');
    assert.equal(await rawRequest(port, 'GET /js/nao-existe.js HTTP/1.1'), 'HTTP/1.1 404 Not Found');
    const health = await fetch(`${base}/api/health`);
    assert.equal(health.status, 200, 'server must still be alive');
  });
});

test('demo simulator and global shift switch are admin-only', async () => {
  await withServer(async ({ app, post }) => {
    assert.equal((await post('/api/demo', { enabled: true })).status, 403);
    assert.equal((await post('/api/shift', { mode: 'night' })).status, 403);
    const demo = await post('/api/demo', { enabled: true, adminKey: app.adminKey });
    assert.equal(demo.status, 200);
    assert.equal(demo.body.snapshot.bus.source, 'demo');
    await post('/api/demo', { enabled: false, adminKey: app.adminKey });
  });
});

test('public snapshots never expose private device IDs; guests cannot hijack others', async () => {
  await withServer(async ({ base, post }) => {
    const victim = 'ufrpe_victim_device_secret_0001';
    const sight = await post('/api/sighting', { deviceId: victim, stopId: 'cegoe', status: 'parado' });
    await post('/api/onde', { deviceId: victim, stopId: 'cegoe' });
    await post('/api/alert', { deviceId: victim, kind: 'bloqueio', stopId: 'cegoe' });
    const snap = await fetch(`${base}/api/state`).then(r => r.text());
    assert.ok(!snap.includes(victim), 'raw deviceId leaked in /api/state');
    assert.ok(!JSON.stringify(sight.body).includes(victim));
    const parsed = JSON.parse(snap);
    assert.equal(parsed.sightings[0].authorId, publicIdFor(victim));
    assert.equal(parsed.sightings[0].ipKey, undefined);
  });
});

test('sybil farming: invented device IDs on one network cannot mint points or bury honest reports', async () => {
  await withServer(async ({ app, post }) => {
    const author = 'ufrpe_author_device_0001';
    const s = await post('/api/sighting', { deviceId: author, stopId: 'cegoe', status: 'parado' });
    for (let i = 0; i < 25; i++) {
      await post('/api/confirm', { deviceId: `ufrpe_fake_${String(i).padStart(4, '0')}`, sightingId: s.body.sighting.id });
    }
    const state = app.getState();
    assert.ok(state.contributors[author].xp <= 15 + 8, `author farmed ${state.contributors[author].xp} XP`);

    const honest = await post('/api/sighting', { deviceId: 'ufrpe_honest_device_01', stopId: 'reitoria', status: 'parado' });
    for (let i = 0; i < 8; i++) {
      await post('/api/dismiss', { deviceId: `ufrpe_troll_${String(i).padStart(4, '0')}`, sightingId: honest.body.sighting.id });
    }
    const after = app.getState();
    const snap = computeBusSnapshot(prepareLoopRoute(), after, Date.now());
    assert.ok(snap.sightings.some(x => x.id === honest.body.sighting.id), 'single-network trolls must not hide a report');
  });
});

test('daily XP cap per device stops scripted point farming', () => {
  const core = createApiCore({ logger: quietLogger });
  const state = core.migrateState(null);
  return (async () => {
    let total = 0;
    for (let i = 0; i < 40; i++) {
      const r = await core.handle(state, {
        method: 'POST',
        path: '/api/feedback',
        body: { deviceId: 'ufrpe_scripted_bot_01', crowding: 'tranquilo' },
        ip: '10.0.0.1',
        now: Date.now() + i * 5000
      });
      total += r.data.xpEarned || 0;
    }
    assert.equal(total, 150, `expected the guest daily cap (150), got ${total}`);
  })();
});

test('login brute force is locked out and sessions are stored hashed with expiry', async () => {
  await withServer(async ({ app, post }) => {
    const reg = await post('/api/auth/register', {
      deviceId: 'ufrpe_dev_login_0001',
      email: 'carla.souza@ufrpe.br',
      nickname: 'Carla Souza',
      password: 'senha-forte-123'
    });
    assert.equal(reg.status, 200);
    const codes = [];
    for (let i = 0; i < 6; i++) codes.push((await post('/api/auth/login', { email: 'carla.souza@ufrpe.br', password: `errada${i}` })).status);
    assert.deepEqual(codes, [401, 401, 401, 401, 401, 429]);
    const locked = await post('/api/auth/login', { email: 'carla.souza@ufrpe.br', password: 'senha-forte-123' });
    assert.equal(locked.status, 429, 'correct password must wait while locked');

    const state = app.getState();
    assert.ok(!Object.keys(state.sessions).includes(reg.body.token), 'raw token must not be a session key');
    const sess = Object.values(state.sessions)[0];
    assert.ok(sess.exp > Date.now() + 29 * 24 * 3600 * 1000);
  });
});

test('legacy plain-token sessions are migrated, hashed and expire', () => {
  const core = createApiCore({ logger: quietLogger });
  const state = core.migrateState({
    accounts: { 'a@b.com': { id: 'acc_1', email: 'a@b.com', nickname: 'Ana', deviceIds: [] } },
    sessions: { tok_legacy_123: 'a@b.com' }
  });
  const key = crypto.createHash('sha256').update('tok_legacy_123').digest('hex');
  assert.equal(state.sessions[key].email, 'a@b.com');
  assert.equal(state.accounts['a@b.com'].emailVerified, false);
  state.sessions[key].exp = Date.now() - 1;
  core.prune(state);
  assert.equal(Object.keys(state.sessions).length, 0);
});

test('partner vouchers need a verified e-mail; LGPD delete wipes the account', async () => {
  await withServer(async ({ app, post }) => {
    const reg = await post('/api/auth/register', {
      deviceId: 'ufrpe_dev_voucher_01',
      email: 'bruno.lima@ufrpe.br',
      nickname: 'Bruno Lima',
      password: 'senha-forte-123'
    });
    const token = reg.body.token;
    const st = app.getState();
    st.accounts['bruno.lima@ufrpe.br'].pointsBalance = 5000;
    const partner = (await import('../public/shared/geo-engine.js')).REWARDS_CATALOG.find(r => r.category !== 'comunidade');
    if (partner) {
      const blocked = await post('/api/rewards/redeem', { accountToken: token, rewardId: partner.id });
      assert.equal(blocked.status, 403);
      await post('/api/auth/verify', { accountToken: token, code: reg.body.devCode });
      const okRedeem = await post('/api/rewards/redeem', { accountToken: token, rewardId: partner.id });
      assert.equal(okRedeem.status, 200);
    }

    const wrong = await post('/api/account/delete', { accountToken: token, password: 'nao-e-essa' });
    assert.equal(wrong.status, 401);
    const del = await post('/api/account/delete', { accountToken: token, password: 'senha-forte-123' });
    assert.equal(del.status, 200);
    const after = app.getState();
    assert.equal(after.accounts['bruno.lima@ufrpe.br'], undefined);
    assert.equal(Object.values(after.sessions).filter(s => s.email === 'bruno.lima@ufrpe.br').length, 0);
    const me = await post('/api/account/me', { accountToken: token });
    assert.equal(me.body.authenticated, false);
  });
});

test('legacy short device IDs can be upgraded keeping guest points', async () => {
  await withServer(async ({ app, post }) => {
    const old = 'ufrpe_a1b2c3d4e5f6';
    await post('/api/sighting', { deviceId: old, stopId: 'cegoe' });
    const next = `ufrpe_${crypto.randomBytes(16).toString('hex')}`;
    const r = await post('/api/device/rotate', { deviceId: old, newDeviceId: next });
    assert.equal(r.status, 200);
    const st = app.getState();
    assert.equal(st.contributors[old], undefined);
    assert.equal(st.contributors[next].xp, 15);
  });
});

test('a GPS spoofer that verified first cannot lock out real riders', () => {
  const prepared = prepareLoopRoute();
  const now = Date.now();
  // Spoofer "verified" far away on the loop
  const fake = pointAtDistance(prepared, 200);
  const spoof = { deviceId: 'spoofer', lat: fake.lat, lng: fake.lng, s: 200, status: 'verified', demo: false, lastTs: now - 2000, fixes: 10 };
  // Two real riders on the actual bus, ~2 km away from the spoofer
  const riders = [];
  for (const id of ['rider_a', 'rider_b']) {
    let prev = null;
    for (let i = 0; i < 4; i++) {
      const p = pointAtDistance(prepared, 2200 + i * 60);
      const r = validateBeaconFix(prepared, prev, { deviceId: id, lat: p.lat, lng: p.lng, accuracy: 10 }, [spoof], now + i * 6000);
      assert.equal(r.accepted, true, `real rider must not be rejected (got ${r.status})`);
      prev = r.session;
    }
    assert.equal(prev.status, 'verified');
    riders.push(prev);
  }
  const primary = pickPrimaryBeacon(prepared, [spoof, ...riders], () => 1);
  assert.notEqual(primary.deviceId, 'spoofer', 'the larger agreeing cluster must win');
  assert.equal(primary.clusterSize, 2);
});

test('Netlify adapter: concurrent writes are never lost (ETag optimistic locking)', async () => {
  // Fake Blobs store with real compare-and-swap semantics and artificial latency
  let data = null;
  let etag = null;
  const store = {
    async getWithMetadata() {
      await new Promise(r => setTimeout(r, Math.random() * 5));
      return data ? { data: structuredClone(data), etag } : null;
    },
    async setJSON(_key, value, opts = {}) {
      await new Promise(r => setTimeout(r, Math.random() * 5));
      if (opts.onlyIfNew && data) return { modified: false };
      if (opts.onlyIfMatch && opts.onlyIfMatch !== etag) return { modified: false };
      data = structuredClone(value);
      etag = crypto.randomBytes(6).toString('hex');
      return { modified: true, etag };
    }
  };
  const handler = createNetlifyHandler({ getStore: async () => store });
  const req = (deviceId, ip) =>
    handler(
      new Request('https://onde.netlify.app/api/sighting', {
        method: 'POST',
        body: JSON.stringify({ deviceId, stopId: 'cegoe', status: 'passou' })
      }),
      { ip }
    );
  const responses = await Promise.all(Array.from({ length: 8 }, (_, i) => req(`ufrpe_concurrent_${i}`, `10.1.0.${i}`)));
  assert.ok(responses.every(r => r.status === 200), `statuses: ${responses.map(r => r.status)}`);
  assert.equal(data.sightings.length, 8, 'every concurrent report must be persisted');

  const demo = await handler(new Request('https://onde.netlify.app/api/demo', { method: 'POST', body: '{}' }), {});
  assert.equal(demo.status, 403);
});

test('mailer: Brevo is used when configured, with the expected request', async () => {
  const { createMailerFromEnv } = await import('../lib/mailer.mjs');
  assert.equal(createMailerFromEnv({}), null);
  assert.equal(createMailerFromEnv({ BREVO_API_KEY: 'k' }), null, 'sender e-mail is required');
  const mailer = createMailerFromEnv({ BREVO_API_KEY: 'xkeysib-test', ONDE_MAIL_FROM_EMAIL: 'remetente@ufrpe.br' });
  assert.equal(mailer.provider, 'brevo');
  const realFetch = globalThis.fetch;
  let captured;
  globalThis.fetch = async (url, init) => {
    captured = { url, init };
    return new Response('{"messageId":"x"}', { status: 201 });
  };
  try {
    await mailer.send({ to: 'aluno@ufrpe.br', subject: 'Código', text: '123456' });
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(captured.url, 'https://api.brevo.com/v3/smtp/email');
  assert.equal(captured.init.headers['api-key'], 'xkeysib-test');
  const body = JSON.parse(captured.init.body);
  assert.deepEqual(body.to, [{ email: 'aluno@ufrpe.br' }]);
  assert.equal(body.sender.email, 'remetente@ufrpe.br');
});

test('mailer: a Brevo key pasted with surrounding dashboard text is cleaned up', async () => {
  const { createMailerFromEnv } = await import('../lib/mailer.mjs');
  const mailer = createMailerFromEnv({ BREVO_API_KEY: 'Chave API → xkeysib-abc123-XYZ789 copiar para envio', ONDE_MAIL_FROM_EMAIL: 'a@b.com' }, { error() {} });
  const realFetch = globalThis.fetch;
  let headers;
  globalThis.fetch = async (_url, init) => {
    headers = init.headers;
    return new Response('{}', { status: 201 });
  };
  try {
    await mailer.send({ to: 'x@ufrpe.br', subject: 's', text: 't' });
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(headers['api-key'], 'xkeysib-abc123-XYZ789');
});

test('Netlify read model: GET serves the small blob (CDN-cacheable) and stays in sync after writes', async () => {
  const blobs = new Map(); // key -> { data, etag }
  const reads = [];
  const store = {
    async getWithMetadata(key) {
      reads.push(key);
      const b = blobs.get(key);
      return b ? { data: structuredClone(b.data), etag: b.etag } : null;
    },
    async setJSON(key, value, opts = {}) {
      const cur = blobs.get(key);
      if (opts.onlyIfNew && cur) return { modified: false };
      if (opts.onlyIfMatch && opts.onlyIfMatch !== cur?.etag) return { modified: false };
      const etag = crypto.randomBytes(6).toString('hex');
      blobs.set(key, { data: structuredClone(value), etag });
      return { modified: true, etag };
    }
  };
  const handler = createNetlifyHandler({ getStore: async () => store });
  const post = (deviceId, ip) =>
    handler(new Request('https://onde.netlify.app/api/sighting', { method: 'POST', body: JSON.stringify({ deviceId, stopId: 'cegoe' }) }), { ip });

  await Promise.all(Array.from({ length: 6 }, (_, i) => post(`ufrpe_readmodel_dev_${i}`, `10.2.0.${i}`)));
  const rm = blobs.get('readmodel').data;
  assert.equal(rm.data.sightings.length, 6, 'read model must contain every concurrent write');
  assert.equal(rm.rev, blobs.get('state').data.rev);
  assert.equal(rm.data.accounts, undefined, 'read model never carries accounts');
  assert.equal(rm.data.sessions, undefined);

  reads.length = 0;
  const res = await handler(new Request('https://onde.netlify.app/api/state'), {});
  const snap = await res.json();
  assert.deepEqual(reads, ['readmodel'], 'polling must not load the full state');
  assert.equal(snap.sightings.length, 6);
  assert.match(res.headers.get('Netlify-CDN-Cache-Control'), /max-age=3/);
  assert.equal(res.headers.get('Cache-Control'), 'no-store', 'browsers never cache it');
});

test('adaptive polling: fast only while the bus is live, slow when idle or off-hours', async () => {
  const { CircularSyncClient } = await import('../public/js/sync.js');
  const delay = (snap, pollFailures = 0) => CircularSyncClient.prototype.nextPollDelay.call({ pollFailures }, snap);
  assert.equal(delay({ bus: { source: 'gps' } }), 8_000);
  assert.equal(delay({ bus: { source: 'sighting' } }), 15_000);
  assert.equal(delay({ bus: { source: 'unknown' }, clock: { inOperatingWindow: true } }), 30_000);
  assert.equal(delay({ bus: { source: 'unknown' }, clock: { inOperatingWindow: false } }), 120_000);
  assert.equal(delay(null, 3), 32_000, 'errors back off');
  assert.equal(delay(null, 10), 60_000);
});

test('prototype pollution: reserved deviceId and partnerId keys are rejected cleanly', async () => {
  await withServer(async ({ app, post }) => {
    for (const bad of ['__proto__', 'constructor', 'toString', 'valueOf', 'prototype']) {
      const r = await post('/api/sighting', { deviceId: bad, stopId: 'cegoe', status: 'parado' });
      assert.equal(r.status, 400, `reserved deviceId ${bad} must be rejected`);
    }
    assert.equal(({}).xp, undefined, 'Object.prototype must never be polluted');
    const rev = await post('/api/admin/partner/revoke', { adminKey: app.adminKey, partnerId: 'toString' });
    assert.equal(rev.status, 404);
    assert.equal(Object.prototype.toString.active, undefined);
  });
});

test('blocked device cannot bypass ban via /api/device/rotate', async () => {
  await withServer(async ({ app, post }) => {
    const troll = 'ufrpe_troll_rotate_01';
    await post('/api/sighting', { deviceId: troll, stopId: 'cegoe', status: 'parado' });
    const blk = await post('/api/admin/block', { adminKey: app.adminKey, authorId: publicIdFor(troll), reason: 'spam' });
    assert.equal(blk.status, 200);
    const next = `ufrpe_${crypto.randomBytes(16).toString('hex')}`;
    const rot = await post('/api/device/rotate', { deviceId: troll, newDeviceId: next });
    assert.equal(rot.status, 403, 'blocked device must not rotate its ID');
  });
});

test('adminKey brute force is rate-limited and locked out on every admin route', async () => {
  await withServer(async ({ post }) => {
    const statuses = [];
    for (let i = 0; i < 6; i++) {
      statuses.push((await post('/api/admin/overview', { adminKey: `WRONG-KEY-${i}` })).status);
    }
    assert.ok(statuses.includes(429), `expected 429 lockout on repeated wrong adminKey, got ${statuses}`);
  });
});

test('Netlify adapter: ETag retry sends verification email exactly once after save succeeds', async () => {
  let data = null;
  let etag = null;
  let forcedConflicts = 2;
  const store = {
    async getWithMetadata() {
      return data ? { data: structuredClone(data), etag } : null;
    },
    async setJSON(key, value, opts = {}) {
      if (key === 'state' && forcedConflicts > 0) {
        forcedConflicts -= 1;
        return { modified: false };
      }
      if (opts.onlyIfMatch && opts.onlyIfMatch !== etag) return { modified: false };
      if (key === 'state') {
        data = structuredClone(value);
        etag = crypto.randomBytes(6).toString('hex');
      }
      return { modified: true, etag };
    }
  };
  let emailsSent = 0;
  const fakeMailer = {
    async send() {
      emailsSent += 1;
    }
  };
  const handler = createNetlifyHandler({ getStore: async () => store, mailer: fakeMailer });
  const resp = await handler(
    new Request('https://onde.netlify.app/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        deviceId: 'ufrpe_etag_mail_dev_01',
        email: 'lucas.silva@ufrpe.br',
        nickname: 'Lucas Silva',
        password: 'senha-forte-123'
      })
    }),
    { ip: '10.3.0.1' }
  );
  assert.equal(resp.status, 200);
  assert.equal(emailsSent, 1, 'email must only be sent once after persistence succeeds');
});

test('static file server enforces GET/HEAD and sends Content-Security-Policy', async () => {
  await withServer(async ({ base }) => {
    const postStatic = await fetch(`${base}/index.html`, { method: 'POST' });
    assert.equal(postStatic.status, 405);
    const headStatic = await fetch(`${base}/index.html`, { method: 'HEAD' });
    assert.equal(headStatic.status, 200);
    assert.equal(await headStatic.text(), '');
    assert.ok(headStatic.headers.get('content-security-policy')?.includes("default-src 'self'"));
  });
});

test('stationary GPS jitter cannot fake-verify beacon or bypass stall pause, and stopped GPS wait decays', () => {
  const prepared = prepareLoopRoute();
  const baseS = 600;
  const now = Date.now();
  let prev = null;
  // Simulate 8 fixes oscillating ±22m with 35m accuracy (stationary student in classroom near road)
  for (let i = 0; i < 8; i++) {
    const jitterS = baseS + (i % 2 === 0 ? 0 : 22);
    const pt = pointAtDistance(prepared, jitterS);
    const res = validateBeaconFix(prepared, prev, { deviceId: 'jitter_user', lat: pt.lat, lng: pt.lng, accuracy: 35 }, [], now + i * 20_000);
    assert.equal(res.accepted, true);
    prev = res.session;
  }
  assert.equal(prev.status, 'checking', 'stationary jitter must not reach verified status');

  // After > 5 min without leaving stationary anchor (off-stop), beacon must auto-pause
  const ptLate = pointAtDistance(prepared, baseS + 18);
  const paused = validateBeaconFix(prepared, prev, { deviceId: 'jitter_user', lat: ptLate.lat, lng: ptLate.lng, accuracy: 35 }, [], now + 6 * 60_000);
  assert.equal(paused.accepted, false);
  assert.equal(paused.status, 'paused');

  // Verified stopped GPS beacon computes remaining wait from lastMovedAt
  const cegoe = prepared.stops.find(s => s.id === 'cegoe');
  const snap = computeBusSnapshot(
    prepared,
    {
      beacons: [
        {
          deviceId: 'stopped_rider',
          lat: cegoe.lat,
          lng: cegoe.lng,
          s: cegoe.s,
          status: 'verified',
          demo: false,
          isStopped: true,
          speedKmh: 0,
          fixes: 5,
          lastTs: now - 5000,
          lastMovedAt: now - 7 * 60_000
        }
      ],
      sightings: [],
      ondePings: [],
      alerts: [],
      contributors: {}
    },
    now
  );
  assert.equal(snap.bus.source, 'gps');
  assert.equal(snap.bus.estWaitLeftMin, 3, 'remaining wait must reflect 7 min already waited out of 10 min');
});

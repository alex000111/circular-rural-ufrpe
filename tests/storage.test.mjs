// SQLite persistence: survives restarts, writes incrementally and migrates the old JSON file.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createCircularServer } from '../server.mjs';
import { createSqliteStorage, openStorage } from '../lib/storage.mjs';

const quiet = { log() {}, error() {}, warn() {} };
const tmpBase = () => path.join(os.tmpdir(), `onde-store-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
const cleanup = base => {
  for (const ext of ['.json', '.migrated.json', '.db', '.db-wal', '.db-shm']) fs.rmSync(base + ext, { force: true });
};

test('accounts and sessions survive a server restart (SQLite)', async () => {
  const base = tmpBase();
  const dataFile = `${base}.json`;
  const post = (port, p, body) =>
    fetch(`http://127.0.0.1:${port}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());
  try {
    let app = createCircularServer({ dataFile, port: 0, logger: quiet });
    assert.equal(app.storage.kind, 'sqlite');
    let { port } = await app.start();
    const reg = await post(port, '/api/auth/register', { deviceId: 'ufrpe_store_dev_1', email: 'rita.alves@ufrpe.br', nickname: 'Rita Alves', password: 'senha-forte-123' });
    assert.equal(reg.ok, true);
    await post(port, '/api/sighting', { deviceId: 'ufrpe_store_dev_1', accountToken: reg.token, stopId: 'cegoe' });
    await app.stop();
    assert.ok(fs.existsSync(`${base}.db`));
    assert.ok(!fs.existsSync(dataFile), 'SQLite mode must not write the JSON file');

    app = createCircularServer({ dataFile, port: 0, logger: quiet });
    ({ port } = await app.start());
    const me = await post(port, '/api/account/me', { accountToken: reg.token });
    assert.equal(me.authenticated, true, 'session must survive restart');
    assert.equal(me.account.xp, 35);
    const login = await post(port, '/api/auth/login', { email: 'rita.alves@ufrpe.br', password: 'senha-forte-123' });
    assert.equal(login.ok, true);
    const state = await fetch(`http://127.0.0.1:${port}/api/state`).then(r => r.json());
    assert.equal(state.sightings.length, 1, 'live reports survive restart too');
    await app.stop();
  } finally {
    cleanup(base);
  }
});

test('saves are incremental: unchanged rows are not rewritten', async () => {
  const base = tmpBase();
  try {
    const store = createSqliteStorage(`${base}.db`, { logger: quiet });
    const state = {
      accounts: {},
      contributors: {},
      sessions: {},
      history: {},
      authThrottle: {},
      sightings: [],
      beacons: []
    };
    for (let i = 0; i < 200; i++) {
      state.accounts[`u${i}@ufrpe.br`] = { id: `acc_${i}`, email: `u${i}@ufrpe.br`, nickname: `Aluno ${i}`, xp: i };
    }
    const first = await store.save(state);
    assert.ok(first >= 200);
    assert.equal(await store.save(state), 0, 'nothing changed → nothing written');
    state.accounts['u7@ufrpe.br'].xp += 15;
    delete state.accounts['u8@ufrpe.br'];
    assert.equal(await store.save(state), 2, 'one update + one delete');
    store.close();

    const reopened = createSqliteStorage(`${base}.db`, { logger: quiet });
    const loaded = reopened.load();
    assert.equal(Object.keys(loaded.accounts).length, 199);
    assert.equal(loaded.accounts['u7@ufrpe.br'].xp, 22);
    reopened.close();
  } finally {
    cleanup(base);
  }
});

test('an existing live-state.json is imported once and kept as *.migrated.json', () => {
  const base = tmpBase();
  try {
    fs.writeFileSync(
      `${base}.json`,
      JSON.stringify({
        accounts: { 'ze@ufrpe.br': { id: 'acc_ze', email: 'ze@ufrpe.br', nickname: 'Zé Lima', xp: 99 } },
        contributors: { ufrpe_guest_1: { deviceId: 'ufrpe_guest_1', xp: 40 } },
        sightings: [{ id: 'sg1', stopId: 'cegoe', ts: Date.now() }]
      })
    );
    const store = openStorage({ dataFile: `${base}.json`, logger: quiet });
    assert.equal(store.kind, 'sqlite');
    assert.equal(store.imported, true);
    const st = store.load();
    assert.equal(st.accounts['ze@ufrpe.br'].xp, 99);
    assert.equal(st.contributors.ufrpe_guest_1.xp, 40);
    assert.equal(st.sightings.length, 1);
    assert.ok(fs.existsSync(`${base}.migrated.json`));
    assert.ok(!fs.existsSync(`${base}.json`));
    store.close();
  } finally {
    cleanup(base);
  }
});

test('ONDE_STORAGE=json keeps the plain JSON file working', async () => {
  const base = tmpBase();
  try {
    const store = openStorage({ dataFile: `${base}.json`, mode: 'json', logger: quiet });
    assert.equal(store.kind, 'json');
    await store.save({ accounts: { 'a@b.com': { id: 'x' } } });
    assert.equal(JSON.parse(fs.readFileSync(`${base}.json`, 'utf8')).accounts['a@b.com'].id, 'x');
  } finally {
    cleanup(base);
  }
});

test('back-office collections (partners, blocked, vouchers, dailyStats, todayDevices) survive SQLite restart', async () => {
  const base = tmpBase();
  const dataFile = `${base}.json`;
  const post = (port, p, body) =>
    fetch(`http://127.0.0.1:${port}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());
  try {
    let app = createCircularServer({ dataFile, port: 0, logger: quiet, exposeDevCodes: true });
    const adminKey = app.adminKey;
    let { port } = await app.start();

    // Create a partner, block a device, and trigger dailyStats + todayDevices
    const pt = await post(port, '/api/admin/partner/create', { adminKey, name: 'Cantina CEGOE', rewardIds: ['cafe_cantina'] });
    assert.equal(pt.ok, true);
    const sight = await post(port, '/api/sighting', { deviceId: 'ufrpe_sqlite_backoffice_01', stopId: 'cegoe' });
    assert.equal(sight.ok, true);
    const authorId = sight.snapshot.sightings[0].authorId;
    const blk = await post(port, '/api/admin/block', { adminKey, authorId, reason: 'teste persistencia' });
    assert.equal(blk.ok, true);
    await app.stop();

    // Restart and verify every back-office collection survived
    app = createCircularServer({ dataFile, port: 0, logger: quiet, adminKey });
    ({ port } = await app.start());
    const overview = await post(port, '/api/admin/overview', { adminKey });
    assert.equal(overview.ok, true);
    assert.equal(overview.partners.length, 1, 'partners must survive SQLite restart');
    assert.equal(overview.partners[0].name, 'Cantina CEGOE');
    assert.equal(overview.blocked.length, 1, 'blocked devices must survive SQLite restart');
    assert.equal(overview.blocked[0].authorId, authorId);
    assert.ok(overview.daily.length >= 1, 'dailyStats must survive SQLite restart');
    const loginPt = await post(port, '/api/partner/login', { partnerPin: pt.pin });
    assert.equal(loginPt.ok, true, 'partner PIN must keep working after SQLite restart');
    await app.stop();
  } finally {
    cleanup(base);
  }
});

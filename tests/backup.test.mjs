// Backups: daily + manual, download and restore (Node server and Netlify adapter).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createCircularServer } from '../server.mjs';
import { createNetlifyHandler, runDailyBackup } from '../netlify/functions/api.mjs';
import { makeBackup, restoredState, KEEP_DAILY, ensureDailyBackup } from '../lib/backup.mjs';

const ADMIN_KEY = 'ADMIN-BACKUP-TEST-0123456789';
const quiet = { log() {}, error() {}, warn() {} };

test('backups never include login sessions; restore keeps current sessions', () => {
  const state = { accounts: { 'a@b.com': { id: 'acc_1' } }, sessions: { h: { email: 'a@b.com', exp: 1 } }, rev: 3 };
  const b = makeBackup(state, Date.now());
  assert.equal(b.state.sessions, undefined);
  assert.equal(b.counts.accounts, 1);
  const restored = restoredState({ sessions: { x: { email: 'z' } }, rev: 9 }, b);
  assert.deepEqual(Object.keys(restored.sessions), ['x']);
  assert.equal(restored.rev, 10);
  assert.throws(() => restoredState({}, { foo: 1 }), /inválido/);
});

test('daily backups are created once per day and only the last 14 are kept', async () => {
  const shelf = new Map();
  const s = {
    list: async () => [...shelf.keys()],
    get: async k => shelf.get(k),
    put: async (k, v) => void shelf.set(k, v),
    remove: async k => void shelf.delete(k)
  };
  const day = 24 * 3600 * 1000;
  const t0 = Date.parse('2026-12-01T12:00:00Z');
  for (let i = 0; i < 20; i++) await ensureDailyBackup(s, { accounts: {} }, t0 + i * day);
  assert.equal(await ensureDailyBackup(s, { accounts: {} }, t0 + 19 * day), null, 'same day → no duplicate');
  assert.equal(shelf.size, KEEP_DAILY);
});

test('Node server: admin creates, lists, downloads and restores a backup', async () => {
  const base = path.join(os.tmpdir(), `onde-bkp-${process.pid}-${crypto.randomBytes(3).toString('hex')}`);
  const dataFile = `${base}.json`;
  const app = createCircularServer({ dataFile, port: 0, adminKey: ADMIN_KEY, exposeDevCodes: true, logger: quiet, enableBackups: false });
  const { port } = await app.start();
  const post = (p, b) =>
    fetch(`http://127.0.0.1:${port}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then(async r => ({ status: r.status, body: await r.json() }));
  try {
    await post('/api/auth/register', { deviceId: 'ufrpe_bkp_dev_000001', email: 'joana.lins@ufrpe.br', nickname: 'Joana Lins', password: 'senha-forte-123' });
    assert.equal((await post('/api/admin/backup/create', {})).status, 403, 'admin only');

    const created = await post('/api/admin/backup/create', { adminKey: ADMIN_KEY });
    assert.equal(created.status, 200);
    const list = await post('/api/admin/backups', { adminKey: ADMIN_KEY });
    assert.equal(list.body.backups[0].counts.accounts, 1);

    const dl = await post('/api/admin/backup/download', { adminKey: ADMIN_KEY, key: created.body.key });
    assert.equal(dl.body.backup.format, 'onde-backup');
    assert.equal(dl.body.backup.state.sessions, undefined);
    assert.equal((await post('/api/admin/backup/download', { adminKey: ADMIN_KEY, key: '../../etc/passwd' })).status, 400);

    // Disaster: the account disappears… then the backup brings it back.
    delete app.getState().accounts['joana.lins@ufrpe.br'];
    const restore = await post('/api/admin/backup/restore', { adminKey: ADMIN_KEY, key: created.body.key });
    assert.equal(restore.status, 200);
    assert.ok(restore.body.safetyBackup.startsWith('manual/'), 'a safety backup is taken first');
    assert.ok(app.getState().accounts['joana.lins@ufrpe.br'], 'account restored');
    const login = await post('/api/auth/login', { email: 'joana.lins@ufrpe.br', password: 'senha-forte-123' });
    assert.equal(login.status, 200);
  } finally {
    await app.stop();
    fs.rmSync(path.join(path.dirname(dataFile), 'backups'), { recursive: true, force: true });
    for (const ext of ['.json', '.db', '.db-wal', '.db-shm']) fs.rmSync(base + ext, { force: true });
  }
});

test('Netlify: scheduled daily backup + restore through the admin route', async () => {
  const blobs = new Map();
  const store = {
    async getWithMetadata(key) {
      const b = blobs.get(key);
      return b ? { data: structuredClone(b.data), etag: b.etag } : null;
    },
    async setJSON(key, value, opts = {}) {
      const cur = blobs.get(key);
      if (opts.onlyIfNew && cur) return { modified: false };
      if (opts.onlyIfMatch && opts.onlyIfMatch !== cur?.etag) return { modified: false };
      blobs.set(key, { data: structuredClone(value), etag: crypto.randomBytes(4).toString('hex') });
      return { modified: true };
    }
  };
  const shelfMap = new Map();
  const shelf = {
    list: async () => [...shelfMap.keys()],
    get: async k => (shelfMap.has(k) ? structuredClone(shelfMap.get(k)) : null),
    put: async (k, v) => void shelfMap.set(k, structuredClone(v)),
    remove: async k => void shelfMap.delete(k)
  };
  const deps = { getStore: async () => store, getBackupShelf: async () => shelf };
  const handler = createNetlifyHandler(deps);
  const post = (p, b, ip = '10.9.0.1') => handler(new Request(`https://x.netlify.app${p}`, { method: 'POST', body: JSON.stringify(b) }), { ip }).then(async r => ({ status: r.status, body: await r.json() }));

  await post('/api/sighting', { deviceId: 'ufrpe_nf_bkp_dev_01', stopId: 'cegoe' });
  const key = await runDailyBackup(deps);
  assert.match(key, /^daily\/\d{4}-\d{2}-\d{2}$/);

  // wipe live data, then restore (env has no admin key here → use an admin account)
  const st = blobs.get('state').data;
  st.accounts['adm@ufrpe.br'] = { id: 'acc_adm', email: 'adm@ufrpe.br', nickname: 'Adm', role: 'admin', emailVerified: true, deviceIds: [] };
  const token = `tok_${crypto.randomBytes(8).toString('hex')}`;
  st.sessions[crypto.createHash('sha256').update(token).digest('hex')] = { email: 'adm@ufrpe.br', exp: Date.now() + 3600_000 };
  st.sightings = [];
  blobs.set('state', { data: st, etag: 'manual-edit' });

  assert.equal((await post('/api/admin/backup/restore', { key })).status, 403);
  const r = await post('/api/admin/backup/restore', { accountToken: token, key });
  assert.equal(r.status, 200);
  assert.equal(blobs.get('state').data.sightings.length, 1, 'state restored');
  assert.equal(blobs.get('readmodel').data.data.sightings.length, 1, 'read model refreshed after restore');
  assert.ok(blobs.get('state').data.sessions, 'sessions survive the restore');
});

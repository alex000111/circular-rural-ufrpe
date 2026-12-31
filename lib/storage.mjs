// Persistence for the Node server.
//
// Default: SQLite through the built-in `node:sqlite` module (Node ≥ 22.13, no npm dependency).
//   • WAL journal + one transaction per save → crash-safe, never a half-written file;
//   • incremental: only accounts / sessions / contributors that actually changed are written;
//   • queryable for the team, e.g.  sqlite3 data/live-state.db "select email, nickname from accounts"
// Fallback: the previous atomic JSON file, when node:sqlite is unavailable or ONDE_STORAGE=json.
// On first SQLite start, an existing live-state.json is imported and renamed to *.migrated.json.

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

/** Per-key collections stored as one row per entry (only changed rows are rewritten). */
const RECORD_COLLECTIONS = ['contributors', 'sessions', 'history', 'authThrottle', 'partners', 'vouchers', 'blocked', 'dailyStats'];
/** Small/ephemeral fields stored as one JSON value each. */
const KV_FIELDS = [
  'sightings',
  'beacons',
  'ondePings',
  'alerts',
  'feedbacks',
  'xpDaily',
  'todayDevices',
  'route',
  'shiftOverride',
  'demoActive',
  'serverSecret',
  'rev'
];

function loadSqlite() {
  // Hide the "SQLite is an experimental feature" warning on Node 22 without touching other warnings.
  const original = process.emitWarning;
  process.emitWarning = function (warning, ...args) {
    const text = typeof warning === 'string' ? warning : warning?.message;
    if (/SQLite is an experimental feature/i.test(String(text))) return;
    return original.call(this, warning, ...args);
  };
  try {
    return require('node:sqlite');
  } catch {
    return null;
  } finally {
    process.emitWarning = original;
  }
}

export function createJsonStorage(file, { logger = console } = {}) {
  return {
    kind: 'json',
    file,
    load() {
      try {
        if (file && fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch (err) {
        logger.error?.('[storage] JSON ilegível, iniciando vazio:', err.message);
      }
      return null;
    },
    async save(state) {
      if (!file) return;
      const tmp = `${file}.${process.pid}.tmp`;
      await fs.promises.mkdir(path.dirname(file), { recursive: true });
      await fs.promises.writeFile(tmp, JSON.stringify(state), { encoding: 'utf8', mode: 0o600 });
      await fs.promises.rename(tmp, file);
    },
    close() {}
  };
}

export function createSqliteStorage(dbFile, { legacyJsonFile = null, logger = console } = {}) {
  const sqlite = loadSqlite();
  if (!sqlite?.DatabaseSync) return null;

  fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  const db = new sqlite.DatabaseSync(dbFile);
  try {
    fs.chmodSync(dbFile, 0o600);
  } catch {
    /* ignore on filesystems without permissions */
  }
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS accounts (
      email      TEXT PRIMARY KEY,
      id         TEXT NOT NULL UNIQUE,
      nickname   TEXT NOT NULL,
      role       TEXT NOT NULL DEFAULT 'student',
      verified   INTEGER NOT NULL DEFAULT 0,
      xp         INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER,
      json       TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS records (
      collection TEXT NOT NULL,
      key        TEXT NOT NULL,
      json       TEXT NOT NULL,
      PRIMARY KEY (collection, key)
    );
    CREATE INDEX IF NOT EXISTS accounts_xp ON accounts (xp DESC);
  `);
  db.prepare(`INSERT OR IGNORE INTO meta (key, value) VALUES ('schema_version', '1')`).run();

  const q = {
    kvAll: db.prepare('SELECT key, json FROM kv'),
    kvPut: db.prepare('INSERT INTO kv (key, json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json'),
    accAll: db.prepare('SELECT email, json FROM accounts'),
    accPut: db.prepare(`INSERT INTO accounts (email, id, nickname, role, verified, xp, created_at, json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(email) DO UPDATE SET id = excluded.id, nickname = excluded.nickname, role = excluded.role,
        verified = excluded.verified, xp = excluded.xp, created_at = excluded.created_at, json = excluded.json`),
    accDel: db.prepare('DELETE FROM accounts WHERE email = ?'),
    recAll: db.prepare('SELECT collection, key, json FROM records'),
    recPut: db.prepare(`INSERT INTO records (collection, key, json) VALUES (?, ?, ?)
      ON CONFLICT(collection, key) DO UPDATE SET json = excluded.json`),
    recDel: db.prepare('DELETE FROM records WHERE collection = ? AND key = ?')
  };

  // What is currently on disk (serialized), so a save only writes the difference.
  const written = { kv: new Map(), accounts: new Map(), records: new Map() };
  const recKey = (c, k) => `${c}\u0000${k}`;

  function readAll() {
    const rows = q.accAll.all();
    const kvRows = q.kvAll.all();
    const recRows = q.recAll.all();
    if (!rows.length && !kvRows.length && !recRows.length) return null;
    const state = { accounts: {} };
    for (const c of RECORD_COLLECTIONS) state[c] = {};
    for (const r of kvRows) {
      state[r.key] = JSON.parse(r.json);
      written.kv.set(r.key, r.json);
    }
    for (const r of rows) {
      state.accounts[r.email] = JSON.parse(r.json);
      written.accounts.set(r.email, r.json);
    }
    for (const r of recRows) {
      if (!state[r.collection]) state[r.collection] = {};
      state[r.collection][r.key] = JSON.parse(r.json);
      written.records.set(recKey(r.collection, r.key), r.json);
    }
    return state;
  }

  function writeAll(state) {
    let changes = 0;
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const key of KV_FIELDS) {
        const json = JSON.stringify(state[key] ?? null);
        if (written.kv.get(key) !== json) {
          q.kvPut.run(key, json);
          written.kv.set(key, json);
          changes++;
        }
      }
      const accounts = state.accounts || {};
      for (const [email, acc] of Object.entries(accounts)) {
        const json = JSON.stringify(acc);
        if (written.accounts.get(email) !== json) {
          q.accPut.run(
            email,
            String(acc.id || email),
            String(acc.nickname || ''),
            String(acc.role || 'student'),
            acc.emailVerified ? 1 : 0,
            Math.round(Number(acc.xp) || 0),
            Number(acc.createdAt) || null,
            json
          );
          written.accounts.set(email, json);
          changes++;
        }
      }
      for (const email of [...written.accounts.keys()]) {
        if (!(email in accounts)) {
          q.accDel.run(email);
          written.accounts.delete(email);
          changes++;
        }
      }
      for (const c of RECORD_COLLECTIONS) {
        const coll = state[c] || {};
        for (const [k, v] of Object.entries(coll)) {
          const json = JSON.stringify(v);
          const rk = recKey(c, k);
          if (written.records.get(rk) !== json) {
            q.recPut.run(c, k, json);
            written.records.set(rk, json);
            changes++;
          }
        }
      }
      for (const rk of [...written.records.keys()]) {
        const [c, k] = rk.split('\u0000');
        if (!state[c] || !(k in state[c])) {
          q.recDel.run(c, k);
          written.records.delete(rk);
          changes++;
        }
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      // Forget the cache so the next save rewrites everything consistently.
      written.kv.clear();
      written.accounts.clear();
      written.records.clear();
      throw err;
    }
    return changes;
  }

  // One-time import of the legacy JSON file.
  let imported = false;
  let initial = readAll();
  if (!initial && legacyJsonFile && fs.existsSync(legacyJsonFile)) {
    try {
      const legacy = JSON.parse(fs.readFileSync(legacyJsonFile, 'utf8'));
      writeAll(legacy);
      fs.renameSync(legacyJsonFile, legacyJsonFile.replace(/\.json$/, '') + '.migrated.json');
      initial = readAll();
      imported = true;
      logger.log?.(`[storage] ${path.basename(legacyJsonFile)} importado para o SQLite (${path.basename(dbFile)}).`);
    } catch (err) {
      logger.error?.('[storage] falha ao importar o JSON antigo:', err.message);
    }
  }

  return {
    kind: 'sqlite',
    file: dbFile,
    imported,
    load: () => initial,
    async save(state) {
      return writeAll(state);
    },
    close() {
      try {
        db.close();
      } catch {
        /* already closed */
      }
    }
  };
}

/**
 * Picks the storage backend.
 * @param dataFile  legacy JSON path (also defines where the .db lives: same name, .db extension)
 * @param mode      'auto' (SQLite when available) | 'sqlite' | 'json'
 */
export function openStorage({ dataFile, mode = process.env.ONDE_STORAGE || 'auto', logger = console } = {}) {
  if (!dataFile) return createJsonStorage(null, { logger });
  if (mode !== 'json') {
    const dbFile = dataFile.replace(/\.json$/, '') + '.db';
    const sqliteStore = createSqliteStorage(dbFile, { legacyJsonFile: dataFile, logger });
    if (sqliteStore) return sqliteStore;
    if (mode === 'sqlite') throw new Error('node:sqlite indisponível: use Node.js 22.13+ ou ONDE_STORAGE=json.');
    logger.warn?.('[storage] node:sqlite indisponível neste Node.js — usando arquivo JSON.');
  }
  return createJsonStorage(dataFile, { logger });
}

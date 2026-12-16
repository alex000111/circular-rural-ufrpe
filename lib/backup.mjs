// Backups for Onde? — Circular UFRPE (shared by the Node server and the Netlify Function).
//
// A backup is a JSON copy of the full state WITHOUT login sessions. Adapters provide a tiny
// key/value "shelf" ({ list, get, put, remove }) — Netlify Blobs or the data/backups folder.
// Daily backups keep the last 14 days; manual/safety backups keep the last 10.

export const KEEP_DAILY = 14;
export const KEEP_MANUAL = 10;

const recifeDay = now => new Date(now - 3 * 3600 * 1000).toISOString().slice(0, 10);

export function makeBackup(state, now = Date.now(), reason = 'manual') {
  const { sessions, ...rest } = state;
  return {
    format: 'onde-backup',
    version: 1,
    reason,
    createdAt: now,
    rev: state.rev || 0,
    counts: {
      accounts: Object.keys(state.accounts || {}).length,
      vouchers: Object.keys(state.vouchers || {}).length,
      partners: Object.keys(state.partners || {}).length
    },
    state: structuredClone(rest)
  };
}

/** Returns the state to persist after restoring `backup`, keeping the current login sessions. */
export function restoredState(current, backup) {
  if (backup?.format !== 'onde-backup' || !backup.state || typeof backup.state !== 'object') {
    throw new Error('Arquivo de backup inválido.');
  }
  return { ...structuredClone(backup.state), sessions: current.sessions || {}, rev: (current.rev || 0) + 1 };
}

async function prune(shelf) {
  const keys = (await shelf.list()).sort();
  const daily = keys.filter(k => k.startsWith('daily/'));
  const manual = keys.filter(k => k.startsWith('manual/'));
  for (const k of daily.slice(0, Math.max(0, daily.length - KEEP_DAILY))) await shelf.remove(k);
  for (const k of manual.slice(0, Math.max(0, manual.length - KEEP_MANUAL))) await shelf.remove(k);
}

/** Creates today's daily backup if it does not exist yet. Returns the key or null. */
export async function ensureDailyBackup(shelf, state, now = Date.now()) {
  const key = `daily/${recifeDay(now)}`;
  const existing = await shelf.list();
  if (existing.includes(key)) return null;
  await shelf.put(key, makeBackup(state, now, 'diário'));
  await prune(shelf);
  return key;
}

export async function createManualBackup(shelf, state, now = Date.now(), reason = 'manual') {
  const key = `manual/${new Date(now).toISOString().replace(/[:.]/g, '-')}`;
  await shelf.put(key, makeBackup(state, now, reason));
  await prune(shelf);
  return key;
}

const validKey = key => typeof key === 'string' && /^(daily|manual)\/[0-9A-Za-z-]+$/.test(key);

/**
 * Admin backup routes. `isAdmin` must already be checked by the caller.
 * Returns { status, data, newState? } — the adapter persists newState when present.
 */
export async function handleBackupRoute({ path, body, state, shelf, now = Date.now() }) {
  if (path === '/api/admin/backups') {
    const keys = (await shelf.list()).sort().reverse();
    const items = [];
    for (const key of keys.slice(0, 30)) {
      const b = await shelf.get(key);
      if (b) items.push({ key, reason: b.reason, createdAt: b.createdAt, counts: b.counts || {} });
    }
    return { status: 200, data: { ok: true, backups: items } };
  }
  if (path === '/api/admin/backup/create') {
    const key = await createManualBackup(shelf, state, now, 'manual');
    return { status: 200, data: { ok: true, key } };
  }
  if (path === '/api/admin/backup/download') {
    if (!validKey(body.key)) return { status: 400, data: { error: 'Backup inválido.' } };
    const b = await shelf.get(body.key);
    if (!b) return { status: 404, data: { error: 'Backup não encontrado.' } };
    return { status: 200, data: { ok: true, backup: b } };
  }
  if (path === '/api/admin/backup/restore') {
    if (!validKey(body.key)) return { status: 400, data: { error: 'Backup inválido.' } };
    const b = await shelf.get(body.key);
    if (!b) return { status: 404, data: { error: 'Backup não encontrado.' } };
    const safetyKey = await createManualBackup(shelf, state, now, 'antes de restaurar');
    const newState = restoredState(state, b);
    return { status: 200, data: { ok: true, restored: body.key, safetyBackup: safetyKey }, newState };
  }
  return null;
}

/** Folder-based shelf for the Node server (one JSON file per backup). */
export function createFolderShelf(dir, fsp, path) {
  const file = key => path.join(dir, `${key.replace('/', '__')}.json`);
  return {
    async list() {
      try {
        const names = await fsp.readdir(dir);
        return names.filter(n => n.endsWith('.json')).map(n => n.slice(0, -5).replace('__', '/'));
      } catch {
        return [];
      }
    },
    async get(key) {
      try {
        return JSON.parse(await fsp.readFile(file(key), 'utf8'));
      } catch {
        return null;
      }
    },
    async put(key, value) {
      await fsp.mkdir(dir, { recursive: true });
      await fsp.writeFile(file(key), JSON.stringify(value), { encoding: 'utf8', mode: 0o600 });
    },
    async remove(key) {
      await fsp.rm(file(key), { force: true });
    }
  };
}

/** Netlify Blobs shelf. */
export function createBlobShelf(store) {
  return {
    async list() {
      const res = await store.list();
      return (res?.blobs || []).map(b => b.key);
    },
    get: key => store.get(key, { type: 'json' }),
    put: (key, value) => store.setJSON(key, value),
    remove: key => store.delete(key)
  };
}

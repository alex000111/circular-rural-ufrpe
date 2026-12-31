// Netlify Functions adapter for Onde? — Circular UFRPE.
// Same rules as the Node server (lib/core.mjs). State lives in Netlify Blobs and every write is an
// optimistic, ETag-conditional update, so concurrent requests can no longer overwrite each other.
//
// Two blobs:
//  • "state"     — everything (accounts, sessions, vouchers…), read+written by POST requests;
//  • "readmodel" — only what the live map needs (reports, GPS, leaderboard, route), kept in sync after
//                  every write. GET /api/state (the polling traffic) reads just this small blob and the
//                  answer is cached a few seconds on Netlify's CDN, so most polls never run the function.

import { createApiCore, createLimiter } from '../../lib/core.mjs';
import { createMailerFromEnv } from '../../lib/mailer.mjs';
import { createBlobShelf, createManualBackup, ensureDailyBackup, handleBackupRoute } from '../../lib/backup.mjs';

const STORE_NAME = 'circular-ufrpe-live';
const BACKUP_STORE_NAME = 'circular-ufrpe-backups';
const STATE_KEY = 'state';
const READMODEL_KEY = 'readmodel';
const READMODEL_FIELDS = ['sightings', 'beacons', 'ondePings', 'alerts', 'feedbacks', 'contributors', 'history', 'route', 'shiftOverride', 'demoActive', 'blocked'];
const CDN_CACHE = 'public, durable, max-age=3, stale-while-revalidate=5';
const MAX_ATTEMPTS = 5;

const limiter = createLimiter(); // best-effort per warm instance; persistent throttles live in the state
const core = createApiCore({
  adminKey: process.env.ONDE_ADMIN_KEY || '',
  adminEmails: process.env.ONDE_ADMIN_EMAILS || '',
  mailer: createMailerFromEnv(),
  limiter
});

let memoryState = null; // only used when Netlify Blobs is unavailable (local experiments)
let memoryReadmodel = null;
let blobsModule;

async function defaultStore() {
  if (blobsModule === undefined) {
    try {
      blobsModule = await import('@netlify/blobs');
    } catch {
      blobsModule = null;
    }
  }
  if (!blobsModule) return null;
  try {
    return blobsModule.getStore({ name: STORE_NAME, consistency: 'strong' });
  } catch {
    console.warn('[onde] Netlify Blobs indisponível neste ambiente — usando memória (os dados NÃO persistem).');
    return null;
  }
}

async function defaultBackupShelf() {
  await defaultStore(); // loads the module
  if (!blobsModule) return memoryShelf();
  try {
    return createBlobShelf(blobsModule.getStore({ name: BACKUP_STORE_NAME, consistency: 'strong' }));
  } catch {
    return memoryShelf();
  }
}

const memoryBackups = new Map();
function memoryShelf() {
  return {
    list: async () => [...memoryBackups.keys()],
    get: async key => (memoryBackups.has(key) ? structuredClone(memoryBackups.get(key)) : null),
    put: async (key, v) => void memoryBackups.set(key, structuredClone(v)),
    remove: async key => void memoryBackups.delete(key)
  };
}

async function load(store) {
  if (!store) return { state: core.migrateState(memoryState && structuredClone(memoryState)), etag: null };
  const entry = await store.getWithMetadata(STATE_KEY, { type: 'json', consistency: 'strong' });
  return { state: core.migrateState(entry?.data || null), etag: entry?.etag || null };
}

async function save(store, state, etag) {
  if (!store) {
    memoryState = state;
    return true;
  }
  const res = await store.setJSON(STATE_KEY, state, etag ? { onlyIfMatch: etag } : { onlyIfNew: true });
  return Boolean(res?.modified);
}

export function readmodelOf(state) {
  const data = {};
  for (const k of READMODEL_FIELDS) data[k] = state[k];
  return { rev: state.rev || 0, data };
}

/** Writes the read model unless a newer revision is already stored (compare-and-swap loop). */
async function publishReadmodel(store, state) {
  const next = readmodelOf(state);
  if (!store) {
    if (!memoryReadmodel || memoryReadmodel.rev <= next.rev) memoryReadmodel = next;
    return;
  }
  for (let i = 0; i < 4; i++) {
    const cur = await store.getWithMetadata(READMODEL_KEY, { type: 'json', consistency: 'strong' });
    if (cur?.data && (cur.data.rev || 0) >= next.rev) return;
    const res = await store.setJSON(READMODEL_KEY, next, cur?.etag ? { onlyIfMatch: cur.etag } : { onlyIfNew: true });
    if (res?.modified) return;
  }
}

async function loadReadmodel(store) {
  if (!store) return memoryReadmodel;
  const entry = await store.getWithMetadata(READMODEL_KEY, { type: 'json' });
  return entry?.data || null;
}

const allowedOriginSet = new Set(
  String(process.env.ONDE_ALLOWED_ORIGINS || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
);

function corsHeaders(req) {
  if (!allowedOriginSet.size) return { 'Access-Control-Allow-Origin': '*' };
  const origin = req?.headers?.get?.('origin') || '';
  return origin && allowedOriginSet.has(origin) ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {};
}

function json(data, status = 200, extraHeaders = {}, req = null) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...corsHeaders(req),
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders
    }
  });
}

/** Builds the request handler; tests inject fake Blobs stores (anything with getWithMetadata/setJSON). */
export function createNetlifyHandler({ getStore = defaultStore, getBackupShelf = defaultBackupShelf, mailer } = {}) {
  const activeCore = mailer !== undefined
    ? createApiCore({
        adminKey: process.env.ONDE_ADMIN_KEY || '',
        adminEmails: process.env.ONDE_ADMIN_EMAILS || '',
        mailer,
        limiter: createLimiter()
      })
    : core;
  return (req, context) => handleRequest(req, context, getStore, getBackupShelf, activeCore);
}

export default createNetlifyHandler();

/** Used by the scheduled function netlify/functions/backup-daily.mjs. */
export async function runDailyBackup({ getStore = defaultStore, getBackupShelf = defaultBackupShelf } = {}) {
  const store = await getStore();
  const { state } = await load(store);
  return ensureDailyBackup(await getBackupShelf(), state);
}

async function handleRequest(req, context, getStore, getBackupShelf, activeCore = core) {
  const url = new URL(req.url);
  const path = `/api${url.pathname.replace(/^\/(\.netlify\/functions\/api|api)/, '') || '/'}`.replace(/\/$/, '') || '/api';

  if (req.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        ...corsHeaders(req),
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '86400'
      }
    });
  }
  if (path === '/api/stream') {
    // Serverless functions can't hold SSE connections. HTTP 204 tells EventSource to stop reconnecting
    // (no console error spam); the app then falls back to polling automatically.
    return new Response(null, { status: 204, headers: corsHeaders(req) });
  }

  let body = {};
  if (req.method === 'POST') {
    const text = await req.text();
    if (Buffer.byteLength(text, 'utf8') > 64 * 1024) return json({ error: 'Payload too large' }, 413, {}, req);
    try {
      body = text.trim() ? JSON.parse(text) : {};
    } catch {
      return json({ error: 'JSON inválido' }, 400, {}, req);
    }
  }

  const ip = context?.ip || req.headers.get('x-nf-client-connection-ip') || '';
  const store = await getStore();

  // Admin backups (list / create / download / restore)
  if (req.method === 'POST' && path.startsWith('/api/admin/backup')) {
    const shelf = await getBackupShelf();
    let safetyBackupKey = null;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const { state, etag } = await load(store);
      const adminCheck = activeCore.checkAdminRequest(state, body, { ip, skipRateLimits: attempt > 0 });
      if (adminCheck.errorReply) {
        if (adminCheck.errorReply.mutated) {
          state.rev = (state.rev || 0) + 1;
          await save(store, state, etag);
        }
        return json(adminCheck.errorReply.data, adminCheck.errorReply.status, {}, req);
      }
      if (!adminCheck.isAdmin) return json({ error: 'Acesso restrito a administradores.' }, 403, {}, req);
      // Take the pre-restore safety backup ONCE outside retry conflicts so we never create duplicates.
      if (path === '/api/admin/backup/restore' && !safetyBackupKey) {
        const targetExists = typeof body.key === 'string' && /^(daily|manual)\/[0-9A-Za-z-]+$/.test(body.key) && (await shelf.get(body.key));
        if (targetExists) {
          safetyBackupKey = await createManualBackup(shelf, state, Date.now(), 'antes de restaurar');
        }
      }
      const out = await handleBackupRoute({ path, body, state, shelf, safetyBackupKey });
      if (!out) return json({ error: 'Endpoint não encontrado.' }, 404, {}, req);
      if (!out.newState) return json(out.data, out.status, {}, req);
      const next = activeCore.migrateState(out.newState);
      next.rev = (state.rev || 0) + 1;
      if (await save(store, next, etag)) {
        await publishReadmodel(store, next);
        return json(out.data, out.status, {}, req);
      }
      await new Promise(r => setTimeout(r, 30 + Math.random() * 90 * (attempt + 1)));
    }
    return json({ error: 'Servidor ocupado, tente novamente.' }, 503, {}, req);
  }

  // Fast path for the polling traffic: small blob + short CDN cache (browser still never caches).
  if (req.method === 'GET' && (path === '/api/state' || path === '/api/health')) {
    if (path === '/api/health') return json({ ok: true, service: 'circular-rural-ufrpe', now: Date.now() }, 200, {}, req);
    let rm = await loadReadmodel(store);
    if (!rm) {
      const { state } = await load(store); // first run after deploy: build it from the full state
      rm = readmodelOf(state);
      if (state.rev) await publishReadmodel(store, state);
    }
    const light = activeCore.migrateState(structuredClone(rm.data));
    const result = await activeCore.handle(light, { method: 'GET', path, body: {}, ip, now: Date.now(), query: url.searchParams });
    return json(
      result.data,
      result.status,
      {
        'Netlify-CDN-Cache-Control': CDN_CACHE,
        'Netlify-Vary': 'query=shift|since'
      },
      req
    );
  }

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const { state, etag } = await load(store);
    const result = await activeCore.handle(state, {
      method: req.method,
      path,
      body,
      ip,
      now: Date.now(),
      query: url.searchParams,
      skipRateLimits: attempt > 0,
      deferEffects: true
    });

    if (result.effect === 'demo:on' || result.effect === 'demo:off') {
      return json({ error: 'O simulador ao vivo só funciona no servidor Node (npm start).' }, 501, {}, req);
    }
    if (!result.mutated) return json(result.data, result.status, {}, req);
    state.rev = (state.rev || 0) + 1;
    if (await save(store, state, etag)) {
      if (result.afterSave) {
        try {
          const delivered = await result.afterSave();
          if (Object.prototype.hasOwnProperty.call(result.data || {}, 'verificationEmailSent')) {
            result.data.verificationEmailSent = Boolean(delivered);
          }
        } catch (err) {
          console.error('[onde] falha ao executar efeito pós-save:', err?.message || err);
        }
      }
      if (result.publicMutated !== false) {
        try {
          await publishReadmodel(store, state);
        } catch (err) {
          console.error('[onde] falha ao atualizar o readmodel:', err?.message || err);
        }
      }
      return json(result.data, result.status, {}, req);
    }
    // Someone else wrote in between: reload the fresh state and apply this request again.
    await new Promise(r => setTimeout(r, 30 + Math.random() * 90 * (attempt + 1)));
  }
  return json({ error: 'Servidor ocupado, tente novamente.' }, 503, {}, req);
}

export const config = { path: ['/api/*'] };

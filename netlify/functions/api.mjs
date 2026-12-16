// Netlify Functions adapter for Onde? — Circular UFRPE.
// Same rules as the Node server (lib/core.mjs). State lives in Netlify Blobs and every write is an
// optimistic, ETag-conditional update, so concurrent requests can no longer overwrite each other.

import { createApiCore, createLimiter } from '../../lib/core.mjs';
import { createMailerFromEnv } from '../../lib/mailer.mjs';

const STORE_NAME = 'circular-ufrpe-live';
const STATE_KEY = 'state';
const MAX_ATTEMPTS = 5;

const limiter = createLimiter(); // best-effort per warm instance; persistent throttles live in the state
const core = createApiCore({
  adminKey: process.env.ONDE_ADMIN_KEY || '',
  adminEmails: process.env.ONDE_ADMIN_EMAILS || '',
  mailer: createMailerFromEnv(),
  limiter
});

let memoryState = null; // only used when Netlify Blobs is unavailable (local experiments)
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

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
      'X-Content-Type-Options': 'nosniff'
    }
  });
}

/** Builds the request handler; tests inject a fake Blobs store (anything with getWithMetadata/setJSON). */
export function createNetlifyHandler({ getStore = defaultStore } = {}) {
  return (req, context) => handleRequest(req, context, getStore);
}

export default createNetlifyHandler();

async function handleRequest(req, context, getStore) {
  const url = new URL(req.url);
  const path = `/api${url.pathname.replace(/^\/(\.netlify\/functions\/api|api)/, '') || '/'}`.replace(/\/$/, '') || '/api';

  if (req.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '86400'
      }
    });
  }
  if (path === '/api/stream') {
    // Serverless functions can't hold SSE connections. HTTP 204 tells EventSource to stop reconnecting
    // (no console error spam); the app then falls back to polling automatically.
    return new Response(null, { status: 204, headers: { 'Access-Control-Allow-Origin': '*' } });
  }

  let body = {};
  if (req.method === 'POST') {
    const text = await req.text();
    if (text.length > 64 * 1024) return json({ error: 'Payload too large' }, 413);
    try {
      body = text.trim() ? JSON.parse(text) : {};
    } catch {
      return json({ error: 'JSON inválido' }, 400);
    }
  }

  const ip = context?.ip || req.headers.get('x-nf-client-connection-ip') || '';
  const store = await getStore();

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const { state, etag } = await load(store);
    const result = await core.handle(state, { method: req.method, path, body, ip, now: Date.now(), query: url.searchParams, skipRateLimits: attempt > 0 });

    if (result.effect === 'demo:on' || result.effect === 'demo:off') {
      return json({ error: 'O simulador ao vivo só funciona no servidor Node (npm start).' }, 501);
    }
    if (!result.mutated) return json(result.data, result.status);
    if (await save(store, state, etag)) return json(result.data, result.status);
    // Someone else wrote in between: reload the fresh state and apply this request again.
    await new Promise(r => setTimeout(r, 30 + Math.random() * 90 * (attempt + 1)));
  }
  return json({ error: 'Servidor ocupado, tente novamente.' }, 503);
}

export const config = { path: ['/api/*'] };

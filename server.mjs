// Zero-dependency realtime HTTP + SSE server for Onde? — Circular UFRPE (Campus Dois Irmãos)
// Run with: node server.mjs (default http://localhost:3456)
//
// All API rules live in lib/core.mjs (shared with the Netlify Function). This file only handles
// HTTP, static files, Server-Sent Events, the demo simulator loop and persistence to data/.

import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { pointAtDistance, validateBeaconFix } from './public/shared/geo-engine.js';
import { createApiCore } from './lib/core.mjs';
import { createMailerFromEnv } from './lib/mailer.mjs';
import { openStorage } from './lib/storage.mjs';
import { createFolderShelf, ensureDailyBackup, handleBackupRoute } from './lib/backup.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = path.join(__dirname, 'data');
const STATE_FILE = path.join(DATA_DIR, 'live-state.json');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8'
};

const CSP_POLICY = [
  "default-src 'self'",
  "script-src 'self' https://vlibras.gov.br https://cdn.jsdelivr.net",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://vlibras.gov.br",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: blob: https://*.tile.openstreetmap.org https://vlibras.gov.br",
  "connect-src 'self' https: http://localhost:* http://127.0.0.1:*",
  "frame-src 'self' https://vlibras.gov.br",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'self'"
].join('; ');

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'geolocation=(self), camera=(), microphone=()',
  'X-Frame-Options': 'SAMEORIGIN',
  'Content-Security-Policy': CSP_POLICY
};

function resolveCorsOrigin(reqOrigin, allowedList) {
  if (!allowedList.size) return '*';
  if (reqOrigin && allowedList.has(reqOrigin)) return reqOrigin;
  return null;
}

export function createCircularServer({
  dataFile = STATE_FILE,
  adminKey = process.env.ONDE_ADMIN_KEY || '',
  adminEmails = process.env.ONDE_ADMIN_EMAILS || '',
  port = Number(process.env.PORT || 3456),
  // Behind a platform proxy every request comes from the proxy's IP; read X-Forwarded-For instead.
  // Auto-enabled on well-known hosts (Render, Railway, Fly.io, Heroku, Koyeb); ONDE_TRUST_PROXY=0/1 overrides.
  trustProxy = process.env.ONDE_TRUST_PROXY
    ? process.env.ONDE_TRUST_PROXY === '1'
    : Boolean(process.env.RENDER || process.env.RAILWAY_ENVIRONMENT || process.env.FLY_APP_NAME || process.env.DYNO || process.env.KOYEB_SERVICE_NAME),
  mailer = createMailerFromEnv(),
  exposeDevCodes = false,
  logger = console,
  storageMode = process.env.ONDE_STORAGE || 'auto', // 'auto' (SQLite when available) | 'sqlite' | 'json'
  enableBackups = true,
  allowedOrigins = process.env.ONDE_ALLOWED_ORIGINS || '',
  // Kept for backwards compatibility with older callers; route edits now live in the data file.
  persistRouteFile: _persistRouteFile,
  routeFile: _routeFile
} = {}) {
  const allowedOriginSet = new Set(
    String(allowedOrigins || '')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean)
  );
  function resolveAdminKey() {
    if (adminKey && String(adminKey).trim()) return String(adminKey).trim();
    if (!dataFile) return `ADMIN-${crypto.randomBytes(12).toString('hex').toUpperCase()}`;
    const keyFile = path.join(path.dirname(dataFile), 'admin.key');
    try {
      if (fs.existsSync(keyFile)) {
        const saved = fs.readFileSync(keyFile, 'utf8').trim();
        if (saved.length >= 16) return saved;
      }
      fs.mkdirSync(path.dirname(keyFile), { recursive: true });
      const generated = `ADMIN-${crypto.randomBytes(12).toString('hex').toUpperCase()}`;
      fs.writeFileSync(keyFile, `${generated}\n`, { encoding: 'utf8', mode: 0o600 });
      return generated;
    } catch {
      return `ADMIN-${crypto.randomBytes(12).toString('hex').toUpperCase()}`;
    }
  }

  const serverAdminKey = resolveAdminKey();
  const core = createApiCore({ adminKey: serverAdminKey, adminEmails, mailer, exposeDevCodes, logger });
  const storage = openStorage({ dataFile, mode: storageMode, logger });
  let state = core.migrateState(storage.load());
  const sseClients = new Set();

  // ── Persistence: debounced (≤ 4 saves/s), incremental on SQLite, atomic on JSON ──
  let saveTimer = null;
  let saving = Promise.resolve();
  async function writeNow() {
    try {
      await storage.save(state);
    } catch (err) {
      logger.error?.('[state] falha ao salvar:', err.message);
    }
  }
  function scheduleSave() {
    if (!dataFile || saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      saving = saving.then(writeNow);
    }, 250);
  }
  async function flushSave() {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
      saving = saving.then(writeNow);
    }
    await saving;
  }

  // ── Realtime (SSE) ──
  function dropSseClient(client) {
    if (client.keepAlive) clearInterval(client.keepAlive);
    client.keepAlive = null;
    sseClients.delete(client);
  }

  function broadcast() {
    if (sseClients.size === 0) return;
    const full = core.snapshot(state);
    const fullPayload = `event: state\ndata: ${JSON.stringify(full)}\n\n`;
    const slimPayload = `event: state\ndata: ${JSON.stringify(core.slimSnapshot(full))}\n\n`;
    for (const client of sseClients) {
      if (client.res.writableEnded || client.res.destroyed) {
        dropSseClient(client);
        continue;
      }
      // Drop stalled slow consumers rather than letting buffers grow unbounded.
      if ((client.res.writableLength || 0) > 256 * 1024) {
        dropSseClient(client);
        try {
          client.res.destroy();
        } catch {
          /* ignore */
        }
        continue;
      }
      try {
        // Static parts (route geometry, stops, catalog) are only re-sent when the route changes.
        client.res.write(client.routeVersion === full.route.version ? slimPayload : fullPayload);
        client.routeVersion = full.route.version;
      } catch {
        dropSseClient(client);
      }
    }
  }

  // ── Demo simulator (admin-only toggle) ──
  let demoInterval = null;
  let demoS = 0;
  let demoStopIndex = 0;
  let demoPauseTicks = 0;

  function stopDemo() {
    if (demoInterval) clearInterval(demoInterval);
    demoInterval = null;
    state.demoActive = false;
    state.beacons = state.beacons.filter(b => !b.demo);
    scheduleSave();
    broadcast();
  }

  function startDemo() {
    if (demoInterval) clearInterval(demoInterval);
    state.demoActive = true;
    const initCtx = core.activeContext(state, Date.now());
    demoStopIndex = Math.min(1, initCtx.prepared.stops.length - 1);
    demoS = initCtx.prepared.stops[demoStopIndex]?.s || 0;
    demoPauseTicks = 4;

    const tick = () => {
      const now = Date.now();
      const ctx = core.activeContext(state, now);
      const stops = ctx.prepared.stops;
      let isStopped = false;
      let dwellRemainingSec = 0;
      if (demoPauseTicks > 0) {
        isStopped = true;
        dwellRemainingSec = demoPauseTicks * 3;
        demoPauseTicks -= 1;
      } else {
        const nextStopIdx = (demoStopIndex + 1) % stops.length;
        const targetS = stops[nextStopIdx].s;
        const len = ctx.prepared.length;
        const distToNext = (((targetS - demoS) % len) + len) % len;
        if (distToNext <= 45) {
          demoS = targetS;
          demoStopIndex = nextStopIdx;
          demoPauseTicks = 4;
          isStopped = true;
          dwellRemainingSec = demoPauseTicks * 3;
        } else {
          demoS = (demoS + 42) % len;
        }
      }
      const pt = pointAtDistance(ctx.prepared, demoS);
      const prev = state.beacons.find(b => b.deviceId === 'demo_sim_bus');
      const res = validateBeaconFix(
        ctx.prepared,
        prev,
        { deviceId: 'demo_sim_bus', nickname: 'Simulador Piloto', lat: pt.lat, lng: pt.lng, accuracy: 8, demo: true, isStopped, dwellRemainingSec },
        [],
        now
      );
      if (res.accepted) {
        state.beacons = state.beacons.filter(b => b.deviceId !== 'demo_sim_bus');
        state.beacons.push(res.session);
      }
      broadcast();
    };
    tick();
    demoInterval = setInterval(tick, 3000);
    scheduleSave();
  }

  if (state.demoActive) startDemo();

  // ── Daily backups (data/backups/, last 14 days) ──
  const backupShelf = dataFile ? createFolderShelf(path.join(path.dirname(dataFile), 'backups'), fsp, path) : null;
  const runDailyBackup = () =>
    backupShelf ? ensureDailyBackup(backupShelf, state).catch(err => logger.error?.('[backup] falha:', err.message)) : null;
  const backupTimer = backupShelf && enableBackups ? setInterval(runDailyBackup, 60 * 60 * 1000) : null;
  backupTimer?.unref?.();
  const firstBackup = backupShelf && enableBackups ? setTimeout(runDailyBackup, 30 * 1000) : null;
  firstBackup?.unref?.();

  // ── HTTP helpers ──
  function corsHeadersFor(req) {
    const origin = resolveCorsOrigin(req?.headers?.origin, allowedOriginSet);
    if (!origin) return {};
    return origin === '*' ? { 'Access-Control-Allow-Origin': '*' } : { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' };
  }

  function sendJson(res, code, obj, req = null) {
    res.writeHead(code, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...corsHeadersFor(req),
      ...SECURITY_HEADERS
    });
    res.end(JSON.stringify(obj));
  }

  function readJsonBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let totalBytes = 0;
      let tooLarge = false;
      req.on('data', chunk => {
        if (tooLarge) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalBytes += buf.length;
        if (totalBytes > 64 * 1024) {
          tooLarge = true;
          req.resume();
          reject(Object.assign(new Error('Payload too large'), { status: 413 }));
          return;
        }
        chunks.push(buf);
      });
      req.on('end', () => {
        if (tooLarge) return;
        const data = Buffer.concat(chunks).toString('utf8');
        if (!data.trim()) return resolve({});
        try {
          resolve(JSON.parse(data));
        } catch {
          reject(Object.assign(new Error('JSON inválido'), { status: 400 }));
        }
      });
      req.on('error', reject);
    });
  }

  function clientIp(req) {
    if (trustProxy) {
      const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
      if (fwd) return fwd;
    }
    return req.socket?.remoteAddress || '';
  }

  async function handleApi(req, res, url) {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        ...corsHeadersFor(req),
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '86400'
      });
      res.end();
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/stream') {
      if (sseClients.size >= 2000) return sendJson(res, 503, { error: 'Servidor cheio, tente em instantes.' }, req);
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
        ...corsHeadersFor(req)
      });
      const snap = core.snapshot(state);
      res.write(`retry: 5000\nevent: state\ndata: ${JSON.stringify(snap)}\n\n`);
      const client = { res, routeVersion: snap.route.version, keepAlive: null };
      client.keepAlive = setInterval(() => {
        try {
          res.write(': ping\n\n');
        } catch {
          dropSseClient(client);
        }
      }, 20000);
      client.keepAlive.unref?.();
      sseClients.add(client);
      req.on('close', () => dropSseClient(client));
      res.on('error', () => dropSseClient(client));
      return;
    }

    let body = {};
    if (req.method === 'POST') {
      try {
        body = await readJsonBody(req);
      } catch (err) {
        return sendJson(res, err.status || 400, { error: err.message }, req);
      }
    }

    if (url.pathname.startsWith('/api/admin/backup')) {
      if (!backupShelf) return sendJson(res, 501, { error: 'Backups precisam de um arquivo de dados.' }, req);
      const adminCheck = core.checkAdminRequest(state, body, { ip: clientIp(req) });
      if (adminCheck.errorReply) {
        if (adminCheck.errorReply.mutated) scheduleSave();
        return sendJson(res, adminCheck.errorReply.status, adminCheck.errorReply.data, req);
      }
      if (!adminCheck.isAdmin) return sendJson(res, 403, { error: 'Acesso restrito a administradores.' }, req);
      const out = await handleBackupRoute({ path: url.pathname, body, state, shelf: backupShelf });
      if (!out) return sendJson(res, 404, { error: 'Endpoint não encontrado.' }, req);
      if (out.newState) {
        state = core.migrateState(out.newState);
        scheduleSave();
        broadcast();
      }
      return sendJson(res, out.status, out.data, req);
    }

    const result = await core.handle(state, {
      method: req.method,
      path: url.pathname,
      body,
      ip: clientIp(req),
      now: Date.now(),
      query: url.searchParams
    });

    if (result.effect === 'demo:on') startDemo();
    if (result.effect === 'demo:off') stopDemo();
    if (result.effect?.startsWith('demo:') && result.data?.snapshot) {
      result.data.snapshot = core.snapshot(state); // reflect the simulator immediately
      result.data.demoActive = state.demoActive;
    }
    if (result.mutated) {
      scheduleSave();
      if (result.publicMutated !== false && result.status < 400) broadcast();
    }
    return sendJson(res, result.status, result.data, req);
  }

  function serveStatic(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS });
      res.end('Method not allowed');
      return;
    }
    let relPath;
    try {
      relPath = decodeURIComponent(url.pathname);
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad request');
      return;
    }
    if (relPath === '/' || relPath === '') relPath = '/index.html';
    const fullPath = path.resolve(PUBLIC_DIR, `.${path.posix.normalize(relPath)}`);
    const rel = path.relative(PUBLIC_DIR, fullPath);
    if (rel.startsWith('..') || path.isAbsolute(rel) || relPath.includes('\0')) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    fs.stat(fullPath, (err, stat) => {
      if (err || !stat.isFile()) {
        // SPA fallback only for navigation-like paths; missing assets get a real 404.
        if (path.extname(relPath)) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS });
          res.end(req.method === 'HEAD' ? undefined : 'Not found');
          return;
        }
        fs.readFile(path.join(PUBLIC_DIR, 'index.html'), (e2, content) => {
          if (e2) {
            res.writeHead(404);
            res.end(req.method === 'HEAD' ? undefined : 'Not found');
            return;
          }
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', ...SECURITY_HEADERS });
          res.end(req.method === 'HEAD' ? undefined : content);
        });
        return;
      }
      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': ['.html', '.js', '.mjs', '.css', '.webmanifest'].includes(ext) ? 'no-cache' : 'public, max-age=86400',
        ...SECURITY_HEADERS
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      fs.createReadStream(fullPath).on('error', () => res.destroy()).pipe(res);
    });
  }

  const server = http.createServer((req, res) => {
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      res.writeHead(400);
      res.end('Bad request');
      return;
    }
    if (url.pathname.startsWith('/api/')) {
      handleApi(req, res, url).catch(err => {
        logger.error?.('[api error]', err);
        if (!res.headersSent) sendJson(res, 500, { error: 'Erro interno no servidor.' });
      });
      return;
    }
    serveStatic(req, res, url);
  });

  server.on('close', () => {
    if (demoInterval) clearInterval(demoInterval);
    for (const c of [...sseClients]) {
      dropSseClient(c);
      try {
        c.res.end();
      } catch {
        /* ignore */
      }
    }
    sseClients.clear();
  });

  return {
    server,
    port,
    adminKey: serverAdminKey,
    getState: () => state,
    storage,
    start: () => new Promise(resolve => server.listen(port, '0.0.0.0', () => resolve(server.address()))),
    runDailyBackup,
    stop: async () => {
      if (demoInterval) clearInterval(demoInterval);
      if (backupTimer) clearInterval(backupTimer);
      if (firstBackup) clearTimeout(firstBackup);
      demoInterval = null;
      await flushSave();
      const closed = new Promise(resolve => server.close(() => resolve()));
      server.closeAllConnections?.();
      await closed;
      storage.close();
    }
  };
}

// Direct CLI execution
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const instance = createCircularServer();
  instance.start().then(addr => {
    console.log(`\n🚌 Onde? — Circular UFRPE (Dois Irmãos) rodando!`);
    console.log(`   Local:   http://localhost:${addr.port}`);
    console.log(`   API:     http://localhost:${addr.port}/api/state`);
    console.log(`   Stream:  http://localhost:${addr.port}/api/stream`);
    console.log(`   Dados:   ${instance.storage.kind === 'sqlite' ? 'SQLite' : 'JSON'} em ${path.relative(process.cwd(), instance.storage.file) || instance.storage.file}`);
    console.log(`   Admin:   chave salva em data/admin.key (ou configure ONDE_ADMIN_KEY / ONDE_ADMIN_EMAILS)\n`);
  });
  const shutdown = () => instance.stop().finally(() => process.exit(0));
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { SYNC_DEFAULT_PORT } from '../shared/constants.js';
import { SYNC_PROTOCOL_VERSION, toSyncSnapshot } from '../shared/sync.js';
import * as store from './store.js';

let server = null;
let boundPort = null;
let latest = null;
let infoError = null;
let infoChanged = () => {};
let closePromise = null;
let startPromise = null;
let lifecycleGeneration = 0;
const clients = new Set();
const mobileDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../mobile');
const mobileFiles = {
  '/mobile': ['index.html', 'text/html; charset=utf-8'],
  '/mobile/': ['index.html', 'text/html; charset=utf-8'],
  '/mobile/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/mobile/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/mobile/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/mobile/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'],
  '/mobile/icon.svg': ['icon.svg', 'image/svg+xml'],
  '/mobile/sw.js': ['sw.js', 'text/javascript; charset=utf-8'],
};
const MOBILE_CSP = "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self' http: https:; worker-src 'self'; manifest-src 'self'";

function data() {
  return store.get();
}

function ensureToken() {
  const state = data();
  if (typeof state.sync?.token === 'string' && state.sync.token.length >= 32) return state.sync.token;
  if (!state.sync || typeof state.sync !== 'object' || Array.isArray(state.sync)) state.sync = {};
  state.sync.token = randomBytes(24).toString('hex');
  store.save();
  return state.sync.token;
}

function port() {
  const value = Math.floor(Number(data().settings.syncPort) || SYNC_DEFAULT_PORT);
  return Math.max(1024, Math.min(65535, value));
}

function addresses() {
  const output = [];
  for (const interfaces of Object.values(os.networkInterfaces())) {
    for (const entry of interfaces ?? []) {
      if (entry.family === 'IPv4' && !entry.internal) output.push(`http://${entry.address}:${boundPort ?? port()}`);
    }
  }
  return [...new Set(output)];
}

function notifyInfoChanged() {
  try {
    infoChanged();
  } catch (error) {
    console.warn('[sync] info callback failed:', error.message);
  }
}

function setHeaders(res, contentType = 'application/json; charset=utf-8') {
  res.setHeader('Content-Type', contentType);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
}

function json(res, status, body) {
  setHeaders(res);
  res.writeHead(status);
  res.end(JSON.stringify(body));
}

function tokenFrom(request, url, allowQueryToken = false) {
  const authorization = request.headers.authorization ?? '';
  if (authorization.startsWith('Bearer ')) return authorization.slice(7);
  return allowQueryToken ? url.searchParams.get('token') ?? '' : '';
}

function isAuthorized(request, url, { allowQueryToken = false } = {}) {
  const expected = Buffer.from(ensureToken());
  const provided = Buffer.from(tokenFrom(request, url, allowQueryToken));
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

function event(res, payload) {
  res.write(`event: snapshot\ndata: ${JSON.stringify(payload)}\n\n`);
}

function serveMobile(url, response) {
  const asset = mobileFiles[url.pathname];
  if (!asset) return false;
  try {
    const body = fs.readFileSync(path.join(mobileDir, asset[0]));
    setHeaders(response, asset[1]);
    if (asset[0] === 'index.html') response.setHeader('Content-Security-Policy', MOBILE_CSP);
    response.setHeader('Cache-Control', asset[0] === 'sw.js' ? 'no-store' : 'public, max-age=300');
    response.writeHead(200);
    response.end(body);
  } catch {
    json(response, 404, { error: 'mobile_asset_not_found' });
  }
  return true;
}

function requestHandler(request, response) {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1');
  if (request.method === 'OPTIONS') {
    setHeaders(response);
    response.writeHead(204);
    response.end();
    return;
  }

  if (request.method === 'GET' && serveMobile(url, response)) return;

  if (url.pathname === '/v1/health' && request.method === 'GET') {
    json(response, 200, {
      service: 'pomodoro-sync',
      protocolVersion: SYNC_PROTOCOL_VERSION,
      running: !!server,
      hasSnapshot: !!latest,
    });
    return;
  }

  if (url.pathname === '/v1/snapshot' && request.method === 'GET') {
    // Fetch callers must use an Authorization header; unlike EventSource,
    // fetch can set one, so the token is never accepted in the URL here.
    if (!isAuthorized(request, url)) {
      json(response, 401, { error: 'unauthorized' });
      return;
    }
    if (!latest) {
      json(response, 503, { error: 'snapshot_unavailable' });
      return;
    }
    json(response, 200, latest);
    return;
  }

  if (url.pathname === '/v1/events' && request.method === 'GET') {
    // Native EventSource cannot set request headers, so this endpoint is the
    // sole place where a query token is accepted.
    if (!isAuthorized(request, url, { allowQueryToken: true })) {
      json(response, 401, { error: 'unauthorized' });
      return;
    }
    setHeaders(response, 'text/event-stream; charset=utf-8');
    response.setHeader('Connection', 'keep-alive');
    response.writeHead(200);
    clients.add(response);
    response.write(': connected\n\n');
    if (latest) event(response, latest);
    request.on('close', () => clients.delete(response));
    return;
  }

  if (!isAuthorized(request, url)) {
    json(response, 401, { error: 'unauthorized' });
    return;
  }

  json(response, 404, { error: 'not_found' });
}

export function init({ onInfoChanged: callback } = {}) {
  infoChanged = callback ?? (() => {});
  ensureToken();
  if (data().settings.syncEnabled) start();
}

export function publish(snapshot) {
  latest = toSyncSnapshot(snapshot);
  for (const client of clients) {
    try {
      event(client, latest);
    } catch {
      clients.delete(client);
    }
  }
}

export function start() {
  ensureToken();
  if (server) return startPromise ?? Promise.resolve();
  if (startPromise) return startPromise;
  const generation = ++lifecycleGeneration;

  const listen = () => {
    if (generation !== lifecycleGeneration) return Promise.resolve(false);
    if (server) return Promise.resolve();
    infoError = null;
    const candidate = http.createServer(requestHandler);
    server = candidate;
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      candidate.once('error', (error) => {
        infoError = error.code === 'EADDRINUSE' ? `Port ${port()} is already in use` : error.message;
        if (server === candidate) {
          server = null;
          boundPort = null;
        }
        notifyInfoChanged();
        // A listen error means the candidate has no active listener; avoid a
        // second close call that can race with Node's error cleanup.
        finish(false);
      });
      candidate.listen(port(), '0.0.0.0', () => {
        if (generation !== lifecycleGeneration || server !== candidate) {
          try {
            candidate.close();
          } catch {
            /* already stopped */
          }
          finish(false);
          return;
        }
        boundPort = candidate.address()?.port ?? port();
        infoError = null;
        notifyInfoChanged();
        if (latest) publish(latest);
        finish(true);
      });
    });
  };

  startPromise = (closePromise ?? Promise.resolve())
    .then(listen)
    .finally(() => {
      startPromise = null;
    });
  return startPromise;
}

export function stop() {
  lifecycleGeneration += 1;
  for (const client of clients) {
    try {
      client.end();
    } catch {
      /* client already closed */
    }
  }
  clients.clear();
  const closing = server;
  server = null;
  boundPort = null;
  if (closePromise) return closePromise;
  if (closing) {
    closePromise = new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      try {
        closing.close(finish);
      } catch {
        // A server that failed during listen is already closed.
        finish();
      }
      if (!closing.listening) finish();
    }).finally(() => {
      closePromise = null;
      notifyInfoChanged();
    });
  } else {
    closePromise = Promise.resolve().finally(() => {
      closePromise = null;
      notifyInfoChanged();
    });
  }
  notifyInfoChanged();
  return closePromise;
}

/** Restart after a port or other bridge setting changes without close/listen races. */
export function restart() {
  return Promise.resolve(stop()).then(() => {
    if (data().settings.syncEnabled) return start();
    return undefined;
  });
}

export function setEnabled(enabled) {
  data().settings.syncEnabled = !!enabled;
  if (enabled) start();
  else stop();
  store.save();
  notifyInfoChanged();
}

export function info() {
  return {
    enabled: !!data().settings.syncEnabled,
    running: !!server,
    protocolVersion: SYNC_PROTOCOL_VERSION,
    port: boundPort ?? port(),
    addresses: addresses(),
    token: ensureToken(),
    error: infoError,
  };
}

// Runs the Slipstream update server.
//   /v1/check, /v1/report    called by the plugin in your app
//   /v1/apps/...             called by the slipstream command line, with an app's deploy token
//   /app/                    the dashboard: apps, channels, versions and rollbacks
// Settings:
//   PORT, HOST               where to listen (default 127.0.0.1:8080; set HOST=0.0.0.0 on a server)
//   SLIPSTREAM_PASSWORD      your dashboard password (needed when not on your own computer)
//   SLIPSTREAM_PUBLIC_URL    the https address apps reach this server at, for download links
//   SLIPSTREAM_DATA_DIR      where everything is kept (default ./data)
//   SLIPSTREAM_TRUST_PROXY   set to 1 behind a proxy such as Render's
//   SLIPSTREAM_DEVICE_LIMIT  check-ins a minute from one network address (default 600)
//   SLIPSTREAM_SECRET        signs dashboard sign-ins and device fingerprints (made and kept in the data folder if not set)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { fileStore, InputError } from './src/store.js';
import { check, report, upload, manage, dashboard, dashboardState } from './src/api.js';
import { sameText, loadSecret, sessions, readCookie, sessionCookie, limiter, COOKIE, newToken, hashToken, deviceKey } from './src/auth.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.join(here, 'site');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const CSP = "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const LOOPBACK = (ip) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400' };

export function staticFile(urlPath) {
  let rel;
  try { rel = decodeURIComponent(urlPath); } catch { return null; }
  if (rel.endsWith('/')) rel += 'index.html';
  const parts = rel.split('/').filter(Boolean);
  if (!parts.length || !['app', 'shared', 'fonts', 'logo.svg', 'favicon.svg', 'index.html', 'docs.css', 'example.png'].includes(parts[0])) return null;
  if (parts.some((p) => p === '..' || p.startsWith('.'))) return null;
  const file = path.join(SITE, ...parts);
  return file.startsWith(SITE + path.sep) ? file : null;
}

export async function createServer({ env = process.env, dataDir, log = console.log, now = () => Date.now() } = {}) {
  const dir = dataDir ?? env.SLIPSTREAM_DATA_DIR ?? path.join(here, 'data');
  const store = await fileStore(dir, { now });
  const password = env.SLIPSTREAM_PASSWORD || '';
  const trustProxy = env.SLIPSTREAM_TRUST_PROXY === '1';
  const secret = loadSecret(env, dir);
  const auth = sessions(secret, { now });
  const version = crypto.createHash('sha256').update(password).digest('hex').slice(0, 12);
  const loginLimit = limiter({ max: 10, windowMs: 15 * 60e3, now });
  const deviceLimit = limiter({ max: Number(env.SLIPSTREAM_DEVICE_LIMIT) || 600, windowMs: 60e3, now });
  const tokenLimit = limiter({ max: 30, windowMs: 15 * 60e3, now });

  const send = (res, status, data, extra = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
    res.end(JSON.stringify(data));
  };
  const remoteOf = (req) => (trustProxy ? String(req.headers['x-forwarded-for'] || '').split(',').pop().trim() || req.socket.remoteAddress : req.socket.remoteAddress);
  const signedIn = (req) => {
    const ses = auth.read(readCookie(req.headers.cookie, COOKIE));
    if (ses?.who === 'owner' && password && ses.version === version) return true;
    return !password && LOOPBACK(remoteOf(req)) && !(req.headers['x-forwarded-for'] && !trustProxy);
  };
  async function readBytes(req, max) {
    const chunks = [];
    let total = 0;
    for await (const c of req) { total += c.length; if (total > max) throw new InputError(`That's over ${Math.round(max / 1e6)} MB.`, 413); chunks.push(c); }
    return Buffer.concat(chunks);
  }
  async function readJson(req, max = 100000) {
    const t = (await readBytes(req, max)).toString('utf8');
    try { return JSON.parse(t || '{}'); } catch { throw new InputError("The request isn't valid JSON."); }
  }
  const baseUrl = (req) => {
    if (env.SLIPSTREAM_PUBLIC_URL) return env.SLIPSTREAM_PUBLIC_URL.replace(/\/+$/, '');
    const proto = trustProxy ? String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim() : req.socket.encrypted ? 'https' : 'http';
    return `${proto}://${req.headers.host || 'localhost'}`;
  };
  const secrets = { token: newToken, hash: hashToken };
  /** The app a deploy token belongs to, if it's right. */
  function tokenApp(req, appId) {
    const m = String(req.headers.authorization || '').match(/^Bearer\s+(\S+)$/i);
    if (!m) throw new InputError('Send the app\'s deploy token in an Authorization: Bearer header. It\'s in the dashboard.', 401);
    const app = store.app(appId);
    if (!tokenLimit.take(remoteOf(req)) && !sameText(hashToken(m[1]), app.tokenHash)) throw new InputError('Too many wrong tokens. Wait 15 minutes.', 429);
    if (!sameText(hashToken(m[1]), app.tokenHash)) throw new InputError(`That isn't ${app.name}'s deploy token.`, 401);
    return app;
  }

  async function v1(req, res, url) {
    const route = url.pathname.replace(/\/+$/, '');
    let m;
    if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
    if (route === '/v1/check' || route === '/v1/report') {
      if (req.method !== 'POST') return send(res, 405, { error: 'Use POST.' }, CORS);
      if (!deviceLimit.take(remoteOf(req))) return send(res, 429, { error: 'Too many requests.' }, CORS);
      const body = await readJson(req, 10000);
      // Devices are kept by a keyed fingerprint of their random id, never the id itself.
      if (body.device) body.device = deviceKey(secret, body.device);
      const r = route === '/v1/check' ? check(store, body, { baseUrl: baseUrl(req) }) : report(store, body);
      return send(res, 200, r, CORS);
    }
    if ((m = route.match(/^\/v1\/apps\/([a-z0-9-]+)\/bundles\/(b_[a-z0-9]+)\/download$/)) && req.method === 'GET') {
      const app = store.app(m[1]);
      const b = app.bundles.find((x) => x.id === m[2]);
      const file = b && store.bundlePath(app.id, b.id);
      if (!b || !fs.existsSync(file)) return send(res, 404, { error: 'No such bundle.' }, CORS);
      res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': fs.statSync(file).size, 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff', ...CORS });
      return fs.createReadStream(file).pipe(res);
    }
    if ((m = route.match(/^\/v1\/apps\/([a-z0-9-]+)\/bundles$/)) && req.method === 'POST') {
      const app = tokenApp(req, m[1]);
      const bytes = await readBytes(req, 100e6);
      const q = Object.fromEntries(url.searchParams);
      const r = await upload(store, app, new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length), { version: q.version, signature: req.headers['x-slipstream-signature'], channel: q.channel, rollout: q.rollout, minNative: q.min_native, notes: q.notes }, { keep: (a, id, data) => store.writeBundle(a, id, data) });
      return send(res, 201, r);
    }
    if ((m = route.match(/^\/v1\/apps\/([a-z0-9-]+)(\/.*)?$/))) {
      tokenApp(req, m[1]);
      const body = req.method === 'POST' ? await readJson(req) : null;
      const r = manage(store, req.method, route, body);
      if (r) return send(res, 200, r);
    }
    return send(res, 404, { error: 'There\'s nothing at that address.' });
  }

  async function dash(req, res, url) {
    const method = req.method;
    const route = url.pathname.replace(/\/+$/, '');
    if (route === '/api/login' && method === 'POST') {
      if (req.headers['x-slipstream'] !== '1') return send(res, 403, { error: 'Sign in from the dashboard.' });
      if (!loginLimit.take(remoteOf(req))) return send(res, 429, { error: 'Too many tries. Wait 15 minutes and try again.' });
      const b = await readJson(req, 10000);
      if (!password || !sameText(String(b.password ?? ''), password)) return send(res, 401, { error: password ? 'That password isn\'t right.' : 'Set SLIPSTREAM_PASSWORD to sign in from another device.' });
      return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(auth.make('owner', version), { secure: trustProxy || req.socket.encrypted, days: 30 }) });
    }
    if (route === '/api/logout' && method === 'POST') return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', {}) });
    if (!signedIn(req)) return send(res, 401, { error: 'Please sign in.', passwordSet: Boolean(password) });
    if (method !== 'GET' && req.headers['x-slipstream'] !== '1') return send(res, 403, { error: 'Changes must come from the dashboard.' });
    const state = () => dashboardState(store, { passwordSet: Boolean(password), baseUrl: baseUrl(req) });
    if (route === '/api/state' && method === 'GET') return send(res, 200, state());
    const body = method === 'GET' || method === 'DELETE' ? {} : await readJson(req);
    const r = await dashboard(store, method, route, body, secrets);
    if (r) return send(res, r.status, { ...state(), ...r.data });
    return send(res, 404, { error: 'Not found.' });
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname === '/health') return send(res, 200, { ok: true });
      if (url.pathname.startsWith('/v1/')) return await v1(req, res, url);
      if (url.pathname.startsWith('/api/')) return await dash(req, res, url);
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }); return res.end(); }
      if (url.pathname === '/' || url.pathname === '/app') { res.writeHead(302, { Location: '/app/' }); return res.end(); }
      const file = staticFile(url.pathname);
      if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Not found.'); }
      const headers = { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
      if (file.endsWith('.html')) headers['Content-Security-Policy'] = CSP;
      res.writeHead(200, headers);
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(file).pipe(res);
    } catch (e) {
      const status = e instanceof InputError ? e.status : 500;
      if (status === 500) log(e);
      if (res.headersSent) return res.end();
      send(res, status, { error: status === 500 ? 'Something went wrong.' : e.message }, url.pathname === '/v1/check' || url.pathname === '/v1/report' ? CORS : {});
    }
  });
  server.on('close', () => store.flush());
  Object.assign(server, { store, password });
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 8080;
  let server;
  try { server = await createServer(); } catch (e) { console.error(e.message); process.exit(1); }
  server.listen(port, process.env.HOST || '127.0.0.1', () => {
    console.log(`Slipstream is running at http://localhost:${port}/app/`);
    if (!server.password) console.log('  No SLIPSTREAM_PASSWORD set, so the dashboard only works from this computer.');
  });
  const stop = () => { server.store.flush(); process.exit(0); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

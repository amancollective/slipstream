// Slipstream's three JSON APIs, used by the server and by the demo:
//   devices:      POST /v1/check and /v1/report, from the plugin in your app
//   your tools:   /v1/apps/<app>/..., from the command line and CI, with the app's deploy token
//   dashboard:    /api/..., after you sign in
import { Store, InputError, CHANNELS, compareVersions } from './store.js';
import { verifyBundle, sha256 } from './sign.js';
import { listZip, ZipError } from './zip.js';

const clean = (v, max) => String(v ?? '').replace(/[^\x20-\x7e]/g, '').trim().slice(0, max);

export function bundleView(app, b, active) {
  const tried = b.stats.applied + b.stats.rolled_back;
  return { id: b.id, version: b.version, size: b.size, sha256: b.sha256, files: b.files, min_native: b.minNative, notes: b.notes, created_at: b.createdAt, status: b.status, failed_at: b.failedAt,
    stats: { ...b.stats, active: active?.byVersion[b.version] ?? 0, failure_rate: tried ? Math.round((b.stats.rolled_back / tried) * 1000) / 10 : 0 },
    channels: Object.entries(app.channels).filter(([, c]) => c.bundle === b.id || c.previous === b.id).map(([n, c]) => (c.bundle === b.id ? n : `${n} (outside the rollout)`)) };
}
export function appView(store, app) {
  const active = store.active(app);
  const v = (id) => (id ? app.bundles.find((b) => b.id === id)?.version ?? null : null);
  return {
    id: app.id, name: app.name, created_at: app.createdAt, has_public_key: Boolean(app.publicKey), public_key: app.publicKey || null, token_prefix: app.tokenPrefix,
    channels: Object.fromEntries(CHANNELS.map((n) => { const c = app.channels[n]; return [n, { version: v(c.bundle), rollout: c.rollout, previous: v(c.previous), updated_at: c.updatedAt, active: active.byChannel[n] ?? 0 }]; })),
    bundles: app.bundles.slice().sort((a, b) => compareVersions(b.version, a.version)).map((b) => bundleView(app, b, active)),
    active: { total: active.total, builtin: active.byVersion.builtin ?? 0, by_version: active.byVersion },
    log: (store.log[app.id] ?? []).slice(0, 40),
  };
}

/** A device asks what to run. Answers { update } with a bundle to download, { builtin: true }, or nothing to do. */
export function check(store, body, { baseUrl = '' } = {}) {
  const b = body ?? {};
  const app = store.app(clean(b.app, 40));
  const device = clean(b.device, 64);
  if (device.length < 8) throw new InputError('The device id is missing.');
  const channel = CHANNELS.includes(b.channel) ? b.channel : 'production';
  const version = clean(b.version, 40) || 'builtin';
  const native = clean(b.native, 40);
  store.seen(app, { device, channel, version, native, platform: clean(b.platform, 10) });
  const d = store.decide(app, { channel, device, version, native });
  store.save();
  if (d === 'builtin') return { update: null, builtin: true };
  if (!d) return { update: null };
  return { update: { bundle: d.id, version: d.version, url: `${baseUrl}/v1/apps/${app.id}/bundles/${d.id}/download`, sha256: d.sha256, size: d.size, signature: d.signature } };
}
export function report(store, body) {
  const b = body ?? {};
  const app = store.app(clean(b.app, 40));
  const device = clean(b.device, 64);
  if (device.length < 8) throw new InputError('The device id is missing.');
  store.report(app, { device, bundle: clean(b.bundle, 40), event: b.event, version: clean(b.version, 40) });
  return { ok: true };
}

/**
 * A new bundle from the command line or CI: the zip's bytes, checked against
 * the app's public key before it's kept. Returns the bundle and whether it was released.
 */
export async function upload(store, app, bytes, { version, signature, channel, rollout, minNative, notes }, { keep } = {}) {
  if (!app.publicKey) throw new InputError(`Add ${app.name}'s public key in the dashboard first (run "slipstream keys" to make one). Slipstream only keeps signed bundles.`);
  if (!bytes?.length) throw new InputError('The bundle is empty.');
  if (bytes.length > 100e6) throw new InputError('Bundles can be up to 100 MB.', 413);
  if (!signature) throw new InputError('The bundle isn\'t signed. Deploy with "slipstream deploy", which signs it with your private key.');
  if (!(await verifyBundle(app.publicKey, bytes, signature))) throw new InputError('The signature doesn\'t match this app\'s public key. Check you signed with the private key that goes with the key in the dashboard.', 403);
  let entries;
  try { entries = listZip(bytes); } catch (e) { throw new InputError(e instanceof ZipError ? e.message : 'That isn\'t a zip file.'); }
  if (!entries.some((e) => e.name === 'index.html')) throw new InputError('The bundle has no index.html at the top. Point "slipstream deploy" at your built web folder (usually dist, www or build).');
  const b = store.addBundle(app, { version: clean(version, 40), sha256: await sha256(bytes), size: bytes.length, signature: clean(signature, 200), minNative: clean(minNative, 40), notes, files: entries.length });
  await keep?.(app.id, b.id, bytes);
  let released = null;
  if (channel) released = store.release(app, channel, b.id, rollout ?? 100);
  return { bundle: bundleView(app, b, store.active(app)), released: Boolean(released) };
}

/** Changes from the command line, CI or the dashboard: release, rollout, roll back, remove. */
export function manage(store, method, route, body) {
  let m;
  const is = (verb, re) => method === verb && (m = route.match(new RegExp(`^${re}$`)));
  const b = body ?? {};
  if (is('GET', '/v1/apps/([a-z0-9-]+)')) return appView(store, store.app(m[1]));
  if (is('POST', '/v1/apps/([a-z0-9-]+)/channels/([a-z]+)')) {
    const app = store.app(m[1]);
    if (b.rollback) store.rollback(app, m[2]);
    else if (b.version) store.release(app, m[2], String(b.version), b.rollout ?? 100);
    else if (b.rollout != null) {
      const ch = store.channel(app, m[2]);
      if (!ch.bundle) throw new InputError(`Nothing is released on ${m[2]} yet.`);
      store.release(app, m[2], ch.bundle, b.rollout);
    } else throw new InputError('Send a version to release, a rollout percentage, or rollback: true.');
    return appView(store, app);
  }
  if (is('DELETE', '/v1/apps/([a-z0-9-]+)/bundles/([A-Za-z0-9._-]+)')) { const app = store.app(m[1]); store.removeBundle(app, m[2]); return appView(store, app); }
  return null;
}

export function dashboardState(store, extra = {}) {
  return { apps: store.apps.map((a) => appView(store, a)), setup: { demo: Boolean(extra.demo), passwordSet: Boolean(extra.passwordSet), baseUrl: extra.baseUrl ?? '' } };
}
/** Dashboard calls. `secrets` makes deploy tokens: { token(), hash(t) }. */
export async function dashboard(store, method, route, body, secrets) {
  let m;
  const is = (verb, re) => method === verb && (m = route.match(new RegExp(`^${re}$`)));
  const b = body ?? {};
  if (is('POST', '/api/apps')) {
    const token = secrets.token();
    const a = store.addApp({ name: b.name, id: b.id, publicKey: b.publicKey, tokenHash: await secrets.hash(token), tokenPrefix: token.slice(0, 12) });
    return { status: 201, data: { id: a.id, token } };
  }
  if (is('PATCH', '/api/apps/([a-z0-9-]+)')) { store.updateApp(m[1], { name: b.name, publicKey: b.publicKey }); return { status: 200, data: {} }; }
  if (is('POST', '/api/apps/([a-z0-9-]+)/token')) { const token = secrets.token(); store.updateApp(m[1], { tokenHash: await secrets.hash(token), tokenPrefix: token.slice(0, 12) }); return { status: 200, data: { token } }; }
  if (is('DELETE', '/api/apps/([a-z0-9-]+)')) { store.removeApp(m[1]); return { status: 200, data: {} }; }
  const r = manage(store, method, route.replace(/^\/api\//, '/v1/'), b);
  if (r) return { status: 200, data: {} };
  return null;
}

export { Store, InputError };

// What the plugin does in your app, apart from the few native calls: asks the
// server for an update, downloads it, checks its checksum and signature,
// unpacks it, and hands it to the native side to load on the next launch.
// It talks to the device through `native` and `files`, so it can be tested
// without a phone.
import { verifyBundle, sha256 } from './sign.js';
import { listZip, readEntry } from './zip.js';

export class UpdateError extends Error {}

export class Updater {
  /**
   * native: { getState(), setNext({ name, bundle, version }), confirm(), reset(), clearRolledBack() }
   * files:  { write(path, bytes), remove(name), list() }
   * config: { server, app, channel, publicKey, maxSize }
   */
  constructor({ native, files, config, fetch: doFetch = globalThis.fetch.bind(globalThis), timeoutMs = 60000 }) {
    if (!config?.server || !config?.app) throw new UpdateError('Set server and app for the Slipstream plugin in capacitor.config.');
    if (!config.publicKey) throw new UpdateError('Set publicKey for the Slipstream plugin in capacitor.config. Make one with "slipstream keys".');
    Object.assign(this, { native, files, config, doFetch, timeoutMs });
    this.server = String(config.server).replace(/\/+$/, '');
    this.channel = config.channel || 'production';
    this.running = null;
  }
  async post(route, body) {
    const res = await this.doFetch(this.server + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout?.(15000) });
    let data = {};
    try { data = await res.json(); } catch { /* not JSON */ }
    if (!res.ok) throw new UpdateError(data.error || `The update server answered ${res.status}.`);
    return data;
  }
  async report(st, bundle, event, version) {
    try { await this.post('/v1/report', { app: this.config.app, device: st.deviceId, bundle, event, version }); } catch { /* reports are best effort */ }
  }
  /** Tells the server about a version that the native side rolled back, once. */
  async reportRollback(st) {
    if (!st.rolledBack) return;
    await this.report(st, st.rolledBack.bundle, 'rolled_back', st.rolledBack.version);
    await this.native.clearRolledBack();
  }

  /** Checks for an update and downloads it, to load on the next launch. Only one runs at a time. */
  sync() { return (this.running ??= this.syncOnce().finally(() => { this.running = null; })); }
  async syncOnce() {
    const st = await this.native.getState();
    await this.reportRollback(st);
    if (st.pending) return { status: 'pending', version: st.pending.version };
    const r = await this.post('/v1/check', { app: this.config.app, channel: this.channel, device: st.deviceId, version: st.current?.version ?? 'builtin', native: st.nativeVersion, platform: st.platform });
    if (r.builtin) {
      if (st.current) { await this.native.reset(); return { status: 'reset' }; }
      return { status: 'up-to-date' };
    }
    const u = r.update;
    if (!u) return { status: 'up-to-date', version: st.current?.version ?? 'builtin' };
    const max = this.config.maxSize ?? 100e6;
    if (!(u.size > 0) || u.size > max) throw new UpdateError(`Version ${u.version} is ${(u.size / 1e6).toFixed(1)} MB, more than this app accepts.`);
    const url = new URL(u.url, this.server + '/');
    if (url.origin !== new URL(this.server).origin) throw new UpdateError('The update server sent a download link to another site, so the update was refused.');
    const res = await this.doFetch(url.href, { signal: AbortSignal.timeout?.(this.timeoutMs) });
    if (!res.ok) throw new UpdateError(`Downloading version ${u.version} failed (${res.status}).`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length !== u.size) throw new UpdateError(`Version ${u.version} didn't download completely.`);
    if ((await sha256(bytes)) !== u.sha256) throw new UpdateError(`Version ${u.version} doesn't match its checksum, so it wasn't used.`);
    if (!(await verifyBundle(this.config.publicKey, bytes, u.signature))) throw new UpdateError(`Version ${u.version} isn't signed with this app's key, so it wasn't used.`);
    const entries = listZip(bytes);
    if (!entries.some((e) => e.name === 'index.html')) throw new UpdateError(`Version ${u.version} has no index.html.`);
    const name = `ss-${u.bundle}`;
    await this.files.remove(name);
    for (const e of entries) await this.files.write(`${name}/${e.name}`, await readEntry(bytes, e));
    await this.native.setNext({ name, bundle: u.bundle, version: u.version });
    await this.report(st, u.bundle, 'downloaded', u.version);
    // Keep the version in use and the new one; remove older downloads.
    const keep = new Set([name, st.current?.name].filter(Boolean));
    for (const n of await this.files.list()) if (n.startsWith('ss-') && !keep.has(n)) await this.files.remove(n);
    return { status: 'downloaded', version: u.version };
  }

  /**
   * Call this once your app has started properly. If the app starts on a new
   * version and doesn't call it in time, the next launch goes back to the
   * version that worked.
   */
  async ready() {
    const r = await this.native.confirm();
    const st = await this.native.getState();
    if (r?.applied) await this.report(st, r.applied.bundle, 'applied', r.applied.version);
    await this.reportRollback(st);
    return { version: st.current?.version ?? 'builtin' };
  }
}

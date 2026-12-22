// What the Slipstream server keeps: your apps, their channels, the bundles you
// uploaded and how they're doing, and a count of devices by version. Devices
// are kept by a fingerprint of the random id the app makes, never anything
// that identifies a person. The store never touches the disk itself: `persist`
// does, so the demo can keep everything in memory.

export class InputError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
const rand = (n) => { const b = new Uint8Array(n); globalThis.crypto.getRandomValues(b); return b; };
const b32 = 'abcdefghijkmnpqrstuvwxyz23456789';
export const randomId = (prefix, n = 12) => `${prefix}_${Array.from(rand(n), (x) => b32[x % b32.length]).join('')}`;
const line = (v, max = 200) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const DAY = 864e5;
export const CHANNELS = ['production', 'staging', 'beta'];
export const ACTIVE_DAYS = 30;
/** When a version counts as failing: at least this many rollbacks, and this share of devices that tried it. */
export const FAIL_MIN = 5, FAIL_RATE = 0.2;

/** Compares versions like 2.4.10 and 2.4.9 (and 2.5.0-rc.1). */
export function compareVersions(a, b) {
  const split = (v) => { const [main, pre] = String(v).split('-'); return { nums: main.split('.').map(Number), pre: pre ?? null }; };
  const A = split(a), B = split(b);
  for (let i = 0; i < Math.max(A.nums.length, B.nums.length); i++) {
    const d = (A.nums[i] || 0) - (B.nums[i] || 0);
    if (d) return d;
  }
  // A release (2.5.0) comes after its pre-releases (2.5.0-rc.1).
  if (A.pre === B.pre) return 0;
  if (A.pre == null) return 1;
  if (B.pre == null) return -1;
  const pa = A.pre.split('.'), pb = B.pre.split('.');
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? '', y = pb[i] ?? '';
    if (x === y) continue;
    if (x === '') return /^\d+$/.test(y) ? -1 : 1;
    if (y === '') return /^\d+$/.test(x) ? 1 : -1;
    const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y);
    if (nx && ny) return Number(x) - Number(y);
    if (nx) return 1;
    if (ny) return -1;
    return x < y ? -1 : 1;
  }
  return 0;
}
export const validVersion = (v) => /^\d+(\.\d+){0,3}(-[0-9A-Za-z.]+)?$/.test(String(v ?? '')) && String(v).length <= 40;

/** A device's place in a rollout: a stable number from 0 to 99 for this device and bundle. */
export function bucket(device, bundleId) {
  let h = 0x811c9dc5;
  const s = `${device}:${bundleId}`;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  return h % 100;
}

export class Store {
  constructor({ persist = null, now = () => Date.now() } = {}) {
    this.persist = persist;
    this.now = now;
    const d = persist?.load() ?? {};
    this.apps = d.apps ?? [];
    this.devices = d.devices ?? {};
    this.log = d.log ?? {};
  }
  iso() { return new Date(this.now()).toISOString(); }
  save() { this.persist?.save({ apps: this.apps, devices: this.devices, log: this.log }); }
  note(appId, text, kind = 'info') {
    const l = (this.log[appId] ??= []);
    l.unshift({ at: this.iso(), kind, text: line(text, 400) });
    l.length = Math.min(l.length, 200);
  }

  /* ---------------------------------------------------------------- apps */
  app(id) {
    const a = this.apps.find((x) => x.id === id);
    if (!a) throw new InputError(`There's no app called ${id}.`, 404);
    return a;
  }
  addApp({ name, id, publicKey = '', tokenHash, tokenPrefix }) {
    const n = line(name, 80);
    if (!n) throw new InputError('Give the app a name.');
    const slug = line(id || n, 40).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'app';
    if (this.apps.some((a) => a.id === slug)) throw new InputError(`There's already an app with the id ${slug}. Choose another.`);
    if (this.apps.length >= 200) throw new InputError('That\'s the most apps one server keeps.');
    const a = { id: slug, name: n, publicKey: '', tokenHash, tokenPrefix, createdAt: this.iso(), bundles: [], channels: Object.fromEntries(CHANNELS.map((c) => [c, { bundle: null, rollout: 100, previous: null, updatedAt: null }])) };
    if (publicKey) a.publicKey = String(publicKey).trim();
    this.apps.push(a);
    this.devices[slug] = {};
    this.note(slug, 'App added.');
    this.save();
    return a;
  }
  updateApp(id, b) {
    const a = this.app(id);
    if (b.name != null) { const n = line(b.name, 80); if (!n) throw new InputError('An app needs a name.'); a.name = n; }
    if (b.publicKey != null) { a.publicKey = String(b.publicKey).replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''); this.note(id, 'Public key changed. Bundles signed with the old key are refused by apps built with the new one.'); }
    if (b.tokenHash) { a.tokenHash = b.tokenHash; a.tokenPrefix = b.tokenPrefix; this.note(id, 'New deploy token made; the old one stopped working.'); }
    this.save();
    return a;
  }
  removeApp(id) {
    this.app(id);
    this.apps = this.apps.filter((a) => a.id !== id);
    delete this.devices[id];
    delete this.log[id];
    this.save();
    this.persist?.removeApp?.(id);
  }

  /* ---------------------------------------------------------------- bundles */
  bundle(app, ref) {
    const b = app.bundles.find((x) => x.id === ref || x.version === ref);
    if (!b) throw new InputError(`${app.name} has no version ${ref}.`, 404);
    return b;
  }
  addBundle(app, { version, sha256, size, signature, minNative, notes, files }) {
    if (!validVersion(version)) throw new InputError('Give the bundle a version like 2.4.1 (numbers and dots, and optionally -beta.1).');
    if (app.bundles.some((b) => b.version === version)) throw new InputError(`${app.name} already has a version ${version}. Each upload needs a new version.`, 409);
    if (minNative && !validVersion(minNative)) throw new InputError('The lowest app version should look like 1.4 or 1.4.0.');
    if (app.bundles.length >= 500) throw new InputError('That\'s 500 versions. Remove old ones you no longer need.');
    const b = { id: randomId('b', 10), version, sha256, size, signature, minNative: minNative || null, notes: line(notes, 300), files, createdAt: this.iso(), status: 'ok', failedAt: null, stats: { downloaded: 0, applied: 0, rolled_back: 0 } };
    app.bundles.push(b);
    this.note(app.id, `Version ${version} uploaded (${(size / 1e6).toFixed(1)} MB).`);
    this.save();
    return b;
  }
  removeBundle(app, ref) {
    const b = this.bundle(app, ref);
    if (Object.values(app.channels).some((c) => c.bundle === b.id || c.previous === b.id)) throw new InputError(`Version ${b.version} is in use on a channel. Release another version there first.`);
    app.bundles = app.bundles.filter((x) => x !== b);
    this.note(app.id, `Version ${b.version} removed.`);
    this.save();
    this.persist?.removeBundle?.(app.id, b.id);
    return b;
  }

  /* ---------------------------------------------------------------- channels */
  channel(app, name) {
    if (!CHANNELS.includes(name)) throw new InputError(`Channels are ${CHANNELS.join(', ')}.`, 404);
    return app.channels[name];
  }
  /**
   * Puts a version on a channel for a share of devices. Devices outside the
   * share keep getting the version that was on the channel for everyone before.
   */
  release(app, channelName, ref, rollout = 100) {
    const ch = this.channel(app, channelName);
    const b = this.bundle(app, ref);
    if (b.status === 'failed') throw new InputError(`Version ${b.version} failed on devices, so Slipstream won't send it. Upload a fixed version.`);
    const r = Math.round(Number(rollout));
    if (!(r >= 1 && r <= 100)) throw new InputError('The rollout should be from 1 to 100 percent.');
    if (ch.bundle !== b.id) {
      if (ch.bundle && ch.rollout >= 100) ch.previous = ch.bundle;
      ch.bundle = b.id;
    }
    ch.rollout = r;
    ch.updatedAt = this.iso();
    this.note(app.id, `Version ${b.version} released on ${channelName} to ${r}% of devices.`);
    this.save();
    return ch;
  }
  /** Goes back to the version that was on the channel before, or to the app's built-in files. */
  rollback(app, channelName, why = 'by hand') {
    const ch = this.channel(app, channelName);
    const was = ch.bundle ? this.bundle(app, ch.bundle).version : null;
    ch.bundle = ch.previous;
    ch.previous = null;
    ch.rollout = 100;
    ch.updatedAt = this.iso();
    const now = ch.bundle ? `version ${this.bundle(app, ch.bundle).version}` : 'the files built into the app';
    this.note(app.id, `${channelName} rolled back ${why}${was ? ` from ${was}` : ''} to ${now}.`, why === 'by hand' ? 'info' : 'error');
    this.save();
    return ch;
  }

  /* ---------------------------------------------------------------- devices */
  /** Decides what a device should run. Returns a bundle, 'builtin', or null for "stay". */
  decide(app, { channel = 'production', device, version, native }) {
    const ch = this.channel(app, channel);
    const dv = this.devices[app.id]?.[device];
    const bad = new Set(dv?.bad ?? []);
    const usable = (id) => { if (!id) return null; const b = app.bundles.find((x) => x.id === id); return b && b.status !== 'failed' && !bad.has(b.id) && (!b.minNative || !native || compareVersions(native, b.minNative) >= 0) ? b : null; };
    let target = usable(ch.bundle);
    const outside = target && ch.rollout < 100 && bucket(device, target.id) >= ch.rollout;
    if (!target || outside) target = usable(ch.previous);
    if (!target) return version && version !== 'builtin' && !ch.bundle && !ch.previous ? 'builtin' : null;
    return target.version === version ? null : target;
  }
  seen(app, { device, channel, version, native, platform }) {
    const devs = (this.devices[app.id] ??= {});
    const d = (devs[device] ??= { bad: [] });
    Object.assign(d, { v: line(version, 40) || 'builtin', c: channel, n: line(native, 40), p: line(platform, 10), s: this.now() });
    const keys = Object.keys(devs);
    if (keys.length > 250000) {
      const cut = this.now() - 90 * DAY;
      for (const k of keys) if (devs[k].s < cut) delete devs[k];
    }
  }
  report(app, { device, bundle, event, version }) {
    const b = app.bundles.find((x) => x.id === bundle);
    if (!b) throw new InputError('That bundle isn\'t known.', 404);
    if (!['downloaded', 'applied', 'rolled_back'].includes(event)) throw new InputError('event should be downloaded, applied or rolled_back.');
    b.stats[event]++;
    const d = (this.devices[app.id] ??= {})[device] ??= { bad: [], s: this.now() };
    if (event === 'rolled_back') {
      if (!d.bad.includes(b.id)) d.bad = [...d.bad, b.id].slice(-20);
      const tried = b.stats.applied + b.stats.rolled_back;
      if (b.status !== 'failed' && b.stats.rolled_back >= FAIL_MIN && b.stats.rolled_back / tried >= FAIL_RATE) {
        b.status = 'failed';
        b.failedAt = this.iso();
        this.note(app.id, `Version ${b.version} failed to start on ${b.stats.rolled_back} of ${tried} devices, so Slipstream stopped sending it.`, 'error');
        for (const [name, ch] of Object.entries(app.channels)) {
          if (ch.bundle === b.id) this.rollback(app, name, 'by itself');
          else if (ch.previous === b.id) ch.previous = null;
        }
      }
    }
    if (event === 'applied' && version) d.v = line(version, 40);
    this.save();
  }
  /** Devices seen in the last 30 days, by version and by channel. */
  active(app) {
    const cut = this.now() - ACTIVE_DAYS * DAY;
    const byVersion = {}, byChannel = {};
    let total = 0;
    for (const d of Object.values(this.devices[app.id] ?? {})) {
      if (!d.s || d.s < cut || !d.v) continue;
      total++;
      byVersion[d.v] = (byVersion[d.v] ?? 0) + 1;
      byChannel[d.c] = (byChannel[d.c] ?? 0) + 1;
    }
    return { total, byVersion, byChannel };
  }
}

/** Keeps the store in a folder: slipstream.json, and bundles/<app>/<bundle>.zip. */
export async function fileStore(dir, opts = {}) {
  const fs = await import('node:fs');
  const path = await import('node:path');
  fs.mkdirSync(path.join(dir, 'bundles'), { recursive: true });
  const file = path.join(dir, 'slipstream.json');
  let timer = null, latest = null;
  const flush = () => { if (!latest) return; const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(latest), { mode: 0o600 }); fs.renameSync(tmp, file); latest = null; timer = null; };
  const store = new Store({ ...opts, persist: {
    load: () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } },
    // Device check-ins happen often, so writes are gathered for a second.
    save: (d) => { latest = d; if (!timer) { timer = setTimeout(flush, 1000); timer.unref?.(); } },
    removeApp: (id) => fs.rmSync(path.join(dir, 'bundles', id), { recursive: true, force: true }),
    removeBundle: (app, id) => fs.rmSync(path.join(dir, 'bundles', app, `${id}.zip`), { force: true }),
  } });
  store.flush = flush;
  store.bundlePath = (app, id) => path.join(dir, 'bundles', app, `${id}.zip`);
  store.writeBundle = (app, id, bytes) => { fs.mkdirSync(path.join(dir, 'bundles', app), { recursive: true }); fs.writeFileSync(store.bundlePath(app, id), bytes); };
  return store;
}

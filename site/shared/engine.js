// Made from src/ and plugin/src/core.js by scripts/build.mjs. Don't edit this copy; run "npm run build".
(function () {
'use strict';
var mods = {};
mods.sign = (function () {
// Bundle signing with ECDSA P-256 and SHA-256, through Web Crypto, so the same
// code runs in Node (the command line and the server) and in the app.
// You sign each bundle with a private key that never leaves your computer or CI.
// The app checks the signature with the public key built into it, so even a
// server that's been broken into can't send your users code you didn't sign.
const subtle = () => globalThis.crypto.subtle;
const ALG = { name: 'ECDSA', namedCurve: 'P-256' };
const SIG = { name: 'ECDSA', hash: 'SHA-256' };

const toBase64 = (buf) => {
  const b = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return btoa(s);
};
const fromBase64 = (s) => { const bin = atob(String(s).replace(/\s+/g, '')); const out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out; };
const hex = (buf) => Array.from(new Uint8Array(buf), (x) => x.toString(16).padStart(2, '0')).join('');

class SignError extends Error {}

/** A new key pair: { publicKey: base64 SPKI, privateKey: PEM (PKCS #8) }. */
async function newKeys() {
  const k = await subtle().generateKey(ALG, true, ['sign', 'verify']);
  const pub = toBase64(await subtle().exportKey('spki', k.publicKey));
  const priv = toBase64(await subtle().exportKey('pkcs8', k.privateKey));
  return { publicKey: pub, privateKey: `-----BEGIN PRIVATE KEY-----\n${priv.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n` };
}

async function importPublic(b64) {
  let raw;
  try { raw = fromBase64(String(b64).replace(/-----[^-]+-----/g, '')); } catch { throw new SignError('That public key isn\'t base64.'); }
  try { return await subtle().importKey('spki', raw, ALG, false, ['verify']); } catch { throw new SignError('That isn\'t a P-256 public key. Make keys with "slipstream keys".'); }
}
async function importPrivate(pem) {
  const b64 = String(pem).replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  try { return await subtle().importKey('pkcs8', fromBase64(b64), ALG, false, ['sign']); } catch { throw new SignError('That isn\'t a P-256 private key. Make keys with "slipstream keys".'); }
}

const sha256 = async (bytes) => hex(await subtle().digest('SHA-256', bytes));

/** Signs a bundle's bytes. Returns the signature in base64. */
async function signBundle(privatePem, bytes) {
  return toBase64(await subtle().sign(SIG, await importPrivate(privatePem), bytes));
}
/** True if the signature matches the bytes and the public key. */
async function verifyBundle(publicB64, bytes, signatureB64) {
  let sig;
  try { sig = fromBase64(signatureB64); } catch { return false; }
  if (sig.length !== 64) return false;
  return subtle().verify(SIG, await importPublic(publicB64), sig, bytes);
}

return { toBase64, fromBase64, hex, SignError, newKeys, importPublic, importPrivate, sha256, signBundle, verifyBundle };
})();
mods.zip = (function () {
// Reading and writing zip files with no dependencies. Bundles are zips of your
// built web folder. Writing is for the command line (Node). Reading works in
// Node and in the app, through DecompressionStream.

class ZipError extends Error {}

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(bytes) { let c = 0xffffffff; for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

/** A safe file name inside a bundle: forward slashes, no "..", no absolute paths. */
function safeName(name) {
  const n = String(name).replace(/\\/g, '/');
  if (!n || n.startsWith('/') || /^[a-z]:/i.test(n) || n.split('/').some((p) => p === '..' || p === '') || n.length > 400 || /[\u0000-\u001f]/.test(n)) return null;
  return n;
}

/**
 * Writes a zip. `files` is [{ name, data: Uint8Array }]. `deflate` compresses
 * (Node's zlib.deflateRawSync); without it, files are stored as they are.
 */
function writeZip(files, { deflate } = {}) {
  const enc = new TextEncoder();
  const locals = [], centrals = [];
  let offset = 0;
  for (const f of files) {
    const name = safeName(f.name);
    if (!name) throw new ZipError(`"${f.name}" isn't a safe name for a file in a bundle.`);
    const nb = enc.encode(name);
    const raw = f.data;
    let method = 0, body = raw;
    if (deflate && raw.length > 64) { const d = deflate(raw); if (d.length < raw.length) { method = 8; body = d; } }
    const crc = crc32(raw);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, method, true);
    lh.setUint16(10, 0, true); lh.setUint16(12, 0x21, true); lh.setUint32(14, crc, true); lh.setUint32(18, body.length, true); lh.setUint32(22, raw.length, true);
    lh.setUint16(26, nb.length, true); lh.setUint16(28, 0, true);
    locals.push(new Uint8Array(lh.buffer), nb, body);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint16(10, method, true);
    ch.setUint16(12, 0, true); ch.setUint16(14, 0x21, true); ch.setUint32(16, crc, true); ch.setUint32(20, body.length, true); ch.setUint32(24, raw.length, true);
    ch.setUint16(28, nb.length, true); ch.setUint32(42, offset, true);
    centrals.push(new Uint8Array(ch.buffer), nb);
    offset += 30 + nb.length + body.length;
  }
  const csize = centrals.reduce((s, b) => s + b.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, csize, true); end.setUint32(16, offset, true);
  const parts = [...locals, ...centrals, new Uint8Array(end.buffer)];
  const out = new Uint8Array(parts.reduce((s, b) => s + b.length, 0));
  let p = 0;
  for (const b of parts) { out.set(b, p); p += b.length; }
  return out;
}

async function inflate(bytes) {
  const ds = new DecompressionStream('deflate-raw');
  const stream = new Blob([bytes]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Lists a zip's files without unpacking them: [{ name, size, method, offset, csize, crc }]. */
function listZip(bytes, { maxFiles = 20000, maxTotal = 500e6 } = {}) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let e = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i--) if (v.getUint32(i, true) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new ZipError('That isn\'t a zip file.');
  const count = v.getUint16(e + 10, true);
  let p = v.getUint32(e + 16, true);
  if (count > maxFiles) throw new ZipError(`That bundle has ${count} files; the most is ${maxFiles}.`);
  const dec = new TextDecoder();
  const out = [];
  let total = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > b.length || v.getUint32(p, true) !== 0x02014b50) throw new ZipError('That zip file is damaged.');
    const method = v.getUint16(p + 10, true), crc = v.getUint32(p + 16, true), csize = v.getUint32(p + 20, true), size = v.getUint32(p + 24, true);
    const nlen = v.getUint16(p + 28, true), xlen = v.getUint16(p + 30, true), clen = v.getUint16(p + 32, true), off = v.getUint32(p + 42, true);
    const name = dec.decode(b.subarray(p + 46, p + 46 + nlen));
    p += 46 + nlen + xlen + clen;
    if (name.endsWith('/')) continue;
    const safe = safeName(name);
    if (!safe) throw new ZipError(`The bundle has a file called "${name}", which isn't allowed.`);
    if (method !== 0 && method !== 8) throw new ZipError(`"${name}" is compressed in a way Slipstream doesn't read. Make bundles with "slipstream deploy".`);
    total += size;
    if (total > maxTotal) throw new ZipError('That bundle unpacks to more than 500 MB.');
    out.push({ name: safe, size, method, offset: off, csize, crc });
  }
  return out;
}

/** Unpacks one file from a zip, checking its size and checksum. */
async function readEntry(bytes, entry) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const p = entry.offset;
  if (v.getUint32(p, true) !== 0x04034b50) throw new ZipError('That zip file is damaged.');
  const start = p + 30 + v.getUint16(p + 26, true) + v.getUint16(p + 28, true);
  const body = b.subarray(start, start + entry.csize);
  const data = entry.method === 8 ? await inflate(body) : body.slice();
  if (data.length !== entry.size || crc32(data) !== entry.crc) throw new ZipError(`"${entry.name}" in the bundle is damaged.`);
  return data;
}

return { ZipError, crc32, safeName, writeZip, listZip, readEntry };
})();
mods.store = (function () {
// What the Slipstream server keeps: your apps, their channels, the bundles you
// uploaded and how they're doing, and a count of devices by version. Devices
// are kept by a fingerprint of the random id the app makes, never anything
// that identifies a person. The store never touches the disk itself: `persist`
// does, so the demo can keep everything in memory.

class InputError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
const rand = (n) => { const b = new Uint8Array(n); globalThis.crypto.getRandomValues(b); return b; };
const b32 = 'abcdefghijkmnpqrstuvwxyz23456789';
const randomId = (prefix, n = 12) => `${prefix}_${Array.from(rand(n), (x) => b32[x % b32.length]).join('')}`;
const line = (v, max = 200) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const DAY = 864e5;
const CHANNELS = ['production', 'staging', 'beta'];
const ACTIVE_DAYS = 30;
/** When a version counts as failing: at least this many rollbacks, and this share of devices that tried it. */
const FAIL_MIN = 5, FAIL_RATE = 0.2;

/** Compares versions like 2.4.10 and 2.4.9 (and 2.5.0-rc.1). */
function compareVersions(a, b) {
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
const validVersion = (v) => /^\d+(\.\d+){0,3}(-[0-9A-Za-z.]+)?$/.test(String(v ?? '')) && String(v).length <= 40;

/** A device's place in a rollout: a stable number from 0 to 99 for this device and bundle. */
function bucket(device, bundleId) {
  let h = 0x811c9dc5;
  const s = `${device}:${bundleId}`;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  return h % 100;
}

class Store {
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
async function fileStore(dir, opts = {}) {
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

return { InputError, randomId, CHANNELS, ACTIVE_DAYS, FAIL_MIN, compareVersions, validVersion, bucket, Store, fileStore };
})();
mods.api = (function () {
// Slipstream's three JSON APIs, used by the server and by the demo:
//   devices:      POST /v1/check and /v1/report, from the plugin in your app
//   your tools:   /v1/apps/<app>/..., from the command line and CI, with the app's deploy token
//   dashboard:    /api/..., after you sign in
const { Store, InputError, CHANNELS, compareVersions } = mods.store;
const { verifyBundle, sha256 } = mods.sign;
const { listZip, ZipError } = mods.zip;

const clean = (v, max) => String(v ?? '').replace(/[^\x20-\x7e]/g, '').trim().slice(0, max);

function bundleView(app, b, active) {
  const tried = b.stats.applied + b.stats.rolled_back;
  return { id: b.id, version: b.version, size: b.size, sha256: b.sha256, files: b.files, min_native: b.minNative, notes: b.notes, created_at: b.createdAt, status: b.status, failed_at: b.failedAt,
    stats: { ...b.stats, active: active?.byVersion[b.version] ?? 0, failure_rate: tried ? Math.round((b.stats.rolled_back / tried) * 1000) / 10 : 0 },
    channels: Object.entries(app.channels).filter(([, c]) => c.bundle === b.id || c.previous === b.id).map(([n, c]) => (c.bundle === b.id ? n : `${n} (outside the rollout)`)) };
}
function appView(store, app) {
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
function check(store, body, { baseUrl = '' } = {}) {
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
function report(store, body) {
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
async function upload(store, app, bytes, { version, signature, channel, rollout, minNative, notes }, { keep } = {}) {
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
function manage(store, method, route, body) {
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

function dashboardState(store, extra = {}) {
  return { apps: store.apps.map((a) => appView(store, a)), setup: { demo: Boolean(extra.demo), passwordSet: Boolean(extra.passwordSet), baseUrl: extra.baseUrl ?? '' } };
}
/** Dashboard calls. `secrets` makes deploy tokens: { token(), hash(t) }. */
async function dashboard(store, method, route, body, secrets) {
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



return { bundleView, appView, check, report, upload, manage, dashboardState, dashboard };
})();
mods.sim = (function () {
// A pretend phone, for the tests and the demo. It behaves like the plugin's
// native side (plugin/ios and plugin/android): it keeps the version to load
// next, counts launches, and rolls back when a new version doesn't call
// ready() in time. Its files live in memory.

class SimDevice {
  constructor({ id, nativeVersion = '1.4.0', platform = 'ios', config }) {
    this.state = { deviceId: id, current: null, pending: null, rolledBack: null, attempts: 0 };
    this.nativeVersion = nativeVersion;
    this.platform = platform;
    this.config = config;
    this.disk = new Map();
    this.serving = 'public';
    const self = this;
    this.native = {
      async getState() { const s = self.state; return { deviceId: s.deviceId, platform: self.platform, nativeVersion: self.nativeVersion, current: s.current, pending: s.pending, rolledBack: s.rolledBack, directory: 'DATA', base: 'slipstream', config: self.config }; },
      async setNext({ name, bundle, version }) {
        if (!/^ss-[a-z0-9_]+$/.test(name) || !self.disk.has(`${name}/index.html`)) throw new Error('The downloaded version has no index.html');
        Object.assign(self.state, { pending: { name, bundle, version }, attempts: 0 });
        self.next = name;
      },
      async confirm() {
        const s = self.state;
        if (!s.pending || s.attempts < 1) return { applied: null };
        const applied = s.pending;
        Object.assign(s, { current: applied, pending: null, attempts: 0 });
        return { applied };
      },
      async reset() { Object.assign(self.state, { current: null, pending: null, attempts: 0 }); self.next = 'public'; },
      async clearRolledBack() { self.state.rolledBack = null; },
    };
    this.files = {
      async write(p, bytes) { self.disk.set(p, bytes); },
      async remove(name) { for (const k of [...self.disk.keys()]) if (k.startsWith(`${name}/`)) self.disk.delete(k); },
      async list() { return [...new Set([...self.disk.keys()].map((k) => k.split('/')[0]))]; },
    };
  }
  /** Starts the app, the way the native side does on launch. */
  launch() {
    const s = this.state;
    if (this.next) { this.serving = this.next; this.next = null; }
    if (s.pending) {
      if (s.attempts >= 1) return this.rollBack();
      s.attempts++;
    }
    return this.serving;
  }
  /** What happens when ready() isn't called in time. */
  rollBack() {
    const s = this.state;
    if (!s.pending) return this.serving;
    s.rolledBack = { bundle: s.pending.bundle, version: s.pending.version };
    s.pending = null;
    s.attempts = 0;
    this.serving = s.current?.name ?? 'public';
    return this.serving;
  }
  /** The version on screen: the built-in files or a downloaded one. */
  get running() { return this.serving === 'public' ? 'builtin' : (this.state.current?.name === this.serving ? this.state.current.version : this.state.pending?.name === this.serving ? this.state.pending.version : '?'); }
}

return { SimDevice };
})();
mods.core = (function () {
// What the plugin does in your app, apart from the few native calls: asks the
// server for an update, downloads it, checks its checksum and signature,
// unpacks it, and hands it to the native side to load on the next launch.
// It talks to the device through `native` and `files`, so it can be tested
// without a phone.
const { verifyBundle, sha256 } = mods.sign;
const { listZip, readEntry } = mods.zip;

class UpdateError extends Error {}

class Updater {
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

return { UpdateError, Updater };
})();
window.SlipstreamEngine = mods;
})();

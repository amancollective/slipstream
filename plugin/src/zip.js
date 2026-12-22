// Copied from src/ by scripts/build.mjs. Don't edit this copy; run "npm run build".
// Reading and writing zip files with no dependencies. Bundles are zips of your
// built web folder. Writing is for the command line (Node). Reading works in
// Node and in the app, through DecompressionStream.

export class ZipError extends Error {}

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
export function crc32(bytes) { let c = 0xffffffff; for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

/** A safe file name inside a bundle: forward slashes, no "..", no absolute paths. */
export function safeName(name) {
  const n = String(name).replace(/\\/g, '/');
  if (!n || n.startsWith('/') || /^[a-z]:/i.test(n) || n.split('/').some((p) => p === '..' || p === '') || n.length > 400 || /[\u0000-\u001f]/.test(n)) return null;
  return n;
}

/**
 * Writes a zip. `files` is [{ name, data: Uint8Array }]. `deflate` compresses
 * (Node's zlib.deflateRawSync); without it, files are stored as they are.
 */
export function writeZip(files, { deflate } = {}) {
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
export function listZip(bytes, { maxFiles = 20000, maxTotal = 500e6 } = {}) {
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
export async function readEntry(bytes, entry) {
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

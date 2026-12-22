// Copied from src/ by scripts/build.mjs. Don't edit this copy; run "npm run build".
// Bundle signing with ECDSA P-256 and SHA-256, through Web Crypto, so the same
// code runs in Node (the command line and the server) and in the app.
// You sign each bundle with a private key that never leaves your computer or CI.
// The app checks the signature with the public key built into it, so even a
// server that's been broken into can't send your users code you didn't sign.
const subtle = () => globalThis.crypto.subtle;
const ALG = { name: 'ECDSA', namedCurve: 'P-256' };
const SIG = { name: 'ECDSA', hash: 'SHA-256' };

export const toBase64 = (buf) => {
  const b = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return btoa(s);
};
export const fromBase64 = (s) => { const bin = atob(String(s).replace(/\s+/g, '')); const out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out; };
export const hex = (buf) => Array.from(new Uint8Array(buf), (x) => x.toString(16).padStart(2, '0')).join('');

export class SignError extends Error {}

/** A new key pair: { publicKey: base64 SPKI, privateKey: PEM (PKCS #8) }. */
export async function newKeys() {
  const k = await subtle().generateKey(ALG, true, ['sign', 'verify']);
  const pub = toBase64(await subtle().exportKey('spki', k.publicKey));
  const priv = toBase64(await subtle().exportKey('pkcs8', k.privateKey));
  return { publicKey: pub, privateKey: `-----BEGIN PRIVATE KEY-----\n${priv.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n` };
}

export async function importPublic(b64) {
  let raw;
  try { raw = fromBase64(String(b64).replace(/-----[^-]+-----/g, '')); } catch { throw new SignError('That public key isn\'t base64.'); }
  try { return await subtle().importKey('spki', raw, ALG, false, ['verify']); } catch { throw new SignError('That isn\'t a P-256 public key. Make keys with "slipstream keys".'); }
}
export async function importPrivate(pem) {
  const b64 = String(pem).replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  try { return await subtle().importKey('pkcs8', fromBase64(b64), ALG, false, ['sign']); } catch { throw new SignError('That isn\'t a P-256 private key. Make keys with "slipstream keys".'); }
}

export const sha256 = async (bytes) => hex(await subtle().digest('SHA-256', bytes));

/** Signs a bundle's bytes. Returns the signature in base64. */
export async function signBundle(privatePem, bytes) {
  return toBase64(await subtle().sign(SIG, await importPrivate(privatePem), bytes));
}
/** True if the signature matches the bytes and the public key. */
export async function verifyBundle(publicB64, bytes, signatureB64) {
  let sig;
  try { sig = fromBase64(signatureB64); } catch { return false; }
  if (sig.length !== 64) return false;
  return subtle().verify(SIG, await importPublic(publicB64), sig, bytes);
}

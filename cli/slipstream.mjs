#!/usr/bin/env node
// The Slipstream command line: makes signing keys, and signs and uploads your
// built web folder. Run "slipstream help" for the commands.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { newKeys, signBundle, sha256 } from '../src/sign.js';
import { writeZip } from '../src/zip.js';

const HELP = `Slipstream: live updates for Capacitor apps

  slipstream keys [--out slipstream-private.pem]
      Makes a signing key pair. Keep the private key secret (not in git).
      Put the public key in capacitor.config and in the dashboard.

  slipstream deploy [--dir dist] [--version 2.4.1] [--channel production] [--rollout 100]
                    [--min-native 1.2.0] [--notes "Fixes checkout"]
      Zips your built web folder, signs it, uploads it, and releases it on a
      channel. Without --channel, it's uploaded but not sent to anyone yet.

  slipstream release <version> [--channel production] [--rollout 100]
  slipstream rollout <percent> [--channel production]
  slipstream rollback [--channel production]
  slipstream status

Settings, from flags, the environment or slipstream.json in this folder:
  --server   SLIPSTREAM_SERVER       your update server, e.g. https://updates.example.com
  --app      SLIPSTREAM_APP          the app's id from the dashboard
  --token    SLIPSTREAM_TOKEN        the app's deploy token from the dashboard
  --key      SLIPSTREAM_PRIVATE_KEY  the private key: a file path, or the key itself (for CI)
`;

export function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=');
      if (v !== undefined) out[k] = v;
      else if (argv[i + 1] && !argv[i + 1].startsWith('--')) out[k] = argv[++i];
      else out[k] = true;
    } else out._.push(a);
  }
  return out;
}

export class CliError extends Error {}

/** Every file in a folder, with names relative to it. Hidden files are left out. */
export function collect(dir) {
  const out = [];
  const walk = (d, rel) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name.startsWith('.')) continue;
      const full = path.join(d, e.name), name = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(full, name);
      else if (e.isFile()) out.push({ name, data: new Uint8Array(fs.readFileSync(full)) });
    }
  };
  walk(dir, '');
  return out;
}

export async function run(argv, { env = process.env, cwd = process.cwd(), fetch: doFetch = fetch, print = console.log } = {}) {
  const a = parseArgs(argv);
  const cmd = a._[0] ?? 'help';
  let file = {};
  try { file = JSON.parse(fs.readFileSync(path.join(cwd, 'slipstream.json'), 'utf8')); } catch { /* none */ }
  const opt = (k, envName) => a[k] ?? env[envName] ?? file[k];
  const server = () => { const s = opt('server', 'SLIPSTREAM_SERVER'); if (!s) throw new CliError('Say which server: --server https://updates.example.com, SLIPSTREAM_SERVER, or "server" in slipstream.json.'); return String(s).replace(/\/+$/, ''); };
  const app = () => { const s = opt('app', 'SLIPSTREAM_APP'); if (!s) throw new CliError('Say which app: --app my-app, SLIPSTREAM_APP, or "app" in slipstream.json.'); return s; };
  const token = () => { const s = opt('token', 'SLIPSTREAM_TOKEN'); if (!s) throw new CliError('The deploy token is missing: --token or SLIPSTREAM_TOKEN. It\'s on the app\'s page in the dashboard.'); return s; };
  const channel = a.channel ?? 'production';
  async function call(method, route, body, headers = {}) {
    const res = await doFetch(server() + route, { method, headers: { Authorization: `Bearer ${token()}`, ...(body && !(body instanceof Uint8Array) ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body instanceof Uint8Array ? body : body ? JSON.stringify(body) : undefined });
    let data = {};
    try { data = await res.json(); } catch { /* not JSON */ }
    if (!res.ok) throw new CliError(data.error || `The server answered ${res.status}.`);
    return data;
  }
  const show = (s) => {
    print(`${s.name} (${s.id}) · ${s.active.total} active device${s.active.total === 1 ? '' : 's'} in the last 30 days`);
    for (const [n, c] of Object.entries(s.channels)) print(`  ${n.padEnd(11)} ${c.version ? `${c.version}${c.rollout < 100 ? ` to ${c.rollout}%${c.previous ? `, others on ${c.previous}` : ''}` : ''}` : 'built-in files'}`);
  };

  if (cmd === 'help' || a.help) { print(HELP); return 0; }
  if (cmd === 'keys') {
    const out = path.resolve(cwd, typeof a.out === 'string' ? a.out : 'slipstream-private.pem');
    if (fs.existsSync(out)) throw new CliError(`${path.basename(out)} already exists. Move it first; replacing a key means rebuilding your app.`);
    const k = await newKeys();
    fs.writeFileSync(out, k.privateKey, { mode: 0o600 });
    print(`Private key saved to ${path.relative(cwd, out) || out}. Keep it out of git, and store it as a secret in CI.\n`);
    print(`Public key (add it in the dashboard and in capacitor.config):\n\n${k.publicKey}\n`);
    print(`In capacitor.config.ts:\n\n  plugins: {\n    Slipstream: {\n      server: 'https://updates.example.com',\n      app: 'your-app-id',\n      channel: 'production',\n      publicKey: '${k.publicKey}',\n    },\n  },`);
    return 0;
  }
  if (cmd === 'deploy') {
    const dir = path.resolve(cwd, typeof a.dir === 'string' ? a.dir : ['dist', 'www', 'build'].find((d) => fs.existsSync(path.join(cwd, d))) ?? 'dist');
    if (!fs.existsSync(path.join(dir, 'index.html'))) throw new CliError(`There's no index.html in ${path.relative(cwd, dir) || dir}. Build your app first, or say where it is with --dir.`);
    let version = a.version;
    if (!version) { try { version = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8')).version; } catch { /* none */ } }
    if (!version || version === true) throw new CliError('Say the version: --version 2.4.1 (or set "version" in package.json).');
    const keyOpt = opt('key', 'SLIPSTREAM_PRIVATE_KEY');
    if (!keyOpt) throw new CliError('The private key is missing: --key slipstream-private.pem, or SLIPSTREAM_PRIVATE_KEY in CI.');
    const pem = String(keyOpt).includes('BEGIN PRIVATE KEY') ? String(keyOpt) : fs.readFileSync(path.resolve(cwd, String(keyOpt)), 'utf8');
    const files = collect(dir);
    const zip = writeZip(files, { deflate: (b) => zlib.deflateRawSync(b, { level: 9 }) });
    const signature = await signBundle(pem, zip);
    print(`Built bundle ${version}: ${files.length} files, ${(zip.length / 1e6).toFixed(2)} MB, sha256 ${(await sha256(zip)).slice(0, 12)}…`);
    const q = new URLSearchParams({ version: String(version) });
    if (a.channel) q.set('channel', String(a.channel));
    if (a.rollout) q.set('rollout', String(a.rollout));
    if (a['min-native']) q.set('min_native', String(a['min-native']));
    if (a.notes) q.set('notes', String(a.notes));
    const r = await call('POST', `/v1/apps/${app()}/bundles?${q}`, zip, { 'Content-Type': 'application/zip', 'X-Slipstream-Signature': signature });
    print(r.released ? `Uploaded, signed, and live on ${a.channel} for ${a.rollout ?? 100}% of devices.` : `Uploaded and signed. Release it with: slipstream release ${version} --channel production`);
    return 0;
  }
  if (cmd === 'release') {
    if (!a._[1]) throw new CliError('Say which version: slipstream release 2.4.1');
    show(await call('POST', `/v1/apps/${app()}/channels/${channel}`, { version: a._[1], rollout: Number(a.rollout ?? 100) }));
    return 0;
  }
  if (cmd === 'rollout') {
    if (!a._[1]) throw new CliError('Say the percentage: slipstream rollout 25');
    show(await call('POST', `/v1/apps/${app()}/channels/${channel}`, { rollout: Number(String(a._[1]).replace('%', '')) }));
    return 0;
  }
  if (cmd === 'rollback') { show(await call('POST', `/v1/apps/${app()}/channels/${channel}`, { rollback: true })); return 0; }
  if (cmd === 'status') {
    const s = await call('GET', `/v1/apps/${app()}`);
    show(s);
    for (const b of s.bundles.slice(0, 8)) print(`  ${b.version.padEnd(14)} ${String(b.stats.active).padStart(6)} active · ${b.stats.applied} applied · ${b.stats.rolled_back} rolled back${b.status === 'failed' ? ' · FAILED, not sent' : ''}`);
    return 0;
  }
  throw new CliError(`There's no command called ${cmd}. Run "slipstream help".`);
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url).pathname)) {
  run(process.argv.slice(2)).then((code) => process.exit(code), (e) => { console.error(e instanceof CliError ? e.message : e); process.exit(1); });
}

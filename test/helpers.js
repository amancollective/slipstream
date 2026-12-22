import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../server.mjs';
import { run } from '../cli/slipstream.mjs';
import { Updater } from '../plugin/src/core.js';
import { SimDevice } from '../src/sim.js';

export const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

/** Starts Slipstream with an empty data folder, an app, keys and a web folder to deploy. */
export async function start({ env = {}, withKey = true } = {}) {
  const dir = tmp('slipstream-');
  const logs = [];
  const server = await createServer({ env: { SLIPSTREAM_DEVICE_LIMIT: '100000', ...env }, dataDir: dir, log: (x) => logs.push(String(x)) });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const dash = async (method, route, body) => {
    const res = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json', 'X-Slipstream': '1' }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, data: await res.json() };
  };
  const project = tmp('slipstream-app-');
  const out = [];
  const cli = (args, extra = {}) => run(args, { cwd: project, env: { SLIPSTREAM_SERVER: base, SLIPSTREAM_APP: 'fernway', ...extra }, print: (x) => out.push(x) });
  await cli(['keys']);
  const publicKey = out.join('\n').match(/\n\n([A-Za-z0-9+/=]{80,})\n/)[1];
  const created = await dash('POST', '/api/apps', { name: 'Fernway', id: 'fernway', publicKey: withKey ? publicKey : '' });
  const token = created.data.token;
  const web = (version, extra = {}) => {
    const d = path.join(project, 'dist');
    fs.rmSync(d, { recursive: true, force: true });
    fs.mkdirSync(path.join(d, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(d, 'index.html'), `<!doctype html><title>Fernway ${version}</title><script src="assets/app.js"></script>`);
    fs.writeFileSync(path.join(d, 'assets/app.js'), `console.log("Fernway ${version}");`.repeat(40));
    fs.writeFileSync(path.join(d, '.DS_Store'), 'junk');
    for (const [k, v] of Object.entries(extra)) fs.writeFileSync(path.join(d, k), v);
  };
  const deploy = (version, args = []) => { web(version); return cli(['deploy', '--version', version, '--key', 'slipstream-private.pem', ...args], { SLIPSTREAM_TOKEN: token }); };
  const device = (id, opts = {}) => {
    const d = new SimDevice({ id, config: { server: base, app: 'fernway', channel: opts.channel ?? 'production', publicKey }, ...opts });
    d.updater = new Updater({ native: d.native, files: d.files, config: d.config });
    return d;
  };
  const stop = async () => { server.closeAllConnections(); await new Promise((r) => server.close(r)); fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(project, { recursive: true, force: true }); };
  return { server, base, dash, cli, out, deploy, web, device, token, publicKey, project, dir, stop, logs };
}

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { start } from './helpers.js';
import { FAIL_MIN } from '../src/store.js';

test('deploy, then a phone downloads, checks and loads it on the next launch', async () => {
  const t = await start();
  try {
    assert.equal(fs.statSync(path.join(t.project, 'slipstream-private.pem')).mode & 0o777, 0o600);
    assert.equal(await t.deploy('2.4.1', ['--channel', 'production']), 0);
    assert.match(t.out.join('\n'), /live on production for 100% of devices/);
    const phone = t.device('phone-0001-aaaa');
    phone.launch();
    assert.equal(phone.running, 'builtin');
    const r = await phone.updater.sync();
    assert.deepEqual(r, { status: 'downloaded', version: '2.4.1' });
    assert.ok(phone.disk.has(`${phone.state.pending.name}/index.html`));
    assert.ok(phone.disk.has(`${phone.state.pending.name}/assets/app.js`));
    assert.ok(![...phone.disk.keys()].some((k) => k.includes('.DS_Store')), 'hidden files left out');
    assert.equal(phone.running, 'builtin', 'not until the next launch');
    assert.deepEqual(await phone.updater.sync(), { status: 'pending', version: '2.4.1' });
    phone.launch();
    assert.equal(phone.running, '2.4.1');
    await phone.updater.ready();
    assert.equal(phone.state.current.version, '2.4.1');
    assert.deepEqual(await phone.updater.sync(), { status: 'up-to-date', version: '2.4.1' });
    const st = await t.cli(['status'], { SLIPSTREAM_TOKEN: t.token });
    assert.equal(st, 0);
    assert.match(t.out.join('\n'), /2\.4\.1\s+1 active · 1 applied · 0 rolled back/);
  } finally { await t.stop(); }
});

test('a version that never says it\'s ready rolls back, and enough of those stop it for everyone', async () => {
  const t = await start();
  try {
    await t.deploy('2.4.1', ['--channel', 'production']);
    const phones = Array.from({ length: FAIL_MIN + 2 }, (_, i) => t.device(`phone-${String(i).padStart(4, '0')}-bbbb`));
    for (const p of phones) { p.launch(); await p.updater.sync(); p.launch(); await p.updater.ready(); }
    await t.deploy('2.4.2', ['--channel', 'production']);
    // The first few phones get the broken 2.4.2: it starts, never calls ready(), and rolls back.
    for (const p of phones.slice(0, FAIL_MIN)) {
      assert.equal((await p.updater.sync()).version, '2.4.2');
      p.launch();
      assert.equal(p.running, '2.4.2');
      p.rollBack();
      assert.equal(p.running, '2.4.1');
      await p.updater.sync();
    }
    const s = (await t.dash('GET', '/api/state')).data.apps[0];
    const v242 = s.bundles.find((b) => b.version === '2.4.2');
    assert.equal(v242.status, 'failed');
    assert.equal(v242.stats.rolled_back, FAIL_MIN);
    assert.equal(s.channels.production.version, '2.4.1');
    assert.match(s.log.map((l) => l.text).join('\n'), /failed to start on 5 of 5 devices/);
    // Phones that never got it stay on 2.4.1.
    assert.deepEqual(await phones[FAIL_MIN].updater.sync(), { status: 'up-to-date', version: '2.4.1' });
    // And it can't be released again.
    await assert.rejects(() => t.cli(['release', '2.4.2'], { SLIPSTREAM_TOKEN: t.token }), /failed on devices/);
  } finally { await t.stop(); }
});

test('gradual rollouts, channels, rollback to built-in, and the lowest app version', async () => {
  const t = await start();
  try {
    await t.deploy('2.4.1', ['--channel', 'production']);
    await t.deploy('2.4.2', ['--channel', 'production', '--rollout', '20']);
    let got = { '2.4.1': 0, '2.4.2': 0 };
    for (let i = 0; i < 200; i++) { const r = await t.device(`phone-roll-${i}`).updater.sync(); got[r.version]++; }
    assert.ok(got['2.4.2'] > 20 && got['2.4.2'] < 60, `about 20% got 2.4.2: ${got['2.4.2']}`);
    assert.equal(got['2.4.1'] + got['2.4.2'], 200);
    await t.cli(['rollout', '100'], { SLIPSTREAM_TOKEN: t.token });
    assert.equal((await t.device('phone-after-100').updater.sync()).version, '2.4.2');
    // Beta gets its own version.
    await t.deploy('2.5.0-rc.1', ['--channel', 'beta', '--min-native', '1.5.0']);
    assert.deepEqual(await t.device('phone-beta-old', { channel: 'beta', nativeVersion: '1.4.0' }).updater.sync(), { status: 'up-to-date', version: 'builtin' });
    assert.equal((await t.device('phone-beta-new', { channel: 'beta', nativeVersion: '1.5.2' }).updater.sync()).version, '2.5.0-rc.1');
    // Rolling back twice reaches the built-in files, and phones go back to them.
    const p = t.device('phone-builtin-1');
    await p.updater.sync(); p.launch(); await p.updater.ready();
    assert.equal(p.state.current.version, '2.4.2');
    await t.cli(['rollback'], { SLIPSTREAM_TOKEN: t.token });
    await t.cli(['rollback'], { SLIPSTREAM_TOKEN: t.token });
    assert.deepEqual(await p.updater.sync(), { status: 'reset' });
    p.launch();
    assert.equal(p.next ?? p.serving, 'public');
  } finally { await t.stop(); }
});

test('only signed bundles are kept, and phones refuse anything that doesn\'t match', async () => {
  const t = await start();
  try {
    // Signed with a different key: the server refuses it.
    t.web('1.0.0');
    const other = path.join(t.project, 'other.pem');
    fs.renameSync(path.join(t.project, 'slipstream-private.pem'), path.join(t.project, 'mine.pem'));
    await t.cli(['keys', '--out', 'other.pem']);
    await assert.rejects(() => t.cli(['deploy', '--version', '1.0.0', '--key', other], { SLIPSTREAM_TOKEN: t.token }), /signature doesn't match/);
    // A wrong token, no index.html, a repeated version.
    await assert.rejects(() => t.cli(['deploy', '--version', '1.0.0', '--key', 'mine.pem'], { SLIPSTREAM_TOKEN: 'sst_wrong' }), /isn't Fernway's deploy token/);
    fs.rmSync(path.join(t.project, 'dist', 'index.html'), { force: true });
    await assert.rejects(() => t.cli(['deploy', '--version', '1.0.0', '--key', 'mine.pem'], { SLIPSTREAM_TOKEN: t.token }), /no index.html/);
    fs.writeFileSync(path.join(t.project, 'dist', 'index.html'), 'x');
    await t.cli(['deploy', '--version', '1.0.0', '--key', 'mine.pem', '--channel', 'production'], { SLIPSTREAM_TOKEN: t.token });
    await assert.rejects(() => t.cli(['deploy', '--version', '1.0.0', '--key', 'mine.pem'], { SLIPSTREAM_TOKEN: t.token }), /already has a version 1.0.0/);
    // Someone swaps the file on the server: the phone sees the checksum is wrong.
    const app = t.server.store.app('fernway');
    const file = t.server.store.bundlePath('fernway', app.bundles[0].id);
    const bytes = fs.readFileSync(file); bytes[bytes.length - 30] ^= 1; fs.writeFileSync(file, bytes);
    await assert.rejects(() => t.device('phone-tamper-1').updater.sync(), /doesn't match its checksum/);
    // Someone changes the checksum and the signature too: the signature check catches it.
    app.bundles[0].sha256 = (await import('../src/sign.js')).sha256 && await (await import('../src/sign.js')).sha256(new Uint8Array(bytes));
    await assert.rejects(() => t.device('phone-tamper-2').updater.sync(), /isn't signed with this app's key/);
  } finally { await t.stop(); }
});

test('devices are kept by a fingerprint, the API needs the right token, and CORS lets apps call it', async () => {
  const t = await start();
  try {
    await t.deploy('3.0.0', ['--channel', 'production']);
    await t.device('my-real-device-id-123').updater.sync();
    t.server.store.flush();
    const saved = fs.readFileSync(path.join(t.dir, 'slipstream.json'), 'utf8');
    assert.ok(!saved.includes('my-real-device-id-123'));
    assert.ok(!saved.includes(t.token));
    const pre = await fetch(`${t.base}/v1/check`, { method: 'OPTIONS', headers: { Origin: 'capacitor://localhost', 'Access-Control-Request-Method': 'POST' } });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get('access-control-allow-origin'), '*');
    assert.equal((await fetch(`${t.base}/v1/apps/fernway`)).status, 401);
    assert.equal((await fetch(`${t.base}/v1/apps/fernway`, { headers: { Authorization: `Bearer ${t.token}` } })).status, 200);
    const nope = await fetch(`${t.base}/v1/check`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ app: 'nope', device: 'abcdefghij' }) });
    assert.equal(nope.status, 404);
    // A new token replaces the old one.
    const n = await t.dash('POST', '/api/apps/fernway/token', {});
    assert.match(n.data.token, /^sst_/);
    assert.equal((await fetch(`${t.base}/v1/apps/fernway`, { headers: { Authorization: `Bearer ${t.token}` } })).status, 401);
  } finally { await t.stop(); }
});

test('an app without a public key can\'t take uploads, and the dashboard needs a password off this computer', async () => {
  const t = await start({ withKey: false });
  try {
    await assert.rejects(() => t.deploy('1.0.0'), /Add Fernway's public key/);
    await t.dash('PATCH', '/api/apps/fernway', { publicKey: t.publicKey });
    assert.equal(await t.deploy('1.0.0'), 0);
    assert.match(t.out.join('\n'), /Release it with: slipstream release 1.0.0/);
  } finally { await t.stop(); }
  const p = await start({ env: { SLIPSTREAM_PASSWORD: 'long enough password' } });
  try {
    assert.equal((await fetch(`${p.base}/api/state`)).status, 401);
    const res = await fetch(`${p.base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Slipstream': '1' }, body: JSON.stringify({ password: 'long enough password' }) });
    assert.equal(res.status, 200);
    const st = await fetch(`${p.base}/api/state`, { headers: { Cookie: res.headers.get('set-cookie').split(';')[0] } });
    assert.equal(st.status, 200);
  } finally { await p.stop(); }
});

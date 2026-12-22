import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import fs from 'node:fs';
import { writeZip, listZip, readEntry, ZipError, safeName } from '../src/zip.js';
import { newKeys, signBundle, verifyBundle } from '../src/sign.js';
import { compareVersions, bucket } from '../src/store.js';
import { pluginCopy } from '../scripts/build.mjs';

const enc = (s) => new TextEncoder().encode(s);

test('zips round-trip, compressed and stored', async () => {
  const files = [{ name: 'index.html', data: enc('<p>hi</p>'.repeat(100)) }, { name: 'a/b/c.js', data: enc('x') }, { name: 'img.bin', data: new Uint8Array([0, 1, 2, 255]) }];
  const zip = writeZip(files, { deflate: (b) => zlib.deflateRawSync(b) });
  const list = listZip(zip);
  assert.deepEqual(list.map((e) => [e.name, e.method]), [['index.html', 8], ['a/b/c.js', 0], ['img.bin', 0]]);
  for (const [i, e] of list.entries()) assert.deepEqual(await readEntry(zip, e), files[i].data);
});

test('zips with unsafe names or damage are refused', async () => {
  assert.equal(safeName('../etc/passwd'), null);
  assert.equal(safeName('/abs'), null);
  assert.equal(safeName('a//b'), null);
  assert.equal(safeName('C:/x'), null);
  assert.throws(() => writeZip([{ name: '../x', data: enc('x') }]), ZipError);
  assert.throws(() => listZip(enc('not a zip')), /isn't a zip/);
  const zip = writeZip([{ name: 'index.html', data: enc('hello world'.repeat(20)) }], { deflate: (b) => zlib.deflateRawSync(b) });
  const bad = zip.slice();
  bad[40] ^= 0xff;
  await assert.rejects(() => readEntry(bad, listZip(bad)[0]));
  // A hand-made zip entry that tries to climb out of the folder.
  const evil = writeZip([{ name: 'xx/index.html', data: enc('x') }]);
  const s = Buffer.from(evil).toString('latin1').replaceAll('xx/index.html', '../index.html');
  assert.throws(() => listZip(Buffer.from(s, 'latin1')), /isn't allowed/);
});

test('signatures: right key passes; other keys, other bytes and junk fail', async () => {
  const a = await newKeys(), b = await newKeys();
  const data = enc('bundle bytes');
  const sig = await signBundle(a.privateKey, data);
  assert.equal(await verifyBundle(a.publicKey, data, sig), true);
  assert.equal(await verifyBundle(b.publicKey, data, sig), false);
  assert.equal(await verifyBundle(a.publicKey, enc('bundle bytez'), sig), false);
  assert.equal(await verifyBundle(a.publicKey, data, 'AAAA'), false);
  assert.match(a.privateKey, /^-----BEGIN PRIVATE KEY-----/);
});

test('versions compare like people expect, and rollout buckets spread evenly', () => {
  assert.ok(compareVersions('2.4.10', '2.4.9') > 0);
  assert.ok(compareVersions('2.5.0-rc.1', '2.5.0') < 0);
  assert.ok(compareVersions('2.5.0-rc.2', '2.5.0-rc.10') < 0);
  assert.equal(compareVersions('1.0', '1.0.0'), 0);
  let under = 0;
  for (let i = 0; i < 4000; i++) if (bucket(`device-${i}`, 'b_one') < 25) under++;
  assert.ok(under > 850 && under < 1150, `about a quarter: ${under}`);
  assert.equal(bucket('d1', 'b_x'), bucket('d1', 'b_x'));
});

test('the plugin\'s copies of the shared code are up to date', () => {
  for (const n of ['sign', 'zip']) assert.equal(fs.readFileSync(new URL(`../plugin/src/${n}.js`, import.meta.url), 'utf8'), pluginCopy(n), `run npm run build: plugin/src/${n}.js is out of date`);
});

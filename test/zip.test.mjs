// Zip files as session exports use them (live/lib/zip.js), also checked against the system's own zip tools.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readZip, writeZip } from '../live/lib/zip.js';

const bytes = Uint8Array.from({ length: 200_000 }, (_, i) => (i * i) >> 5);
const files = [{ name: 'session/ü.txt', data: 'héllo '.repeat(500) }, { name: 'session/assets/a', data: bytes }, { name: 'empty', data: '' }];

test('what is written is read back', async () => {
  const zip = await readZip(await writeZip(files));
  assert.deepEqual([...zip.keys()], files.map((f) => f.name));
  assert.equal(await (await zip.get('session/ü.txt').blob()).text(), files[0].data);
  assert.deepEqual(new Uint8Array(await (await zip.get('session/assets/a').blob()).arrayBuffer()), bytes);
  assert.equal((await zip.get('empty').blob()).size, 0);
});

test('other tools read it, and one packed again with compression is read', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redaw-zip-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const plain = [files[1], { name: 'session/b.txt', data: files[0].data }];
  fs.writeFileSync(path.join(dir, 'a.zip'), Buffer.from(await (await writeZip(plain)).arrayBuffer()));
  try {
    execFileSync('unzip', ['-q', 'a.zip', '-d', 'out'], { cwd: dir });
    execFileSync('zip', ['-qr', '../b.zip', '.'], { cwd: path.join(dir, 'out') });
  } catch (e) {
    if (e.code === 'ENOENT') return t.skip('no zip/unzip here');
    throw e;
  }
  assert.deepEqual(new Uint8Array(fs.readFileSync(path.join(dir, 'out/session/assets/a'))), bytes);
  const zip = await readZip(new Blob([fs.readFileSync(path.join(dir, 'b.zip'))]));
  assert.equal(await (await zip.get('session/b.txt').blob()).text(), files[0].data);
});

test('damaged files are refused', async () => {
  await assert.rejects(readZip(new Blob(['nothing'])), /not a zip/);
  const whole = await writeZip(files);
  await assert.rejects(readZip(whole.slice(5000)), /damaged/);
});

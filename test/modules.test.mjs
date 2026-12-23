// The parts of the module system that need no page: whose line is whose, scoped replacing, the library on disk.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ownedLines, pattern, replaceIn } from '../src/ownership.js';
import { readLibrary } from '../vite/modules.js';

const mine = (before, after, now) => now.split('\n').filter((_, i) => ownedLines(before, after, now)[i]);

test('a module owns the lines it added, also after edits around and inside them', () => {
  const before = 'a\nb\nc\n', after = 'a\nM1\nM2\nM3\nb\nc\n';
  assert.deepEqual(mine(before, after, after), ['M1', 'M2', 'M3']);
  assert.deepEqual(mine(before, after, 'new\na\nM1\nM2\nM3\nb\nmore\nc\n'), ['M1', 'M2', 'M3']);
  assert.deepEqual(mine(before, after, 'a\nM1\nchanged\nM3\nb\nc\n'), ['M1', 'changed', 'M3']);
  assert.deepEqual(mine(before, after, 'a\nM1\nbetween\nM2\nM3\nb\nc\n'), ['M1', 'between', 'M2', 'M3']);
  assert.deepEqual(mine(before, after, before), []);
  assert.deepEqual(mine(null, 'x\ny', 'x\nother'), ['x', 'other']);
});

test('replaceIn replaces only where allowed and says what it left', () => {
  const text = 'foo(foo)\nfoobar\nfoo';
  const r = replaceIn(text, pattern('foo', { word: true }), '$1', { allow: (l) => l !== 2 });
  assert.equal(r.text, '$1($1)\nfoobar\nfoo');
  assert.deepEqual([r.hits, r.skipped], [[1, 1], [3]]);
  assert.equal(replaceIn('ab ab', pattern('a(b)', { regex: true }), '<$1$&$$>', { regex: true }).text, '<bab$> <bab$>');
  // a match reaching into a line that isn't allowed stays
  assert.deepEqual(replaceIn('x\ny', pattern('x\ny'), 'z', { allow: (l) => l === 0 }).skipped, [1]);
  assert.throws(() => pattern(''));
});

test('the library is read from disk, and a broken module says why', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'modules-'));
  const put = (p, s) => (fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true }), fs.writeFileSync(path.join(dir, p), s));
  put('good/module.json', '{"name":"Good","version":"1","description":"d"}');
  put('good/index.js', 'export {}');
  put('good/sub/a.css', 'a{}');
  put('good/README.md', 'not code');
  put('good/test/x.js', 'not code');
  put('bad/module.json', '{');
  put('empty/module.json', '{"name":"E","version":"1","description":"d"}');
  put('README.md', 'not a module');
  try {
    const lib = await readLibrary([dir, path.join(dir, 'missing')]);
    assert.deepEqual(lib.map((m) => m.id), ['bad', 'empty', 'good']);
    assert.match(lib[0].error, /module\.json/);
    assert.match(lib[1].error, /no files/);
    assert.deepEqual(lib[2].files.map((f) => f.path), ['index.js', 'sub/a.css']);
    assert.deepEqual([lib[2].requires, lib[2].local, lib[2].edits], [[], false, []]);
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test('the modules in the repo can be read', async () => {
  const root = path.resolve(import.meta.dirname, '..');
  const lib = await readLibrary([path.join(root, 'modules'), path.join(root, 'test/fixtures/modules')]);
  assert.deepEqual(lib.filter((m) => m.error), []);
  for (const m of lib) for (const r of m.requires) assert.ok(lib.some((x) => x.id === r), `${m.id} requires ${r}, which is missing`);
});

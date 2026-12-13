import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { readFileSync, readlinkSync, lstatSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { extract } from '../src/cli/apm/extract.ts';
import { createTarGz, createDeflateZip } from './helpers/archives.mjs';

const fixture = (n) => new Uint8Array(readFileSync(new URL(`./fixtures/archives/${n}`, import.meta.url)));
const withDir = async (fn) => {
  const dir = await mkdtemp(join(tmpdir(), 'ab-extract-'));
  try { await fn(dir); } finally { await rm(dir, { recursive: true, force: true }); }
};
const tree = async (dir) => (await readdir(dir, { recursive: true })).map((p) => p.replaceAll('\\', '/')).sort();

const canSymlink = await (async () => {
  const d = await mkdtemp(join(tmpdir(), 'ab-link-'));
  try { await writeFile(join(d, 'a'), ''); await symlink('a', join(d, 'b')); return true; }
  catch { return false; } finally { await rm(d, { recursive: true, force: true }); }
})();

test('a stored zip produces the release tree', () => withDir(async (d) => {
  await extract(fixture('apm-test.zip'), 'zip', d);
  assert.deepEqual(await tree(d), [
    'apm-windows-x86_64', 'apm-windows-x86_64/_internal', 'apm-windows-x86_64/_internal/base_library.zip',
    'apm-windows-x86_64/_internal/sub', 'apm-windows-x86_64/_internal/sub/data.txt', 'apm-windows-x86_64/apm.exe',
  ]);
  assert.equal(await readFile(join(d, 'apm-windows-x86_64/_internal/sub/data.txt'), 'utf8'), 'data\n');
}));

test('a deflated zip inflates', () => withDir(async (d) => {
  await extract(fixture('apm-test-deflate.zip'), 'zip', d);
  assert.equal(await readFile(join(d, 'apm-windows-x86_64/apm.exe'), 'utf8'), 'fake exe '.repeat(50));
  assert.equal(await readFile(join(d, 'apm-windows-x86_64/_internal/base_library.zip'), 'utf8'), 'lib '.repeat(100));
}));

test('a tar.gz produces the tree with GNU long and pax names, keeping the exec bit', () => withDir(async (d) => {
  await extract(fixture('apm-test.tar.gz'), 'tar.gz', d);
  const long = `apm-linux-x86_64/_internal/${'long-name-'.repeat(12)}.txt`;
  assert.deepEqual(await tree(d), [
    'apm-linux-x86_64', 'apm-linux-x86_64/_internal', long,
    'apm-linux-x86_64/_internal/lib.txt', 'apm-linux-x86_64/_internal/pax-named.txt', 'apm-linux-x86_64/apm',
  ].sort());
  assert.equal(await readFile(join(d, long), 'utf8'), 'long\n');
  assert.equal(await readFile(join(d, 'apm-linux-x86_64/_internal/pax-named.txt'), 'utf8'), 'pax\n');
  if (process.platform !== 'win32') {
    assert.ok((await stat(join(d, 'apm-linux-x86_64/apm'))).mode & 0o111);
    assert.equal((await stat(join(d, 'apm-linux-x86_64/_internal/lib.txt'))).mode & 0o111, 0);
  }
}));

for (const [label, name] of [['../evil', '../evil'], ['a/../../evil', 'a/../../evil'], ['absolute', '/tmp/evil'],
  ['drive letter', 'C:/evil'], ['backslash traversal', 'a\\..\\..\\evil']]) {
  test(`tar entry ${label} throws`, () => withDir(async (d) => {
    const dest = join(d, 'out');
    await assert.rejects(extract(createTarGz([{ name, data: 'x' }]), 'tar.gz', dest), /unsafe|outside/i);
    await assert.rejects(stat(join(d, 'evil')));
  }));
  test(`zip entry ${label} throws`, () => withDir(async (d) => {
    const dest = join(d, 'out');
    await assert.rejects(extract(createDeflateZip([{ path: name, data: 'x' }]), 'zip', dest), /unsafe|outside/i);
    await assert.rejects(stat(join(d, 'evil')));
  }));
}

test('names that only start with two dots (..foo) are ordinary names, not traversal', () => withDir(async (d) => {
  await extract(createTarGz([{ name: '..foo/x.txt', data: 'tar' }]), 'tar.gz', join(d, 't'));
  assert.equal(await readFile(join(d, 't', '..foo', 'x.txt'), 'utf8'), 'tar');
  await extract(createDeflateZip([{ path: '..bar', data: 'zip' }]), 'zip', join(d, 'z'));
  assert.equal(await readFile(join(d, 'z', '..bar'), 'utf8'), 'zip');
}));

test('a symlink to /etc throws', () => withDir(async (d) => {
  await assert.rejects(
    extract(createTarGz([{ name: 'apm/etc', type: 'symlink', linkname: '/etc' }]), 'tar.gz', d), /unsafe|outside/i);
  await assert.rejects(
    extract(createTarGz([{ name: 'apm/up', type: 'symlink', linkname: '../../..' }]), 'tar.gz', d), /unsafe|outside/i);
}));

test('a symlink that escapes through another symlink throws', { skip: !canSymlink && 'no symlink permission' }, () =>
  withDir(async (d) => {
    const entries = [
      { name: 'x/here', type: 'symlink', linkname: '.' },
      { name: 'x/escape', type: 'symlink', linkname: 'here/../..' },
    ];
    const out = join(d, 'out');
    // POSIX follows here/../.. to the parent of out, so extract must throw; Windows resolves '..' in a link
    // target lexically, so there it stays inside. Either way nothing may really resolve outside.
    const threw = await extract(createTarGz(entries), 'tar.gz', out).then(() => false, (e) => {
      assert.match(e.message, /outside/i);
      return true;
    });
    if (!threw) {
      const rel = relative(realpathSync(out), realpathSync(join(out, 'x/escape')));
      assert.ok(!rel.startsWith('..') && !isAbsolute(rel), rel);
    }
    if (process.platform !== 'win32') assert.ok(threw);
  }));

test('a symlink inside the tree is kept', { skip: !canSymlink && 'no symlink permission' }, () => withDir(async (d) => {
  await extract(createTarGz([
    { name: 'apm/_internal/libpython.so.3', data: 'lib' },
    { name: 'apm/_internal/libpython.so', type: 'symlink', linkname: 'libpython.so.3' },
  ]), 'tar.gz', d);
  assert.ok(lstatSync(join(d, 'apm/_internal/libpython.so')).isSymbolicLink());
  assert.equal(readlinkSync(join(d, 'apm/_internal/libpython.so')), 'libpython.so.3');
  assert.equal(await readFile(join(d, 'apm/_internal/libpython.so'), 'utf8'), 'lib');
}));

for (const [label, flag] of [['character device', '3'], ['fifo', '6'], ['unknown', 'Z']]) {
  test(`a tar entry of an unhandled type (${label}) throws`, () => withDir(async (d) => {
    await assert.rejects(extract(createTarGz([{ name: 'apm/x', type: 'other', flag }]), 'tar.gz', d),
      new RegExp(`unsupported tar entry type '${flag}'`));
  }));
}

test('a corrupt archive throws', () => withDir(async (d) => {
  await assert.rejects(extract(new Uint8Array([1, 2, 3]), 'zip', d));
  await assert.rejects(extract(new Uint8Array([1, 2, 3]), 'tar.gz', d));
}));

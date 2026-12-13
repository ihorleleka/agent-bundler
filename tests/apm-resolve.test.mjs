import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, posix, win32 } from 'node:path';
import { APM_MIN, APM_VERSION, assetFor } from '../src/cli/apm/assets.ts';
import { cacheRoot } from '../src/cli/apm/cache.ts';
import { apmCommand, findOnPath, resolveApm } from '../src/cli/apm/resolve.ts';

let dir;
before(async () => { dir = await mkdtemp(join(tmpdir(), 'ab-resolve-')); });
after(() => rm(dir, { recursive: true, force: true }));
let n = 0;
const fresh = (name = 'd') => { const p = join(dir, `${name}-${n++}`); mkdirSync(p, { recursive: true }); return p; };

test('pinned versions', () => {
  assert.equal(APM_VERSION, '0.39.4');
  assert.equal(APM_MIN, '0.39.4');
});

test('assetFor maps platform and arch to the release asset', () => {
  assert.equal(assetFor('win32', 'arm64'), undefined);
  assert.equal(assetFor('freebsd', 'x64'), undefined);
  assert.equal(assetFor('linux', 'ia32'), undefined);
  assert.deepEqual(assetFor('darwin', 'x64'), {
    file: 'apm-darwin-x86_64.tar.gz', dir: 'apm-darwin-x86_64', exe: 'apm',
    sha256: '9eb0aaeba050aefb101be49540504006dbd8501e59de6e19c4280c7183b6b3e1',
  });
  assert.deepEqual(assetFor('win32', 'x64'), {
    file: 'apm-windows-x86_64.zip', dir: 'apm-windows-x86_64', exe: 'apm.exe',
    sha256: '9537cce19943df82a12e1fcb7e0bb7f1647ca24be16d607b2c14fcd09cb69448',
  });
  assert.equal(assetFor('darwin', 'arm64').sha256, '32a2350052331b55f1c12f8dc9c847550c7e54922a3fbfc0e77536b5e4ddb357');
  assert.equal(assetFor('linux', 'arm64').sha256, '16e388d8c9da852e8f0f896009e784f6775bd6eaf709ce54e510f6d10725ab9b');
  assert.equal(assetFor('linux', 'x64').file, 'apm-linux-x86_64.tar.gz');
  assert.equal(assetFor('linux', 'x64').sha256, 'ecc3662ded71e3edf4ce667433139fded71f00c1a6a29f57e074001d8b3f4948');
});

test('cacheRoot per OS', () => {
  assert.equal(cacheRoot({ LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' }, 'win32', 'C:\\Users\\u'),
    win32.join('C:\\Users\\u\\AppData\\Local', 'agent-bundler', 'apm'));
  assert.equal(cacheRoot({}, 'win32', 'C:\\Users\\u'), win32.join('C:\\Users\\u', 'AppData', 'Local', 'agent-bundler', 'apm'));
  assert.equal(cacheRoot({ XDG_CACHE_HOME: '/x/cache' }, 'linux', '/home/u'), '/x/cache/agent-bundler/apm');
  assert.equal(cacheRoot({}, 'linux', '/home/u'), '/home/u/.cache/agent-bundler/apm');
  assert.equal(cacheRoot({}, 'darwin', '/Users/u'), '/Users/u/.cache/agent-bundler/apm');
  assert.equal(cacheRoot({ XDG_CACHE_HOME: 'relative' }, 'linux', '/home/u'), posix.join('/home/u', '.cache/agent-bundler/apm'));
});

test('apmCommand runs .js and .mjs through node, anything else directly', () => {
  assert.deepEqual(apmCommand('/x/apm.mjs', ['--version']), { file: process.execPath, args: ['/x/apm.mjs', '--version'] });
  assert.deepEqual(apmCommand('/x/apm.js', []), { file: process.execPath, args: ['/x/apm.js'] });
  assert.deepEqual(apmCommand('/x/apm', ['install']), { file: '/x/apm', args: ['install'] });
});

test('findOnPath finds apm.exe on win32 through Path', () => {
  const a = fresh('a'), b = fresh('b');
  writeFileSync(join(b, 'apm.exe'), '');
  writeFileSync(join(a, 'apm'), ''); // not the Windows name
  assert.equal(findOnPath('apm', { Path: `${a};${b}` }, 'win32'), join(b, 'apm.exe'));
  assert.equal(findOnPath('apm', { PATH: `${a};${b}` }, 'win32'), join(b, 'apm.exe'));
  assert.equal(findOnPath('apm', { Path: a }, 'win32'), undefined);
  assert.equal(findOnPath('apm', {}, 'win32'), undefined);
});

test('findOnPath strips quotes around win32 PATH entries', () => {
  const b = fresh('quoted dir');
  writeFileSync(join(b, 'apm.exe'), '');
  assert.equal(findOnPath('apm', { Path: `"${b}"` }, 'win32'), join(b, 'apm.exe'));
});

test('findOnPath finds apm on POSIX, skipping folders and empty entries', () => {
  const a = fresh('a'), b = fresh('b');
  mkdirSync(join(a, 'apm')); // a folder named apm is not a match
  writeFileSync(join(b, 'apm'), '');
  chmodSync(join(b, 'apm'), 0o755);
  // ':' splits on POSIX; on a Windows test host the drive colon makes POSIX paths impossible, so build them only there
  if (process.platform !== 'win32') {
    assert.equal(findOnPath('apm', { PATH: `:${a}:${b}` }, 'linux'), join(b, 'apm'));
    const c = fresh('c');
    writeFileSync(join(c, 'apm'), '');
    chmodSync(join(c, 'apm'), 0o644);
    assert.equal(findOnPath('apm', { PATH: c }, 'linux'), undefined, 'not executable');
  }
  assert.equal(findOnPath('apm', {}, 'linux'), undefined);
});

// --- resolveApm ---

const ZIP = new Uint8Array(readFileSync(new URL('./fixtures/archives/apm-test.zip', import.meta.url)));
const ZIP_SHA = createHash('sha256').update(ZIP).digest('hex');
const ASSET = { file: 'apm-test.zip', sha256: ZIP_SHA, dir: 'apm-windows-x86_64', exe: 'apm.exe' };

function harness({ pathVersion, bytes = ZIP, flag } = {}) {
  const cache = fresh('cache');
  const bin = fresh('bin');
  const exeName = process.platform === 'win32' ? 'apm.exe' : 'apm';
  if (pathVersion !== undefined) { writeFileSync(join(bin, exeName), ''); chmodSync(join(bin, exeName), 0o755); }
  const lines = [], errors = [], fetched = [], execs = [];
  const ctx = {
    ...(flag ? { apm: flag } : {}),
    env: { PATH: bin, Path: bin, LOCALAPPDATA: cache, XDG_CACHE_HOME: cache },
    out: { line: (s) => lines.push(s), warn: (s) => errors.push(s), error: (s) => errors.push(s) },
    exec: async (file, args) => { execs.push([file, ...args]); return { code: 0, stdout: `Agent Package Manager (APM) CLI version ${pathVersion}\n` }; },
    fetchImpl: async (url) => { fetched.push(String(url)); return new Response(bytes); },
  };
  const root = cacheRoot(ctx.env, process.platform, dir);
  return { ctx, lines, errors, fetched, execs, bin, root, exeName };
}

test('apm on PATH at the minimum version is used', async () => {
  const h = harness({ pathVersion: '0.39.4' });
  const r = await resolveApm(h.ctx, { asset: ASSET });
  assert.deepEqual(r, { path: join(h.bin, h.exeName), version: '0.39.4', source: 'path' });
  assert.deepEqual(h.execs, [[join(h.bin, h.exeName), '--version']]);
  assert.deepEqual(h.fetched, []);
  assert.deepEqual(h.lines, [`Using APM 0.39.4 (path: ${join(h.bin, h.exeName)})`]);
});

test('a newer apm on PATH is used too', async () => {
  const h = harness({ pathVersion: '0.40.0' });
  assert.equal((await resolveApm(h.ctx, { asset: ASSET })).source, 'path');
});

test('an old apm on PATH falls through to download, then the cache', async () => {
  const h = harness({ pathVersion: '0.30.0' });
  const r = await resolveApm(h.ctx, { asset: ASSET });
  assert.equal(r.source, 'download');
  assert.equal(r.version, APM_VERSION);
  assert.equal(r.path, join(h.root, APM_VERSION, 'apm-windows-x86_64', 'apm.exe'));
  assert.ok(existsSync(r.path));
  assert.deepEqual(h.fetched, [`https://github.com/microsoft/apm/releases/download/v${APM_VERSION}/apm-test.zip`]);
  if (process.platform !== 'win32') assert.equal((await import('node:fs')).statSync(r.path).mode & 0o777, 0o755);
  assert.deepEqual(readdirSync(h.root), [APM_VERSION], 'no tmp dir left behind');
  assert.equal(readFileSync(join(h.root, APM_VERSION, '.complete'), 'utf8'), ZIP_SHA);

  const again = await resolveApm(h.ctx, { asset: ASSET });
  assert.deepEqual(again, { path: r.path, version: APM_VERSION, source: 'cache' });
  assert.equal(h.fetched.length, 1, 'fetch not called for the cache');
  assert.deepEqual(h.lines.filter((l) => l.startsWith('Using APM')), [`Using APM ${APM_VERSION} (download: ${r.path})`], 'printed once');
});

test('unparseable version output falls through', async () => {
  const h = harness({ pathVersion: '0.39.4' });
  h.ctx.exec = async () => ({ code: 0, stdout: '0.30.0\n' });
  assert.equal((await resolveApm(h.ctx, { asset: ASSET })).source, 'download');
});

test('APM_RELEASE_BASE_URL overrides the download base', async () => {
  const h = harness();
  h.ctx.env.APM_RELEASE_BASE_URL = 'http://127.0.0.1:9/mirror';
  await resolveApm(h.ctx, { asset: ASSET });
  assert.deepEqual(h.fetched, [`http://127.0.0.1:9/mirror/v${APM_VERSION}/apm-test.zip`]);
});

test('a wrong hash errors with the install link and leaves no cache', async () => {
  const h = harness({ bytes: new Uint8Array([1, 2, 3]) });
  await assert.rejects(resolveApm(h.ctx, { asset: ASSET }), (e) => {
    assert.match(e.message, /checksum/i);
    assert.match(e.message, /https:\/\/github\.com\/microsoft\/apm#install/);
    return true;
  });
  assert.ok(!existsSync(join(h.root, APM_VERSION)));
  assert.deepEqual(existsSync(h.root) ? readdirSync(h.root) : [], []);
});

test('an HTTP error errors with the install link', async () => {
  const h = harness();
  h.ctx.fetchImpl = async () => new Response('nope', { status: 404 });
  await assert.rejects(resolveApm(h.ctx, { asset: ASSET }), /404[\s\S]*microsoft\/apm#install/);
});

test('an archive that fails to extract leaves no cache (Review Focus 4)', async () => {
  const bad = new Uint8Array(64);
  const h = harness({ bytes: bad });
  const asset = { ...ASSET, sha256: createHash('sha256').update(bad).digest('hex') };
  await assert.rejects(resolveApm(h.ctx, { asset }), /Could not extract apm-test\.zip[\s\S]*microsoft\/apm#install[\s\S]*--apm/);
  assert.deepEqual(existsSync(h.root) ? readdirSync(h.root) : [], []);
});

test('an archive without the executable leaves no cache', async () => {
  const h = harness();
  await assert.rejects(resolveApm(h.ctx, { asset: { ...ASSET, exe: 'missing.exe' } }), /missing\.exe/);
  assert.deepEqual(existsSync(h.root) ? readdirSync(h.root) : [], []);
});

test('a leftover tmp dir from a crash is ignored and a fresh download succeeds (Review Focus 4)', async () => {
  const h = harness();
  const stale = join(h.root, `${APM_VERSION}.tmp-123`, 'apm-windows-x86_64');
  mkdirSync(stale, { recursive: true });
  writeFileSync(join(stale, 'apm.exe'), 'half');
  const r = await resolveApm(h.ctx, { asset: ASSET });
  assert.equal(r.source, 'download');
  assert.equal(readFileSync(r.path, 'utf8'), 'fake exe\n');
});

test('a cache dir without the executable is replaced', async () => {
  const h = harness();
  mkdirSync(join(h.root, APM_VERSION, 'junk'), { recursive: true });
  const r = await resolveApm(h.ctx, { asset: ASSET });
  assert.equal(r.source, 'download');
  assert.ok(existsSync(r.path));
});

test('losing the rename race uses the winner', async () => {
  const h = harness();
  const winner = join(h.root, APM_VERSION, 'apm-windows-x86_64');
  h.ctx.fetchImpl = async () => {
    // another process finishes while this one downloads
    mkdirSync(winner, { recursive: true });
    writeFileSync(join(winner, 'apm.exe'), 'winner');
    writeFileSync(join(h.root, APM_VERSION, '.complete'), ZIP_SHA);
    return new Response(ZIP);
  };
  const r = await resolveApm(h.ctx, { asset: ASSET });
  assert.equal(readFileSync(r.path, 'utf8'), 'winner');
  assert.deepEqual(readdirSync(h.root), [APM_VERSION]);
});

for (const [label, marker] of [['no .complete marker', undefined], ['a .complete for another hash', 'f'.repeat(64)]]) {
  test(`a cache dir with the exe but ${label} is a miss and gets replaced`, async () => {
    const h = harness();
    const old = join(h.root, APM_VERSION, 'apm-windows-x86_64');
    mkdirSync(old, { recursive: true });
    writeFileSync(join(old, 'apm.exe'), 'half');
    if (marker) writeFileSync(join(h.root, APM_VERSION, '.complete'), marker);
    const r = await resolveApm(h.ctx, { asset: ASSET });
    assert.equal(r.source, 'download');
    assert.equal(readFileSync(r.path, 'utf8'), 'fake exe\n');
    assert.equal(readFileSync(join(h.root, APM_VERSION, '.complete'), 'utf8'), ZIP_SHA);
    assert.deepEqual(readdirSync(h.root), [APM_VERSION], 'the old dir was set aside and removed');
  });
}

test('tmp dirs older than an hour are removed, younger ones (maybe another machine\'s) are kept', async () => {
  const h = harness();
  const old = join(h.root, `${APM_VERSION}.tmp-1-aaaa`);
  const young = join(h.root, `${APM_VERSION}.tmp-999999999-bbbb`);
  mkdirSync(old, { recursive: true });
  mkdirSync(young, { recursive: true });
  const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
  utimesSync(old, twoHoursAgo, twoHoursAgo);
  await resolveApm(h.ctx, { asset: ASSET });
  assert.deepEqual(readdirSync(h.root).sort(), [APM_VERSION, `${APM_VERSION}.tmp-999999999-bbbb`].sort());
});

test('the download has a timeout, and timing out errors with the install link', async () => {
  const h = harness();
  h.ctx.fetchImpl = async (url, init) => {
    assert.ok(init?.signal instanceof AbortSignal, 'fetch gets a signal');
    throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  };
  await assert.rejects(resolveApm(h.ctx, { asset: ASSET }), /no answer within 5 minutes[\s\S]*microsoft\/apm#install/);
});

test('an unsupported platform errors with the install link', async () => {
  const h = harness();
  await assert.rejects(resolveApm(h.ctx, { platform: 'win32', arch: 'arm64' }), /win32[\s\S]*arm64[\s\S]*microsoft\/apm#install/);
  assert.deepEqual(h.fetched, []);
});

test('--apm wins over everything', async () => {
  const h = harness({ pathVersion: '0.39.4' });
  const flagged = join(fresh('flag'), 'my-apm.mjs');
  writeFileSync(flagged, '');
  h.ctx.apm = flagged;
  const r = await resolveApm(h.ctx, { asset: ASSET });
  assert.deepEqual(r, { path: flagged, version: '0.39.4', source: 'flag' });
  assert.deepEqual(h.execs, [[process.execPath, flagged, '--version']]);
});

test('--apm pointing at nothing errors', async () => {
  const h = harness();
  h.ctx.apm = join(dir, 'nope', 'apm');
  await assert.rejects(resolveApm(h.ctx, { asset: ASSET }), /--apm/);
});

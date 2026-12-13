import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isNewer, shouldCheck, findLatest, updateNotice, noticeText, updateCacheFile } from '../src/cli/update-notice.ts';

const dirs = [];
after(() => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))));
const tmp = async () => { const d = await mkdtemp(join(tmpdir(), 'ab-upd-')); dirs.push(d); return d; };
const registry = (version) => async () => ({ ok: true, json: async () => ({ version }) });
const HOUR = 3_600_000;

test('isNewer: compares major, minor and patch numerically; a prerelease is older than its release', () => {
  assert.equal(isNewer('0.3.0', '0.2.0'), true);
  assert.equal(isNewer('0.10.0', '0.9.0'), true, 'numeric, not text');
  assert.equal(isNewer('1.0.0', '0.99.99'), true);
  assert.equal(isNewer('0.2.0', '0.2.0'), false);
  assert.equal(isNewer('0.1.9', '0.2.0'), false);
  assert.equal(isNewer('0.3.0', '0.3.0-rc.1'), true);
  assert.equal(isNewer('0.3.0-rc.1', '0.3.0'), false);
  assert.equal(isNewer('garbage', '0.2.0'), false);
  assert.equal(isNewer('0.3.0', 'garbage'), false);
});

test('shouldCheck: only an installed tool at a terminal, never in CI, under npx, for apm, or when opted out', () => {
  const ok = { stderrIsTTY: true, command: 'apply' };
  assert.equal(shouldCheck({}, ok), true);
  assert.equal(shouldCheck({}, { ...ok, command: undefined }), true, 'also for --help');
  assert.equal(shouldCheck({}, { ...ok, stderrIsTTY: false }), false, 'piped output stays clean');
  assert.equal(shouldCheck({ CI: 'true' }, ok), false);
  assert.equal(shouldCheck({ NO_UPDATE_NOTIFIER: '1' }, ok), false);
  assert.equal(shouldCheck({ AGENT_BUNDLER_NO_UPDATE_CHECK: '1' }, ok), false);
  assert.equal(shouldCheck({ npm_command: 'exec' }, ok), false, 'npx always runs what it fetched');
  assert.equal(shouldCheck({}, { ...ok, command: 'apm' }), false, 'apm output is passed through untouched');
});

test('updateCacheFile: next to the APM cache, per platform', () => {
  assert.equal(updateCacheFile({ LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local' }, 'win32', 'C:\\Users\\a'), 'C:\\Users\\a\\AppData\\Local\\agent-bundler\\update-check.json');
  assert.equal(updateCacheFile({ XDG_CACHE_HOME: '/x' }, 'linux', '/home/a'), '/x/agent-bundler/update-check.json');
  assert.equal(updateCacheFile({}, 'darwin', '/Users/a'), '/Users/a/.cache/agent-bundler/update-check.json');
});

test('findLatest: asks the registry, caches the answer, and does not ask again within a day', async () => {
  const cacheFile = join(await tmp(), 'sub', 'update-check.json');
  let calls = 0;
  const fetchImpl = async (url, init) => {
    calls++;
    assert.match(String(url), /registry\.npmjs\.org\/@ihorleleka%2Fagent-bundler\/latest$/);
    assert.ok(init.signal, 'has a timeout');
    return registry('0.3.0')();
  };
  let now = 1_000_000;
  const deps = { cacheFile, fetchImpl, now: () => now };
  assert.equal(await findLatest(deps), '0.3.0');
  assert.equal(calls, 1);
  assert.deepEqual(JSON.parse(await readFile(cacheFile, 'utf8')), { checkedAt: 1_000_000, latest: '0.3.0' });
  now += 23 * HOUR;
  assert.equal(await findLatest(deps), '0.3.0');
  assert.equal(calls, 1, 'fresh cache');
  now += 2 * HOUR;
  assert.equal(await findLatest(deps), '0.3.0');
  assert.equal(calls, 2, 'stale cache asks again');
});

test('findLatest: a failing or slow registry is silent, keeps the last known version and is not retried at once', async () => {
  const cacheFile = join(await tmp(), 'update-check.json');
  await writeFile(cacheFile, JSON.stringify({ checkedAt: 0, latest: '0.3.0' }));
  let calls = 0;
  const down = async () => { calls++; throw new Error('offline'); };
  const deps = { cacheFile, fetchImpl: down, now: () => 10 * HOUR * 10 };
  assert.equal(await findLatest(deps), '0.3.0', 'falls back to the last known');
  assert.equal(calls, 1);
  assert.equal(await findLatest(deps), '0.3.0');
  assert.equal(calls, 1, 'the failed attempt counts as a check, so a day offline is not a request per run');
  const empty = { cacheFile: join(await tmp(), 'none.json'), fetchImpl: down, now: () => 1 };
  assert.equal(await findLatest(empty), null);
});

test('findLatest: a response that is not a plain version is ignored (it came from the network)', async () => {
  for (const bad of ['0.3.0\u001b[2J', '<script>', '', 42, null, '1.2', 'latest']) {
    const cacheFile = join(await tmp(), 'update-check.json');
    assert.equal(await findLatest({ cacheFile, fetchImpl: registry(bad), now: () => 1 }), null, String(bad));
  }
  const notOk = async () => ({ ok: false, json: async () => ({ version: '9.9.9' }) });
  assert.equal(await findLatest({ cacheFile: join(await tmp(), 'u.json'), fetchImpl: notOk, now: () => 1 }), null);
});

test('findLatest: corrupt cache files are treated as no cache', async () => {
  for (const content of ['{', 'null', '{"checkedAt":"x","latest":5}', '{"checkedAt":1,"latest":"evil\\u001b"}']) {
    const cacheFile = join(await tmp(), 'update-check.json');
    await writeFile(cacheFile, content);
    assert.equal(await findLatest({ cacheFile, fetchImpl: registry('0.4.0'), now: () => 10 * HOUR * 10 }), '0.4.0', content);
  }
});

test('updateNotice: a line naming both versions and the command, only when a newer one exists', async () => {
  const cacheFile = join(await tmp(), 'update-check.json');
  const deps = { cacheFile, fetchImpl: registry('0.3.0'), now: () => 1 };
  const text = await updateNotice('0.2.0', deps);
  assert.equal(text, noticeText('0.2.0', '0.3.0'));
  assert.match(text, /0\.2\.0/);
  assert.match(text, /0\.3\.0/);
  assert.deepEqual(text.split('\n').slice(1), ['  npm install -g @ihorleleka/agent-bundler@latest'], 'the command is alone on its line, ready to copy');
  assert.equal(await updateNotice('0.3.0', deps), null, 'up to date');
  assert.equal(await updateNotice('0.4.0', deps), null, 'ahead of the registry (a local build)');
});

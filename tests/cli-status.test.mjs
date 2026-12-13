import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCli } from './helpers/run-cli.mjs';

const FAKE_APM = fileURLToPath(new URL('./helpers/fake-apm.mjs', import.meta.url));

let dir;
let n = 0;
before(async () => { dir = await realpath(await mkdtemp(join(tmpdir(), 'ab-status-'))); });
after(() => rm(dir, { recursive: true, force: true }));

const manifest = (name, version = '1.0.0') => `name: ${name}\nversion: ${version}\ntargets: [claude]\n`;
const indent = (s) => s.trim().split('\n').map((l) => `      ${l}`).join('\n');
const SNAPSHOT = `schemaVersion: 1
name: team
repositories:
  - name: a
    path: a
    apm:
${indent(manifest('a'))}
  - name: b
    path: b
    apm:
${indent(manifest('b'))}
`;

/** A root as `apply` leaves it: both manifests match the snapshot; `locks` lists repos with apm.lock.yaml. */
async function setup(locks = []) {
  const base = join(dir, `case-${++n}`);
  const root = join(base, 'root');
  for (const r of ['a', 'b']) {
    await mkdir(join(root, r), { recursive: true });
    await writeFile(join(root, r, 'apm.yml'), manifest(r));
    if (locks.includes(r)) await writeFile(join(root, r, 'apm.lock.yaml'), "lockfile_version: '4'\ndependencies: []\n");
  }
  await writeFile(join(root, '.agentbundle.yaml'), SNAPSHOT);
  return { root, log: join(base, 'apm.log') };
}

async function calls(log) {
  if (!existsSync(log)) return [];
  return (await readFile(log, 'utf8')).trim().split('\n').filter(Boolean).map((l) => {
    const { cwd, args } = JSON.parse(l);
    return `${basename(cwd)}: ${args.join(' ')}`;
  });
}

const run = (c, cmd = 'status', extra = [], env = {}) =>
  runCli([cmd, '--root', c.root, '--apm', FAKE_APM, ...extra], { env: { FAKE_APM_LOG: c.log, ...env } });

test('status: unchanged repos match, exit 0; no lockfile means not installed yet', async () => {
  const c = await setup();
  const r = await run(c);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /a\s+matches/);
  assert.match(r.stdout, /b\s+matches/);
  assert.match(r.stdout, /a: not installed yet/);
  assert.deepEqual(await calls(c.log), [], 'no apm outdated without a lockfile');
});

test('status: CRLF and comments still match', async () => {
  const c = await setup();
  await writeFile(join(c.root, 'a', 'apm.yml'), `# team file\r\n${manifest('a').replace(/\n/g, '\r\n')}`);
  const r = await run(c);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /a\s+matches/);
});

test('status: an edited version is drifted, exit 1', async () => {
  const c = await setup();
  await writeFile(join(c.root, 'b', 'apm.yml'), manifest('b', '1.1.0'));
  const r = await run(c);
  assert.equal(r.code, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /a\s+matches/);
  assert.match(r.stdout, /b\s+drifted/);
});

test('status: only approval records added still matches', async () => {
  const c = await setup();
  await writeFile(join(c.root, 'a', 'apm.yml'), `${manifest('a')}executables:\n  allow:\n    x/y:\n      plugin: sha256:${'0'.repeat(64)}\n`);
  const r = await run(c);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /a\s+matches/);
});

test('status: a missing folder or apm.yml is missing, exit 1', async () => {
  const c = await setup();
  await rm(join(c.root, 'b'), { recursive: true });
  await rm(join(c.root, 'a', 'apm.yml'));
  const r = await run(c);
  assert.equal(r.code, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /a\s+missing/);
  assert.match(r.stdout, /b\s+missing/);
});

test('status: apm outdated runs where there is a lockfile and its output is shown', async () => {
  const c = await setup(['b']);
  const r = await run(c, 'status', [], { FAKE_APM_STDOUT: 'pkg  v1  v2  outdated' });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.deepEqual(await calls(c.log), ['b: outdated']);
  assert.match(r.stdout, /pkg {2}v1 {2}v2 {2}outdated/);
  assert.match(r.stdout, /a: not installed yet/);
});

test('status: a failing apm outdated is reported, exit 1', async () => {
  const c = await setup(['a']);
  const r = await run(c, 'status', [], { FAKE_APM_FAIL_ON: 'outdated' });
  assert.equal(r.code, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /apm outdated failed in a/);
});

test('status: nothing to compare is refused', async () => {
  const empty = join(dir, `case-${++n}`);
  await mkdir(empty);
  const r = await runCli(['status', '--root', empty]);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /Nothing to check/);
});

// ---- update -------------------------------------------------------------

test('update: apm update in each repo in order, --yes passed through, then the share reminder', async () => {
  const c = await setup();
  const r = await run(c, 'update', ['--yes']);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.deepEqual(await calls(c.log), ['a: update --yes', 'b: update --yes']);
  assert.match(r.stdout, /Run `agent-bundler share --pin` to share a link with these versions\./);
});

test('update: without --yes no flag is added; a failure stops the run, exit 1', async () => {
  const c = await setup();
  const r = await run(c, 'update', [], { FAKE_APM_FAIL_ON: 'update', FAKE_APM_FAIL_IN: 'a' });
  assert.equal(r.code, 1, r.stdout + r.stderr);
  assert.deepEqual(await calls(c.log), ['a: update']);
  assert.match(r.stderr, /apm update failed in a/);
});

test('update: a missing repo folder refuses before running anything', async () => {
  const c = await setup();
  await rm(join(c.root, 'b'), { recursive: true });
  const r = await run(c, 'update', ['--yes']);
  assert.equal(r.code, 2, r.stdout + r.stderr);
  assert.deepEqual(await calls(c.log), []);
});

// ---- apm passthrough ----------------------------------------------------

test('apm: passes every argument through unchanged, in the current folder, with its exit code', async () => {
  const c = await setup();
  const cwd = join(c.root, 'a');
  const ok = await runCli(['--apm', FAKE_APM, 'apm', 'deps', 'list', '--yes', '--root', 'x', '-v', '--help'], { cwd, env: { FAKE_APM_LOG: c.log } });
  assert.equal(ok.code, 0, ok.stdout + ok.stderr);
  assert.deepEqual(await calls(c.log), ['a: deps list --yes --root x -v --help']);
  assert.doesNotMatch(ok.stdout, /Using APM/, 'stdout stays APM\'s own');
  const bad = await runCli(['--apm', FAKE_APM, 'apm', 'install'], { cwd, env: { FAKE_APM_FAIL_ON: 'install' } });
  assert.equal(bad.code, 1);
});

// ---- the shared comparison ----------------------------------------------

test('sameManifest ignores approval records and an empty executables gate, nothing else', async () => {
  const { sameManifest } = await import('../src/cli/plan.ts');
  const plain = await readFile(new URL('./fixtures/apm/plain.apm.yml', import.meta.url), 'utf8');
  const approved = await readFile(new URL('./fixtures/apm/approved.apm.yml', import.meta.url), 'utf8');
  assert.equal(sameManifest(approved, plain), true);
  assert.equal(sameManifest(plain, approved), true);
  assert.equal(sameManifest(`${plain}executables: {}\n`, plain), true);
  assert.equal(sameManifest(`${plain}executables:\n  deny:\n    x/y: { hooks: true }\n`, plain), false);
  assert.equal(sameManifest(plain.replace('1.0.0', '1.0.1'), plain), false);
  assert.equal(sameManifest('a: [', plain), false);
});

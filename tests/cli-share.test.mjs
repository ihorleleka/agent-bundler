import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, stat, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { runCli } from './helpers/run-cli.mjs';
import { decodeLink } from '../src/core/link.ts';
import { openUrl } from '../src/cli/open.ts';

const fixture = (f) => readFile(new URL(`./fixtures/apm/${f}`, import.meta.url), 'utf8');
const BASE = 'https://ihorleleka.dev/forge/agent-bundler/';
const HOOKIFY = 'c976f697a0dd0ea98e9836908c6954f490674239';

let dir;
let n = 0;
before(async () => { dir = await realpath(await mkdtemp(join(tmpdir(), 'ab-share-'))); });
after(() => rm(dir, { recursive: true, force: true }));

const SNAPSHOT = `schemaVersion: 1
name: team
repositories:
  - name: api
    path: api
    apm:
      name: old
  - name: web
    path: web
    apm:
      name: old
`;

/** A root with api (the approved fixture and its lock) and web (a plain manifest), plus the snapshot. */
async function setup() {
  const root = join(dir, `case-${++n}`);
  await mkdir(join(root, 'api'), { recursive: true });
  await mkdir(join(root, 'web'), { recursive: true });
  await writeFile(join(root, '.agentbundle.yaml'), SNAPSHOT);
  await writeFile(join(root, 'api', 'apm.yml'), await fixture('approved.apm.yml'));
  await writeFile(join(root, 'api', 'apm.lock.yaml'), await fixture('apm.lock.yaml'));
  await writeFile(join(root, 'web', 'apm.yml'), 'name: web\nversion: 2.0.0\ntargets: [claude]\n');
  return root;
}

const files = (root) => ['.agentbundle.yaml', 'api/apm.yml', 'web/apm.yml', 'api/apm.lock.yaml'].map((f) => join(root, f));
const mtimes = async (root) => Promise.all(files(root).map(async (f) => (await stat(f)).mtimeMs));

/** The printed link (the line starting with http), decoded to plain JS. */
async function decoded(stdout) {
  const url = stdout.split('\n').find((l) => /^https?:\/\//.test(l));
  assert.ok(url, stdout);
  const r = await decodeLink(url.slice(url.indexOf('#')));
  assert.equal(r.ok, true);
  return { url, bundle: parse(r.text) };
}

test('share: prints the link for both repos, approvals stripped, nothing written', async () => {
  const root = await setup();
  const before = await mtimes(root);
  const r = await runCli(['share', '--root', root]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const { url, bundle } = await decoded(r.stdout);
  assert.ok(url.startsWith(`${BASE}#b=1.`), url);
  assert.equal(bundle.name, 'team');
  assert.deepEqual(bundle.repositories.map((x) => [x.name, x.path]), [['api', 'api'], ['web', 'web']]);
  assert.equal(bundle.repositories[0].apm.name, 'p2');
  assert.deepEqual(bundle.repositories[0].apm.executables, {}, 'the gate stays, the approvals go');
  assert.equal(bundle.repositories[1].apm.version, '2.0.0');
  assert.doesNotMatch(r.stdout + JSON.stringify(bundle), /allowExecutables|sha256:c91e3b8e/);
  assert.deepEqual(await mtimes(root), before);
  assert.equal(await readFile(join(root, '.agentbundle.yaml'), 'utf8'), SNAPSHOT);
});

test('share --keep-approvals keeps them', async () => {
  const root = await setup();
  const r = await runCli(['share', '--root', root, '--keep-approvals']);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const { bundle } = await decoded(r.stdout);
  assert.ok(bundle.repositories[0].apm.executables.allow['anthropics/claude-plugins-official/plugins/hookify']);
});

test('share: approvals behind a YAML alias cannot be stripped, so share refuses unless --keep-approvals', async () => {
  const root = await setup();
  await writeFile(join(root, 'api', 'apm.yml'), 'name: api\nx-ok: &ok\n  allow:\n    x/y: { mcp: sha256:abc }\nexecutables: *ok\n');
  const r = await runCli(['share', '--root', root]);
  assert.equal(r.code, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /approval records behind YAML aliases could not be removed/);
  assert.doesNotMatch(r.stdout, /#b=1\./);
  const kept = await runCli(['share', '--root', root, '--keep-approvals']);
  assert.equal(kept.code, 0, kept.stdout + kept.stderr);
});

test('share: a bundle over the 1 MiB a link may unpack to is refused', async () => {
  const root = await setup();
  await writeFile(join(root, 'web', 'apm.yml'), `name: web\ndescription: ${'x'.repeat(1_100_000)}\n`);
  const r = await runCli(['share', '--root', root]);
  assert.equal(r.code, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /too large for a link/);
  assert.doesNotMatch(r.stdout, /#b=1\./);
});

test('share --pin pins from each repo lock in the link only', async () => {
  const root = await setup();
  const before = await mtimes(root);
  const r = await runCli(['share', '--root', root, '--pin']);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const { bundle } = await decoded(r.stdout);
  assert.deepEqual(bundle.repositories[0].apm.dependencies.apm, [
    'microsoft/apm-sample-package#v1.0.1',
    `anthropics/claude-plugins-official/plugins/hookify#${HOOKIFY}`,
  ]);
  assert.match(r.stdout + r.stderr, /web: no apm\.lock\.yaml/);
  assert.deepEqual(await mtimes(root), before);
});

test('share: default base is the product page', async () => {
  const root = await setup();
  const r = await runCli(['share', '--root', root]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.ok((await decoded(r.stdout)).url.startsWith('https://ihorleleka.dev/forge/agent-bundler/#b=1.'));
});

test('share: old base links still decode', async () => {
  const root = await setup();
  const r = await runCli(['share', '--root', root]);
  const { url } = await decoded(r.stdout);
  const old = `https://ihorleleka.dev/forge/${url.slice(url.indexOf('#'))}`;
  const c = await runCli(['check', old], { cwd: root });
  assert.equal(c.code, 0, c.stdout + c.stderr);
});

test('share --base is honoured; a non-http(s) base is refused', async () => {
  const root = await setup();
  const r = await runCli(['share', '--root', root, '--base', 'http://localhost:4321/forge/']);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.ok((await decoded(r.stdout)).url.startsWith('http://localhost:4321/forge/#b=1.'));
  for (const base of ['ftp://x/', 'not a url', 'javascript:alert(1)']) {
    const bad = await runCli(['share', '--root', root, '--base', base]);
    assert.equal(bad.code, 2, base);
    assert.match(bad.stderr, /--base must be an http\(s\) URL/);
  }
});

test('share in a single repo with only apm.yml', async () => {
  const root = join(dir, `case-${++n}`);
  await mkdir(root, { recursive: true });
  await writeFile(join(root, 'apm.yml'), 'name: solo\nversion: 1.0.0\n');
  const r = await runCli(['share', '--root', root]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const { bundle } = await decoded(r.stdout);
  assert.deepEqual(bundle.repositories.map((x) => [x.name, x.path, x.apm.name]), [['solo', '.', 'solo']]);
});

test('share: a missing repo folder or no bundle at all is refused', async () => {
  const root = await setup();
  await rm(join(root, 'web'), { recursive: true });
  const r = await runCli(['share', '--root', root]);
  assert.equal(r.code, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /web.*missing/);
  assert.doesNotMatch(r.stdout, /#b=1\./);
  const empty = join(dir, `case-${++n}`);
  await mkdir(empty);
  const none = await runCli(['share', '--root', empty]);
  assert.equal(none.code, 2);
  assert.match(none.stderr, /Nothing to share/);
});

// ---- openUrl --------------------------------------------------------------

const recorder = () => {
  const calls = [];
  const spawner = (file, args, opts) => {
    calls.push({ file, args, opts });
    return { unref() {}, on() { return this; } };
  };
  return { calls, spawner };
};
const quietOut = () => {
  const warnings = [];
  return { warnings, out: { line() {}, error: (s) => warnings.push(s), warn: (s) => warnings.push(s) } };
};

test('openUrl: windows uses cmd start with the URL quoted, verbatim, no shell', () => {
  const { calls, spawner } = recorder();
  const { out, warnings } = quietOut();
  openUrl('https://ihorleleka.dev/forge/#b=1.abc-_', out, { platform: 'win32', spawner, env: { SystemRoot: 'D:\\Win' } });
  assert.deepEqual(warnings, []);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].file, 'D:\\Win\\System32\\cmd.exe', 'absolute, so a cmd.exe in the current folder is never run');
  const { calls: def, spawner: s2 } = recorder();
  openUrl('https://x.test/', quietOut().out, { platform: 'win32', spawner: s2, env: {} });
  assert.equal(def[0].file, 'C:\\Windows\\System32\\cmd.exe');
  assert.deepEqual(calls[0].args, ['/c', 'start', '""', '"https://ihorleleka.dev/forge/#b=1.abc-_"']);
  assert.equal(calls[0].opts.windowsVerbatimArguments, true);
  assert.equal(calls[0].opts.shell, false);
  assert.equal(calls[0].opts.detached, true);
  assert.equal(calls[0].opts.stdio, 'ignore');
});

test('openUrl: darwin open, linux xdg-open', () => {
  for (const [platform, file] of [['darwin', 'open'], ['linux', 'xdg-open']]) {
    const { calls, spawner } = recorder();
    openUrl('https://x.test/#b=1.a', quietOut().out, { platform, spawner });
    assert.equal(calls[0].file, file);
    assert.deepEqual(calls[0].args, ['https://x.test/#b=1.a']);
    assert.equal(calls[0].opts.shell, false);
  }
});

test('openUrl: refuses quotes, non-ASCII and (on Windows) % and ! without spawning; never throws', () => {
  for (const url of ['https://x.test/"&calc', 'https://x.test/é', 'https://x.test/ a', 'https://x.test/%PATH%', 'https://x.test/!PATH!']) {
    const { calls, spawner } = recorder();
    const { out, warnings } = quietOut();
    openUrl(url, out, { platform: 'win32', spawner });
    assert.equal(calls.length, 0, url);
    assert.equal(warnings.length, 1, url);
  }
  const bang = recorder();
  openUrl('https://x.test/!a', quietOut().out, { platform: 'linux', spawner: bang.spawner });
  assert.equal(bang.calls.length, 1, '! is only refused on Windows');
  const { out, warnings } = quietOut();
  openUrl('https://x.test/', out, { platform: 'linux', spawner: () => { throw new Error('ENOENT'); } });
  assert.match(warnings[0], /Could not open/);
});

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from './helpers/run-cli.mjs';
import { encodeLink } from '../src/core/link.ts';

let dir;
const GOOD = `schemaVersion: 1
name: demo
repositories:
  - name: web-app
    path: .
    apm:
      name: web-app
      version: 1.0.0
      targets: [claude]
      dependencies:
        mcp:
          - name: tool
            registry: false
            transport: stdio
            command: npx
            args: [-y, tool]
`;
const BAD = GOOD.replace('[claude]', '[nonsense]');

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ab-check-'));
  await writeFile(join(dir, 'good.agentbundle.yaml'), GOOD);
  await writeFile(join(dir, 'bad.yaml'), BAD);
});
after(() => rm(dir, { recursive: true, force: true }));

test('check lists repos and flags', async () => {
  const r = await runCli(['check', 'good.agentbundle.yaml'], { cwd: dir });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /web-app/);
  assert.match(r.stdout, /Runs a command/);
});

test('check refuses an invalid bundle with exit 2', async () => {
  const r = await runCli(['check', 'bad.yaml'], { cwd: dir });
  assert.equal(r.code, 2);
  assert.notEqual(r.stderr, '');
});

test('check with no argument reads apm.yml in the root', async () => {
  const d = await mkdtemp(join(tmpdir(), 'ab-check-apm-'));
  try {
    await writeFile(join(d, 'apm.yml'), 'name: solo\nversion: 1.0.0\ntargets: [claude]\n');
    const r = await runCli(['check'], { cwd: d });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /solo/);
    const viaRoot = await runCli(['check', '--root', d], { cwd: dir });
    assert.equal(viaRoot.code, 0, viaRoot.stderr);
  } finally {
    await rm(d, { recursive: true, force: true });
  }
});

test('check with nothing to read exits 2', async () => {
  const d = await mkdtemp(join(tmpdir(), 'ab-check-empty-'));
  try {
    assert.equal((await runCli(['check'], { cwd: d })).code, 2);
  } finally {
    await rm(d, { recursive: true, force: true });
  }
});

test('check reads a link and stdin', async () => {
  const frag = await encodeLink(GOOD);
  const link = await runCli(['check', `https://ihorleleka.dev/forge/#${frag}`], { cwd: dir });
  assert.equal(link.code, 0, link.stderr);
  const stdin = await runCli(['check', '-'], { cwd: dir, stdin: GOOD });
  assert.equal(stdin.code, 0, stdin.stderr);
  assert.match(stdin.stdout, /web-app/);
  // a link on stdin (as `echo '<link>' | agent-bundler apply -` in the README), CRLF and all
  const piped = await runCli(['check', '-'], { cwd: dir, stdin: `https://ihorleleka.dev/forge/#${frag}\r\n` });
  assert.equal(piped.code, 0, piped.stderr);
  assert.match(piped.stdout, /web-app/);
});

test('an unquoted link that lost its fragment explains itself', async () => {
  const r = await runCli(['check', 'https://ihorleleka.dev/forge/'], { cwd: dir });
  assert.equal(r.code, 2);
  assert.match(r.stderr, /This link has no bundle in it/);
});

test('--version prints the package version', async () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const r = await runCli(['--version']);
  assert.equal(r.code, 0);
  assert.equal(r.stdout.trim(), pkg.version);
});

test('unknown command and unknown flag exit 2 with usage', async () => {
  for (const args of [['frobnicate'], ['check', '--nope']]) {
    const r = await runCli(args);
    assert.equal(r.code, 2);
    assert.match(r.stderr, /Usage/);
  }
});

test('--help prints usage and exits 0', async () => {
  const r = await runCli(['--help']);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /Usage/);
});

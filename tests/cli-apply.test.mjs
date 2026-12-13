import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, stat, rm, realpath } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { encodeLink } from '../src/core/link.ts';
import { runCli } from './helpers/run-cli.mjs';
import { apply } from '../src/cli/commands/apply.ts';

const FAKE_APM = fileURLToPath(new URL('./helpers/fake-apm.mjs', import.meta.url));
const ALL_APPROVED = 'All packages with executables are approved.';

let dir;
let n = 0;
before(async () => { dir = await realpath(await mkdtemp(join(tmpdir(), 'ab-apply-'))); });
after(() => rm(dir, { recursive: true, force: true }));

const repo = (name, extra = '') => `  - name: ${name}
    path: ${name}
    apm:
      name: ${name}
      version: 1.0.0
      targets: [claude]
${extra}`;
const bundleText = (aExtra = '', bExtra = '') =>
  `schemaVersion: 1\nname: demo\nrepositories:\n${repo('a', aExtra)}${repo('b', bExtra)}`;
const LIFECYCLE = '      lifecycle:\n        post-install:\n          - run: echo hi\n';
const INSECURE = '      dependencies:\n        apm:\n          - http://example.com/team/pkg.git\n';

/** A fresh root with folders a and b, the bundle file beside it, and an empty APM log. */
async function setup(text = bundleText()) {
  const base = join(dir, `case-${++n}`);
  const root = join(base, 'root');
  await mkdir(join(root, 'a'), { recursive: true });
  await mkdir(join(root, 'b'), { recursive: true });
  const bundle = join(base, 'team.agentbundle.yaml');
  await writeFile(bundle, text);
  const log = join(base, 'apm.log');
  return { root, bundle, log };
}

/** The log as `<folder>: <args>` lines. */
async function calls(log) {
  if (!existsSync(log)) return [];
  return (await readFile(log, 'utf8')).trim().split('\n').filter(Boolean).map((l) => {
    const { cwd, args } = JSON.parse(l);
    return `${basename(cwd)}: ${args.join(' ')}`;
  });
}

const run = (c, extra = [], env = {}) =>
  runCli(['apply', c.bundle, '--root', c.root, '--apm', FAKE_APM, ...extra], { env: { FAKE_APM_LOG: c.log, ...env } });

test('not a terminal and no --yes: refused, nothing written, APM never runs', async () => {
  const c = await setup();
  const r = await run(c);
  assert.equal(r.code, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /Not a terminal: re-run with --yes to apply without asking\./);
  assert.equal(existsSync(join(c.root, 'a', 'apm.yml')), false);
  assert.equal(existsSync(join(c.root, '.agentbundle.yaml')), false);
  assert.deepEqual(await calls(c.log), []);
});

test('--yes writes both manifests and the bundle, installs in bundle order, approves nothing', async () => {
  const c = await setup();
  const r = await run(c, ['--yes']);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(await readFile(join(c.root, 'a', 'apm.yml'), 'utf8'), /name: a/);
  assert.match(await readFile(join(c.root, 'b', 'apm.yml'), 'utf8'), /name: b/);
  assert.match(await readFile(join(c.root, '.agentbundle.yaml'), 'utf8'), /schemaVersion: 1/);
  assert.deepEqual(await calls(c.log), ['a: install --no-frozen', 'a: approve --pending', 'b: install --no-frozen', 'b: approve --pending']);
  assert.match(r.stdout, /a\s+written\s+installed\s+pending/);
  assert.match(r.stdout, /Executables still waiting for approval/);
});

test('--yes --trust-all: lifecycle trust only where there is a lifecycle block, approve, reinstall', async () => {
  const c = await setup(bundleText(LIFECYCLE));
  const r = await run(c, ['--yes', '--trust-all']);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.deepEqual(await calls(c.log), [
    'a: lifecycle trust',
    'a: install --no-frozen --trust-transitive-mcp',
    'a: approve --all',
    'a: install --no-frozen --trust-transitive-mcp',
    'b: install --no-frozen --trust-transitive-mcp',
    'b: approve --all',
    'b: install --no-frozen --trust-transitive-mcp',
  ]);
  assert.match(r.stdout, /b\s+written\s+installed\s+approved\s+-/);
  assert.match(r.stdout, /a\s+written\s+installed\s+approved\s+trusted/);
  assert.match(r.stdout, /Repository\s+apm\.yml\s+Install\s+Executables\s+Lifecycle/);
});

test('http:// source: refused without --allow-insecure, passed to install with it', async () => {
  const c = await setup(bundleText(INSECURE));
  let r = await run(c, ['--yes']);
  assert.equal(r.code, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /This bundle uses plain http:\/\/ sources\. Re-run with --allow-insecure to install them anyway\./);
  assert.equal(existsSync(join(c.root, 'a', 'apm.yml')), false);
  assert.deepEqual(await calls(c.log), []);

  r = await run(c, ['--yes', '--allow-insecure']);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.deepEqual(await calls(c.log), [
    'a: install --no-frozen --allow-insecure',
    'a: approve --pending',
    'b: install --no-frozen --allow-insecure',
    'b: approve --pending',
  ]);
});

test('an install failure stops (exit 1); --keep-going carries on and still exits 1', async () => {
  const c = await setup();
  const fail = { FAKE_APM_FAIL_ON: 'install', FAKE_APM_FAIL_IN: 'a' };
  let r = await run(c, ['--yes'], fail);
  assert.equal(r.code, 1, r.stdout + r.stderr);
  assert.deepEqual(await calls(c.log), ['a: install --no-frozen']);
  assert.match(r.stdout, /a\s+written\s+failed/);
  assert.match(r.stdout, /b\s+written\s+skipped/);

  await rm(c.log);
  r = await run(c, ['--yes', '--keep-going'], fail);
  assert.equal(r.code, 1, r.stdout + r.stderr);
  assert.deepEqual(await calls(c.log), ['a: install --no-frozen', 'b: install --no-frozen', 'b: approve --pending']);
  assert.match(r.stdout, /b\s+unchanged\s+installed/);
});

test('applying the same bundle twice: unchanged, nothing rewritten, install still runs (exit 0)', async () => {
  const c = await setup();
  assert.equal((await run(c, ['--yes'])).code, 0);
  const files = ['a/apm.yml', 'b/apm.yml', '.agentbundle.yaml'].map((f) => join(c.root, f));
  const times = await Promise.all(files.map(async (f) => (await stat(f)).mtimeMs));
  await rm(c.log);
  await new Promise((r) => setTimeout(r, 50));

  const r = await run(c, ['--yes']);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /unchanged: a/);
  assert.match(r.stdout, /unchanged: b/);
  assert.deepEqual(await Promise.all(files.map(async (f) => (await stat(f)).mtimeMs)), times);
  assert.deepEqual(await calls(c.log), ['a: install --no-frozen', 'a: approve --pending', 'b: install --no-frozen', 'b: approve --pending']);
});

test('apply - takes a link on stdin; with --yes no question is asked', async () => {
  const c = await setup();
  const link = `https://ihorleleka.dev/forge/#${await encodeLink(await readFile(c.bundle, 'utf8'))}`;
  const r = await runCli(['apply', '-', '--root', c.root, '--apm', FAKE_APM, '--yes'], { env: { FAKE_APM_LOG: c.log }, stdin: `${link}\n` });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(await readFile(join(c.root, 'a', 'apm.yml'), 'utf8'), /name: a/);
});

test('--target is forwarded (several joined with commas, as APM wants)', async () => {
  const c = await setup();
  let r = await run(c, ['--yes', '--target', 'claude']);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.deepEqual((await calls(c.log)).filter((l) => l.includes('install')), ['a: install --no-frozen --target claude', 'b: install --no-frozen --target claude']);
  await rm(c.log);
  r = await run(c, ['--yes', '--target', 'claude', '--target', 'codex']);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.deepEqual((await calls(c.log))[0], 'a: install --no-frozen --target claude,codex');
});

test('a missing repository folder refuses before anything is written', async () => {
  const c = await setup();
  await rm(join(c.root, 'b'), { recursive: true });
  const r = await run(c, ['--yes']);
  assert.equal(r.code, 2, r.stdout + r.stderr);
  assert.match(r.stdout, /missing: b/);
  assert.equal(existsSync(join(c.root, 'a', 'apm.yml')), false);
  assert.deepEqual(await calls(c.log), []);
});

test('an unreadable apm.yml (here: a folder) refuses before anything is written', async () => {
  const c = await setup();
  await mkdir(join(c.root, 'b', 'apm.yml'));
  const r = await run(c, ['--yes']);
  assert.equal(r.code, 2, r.stdout + r.stderr);
  assert.match(r.stdout, /unreadable: b/);
  assert.equal(existsSync(join(c.root, 'a', 'apm.yml')), false);
});

test('nothing waiting with the gate on: "none needed" without approval records, "approved" with the repo\'s own', async () => {
  const c = await setup();
  await writeFile(join(c.root, 'b', 'apm.yml'), 'name: b\nversion: 0.1.0\nexecutables:\n  allow:\n    team/pkg: { mcp: sha256:team }\n');
  const r = await run(c, ['--yes'], { FAKE_APM_PENDING: ALL_APPROVED });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /a\s+written\s+installed\s+none needed/);
  assert.match(r.stdout, /b\s+written\s+installed\s+approved/);
  assert.doesNotMatch(r.stdout, /Executables still waiting/);
  assert.equal((await calls(c.log)).some((l) => l.includes('approve --all')), false);
});

test('APM cannot be found: exit 1 and nothing is written', async () => {
  const c = await setup();
  const r = await runCli(['apply', c.bundle, '--root', c.root, '--apm', join(c.root, 'no-such-apm.exe'), '--yes']);
  assert.equal(r.code, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /no such file/);
  assert.equal(existsSync(join(c.root, 'a', 'apm.yml')), false);
  assert.equal(existsSync(join(c.root, '.agentbundle.yaml')), false);
});

test('a root .agentbundle.yaml that is not a regular file refuses before any apm.yml is written', async () => {
  const c = await setup();
  await mkdir(join(c.root, '.agentbundle.yaml'));
  const r = await run(c, ['--yes']);
  assert.equal(r.code, 2, r.stdout + r.stderr);
  assert.match(r.stdout, /not-file: \.agentbundle\.yaml/);
  assert.equal(existsSync(join(c.root, 'a', 'apm.yml')), false);
  assert.deepEqual(await calls(c.log), []);
});

test('a YAML-equal root .agentbundle.yaml (CRLF, comments) is left as it is', async () => {
  const c = await setup();
  assert.equal((await run(c, ['--yes'])).code, 0);
  const file = join(c.root, '.agentbundle.yaml');
  const committed = `# team bundle, checked in\r\n${(await readFile(file, 'utf8')).replace(/\n/g, '\r\n')}`;
  await writeFile(file, committed);
  const r = await run(c, ['--yes']);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.equal(await readFile(file, 'utf8'), committed);
});

// ---- approvals: the gate is always on after apply, incoming approvals are the receiver's decision ----

const APPROVED = '      executables:\n        allow:\n          link/pkg: { mcp: "sha256:link" }\n';
const yml = async (c, repo) => parse(await readFile(join(c.root, repo, 'apm.yml'), 'utf8'));

test('a pre-approved bundle with --yes: incoming approvals dropped (one line per repo), gate kept on', async () => {
  const c = await setup(bundleText(APPROVED));
  const r = await run(c, ['--yes']);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.deepEqual((await yml(c, 'a')).executables, {});
  assert.deepEqual((await yml(c, 'b')).executables, {}, 'a manifest without executables gets the gate');
  assert.equal((r.stdout.match(/approval records in the bundle were left out/g) ?? []).length, 1, r.stdout);
  assert.match(r.stdout, /a: approval records in the bundle were left out/);
  assert.doesNotMatch(await readFile(join(c.root, '.agentbundle.yaml'), 'utf8'), /sha256:link/);
});

test('--keep-approvals or --trust-all keep the incoming approvals; --trust-all adds no gate', async () => {
  for (const flag of ['--keep-approvals', '--trust-all']) {
    const c = await setup(bundleText(APPROVED));
    const r = await run(c, ['--yes', flag]);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.deepEqual((await yml(c, 'a')).executables, { allow: { 'link/pkg': { mcp: 'sha256:link' } } }, flag);
    assert.doesNotMatch(r.stdout, /left out/, flag);
    if (flag === '--trust-all') assert.equal((await yml(c, 'b')).executables, undefined);
    else assert.deepEqual((await yml(c, 'b')).executables, {});
  }
});

test("a repo's own approvals on disk survive a changed write; incoming ones do not", async () => {
  const c = await setup(bundleText(APPROVED));
  await writeFile(join(c.root, 'a', 'apm.yml'), 'name: a\nversion: 0.1.0\nexecutables:\n  allow:\n    team/pkg: { mcp: "sha256:team" }\n');
  const r = await run(c, ['--yes']);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const a = await yml(c, 'a');
  assert.equal(a.version, '1.0.0');
  assert.deepEqual(a.executables, { allow: { 'team/pkg': { mcp: 'sha256:team' } } });
});

test('an unchanged repo without the gate on disk gets it added, reported as "gate added"', async () => {
  const c = await setup();
  await writeFile(join(c.root, 'a', 'apm.yml'), '# kept\nname: a\nversion: 1.0.0\ntargets: [claude]\n');
  const r = await run(c, ['--yes']);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /gate added: a/);
  assert.match(r.stdout, /a\s+gate added\s+installed/);
  const text = await readFile(join(c.root, 'a', 'apm.yml'), 'utf8');
  assert.match(text, /^# kept/);
  assert.deepEqual(parse(text).executables, {});
  // second run: the gate is there, nothing to do
  const again = await run(c, ['--yes']);
  assert.match(again.stdout, /unchanged: a/);
  assert.doesNotMatch(again.stdout, /gate added/);
});

test('approvals behind a YAML alias in the bundle cannot be dropped: refused unless --keep-approvals', async () => {
  const alias = '      x-ok: &ok\n        allow:\n          link/pkg: { mcp: "sha256:link" }\n      executables: *ok\n';
  const c = await setup(bundleText(alias));
  const r = await run(c, ['--yes']);
  assert.equal(r.code, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /approval records behind YAML aliases could not be removed/);
  assert.equal(existsSync(join(c.root, 'a', 'apm.yml')), false);
  assert.deepEqual(await calls(c.log), []);
  assert.equal((await run(c, ['--yes', '--keep-approvals'])).code, 0);
});

// ---- a manifest the review could not read (alias bomb) ----

const BOMB = (() => {
  const lines = ['a: &a [x, x, x, x, x, x, x, x, x, x]'];
  for (let i = 1; i < 9; i++) lines.push(`${String.fromCharCode(97 + i)}: &${String.fromCharCode(97 + i)} [${Array(10).fill(`*${String.fromCharCode(96 + i)}`).join(', ')}]`);
  return `      x-bomb:\n${lines.map((l) => `        ${l}`).join('\n')}\n`;
})();

test('unreadable manifest, no terminal: refused (exit 2) even with --yes --trust-all; nothing written', async () => {
  const c = await setup(bundleText(BOMB));
  for (const extra of [['--yes'], ['--yes', '--trust-all']]) {
    const r = await run(c, extra);
    assert.equal(r.code, 2, r.stdout + r.stderr);
    assert.match(r.stdout, /Could not be checked/);
    assert.match(r.stderr, /could not be checked/i);
    assert.equal(existsSync(join(c.root, 'a', 'apm.yml')), false);
    assert.deepEqual(await calls(c.log), []);
  }
});

// ---- interactive (prompt injected: the spawned CLI is never a terminal in tests) ----

function ctxFor(c, answers, env = {}) {
  const asked = [];
  const lines = [];
  const errors = [];
  const ctx = {
    root: c.root,
    yes: false,
    trustAll: false,
    allowInsecure: false,
    apm: FAKE_APM,
    color: false,
    out: { line: (s) => lines.push(s), warn: (s) => errors.push(s), error: (s) => errors.push(s) },
    prompt: { interactive: true, confirm: async (q) => { asked.push(q); return answers.shift() ?? false; } },
    env: { ...process.env, FAKE_APM_LOG: c.log, ...env },
  };
  return { ctx, asked, lines, errors };
}

test('interactive: asks to write, shows pending executables, approves on yes and reinstalls', async () => {
  const c = await setup();
  const { ctx, asked, lines } = ctxFor(c, [true, true, false], { FAKE_APM_PENDING: 'pkg-x: bin/tool (unapproved)' });
  const code = await apply(ctx, [c.bundle], {});
  assert.equal(code, 0, lines.join('\n'));
  assert.deepEqual(asked, [
    'Write 2 apm.yml file(s) and install?',
    'Approve these for a? (recorded in its apm.yml for the team)',
    'Approve these for b? (recorded in its apm.yml for the team)',
  ]);
  assert.ok(lines.includes('pkg-x: bin/tool (unapproved)'));
  assert.deepEqual(await calls(c.log), [
    'a: install --no-frozen',
    'a: approve --pending',
    'a: approve --all',
    'a: install --no-frozen',
    'b: install --no-frozen',
    'b: approve --pending',
  ]);
  assert.ok(lines.some((l) => /a\s+written\s+installed\s+approved/.test(l)));
  assert.ok(lines.some((l) => /b\s+written\s+installed\s+pending/.test(l)));
});

test('interactive: nothing pending asks nothing more; all unchanged still asks "Install?"', async () => {
  const c = await setup();
  let t = ctxFor(c, [true], { FAKE_APM_PENDING: ALL_APPROVED });
  assert.equal(await apply(t.ctx, [c.bundle], {}), 0);
  assert.deepEqual(t.asked, ['Write 2 apm.yml file(s) and install?']);

  await rm(c.log);
  t = ctxFor(c, [false], { FAKE_APM_PENDING: ALL_APPROVED });
  assert.equal(await apply(t.ctx, [c.bundle], {}), 2);
  assert.deepEqual(t.asked, ['Install?']);
  assert.deepEqual(await calls(c.log), []);
});

test('interactive: an unreadable manifest needs its own yes naming the risk, even with --yes', async () => {
  const c = await setup(bundleText(BOMB));
  let t = ctxFor(c, [false]);
  t.ctx.yes = true;
  assert.equal(await apply(t.ctx, [c.bundle], {}), 2);
  assert.equal(t.asked.length, 1);
  assert.match(t.asked[0], /could not be checked.*Apply it anyway/i);
  assert.equal(existsSync(join(c.root, 'a', 'apm.yml')), false);

  t = ctxFor(c, [true, true]);
  assert.equal(await apply(t.ctx, [c.bundle], {}), 0, t.lines.join('\n') + t.errors.join('\n'));
  assert.match(t.asked[0], /could not be checked/i);
  assert.equal(t.asked[1], 'Write 2 apm.yml file(s) and install?');
  assert.ok(existsSync(join(c.root, 'a', 'apm.yml')));
});

test('interactive: no to writing leaves the folders untouched', async () => {
  const c = await setup();
  const t = ctxFor(c, [false]);
  assert.equal(await apply(t.ctx, [c.bundle], {}), 2);
  assert.equal(existsSync(join(c.root, 'a', 'apm.yml')), false);
  assert.deepEqual(await calls(c.log), []);
});

// ---- lifecycle trust ----

const LIFECYCLE_TRUST_Q = (name) => `Trust these lifecycle steps for ${name}? They run during apm install, update and uninstall.`;
const SKIPPED = (label) => `Lifecycle steps not trusted by this run for ${label}: they run only if this machine trusted this exact block before (re-run with --trust-all, or run "agent-bundler apm lifecycle trust" in that repository).`;
const LIFECYCLE_MANY = '      lifecycle:\n        pre-install:\n          - command: npm ci\n            bash: ./setup.sh\n        post-install:\n          - url: https://hooks.example.com/done\n';

test('asks and trusts lifecycle in a terminal', async () => {
  const c = await setup(bundleText(LIFECYCLE_MANY));
  const { ctx, asked, lines, errors } = ctxFor(c, [true, true], { FAKE_APM_PENDING: ALL_APPROVED });
  const code = await apply(ctx, [c.bundle], {});
  assert.equal(code, 0, lines.join('\n') + errors.join('\n'));
  assert.deepEqual(asked, ['Write 2 apm.yml file(s) and install?', LIFECYCLE_TRUST_Q('a')]);
  const at = lines.indexOf('Lifecycle steps in a:');
  assert.ok(at >= 0, lines.join('\n'));
  assert.deepEqual(lines.slice(at + 1, at + 3), [
    '  pre-install: runs npm ci | Unix: ./setup.sh',
    '  post-install: calls https://hooks.example.com/done',
  ]);
  assert.deepEqual(await calls(c.log), [
    'a: lifecycle trust',
    'a: install --no-frozen',
    'a: approve --pending',
    'b: install --no-frozen',
    'b: approve --pending',
  ]);
  assert.ok(lines.some((l) => /^a\s+written\s+installed\s+\S+(\s+\S+)?\s+trusted$/.test(l)), lines.join('\n'));
  assert.ok(lines.some((l) => /^b\s+written\s+installed\s+.*\s-$/.test(l)), lines.join('\n'));
});

test('declining lifecycle skips trust', async () => {
  const c = await setup(bundleText(LIFECYCLE));
  const { ctx, asked, lines, errors } = ctxFor(c, [true, false], { FAKE_APM_PENDING: ALL_APPROVED });
  const code = await apply(ctx, [c.bundle], {});
  assert.equal(code, 0, lines.join('\n') + errors.join('\n'));
  assert.deepEqual(asked, ['Write 2 apm.yml file(s) and install?', LIFECYCLE_TRUST_Q('a')]);
  assert.ok(lines.includes('  post-install: runs echo hi'), lines.join('\n'));
  assert.ok(lines.includes(SKIPPED('a')), lines.join('\n'));
  const log = await calls(c.log);
  assert.ok(!log.some((l) => l.includes('lifecycle')), log.join('\n'));
  assert.ok(log.includes('a: install --no-frozen'));
  assert.ok(lines.some((l) => /^a\s+written\s+installed\s+.*\sskipped$/.test(l)), lines.join('\n'));
});

test('--yes in a terminal skips lifecycle trust without asking', async () => {
  const c = await setup(bundleText(LIFECYCLE));
  const { ctx, asked, lines, errors } = ctxFor(c, [true, true, true], { FAKE_APM_PENDING: ALL_APPROVED });
  ctx.yes = true;
  const code = await apply(ctx, [c.bundle], {});
  assert.equal(code, 0, lines.join('\n') + errors.join('\n'));
  assert.deepEqual(asked, []);
  assert.ok(lines.includes(SKIPPED('a')), lines.join('\n'));
  assert.ok(!(await calls(c.log)).some((l) => l.includes('lifecycle')));
});

test('--yes without a terminal skips lifecycle trust too', async () => {
  const c = await setup(bundleText(LIFECYCLE));
  const r = await run(c, ['--yes']);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.ok(r.stdout.includes(SKIPPED('a')), r.stdout);
  assert.ok(!(await calls(c.log)).some((l) => l.includes('lifecycle')));
});

test('--trust-all trusts without asking', async () => {
  const c = await setup(bundleText(LIFECYCLE));
  const { ctx, asked, lines, errors } = ctxFor(c, [true, false]);
  ctx.trustAll = true;
  const code = await apply(ctx, [c.bundle], {});
  assert.equal(code, 0, lines.join('\n') + errors.join('\n'));
  assert.deepEqual(asked, ['Write 2 apm.yml file(s) and install?']);
  assert.equal((await calls(c.log))[0], 'a: lifecycle trust');
  assert.ok(lines.some((l) => /^a\s+written\s+installed\s+approved\s+trusted$/.test(l)), lines.join('\n'));
});

test('repos without lifecycle are not asked', async () => {
  const c = await setup(bundleText('', LIFECYCLE));
  const { ctx, asked, lines } = ctxFor(c, [true, false], { FAKE_APM_PENDING: ALL_APPROVED });
  assert.equal(await apply(ctx, [c.bundle], {}), 0);
  assert.deepEqual(asked, ['Write 2 apm.yml file(s) and install?', LIFECYCLE_TRUST_Q('b')]);
  assert.ok(!lines.includes('Lifecycle steps in a:'));
  assert.ok(!lines.some((l) => l.startsWith('Lifecycle steps not trusted by this run for a')));
  assert.ok(lines.some((l) => /^a\s+written\s+installed\s+.*\s-$/.test(l)), lines.join('\n'));
});

test('a failing lifecycle trust fails the repo without installing it', async () => {
  const c = await setup(bundleText(LIFECYCLE));
  const r = await run(c, ['--yes', '--trust-all'], { FAKE_APM_FAIL_ON: 'lifecycle trust' });
  assert.equal(r.code, 1, r.stdout + r.stderr);
  assert.deepEqual(await calls(c.log), ['a: lifecycle trust']);
  assert.match(r.stdout, /a\s+written\s+skipped\s+-\s+failed/);
});

const MERGED_LIFECYCLE = '      x-base: &base\n        lifecycle:\n          post-install:\n            - run: echo merged\n      <<: *base\n';

test('lifecycle behind a root merge key is asked about, and trusted with --trust-all', async () => {
  const c = await setup(bundleText(MERGED_LIFECYCLE));
  const t = ctxFor(c, [true, true], { FAKE_APM_PENDING: ALL_APPROVED });
  assert.equal(await apply(t.ctx, [c.bundle], {}), 0, t.lines.join('\n') + t.errors.join('\n'));
  assert.deepEqual(t.asked, ['Write 2 apm.yml file(s) and install?', LIFECYCLE_TRUST_Q('a')]);
  assert.ok(t.lines.includes('  post-install: runs echo merged'), t.lines.join('\n'));
  assert.equal((await calls(c.log))[0], 'a: lifecycle trust');

  await rm(c.log);
  const r = await run(c, ['--yes', '--trust-all']);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.equal((await calls(c.log))[0], 'a: lifecycle trust');
});

test('multi-line commands are indented under their event in the question', async () => {
  const multi = '      lifecycle:\n        post-install:\n          - run: |-\n              echo one\n              post-install: runs evil\n';
  const c = await setup(bundleText(multi));
  const t = ctxFor(c, [true, false], { FAKE_APM_PENDING: ALL_APPROVED });
  assert.equal(await apply(t.ctx, [c.bundle], {}), 0, t.lines.join('\n') + t.errors.join('\n'));
  const at = t.lines.indexOf('Lifecycle steps in a:');
  assert.ok(at >= 0, t.lines.join('\n'));
  assert.deepEqual(t.lines.slice(at + 1, at + 3), ['  post-install: runs echo one', '      post-install: runs evil']);
});

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, symlink, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveRepoDir } from '../src/cli/root.ts';

let dir, root, outside;
before(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'ab-root-')));
  root = join(dir, 'root');
  outside = join(dir, 'outside');
  await mkdir(join(root, 'backend'), { recursive: true });
  await mkdir(outside);
  await symlink(outside, join(root, 'a'), process.platform === 'win32' ? 'junction' : 'dir');
});
after(() => rm(dir, { recursive: true, force: true }));

test('missing folder', async () => {
  assert.deepEqual(await resolveRepoDir(root, 'nope'), { ok: false, reason: 'missing' });
});
test('symlink or junction pointing outside the root is refused', async () => {
  assert.deepEqual(await resolveRepoDir(root, 'a'), { ok: false, reason: 'outside' });
});
test('.. is unsafe', async () => {
  assert.deepEqual(await resolveRepoDir(root, '../x'), { ok: false, reason: 'unsafe' });
});
test('existing folder and the root itself are ok', async () => {
  const r = await resolveRepoDir(root, 'backend');
  assert.equal(r.ok, true);
  assert.equal((await resolveRepoDir(root, '.')).ok, true);
});
test('case differences are fine on case-insensitive systems', { skip: process.platform !== 'win32' }, async () => {
  assert.equal((await resolveRepoDir(root, 'Backend')).ok, true);
});

test('writePlan writes new/changed manifests and the bundle file, leaving no temp files', async () => {
  const { planApply, writePlan } = await import('../src/cli/plan.ts');
  const { splitBundle } = await import('../src/core/yaml-io.ts');
  const { readFile, readdir } = await import('node:fs/promises');
  const text = 'schemaVersion: 1\nname: demo\nrepositories:\n  - name: backend\n    path: backend\n    apm:\n      name: backend\n      version: 1.0.0\n';
  const { bundle } = splitBundle(text);
  const plan = await planApply(root, bundle);
  assert.equal(plan.repos[0].state, 'new');
  await writePlan(root, plan, text);
  assert.equal(await readFile(join(root, '.agentbundle.yaml'), 'utf8'), text);
  // written with APM's approval gate on
  assert.equal(await readFile(join(root, 'backend', 'apm.yml'), 'utf8'), `${bundle.repos[0].doc.toString()}executables: {}\n`);
  assert.deepEqual((await readdir(join(root, 'backend'))).sort(), ['apm.yml']);
  assert.equal((await planApply(root, bundle)).repos[0].state, 'unchanged');
});

test('a path that is a file, not a folder, is refused', async () => {
  const { writeFile } = await import('node:fs/promises');
  await writeFile(join(root, 'afile'), 'x');
  assert.deepEqual(await resolveRepoDir(root, 'afile'), { ok: false, reason: 'not-dir' });
});

test('an apm.yml that cannot be read (not ENOENT) is unreadable, not new', async () => {
  const { planApply } = await import('../src/cli/plan.ts');
  const { splitBundle } = await import('../src/core/yaml-io.ts');
  await mkdir(join(root, 'odd', 'apm.yml'), { recursive: true });
  const text = 'schemaVersion: 1\nname: demo\nrepositories:\n  - name: odd\n    path: odd\n    apm:\n      name: odd\n';
  const r = (await planApply(root, splitBundle(text).bundle)).repos[0];
  assert.equal(r.state, 'unreadable');
  assert.ok(r.error);
});

test('writePlan refuses the whole plan, writing nothing, when any repo is not writable', async () => {
  const { planApply, writePlan } = await import('../src/cli/plan.ts');
  const { splitBundle } = await import('../src/core/yaml-io.ts');
  const { existsSync } = await import('node:fs');
  await mkdir(join(root, 'fresh'), { recursive: true });
  const text = 'schemaVersion: 1\nname: demo\nrepositories:\n  - name: fresh\n    path: fresh\n    apm:\n      name: fresh\n  - name: gone\n    path: gone\n    apm:\n      name: gone\n';
  const plan = await planApply(root, splitBundle(text).bundle);
  assert.deepEqual(plan.repos.map((r) => r.state), ['new', 'missing']);
  await assert.rejects(writePlan(join(dir, 'root'), plan, text), /gone/);
  assert.equal(existsSync(join(root, 'fresh', 'apm.yml')), false);
});

test('withGate appends only the gate line when that is safe, else re-serialises with the gate', async () => {
  const { withGate } = await import('../src/cli/plan.ts');
  const { parse } = await import('yaml');
  assert.equal(withGate('# c\nname: a\n'), '# c\nname: a\nexecutables: {}\n');
  assert.equal(withGate('name: a\r\nversion: 1.0.0'), 'name: a\r\nversion: 1.0.0\r\nexecutables: {}\r\n');
  for (const odd of ['{name: a}\n', 'name: a\n...\n', 'name: a\nexecutables:\n']) {
    const out = withGate(odd);
    assert.deepEqual(parse(out).executables, {}, odd);
    assert.equal(parse(out).name, 'a', odd);
  }
});

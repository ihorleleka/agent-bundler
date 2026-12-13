import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readdir, stat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from './helpers/run-cli.mjs';

let dir, root, bundle;
const repo = (n, v) => `  - name: ${n}
    path: ${n}
    apm:
      name: ${n}
      version: ${v}
      targets: [claude]
`;
const bundleText = (vb = '1.0.0') => `schemaVersion: 1\nname: demo\nrepositories:\n${repo('a', '1.0.0')}${repo('b', vb)}`;
const MANIFEST_B = 'name: b\nversion: 1.0.0\ntargets: [claude]\n';

const snapshot = async () => {
  const names = (await readdir(root, { recursive: true })).sort();
  const times = await Promise.all(names.map(async (n) => (await stat(join(root, n))).mtimeMs));
  return JSON.stringify([names, times]);
};

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ab-diff-'));
  root = join(dir, 'root');
  bundle = join(dir, 'bundle.yaml');
  await mkdir(join(root, 'b'), { recursive: true });
});
after(() => rm(dir, { recursive: true, force: true }));

test('a missing repo folder refuses with exit 2', async () => {
  await writeFile(bundle, bundleText());
  await writeFile(join(root, 'b', 'apm.yml'), MANIFEST_B);
  const r = await runCli(['diff', bundle, '--root', root]);
  assert.equal(r.code, 2);
  assert.match(r.stdout + r.stderr, /missing: a/);
});

test('CRLF apm.yml is unchanged (only the gate would be added); a changed version shows a line diff; nothing is written', async () => {
  await mkdir(join(root, 'a'), { recursive: true });
  await writeFile(join(root, 'a', 'apm.yml'), 'name: a\r\nversion: 1.0.0\r\ntargets: [claude]\r\n');
  await writeFile(join(root, 'b', 'apm.yml'), MANIFEST_B);
  const before = await snapshot();
  let r = await runCli(['diff', bundle, '--root', root]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /gate added: a/);
  assert.match(r.stdout, /gate added: b/);
  // the gate is appended to the file as it is: no other line is touched
  assert.deepEqual(r.stdout.split('\n').filter((l) => /^[-+]/.test(l)), ['+executables: {}', '+executables: {}']);
  r = await runCli(['diff', bundle, '--root', root, '--trust-all']);
  assert.match(r.stdout, /unchanged: a/);
  assert.match(r.stdout, /unchanged: b/);

  await writeFile(bundle, bundleText('2.0.0'));
  const before2 = await snapshot();
  r = await runCli(['diff', bundle, '--root', root]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /changed: b/);
  assert.match(r.stdout, /^\+version: 2\.0\.0$/m);
  assert.match(r.stdout, /^-version: 1\.0\.0$/m);
  assert.equal(await snapshot(), before2);
  assert.equal(before, before2);
});

test('a new repo (folder, no apm.yml) is new', async () => {
  await rm(join(root, 'b', 'apm.yml'));
  const r = await runCli(['diff', bundle, '--root', root]);
  assert.match(r.stdout, /new: b/);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseManifest } from '../src/core/yaml-io.ts';
import { APPROVAL_KEYS, carryApprovals, ensureGate, hasApprovals, hasGate, stripApprovals } from '../src/core/approvals.ts';
import { REVIEW_TEXT, reviewBundle } from '../src/core/review.ts';

const fixture = (f) => readFileSync(new URL(`./fixtures/apm/${f}`, import.meta.url), 'utf8');
const doc = (text) => {
  const r = parseManifest(text);
  assert.deepEqual(r.issues, []);
  return r.doc;
};

test('APPROVAL_KEYS are the keys APM 0.39.4 writes for approvals', () => {
  assert.deepEqual([...APPROVAL_KEYS], ['executables.allow', 'allowExecutables']);
});

test('stripApprovals(approved) equals plain, with the approval gate kept on', () => {
  const approved = doc(fixture('approved.apm.yml'));
  const before = approved.toString();
  const stripped = stripApprovals(approved);
  assert.deepEqual(stripped.toJS(), { ...doc(fixture('plain.apm.yml')).toJS(), executables: {} });
  assert.equal(approved.toString(), before, 'input unchanged');
  assert.notEqual(stripped, approved);
});

test('stripApprovals keeps deny, drops the deprecated allowExecutables', () => {
  const d = doc('name: a\nallowExecutables:\n  x/y: { hooks: true }\nexecutables:\n  allow:\n    x/y: { mcp: true }\n  deny:\n    z/w: { hooks: true }\n');
  assert.deepEqual(stripApprovals(d).toJS(), { name: 'a', executables: { deny: { 'z/w': { hooks: true } } } });
  const alias = doc('name: a\nallowExecutables:\n  x/y: { hooks: true }\n');
  assert.deepEqual(stripApprovals(alias).toJS(), { name: 'a', executables: {} });
});

test('stripApprovals leaves a manifest without approvals as it is', () => {
  const plain = doc(fixture('plain.apm.yml'));
  assert.equal(stripApprovals(plain).toString(), plain.toString());
  const gate = doc('name: a\nexecutables: {}\n');
  assert.equal(stripApprovals(gate).toString(), gate.toString());
});

test('hasApprovals', () => {
  assert.equal(hasApprovals(doc(fixture('approved.apm.yml'))), true);
  assert.equal(hasApprovals(doc(fixture('plain.apm.yml'))), false);
  assert.equal(hasApprovals(doc('name: a\nexecutables: {}\n')), false);
  assert.equal(hasApprovals(doc('name: a\nexecutables:\n  deny:\n    x/y: { hooks: true }\n')), false);
  assert.equal(hasApprovals(doc('name: a\nallowExecutables:\n  x/y: { hooks: true }\n')), true);
});

test('ensureGate adds executables: {} only when there is no executables block', () => {
  const plain = doc('# team\nname: a\n');
  const gated = ensureGate(plain);
  assert.deepEqual(gated.toJS(), { name: 'a', executables: {} });
  assert.match(gated.toString(), /^# team/, 'comments kept');
  assert.equal(plain.toString(), '# team\nname: a\n', 'input unchanged');
  assert.deepEqual(ensureGate(doc('name: a\nexecutables:\n')).toJS(), { name: 'a', executables: {} });
  const deny = doc('name: a\nexecutables:\n  deny:\n    x/y: { hooks: true }\n');
  assert.equal(ensureGate(deny).toString(), deny.toString());
});

test('hasGate: the executables block is there (with aliases and merge keys resolved)', () => {
  assert.equal(hasGate('name: a\n'), false);
  assert.equal(hasGate('name: a\nexecutables:\n'), false);
  assert.equal(hasGate('name: a\nexecutables: {}\n'), true);
  assert.equal(hasGate('b: &b\n  executables: {}\nname: a\n<<: *b\n'), true);
  assert.equal(hasGate('[not, a, map]'), false);
});

test('carryApprovals merges the on-disk allow entries in; on-disk wins a duplicate key', () => {
  const disk = 'name: a\nexecutables:\n  allow:\n    mine/pkg: { mcp: sha256:disk }\n    both/pkg: { mcp: sha256:disk }\nallowExecutables:\n  old/pkg: { hooks: true }\n';
  const incoming = doc('name: a\nversion: 2.0.0\nexecutables:\n  allow:\n    both/pkg: { mcp: sha256:link }\n    link/pkg: { mcp: sha256:link }\n');
  const r = carryApprovals(incoming, disk);
  assert.equal(r.carried, 3);
  assert.deepEqual(r.doc.toJS(), {
    name: 'a',
    version: '2.0.0',
    executables: { allow: { 'both/pkg': { mcp: 'sha256:disk' }, 'link/pkg': { mcp: 'sha256:link' }, 'mine/pkg': { mcp: 'sha256:disk' } } },
    allowExecutables: { 'old/pkg': { hooks: true } },
  });
  const into = carryApprovals(doc('name: a\nexecutables: {}\n'), 'name: a\nexecutables:\n  allow:\n    mine/pkg: { mcp: sha256:disk }\n');
  assert.deepEqual(into.doc.toJS(), { name: 'a', executables: { allow: { 'mine/pkg': { mcp: 'sha256:disk' } } } });
  const none = doc('name: a\n');
  for (const text of ['name: a\n', 'name: a\nexecutables:\n  allow: [x]\n', ': : bad yaml [', '']) {
    const n = carryApprovals(none, text);
    assert.equal(n.carried, 0, text);
    assert.equal(n.doc.toString(), none.toString(), text);
  }
});

test('review: one pre-approved flag per repo with approval records', () => {
  const b = {
    name: 'b',
    repos: [
      { name: 'api', path: 'api', doc: doc(fixture('approved.apm.yml')) },
      { name: 'web', path: 'web', doc: doc(fixture('plain.apm.yml')) },
    ],
  };
  const flags = reviewBundle(b).flags.filter((f) => f.kind === 'pre-approved');
  assert.equal(flags.length, 1);
  assert.equal(flags[0].repo, 0);
  assert.equal(flags[0].label, `api's apm.yml ${REVIEW_TEXT.preApproved}`);
  assert.equal(REVIEW_TEXT.preApproved, 'arrives with executables already approved; approvals should be your own decision');
  const custom = reviewBundle(b, { preApproved: 'X' }).flags.find((f) => f.kind === 'pre-approved');
  assert.equal(custom.label, "api's apm.yml X");
});

test('review: approvals hidden behind a YAML merge key are still flagged', () => {
  const d = doc('base: &b\n  executables:\n    allow:\n      x/y: { mcp: true }\nname: a\n<<: *b\n');
  const r = reviewBundle({ name: 'b', repos: [{ name: 'a', path: 'a', doc: d }] });
  assert.equal(r.flags.filter((f) => f.kind === 'pre-approved').length, 1);
});

test('approvals.ts and pin.ts stay browser-safe (yaml and local imports only)', () => {
  for (const f of ['approvals.ts', 'pin.ts']) {
    const src = readFileSync(new URL(`../src/core/${f}`, import.meta.url), 'utf8');
    const specs = [...src.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]);
    for (const s of specs) assert.ok(s === 'yaml' || s.startsWith('./'), `${f} imports ${s}`);
  }
});

test('the core index exports approvals and pin', async () => {
  const m = await import('../src/core/index.ts');
  for (const n of ['stripApprovals', 'hasApprovals', 'pinFromLock']) assert.equal(typeof m[n], 'function', n);
  assert.ok(Array.isArray(m.APPROVAL_KEYS));
});

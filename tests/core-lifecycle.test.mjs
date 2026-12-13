import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseManifest, manifestView } from '../src/core/yaml-io.ts';
import { validateManifest } from '../src/core/validate.ts';
import { LIFECYCLE_EVENTS } from '../src/core/types.ts';

const doc = (lifecycle) => {
  const r = parseManifest(`name: a\nversion: 1.0.0\n${lifecycle}`);
  assert.deepEqual(r.issues, []);
  return r.doc;
};
const lifecycleIssues = (d) => validateManifest(d).filter((i) => i.path?.[0] === 'lifecycle');

test('LIFECYCLE_EVENTS', () => {
  assert.deepEqual([...LIFECYCLE_EVENTS], ['pre-install', 'post-install', 'pre-update', 'post-update', 'pre-uninstall', 'post-uninstall', 'pre-compile']);
});

test('views steps in document order', () => {
  const d = doc('lifecycle:\n  post-install:\n    - type: command\n      command: echo hi\n      timeoutSec: 30\n  pre-update:\n    - type: http\n      url: https://x.test/h\n');
  const v = manifestView(d);
  assert.deepEqual(v.lifecycle, [
    { event: 'post-install', index: 0, type: 'command', command: 'echo hi', timeoutSec: 30, advanced: false },
    { event: 'pre-update', index: 0, type: 'http', url: 'https://x.test/h', advanced: false },
  ]);
  assert.ok(!v.extraKeys.includes('lifecycle'));
  assert.deepEqual(lifecycleIssues(d), []);
});

test('accepts run/inferred type/timeout alias', () => {
  const d = doc('lifecycle:\n  post-install:\n    - run: echo hi\n      timeout: 5\n    - url: https://x.test/h\n');
  const [a, b] = manifestView(d).lifecycle;
  assert.equal(a.type, 'command');
  assert.equal(a.run, 'echo hi');
  assert.equal(a.timeoutSec, 5);
  assert.equal(b.type, 'http');
  assert.deepEqual(lifecycleIssues(d), []);
});

test('empty event lists are valid and yield no steps', () => {
  for (const body of ['lifecycle:\n  post-install:\n', 'lifecycle:\n  post-install: []\n']) {
    const d = doc(body);
    assert.deepEqual(manifestView(d).lifecycle, []);
    assert.deepEqual(lifecycleIssues(d), []);
  }
});

test('rejects bad lifecycle', () => {
  const cases = [
    ['lifecycle:\n  post-build:\n    - run: x\n', 'post-build', ['lifecycle', 'post-build']],
    ['lifecycle: []\n', 'mapping', ['lifecycle']],
    ['lifecycle:\n  post-install: echo hi\n', 'list', ['lifecycle', 'post-install']],
    ['lifecycle:\n  post-install:\n    - type: shell\n      run: x\n', 'type', ['lifecycle', 'post-install', 0, 'type']],
    ['lifecycle:\n  post-install:\n    - description: x\n      type: command\n', 'command', ['lifecycle', 'post-install', 0]],
    ["lifecycle:\n  post-install:\n    - command: ''\n", 'non-empty', ['lifecycle', 'post-install', 0, 'command']],
    ['lifecycle:\n  post-install:\n    - url: http://x.test\n', 'https://', ['lifecycle', 'post-install', 0, 'url']],
    ['lifecycle:\n  post-install:\n    - url: https://u:p@x.test\n', 'credentials', ['lifecycle', 'post-install', 0, 'url']],
    ['lifecycle:\n  post-install:\n    - run: x\n      timeoutSec: 0\n', 'positive', ['lifecycle', 'post-install', 0, 'timeoutSec']],
    ["lifecycle:\n  post-install:\n    - run: x\n      timeoutSec: soon\n", 'positive', ['lifecycle', 'post-install', 0, 'timeoutSec']],
    ['lifecycle:\n  post-install:\n    - run: x\n      env: { A: 1 }\n', 'strings', ['lifecycle', 'post-install', 0, 'env', 'A']],
    ['lifecycle:\n  post-install:\n    - run: x\n      allowedEnvVars: TOKEN\n', 'list', ['lifecycle', 'post-install', 0, 'allowedEnvVars']],
  ];
  for (const [text, msg, path] of cases) {
    const issues = lifecycleIssues(doc(text));
    const hit = issues.find((i) => i.message.includes(msg) && JSON.stringify(i.path) === JSON.stringify(path));
    assert.ok(hit, `${JSON.stringify(text)} -> ${JSON.stringify(issues)}`);
    assert.ok(Array.isArray(hit.range));
  }
});

test('http step ignores an extra command key', () => {
  assert.deepEqual(lifecycleIssues(doc('lifecycle:\n  post-install:\n    - type: http\n      url: https://x.test\n      command: x\n      foo: bar\n')), []);
});

test('advanced flag', () => {
  const v = manifestView(doc("lifecycle:\n  post-install:\n    - run: x\n      env: { A: b }\n"));
  assert.equal(v.lifecycle[0].advanced, true);
});

test('alias step, merge-key step and lifecycle alias are valid and viewed', () => {
  const alias = doc('x-s: &s { run: echo a, timeout: 3 }\nlifecycle:\n  post-install:\n    - *s\n');
  assert.deepEqual(manifestView(alias).lifecycle, [{ event: 'post-install', index: 0, type: 'command', run: 'echo a', timeoutSec: 3, advanced: false }]);
  assert.deepEqual(lifecycleIssues(alias), []);

  const merge = doc('x-b: &b { type: command, command: echo m, env: { A: b } }\nlifecycle:\n  pre-update:\n    - <<: *b\n      description: d\n');
  assert.deepEqual(manifestView(merge).lifecycle, [{ event: 'pre-update', index: 0, type: 'command', command: 'echo m', description: 'd', advanced: true }]);
  assert.deepEqual(lifecycleIssues(merge), []);

  const whole = doc('x: &x\n  post-install:\n    - run: echo w\nlifecycle: *x\n');
  assert.equal(manifestView(whole).lifecycle[0].run, 'echo w');
  assert.deepEqual(lifecycleIssues(whole), []);
});

test('alias to a bad step is reported at the alias item', () => {
  const text = 'x-s: &s { description: d }\nlifecycle:\n  post-install:\n    - *s\n';
  const d = doc(text);
  const hit = lifecycleIssues(d).find((i) => i.message.includes('command'));
  assert.ok(hit);
  assert.equal(text.slice(...hit.range).startsWith('*s') || hit.range[0] === hit.range[1], true);
});

test('alias bombs and cycles never throw', () => {
  const d = doc('a: &a { <<: *a }\nlifecycle:\n  post-install:\n    - <<: *a\n');
  manifestView(d);
  lifecycleIssues(d);
});

test('more bad shapes', () => {
  const cases = [
    ['lifecycle:\n  post-install:\n    - echo hi\n', 'mapping', ['lifecycle', 'post-install', 0]],
    ['lifecycle:\n  ~: []\n', 'strings', ['lifecycle']],
    ['lifecycle:\n  post-install:\n    - url: https://x.test\n      headers: { A: 1 }\n', 'strings', ['lifecycle', 'post-install', 0, 'headers', 'A']],
    ['lifecycle:\n  post-install:\n    - run: x\n      allowedEnvVars: [A, 1]\n', 'list', ['lifecycle', 'post-install', 0, 'allowedEnvVars']],
    ["lifecycle:\n  post-install:\n    - type: ''\n      run: x\n", 'type', ['lifecycle', 'post-install', 0, 'type']],
  ];
  for (const [text, msg, path] of cases) {
    const issues = lifecycleIssues(doc(text));
    assert.ok(issues.find((i) => i.message.includes(msg) && JSON.stringify(i.path) === JSON.stringify(path)), `${JSON.stringify(text)} -> ${JSON.stringify(issues)}`);
    assert.ok(!issues.some((i) => i.message.includes('[object')));
  }
});

test('merge fan-out bombs finish fast', () => {
  const lines = ['l0: &l0 { run: x }'];
  for (let i = 1; i <= 7; i++) lines.push(`l${i}: &l${i} { <<: [${Array(9).fill(`*l${i - 1}`).join(', ')}] }`);
  const d = doc(`${lines.join('\n')}\nlifecycle:\n  post-install:\n    - <<: *l7\n`);
  const t = Date.now();
  const v = manifestView(d);
  lifecycleIssues(d);
  assert.ok(Date.now() - t < 1000);
  assert.equal(v.lifecycle.length, 1);
});

test('lifecycle behind a root-level merge key is viewed and validated', () => {
  const ok = doc('x-base: &base\n  lifecycle:\n    post-install:\n      - run: echo merged\n<<: *base\n');
  assert.deepEqual(manifestView(ok).lifecycle, [{ event: 'post-install', index: 0, type: 'command', run: 'echo merged', advanced: false }]);
  assert.deepEqual(lifecycleIssues(ok), []);

  const bad = doc('x-base: &base\n  lifecycle:\n    post-install:\n      - type: http\n        url: http://x.test/h\n<<: *base\n');
  assert.ok(lifecycleIssues(bad).length > 0);

  const own = doc('x-base: &base\n  lifecycle:\n    post-install:\n      - run: echo merged\n<<: *base\nlifecycle:\n  pre-install:\n    - run: echo own\n');
  assert.deepEqual(manifestView(own).lifecycle.map((s) => s.run), ['echo own']);
});

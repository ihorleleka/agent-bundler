import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseManifest } from '../src/core/yaml-io.ts';
import { pinFromLock } from '../src/core/pin.ts';

const LOCK = readFileSync(new URL('./fixtures/apm/apm.lock.yaml', import.meta.url), 'utf8');
const HOOKIFY = 'c976f697a0dd0ea98e9836908c6954f490674239';
const SAMPLE = '45e69a68a7111bbab36a0457915d41b4b93f9acf';
const doc = (text) => {
  const r = parseManifest(text);
  assert.deepEqual(r.issues, []);
  return r.doc;
};

test('pins each locked package from the real fixture: tag kept, untagged gets the commit', () => {
  const d = doc(readFileSync(new URL('./fixtures/apm/plain.apm.yml', import.meta.url), 'utf8'));
  const before = d.toString();
  const { doc: out, pinned } = pinFromLock(d, LOCK);
  assert.equal(pinned, 2);
  assert.deepEqual(out.toJS().dependencies.apm, [
    'microsoft/apm-sample-package#v1.0.1',
    `anthropics/claude-plugins-official/plugins/hookify#${HOOKIFY}`,
  ]);
  assert.equal(d.toString(), before, 'input unchanged');
});

test('object form, other spellings, devDependencies; unmatched entries left alone', () => {
  const d = doc(`name: a
dependencies:
  apm:
    - other/repo#main
    - https://github.com/Microsoft/apm-sample-package.git#main
    - git: git@github.com:anthropics/claude-plugins-official.git
      path: plugins/hookify
      ref: main
    - ./local/pkg
    - id: some/thing
      registry: corp
      version: 1.0.0
devDependencies:
  apm:
    - github.com/anthropics/claude-plugins-official/plugins/hookify
`);
  const { doc: out, pinned } = pinFromLock(d, LOCK);
  const js = out.toJS();
  assert.equal(pinned, 3);
  assert.deepEqual(js.dependencies.apm[0], 'other/repo#main');
  assert.deepEqual(js.dependencies.apm[1], 'https://github.com/Microsoft/apm-sample-package.git#v1.0.1');
  assert.deepEqual(js.dependencies.apm[2], { git: 'git@github.com:anthropics/claude-plugins-official.git', path: 'plugins/hookify', ref: HOOKIFY });
  assert.deepEqual(js.dependencies.apm[3], './local/pkg');
  assert.deepEqual(js.dependencies.apm[4], { id: 'some/thing', registry: 'corp', version: '1.0.0' });
  assert.deepEqual(js.devDependencies.apm, [`github.com/anthropics/claude-plugins-official/plugins/hookify#${HOOKIFY}`]);
});

test('a branch ref is not a pin: the commit is used; resolved_tag wins', () => {
  const lock = `lockfile_version: '4'
dependencies:
- repo_url: o/branchy
  host: github.com
  resolved_commit: ${SAMPLE}
  resolved_ref: main
- repo_url: o/ranged
  host: github.com
  resolved_commit: ${HOOKIFY}
  resolved_ref: v2.3.0
  constraint: ^2.0.0
  resolved_tag: v2.3.0
- repo_url: o/local
  source: local
  resolved_commit: ${SAMPLE}
`;
  const d = doc('name: a\ndependencies:\n  apm:\n    - o/branchy#main\n    - o/ranged#^2.0.0\n    - o/local\n');
  const { doc: out, pinned } = pinFromLock(d, lock);
  assert.equal(pinned, 2);
  assert.deepEqual(out.toJS().dependencies.apm, [`o/branchy#${SAMPLE}`, 'o/ranged#v2.3.0', 'o/local']);
});

test('an unreadable lock pins nothing', () => {
  const d = doc('name: a\ndependencies:\n  apm:\n    - o/r\n');
  for (const lock of ['', 'not: [valid', '- a\n- b\n', 'dependencies: 3\n']) {
    const r = pinFromLock(d, lock);
    assert.equal(r.pinned, 0);
    assert.deepEqual(r.doc.toJS(), d.toJS());
  }
});

test('@alias shorthand, which APM 0.39.4 rejects, is left as written; object-form alias is kept', () => {
  // APM 0.39.4 reference.py `_reject_shorthand_alias`: `o/r@al` and `o/r#ref@al` are errors, aliases come
  // only from the object form's `alias:` key; `#pkg@v1.0.1` (a version-like suffix) is a literal ref.
  const d = doc(`name: a
dependencies:
  apm:
    - microsoft/apm-sample-package#main@sample
    - microsoft/apm-sample-package@sample
    - microsoft/apm-sample-package#pkg@v1.0.0
    - git: https://github.com/anthropics/claude-plugins-official.git
      path: plugins/hookify
      alias: hk
`);
  const { doc: out, pinned } = pinFromLock(d, LOCK);
  const apm = out.toJS().dependencies.apm;
  assert.deepEqual(apm.slice(0, 3), [
    'microsoft/apm-sample-package#main@sample',
    'microsoft/apm-sample-package@sample',
    'microsoft/apm-sample-package#v1.0.1',
  ]);
  assert.deepEqual(apm[3], { git: 'https://github.com/anthropics/claude-plugins-official.git', path: 'plugins/hookify', alias: 'hk', ref: HOOKIFY });
  assert.equal(pinned, 2);
});

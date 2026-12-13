import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseManifest } from '../src/core/yaml-io.ts';
import { reviewBundle } from '../src/core/review.ts';

const bundle = () => {
  const r = parseManifest('name: a\nversion: 1.0.0\ndependencies:\n  apm:\n    - ./local\n');
  assert.deepEqual(r.issues, []);
  return { name: 'b', repos: [{ name: 'r', path: 'r', doc: r.doc }] };
};

test('default text', () => {
  const f = reviewBundle(bundle()).flags.find((x) => x.kind === 'local-path');
  assert.equal(f.label, 'Local package ./local is a folder, not part of this bundle');
});

test('custom text', () => {
  const f = reviewBundle(bundle(), { localPath: 'X' }).flags.find((x) => x.kind === 'local-path');
  assert.equal(f.label, 'Local package ./local X');
});

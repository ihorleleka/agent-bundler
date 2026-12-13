import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

test('the build output exposes the public API', async () => {
  // from the package root, whatever folder the test runner was started in
  execSync('npm run build', { stdio: 'pipe', cwd: fileURLToPath(new URL('..', import.meta.url)) });
  const m = await import('../dist/core/index.js');
  for (const n of ['encodeLink', 'decodeLink', 'splitBundle', 'assembleBundle', 'reviewBundle', 'validateBundle']) {
    assert.equal(typeof m[n], 'function', n);
  }
  assert.ok(existsSync(new URL('../dist/core/index.d.ts', import.meta.url)));
});

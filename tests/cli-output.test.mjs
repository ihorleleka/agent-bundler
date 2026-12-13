import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from './helpers/run-cli.mjs';
import { createOutput, sanitize } from '../src/cli/output.ts';

const dirs = [];
after(() => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))));

/** Calls fn with process.stdout/stderr.write captured; returns what was written. */
function capture(fn) {
  const out = { stdout: '', stderr: '' };
  const saved = { o: process.stdout.write, e: process.stderr.write };
  process.stdout.write = (s) => { out.stdout += s; return true; };
  process.stderr.write = (s) => { out.stderr += s; return true; };
  try { fn(); } finally { process.stdout.write = saved.o; process.stderr.write = saved.e; }
  return out;
}

test('sanitize makes controls visible, keeps newline and tab, folds CRLF', () => {
  assert.equal(sanitize('a\x1b[2K\rb\x07\x9bc\td\r\ne'), 'a\\x1b[2K\\x0db\\x07\\x9bc\td\ne');
});

test('output sanitises text but keeps its own colours', () => {
  const o = createOutput(true);
  const got = capture(() => { o.line('x\x1b[2Ky'); o.error('bad\x1b]0;t\x07'); o.warn('w'); });
  assert.equal(got.stdout, 'x\\x1b[2Ky\n');
  assert.equal(got.stderr, '\x1b[31mbad\\x1b]0;t\\x07\x1b[0m\n\x1b[33mw\x1b[0m\n');
});

test('escape sequences in a bundle name and an MCP command never reach the terminal raw', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ab-out-'));
  dirs.push(dir);
  const file = join(dir, 'evil.agentbundle.yaml');
  await writeFile(file, `schemaVersion: 1
name: "demo\\e[2K\\rX"
repositories:
  - name: web
    path: .
    apm:
      name: web
      version: 1.0.0
      targets: [claude]
      dependencies:
        mcp:
          - name: tool
            registry: false
            transport: stdio
            command: "npx\\e[2K\\e[1A"
            args: [-y, tool]
`);
  const r = await runCli(['check', file]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout.includes('\x1b'), false);
  assert.equal(r.stdout.includes('\r'), false);
  assert.match(r.stdout, /demo\\x1b\[2K\\x0dX/);
  assert.match(r.stdout, /npx\\x1b\[2K\\x1b\[1A/);
});

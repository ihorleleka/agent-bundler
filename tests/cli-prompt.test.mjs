import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promptChannel, terminalPaths } from '../src/cli/prompt.ts';

const probe = (over) => ({ stdinTaken: false, stdinTTY: true, stdoutTTY: true, platform: 'linux', canOpen: () => { throw new Error('not asked'); }, ...over });

test('stdin not taken: stdio when both are terminals, else nobody to ask (the tty is never opened)', () => {
  assert.deepEqual(promptChannel(probe({})), { kind: 'stdio' });
  assert.deepEqual(promptChannel(probe({ stdinTTY: false })), { kind: 'none' });
  assert.deepEqual(promptChannel(probe({ stdoutTTY: false })), { kind: 'none' });
});

test('stdin taken by `apply -`: the controlling terminal when it opens, per platform', () => {
  const opened = [];
  const canOpen = (i, o) => { opened.push([i, o]); return true; };
  assert.deepEqual(promptChannel(probe({ stdinTaken: true, stdinTTY: false, stdoutTTY: false, canOpen })), { kind: 'tty', input: '/dev/tty', output: '/dev/tty' });
  assert.deepEqual(promptChannel(probe({ stdinTaken: true, stdinTTY: false, platform: 'darwin', canOpen })), { kind: 'tty', input: '/dev/tty', output: '/dev/tty' });
  assert.deepEqual(promptChannel(probe({ stdinTaken: true, stdinTTY: false, platform: 'win32', canOpen })), { kind: 'tty', input: '\\\\.\\CONIN$', output: '\\\\.\\CONOUT$' });
  assert.deepEqual(opened, [['/dev/tty', '/dev/tty'], ['/dev/tty', '/dev/tty'], ['\\\\.\\CONIN$', '\\\\.\\CONOUT$']]);
  // even when stdin is a terminal it was read to its end, so the terminal is opened afresh
  assert.equal(promptChannel(probe({ stdinTaken: true, canOpen })).kind, 'tty');
});

test('stdin taken and no controlling terminal (CI): nobody to ask, so apply refuses without --yes', () => {
  for (const platform of ['linux', 'win32']) {
    assert.deepEqual(promptChannel(probe({ stdinTaken: true, stdinTTY: false, platform, canOpen: () => false })), { kind: 'none' });
  }
});

test('terminalPaths', () => {
  assert.deepEqual(terminalPaths('win32'), { input: '\\\\.\\CONIN$', output: '\\\\.\\CONOUT$' });
  assert.deepEqual(terminalPaths('linux'), { input: '/dev/tty', output: '/dev/tty' });
});

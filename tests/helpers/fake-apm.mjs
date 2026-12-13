#!/usr/bin/env node
/**
 * A stand-in for the APM binary, passed to the CLI as `--apm <path to this file>` (a `.mjs` path runs
 * through Node, see apmCommand). Never touches the network or the repo folders.
 *
 * Environment:
 *   FAKE_APM_LOG      file to append one JSON line `{ cwd, args }` per call (`--version` is not logged)
 *   FAKE_APM_PENDING  printed for `approve --pending` (nothing when unset)
 *   FAKE_APM_FAIL_ON  exit 1 when `args.join(' ')` contains this text...
 *   FAKE_APM_FAIL_IN  ...and (when set) the working folder's name ends with this text
 *   FAKE_APM_STDOUT   printed for every other call (before failing or exiting)
 *
 * `--version` prints `Agent Package Manager (APM) CLI version 0.39.4`, like APM 0.39.4. Anything else exits 0.
 */
import { appendFileSync } from 'node:fs';

const args = process.argv.slice(2);
const env = process.env;

if (args[0] === '--version') {
  process.stdout.write('Agent Package Manager (APM) CLI version 0.39.4\n');
  process.exit(0);
}

if (env.FAKE_APM_LOG) appendFileSync(env.FAKE_APM_LOG, `${JSON.stringify({ cwd: process.cwd(), args })}\n`);

if (env.FAKE_APM_STDOUT) process.stdout.write(`${env.FAKE_APM_STDOUT}\n`);

const line = args.join(' ');
if (env.FAKE_APM_FAIL_ON && line.includes(env.FAKE_APM_FAIL_ON) && (!env.FAKE_APM_FAIL_IN || process.cwd().endsWith(env.FAKE_APM_FAIL_IN))) {
  process.stderr.write(`fake apm: failing on purpose (${line})\n`);
  process.exit(1);
}

if (args[0] === 'approve' && args.includes('--pending') && env.FAKE_APM_PENDING) process.stdout.write(`${env.FAKE_APM_PENDING}\n`);
process.exit(0);

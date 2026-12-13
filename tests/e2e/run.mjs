// End-to-end: runs the packed tarball through npx on a PATH without APM, so APM is
// downloaded for real. Usage: node tests/e2e/run.mjs <agent-bundler-*.tgz>
// Not a *.test.* file on purpose: `npm test` must not run it.
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, copyFile, rm, realpath } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const tgz = process.argv[2] && resolve(process.argv[2]);
if (!tgz || !existsSync(tgz)) {
  console.error('usage: node tests/e2e/run.mjs <agent-bundler-*.tgz>');
  process.exit(2);
}
const fixture = fileURLToPath(new URL('./two-repo.agentbundle.yaml', import.meta.url));
const win = process.platform === 'win32';
const npx = win ? 'npx.cmd' : 'npx';

function run(file, args, { cwd, env }) {
  return new Promise((res, rej) => {
    // .cmd shims need a shell on Windows; arguments here are fixed and contain no user data.
    const child = spawn(file, args, { cwd, env, shell: win && file.endsWith('.cmd'), stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', rej);
    child.on('close', (code) => res({ code, stdout, stderr }));
  });
}

let failed = false;
function expect(cond, msg, detail = '') {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!cond) {
    failed = true;
    if (detail) console.log(detail);
  }
}

// PATH without any directory that holds apm / apm.exe.
const names = win ? ['apm.exe', 'apm.cmd', 'apm.bat', 'apm'] : ['apm'];
const path = (process.env.PATH ?? process.env.Path ?? '')
  .split(delimiter)
  .filter(Boolean)
  .filter((d) => !names.some((n) => existsSync(join(d, n))));

const tmp = await realpath(await mkdtemp(join(tmpdir(), 'ab-e2e-')));
const root = join(tmp, 'root');
const cache = join(tmp, 'cache');
await mkdir(join(root, 'a'), { recursive: true });
await mkdir(join(root, 'b'), { recursive: true });
await mkdir(cache, { recursive: true });
await copyFile(fixture, join(tmp, 'bundle.agentbundle.yaml'));

const env = { ...process.env, PATH: path.join(delimiter), NO_COLOR: '1', LOCALAPPDATA: cache, XDG_CACHE_HOME: cache };
if (win) env.Path = env.PATH;
// A fresh, isolated cache means the first apply must download APM.
// `npx <tgz> args` can exit 0 silently on some npm versions; --package names the bin explicitly.
// With a shell on Windows the argument is concatenated, so quote it for paths with spaces.
const base = ['-y', win ? `"--package=${tgz}"` : `--package=${tgz}`, 'agent-bundler'];
const ab = (args) => run(npx, [...base, ...args], { cwd: root, env });

try {
  const probe = await run(win ? 'where' : 'which', ['apm'], { cwd: root, env }).catch(() => ({ code: 1 }));
  expect(probe.code !== 0, 'apm is not on the filtered PATH');

  const bundle = join(tmp, 'bundle.agentbundle.yaml');
  const first = await ab(['apply', bundle, '--yes', '--trust-all']);
  expect(first.code === 0, 'first apply exits 0', first.stdout + first.stderr);
  expect(/Using APM 0\.39\.4 \(download:/.test(first.stdout + first.stderr), 'first apply downloads APM', first.stdout + first.stderr);

  const second = await ab(['apply', bundle, '--yes', '--trust-all']);
  expect(second.code === 0, 'second apply exits 0', second.stdout + second.stderr);
  expect(/Using APM 0\.39\.4 \(cache:/.test(second.stdout + second.stderr), 'second apply uses the cache', second.stdout + second.stderr);

  const status = await ab(['status']);
  expect(status.code === 0, 'status exits 0', status.stdout + status.stderr);

  const share = await ab(['share']);
  expect(share.code === 0, 'share exits 0', share.stdout + share.stderr);
  expect(share.stdout.split(/\r?\n/).some((l) => l.startsWith('https://ihorleleka.dev/forge/agent-bundler/#b=1.')), 'share prints a link', share.stdout + share.stderr);
} finally {
  await rm(tmp, { recursive: true, force: true }).catch(() => {});
}
process.exit(failed ? 1 : 0);

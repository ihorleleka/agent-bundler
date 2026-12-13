// End-to-end: installs the packed tarball globally and runs it by name, then runs it through npx
// on a PATH without APM, so APM is downloaded for real. Usage: node tests/e2e/run.mjs <agent-bundler-*.tgz>
// Not a *.test.* file on purpose: `npm test` must not run it.
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, copyFile, readFile, rm, realpath } from 'node:fs/promises';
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
const npm = win ? 'npm.cmd' : 'npm';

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

  // `npm install -g` must put the `agent-bundler` command on PATH, so it runs by name without npx.
  // A private prefix keeps the machine's global packages alone; npm links the bin into <prefix>/bin (the prefix itself on Windows).
  const prefix = join(tmp, 'global');
  const binDir = win ? prefix : join(prefix, 'bin');
  const installed = await run(npm, ['install', '-g', '--prefix', win ? `"${prefix}"` : prefix, win ? `"${tgz}"` : tgz], { cwd: root, env });
  expect(installed.code === 0, 'npm install -g of the tarball exits 0', installed.stdout + installed.stderr);
  const globalEnv = { ...env, PATH: [binDir, ...path].join(delimiter) };
  if (win) globalEnv.Path = globalEnv.PATH;
  const byName = (args) => run('agent-bundler' + (win ? '.cmd' : ''), args, { cwd: root, env: globalEnv });
  const wanted = JSON.parse(await readFile(fileURLToPath(new URL('../../package.json', import.meta.url)), 'utf8')).version;
  const version = await byName(['--version']);
  expect(version.code === 0 && version.stdout.trim() === wanted, `agent-bundler --version prints ${wanted} by name`, version.stdout + version.stderr);
  const help = await byName(['--help']);
  expect(help.code === 0 && /Usage: agent-bundler <command>/.test(help.stdout), 'agent-bundler --help works by name', help.stdout + help.stderr);
  const checked = await byName(['check', fixture]);
  expect(checked.code === 0, 'agent-bundler check runs by name', checked.stdout + checked.stderr);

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

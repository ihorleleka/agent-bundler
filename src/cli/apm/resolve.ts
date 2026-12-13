import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { accessSync, constants, existsSync, readFileSync, statSync } from 'node:fs';
import { chmod, mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, posix, resolve, win32 } from 'node:path';
import type { Ctx } from '../main.ts';
import type { Output } from '../output.ts';
import { APM_INSTALL_URL, APM_MIN, APM_RELEASE_BASE_URL, APM_VERSION, assetFor, compareVersions } from './assets.ts';
import type { ApmAsset } from './assets.ts';
import { cacheRoot } from './cache.ts';
import { extract } from './extract.ts';

/** Runs a program without a shell and captures its stdout. */
export type Exec = (file: string, args: string[]) => Promise<{ code: number; stdout: string }>;

export interface ResolvedApm { path: string; version: string; source: 'flag' | 'path' | 'cache' | 'download' }

/** Test seams; real runs use the current process's values. */
export interface ResolveOptions { platform?: NodeJS.Platform; arch?: string; home?: string; asset?: ApmAsset }

type ApmCtx = Pick<Ctx, 'apm' | 'env' | 'out' | 'exec' | 'fetchImpl'>;

const INSTALL_HINT = `Install APM ${APM_MIN} or newer yourself (${APM_INSTALL_URL}) or pass --apm <path>.`;

/** How to run APM: a `.js`/`.mjs` path (a test stand-in) runs through this Node, anything else directly. */
export function apmCommand(apmPath: string, args: string[]): { file: string; args: string[] } {
  return /\.m?js$/i.test(apmPath) ? { file: process.execPath, args: [apmPath, ...args] } : { file: apmPath, args };
}

export const defaultExec: Exec = (file, args) =>
  new Promise((done) => {
    const child = spawn(file, args, { shell: false, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    let stdout = '';
    child.stdout.setEncoding('utf8').on('data', (d: string) => (stdout += d));
    child.on('error', () => done({ code: -1, stdout }));
    child.on('close', (code) => done({ code: code ?? -1, stdout }));
  });

const isFile = (p: string) => { try { return statSync(p).isFile(); } catch { return false; } };

const COMPLETE = '.complete';
const STALE_TMP_MS = 60 * 60 * 1000;
const DOWNLOAD_TIMEOUT_MS = 300_000;

/** A cache folder counts only with its executable and a `.complete` marker holding this asset's sha256. */
function isComplete(final: string, exe: string, asset: ApmAsset): boolean {
  if (!isFile(exe)) return false;
  try { return readFileSync(join(final, COMPLETE), 'utf8').trim() === asset.sha256; } catch { return false; }
}

/**
 * `name` (`name.exe` on Windows) in an absolute PATH folder; on POSIX it must be executable.
 * `platform` decides how PATH reads (env key, delimiter, quotes, exe name); the candidate is checked on this
 * machine's file system, so it is built with this machine's path rules.
 */
export function findOnPath(name: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string | undefined {
  const delimiter = platform === 'win32' ? win32.delimiter : posix.delimiter;
  // Windows env keys are case-insensitive, but a copied env object is not
  const key = platform === 'win32' ? Object.keys(env).find((k) => k.toUpperCase() === 'PATH') : 'PATH';
  const value = key === undefined ? undefined : env[key];
  if (!value) return undefined;
  const file = platform === 'win32' ? `${name}.exe` : name;
  for (const raw of value.split(delimiter)) {
    // Windows allows quoted entries ("C:\Program Files\x")
    const dir = platform === 'win32' ? raw.replace(/^"(.*)"$/, '$1') : raw;
    if (!dir || !isAbsolute(dir)) continue; // an empty or relative entry means the current folder: never trust it
    const candidate = join(dir, file);
    if (!isFile(candidate)) continue;
    if (platform !== 'win32') {
      try { accessSync(candidate, constants.X_OK); } catch { continue; }
    }
    return candidate;
  }
  return undefined;
}

async function probeVersion(exec: Exec, apmPath: string): Promise<string | undefined> {
  const cmd = apmCommand(apmPath, ['--version']);
  try {
    const r = await exec(cmd.file, cmd.args);
    return r.code === 0 ? /version\s+v?(\d+\.\d+\.\d+)/i.exec(r.stdout)?.[1] : undefined;
  } catch {
    return undefined;
  }
}

const announced = new WeakSet<Output>();

/**
 * Finds APM: `--apm`, then `apm` on PATH at APM_MIN or newer, then this package's cache, then a verified
 * download into the cache. Throws (exit 1 for the caller) when none works. Prints the choice once.
 */
export async function resolveApm(ctx: ApmCtx, opts: ResolveOptions = {}): Promise<ResolvedApm> {
  const found = await find(ctx, opts);
  if (!announced.has(ctx.out)) {
    announced.add(ctx.out);
    ctx.out.line(`Using APM ${found.version} (${found.source}: ${found.path})`);
  }
  return found;
}

async function find(ctx: ApmCtx, opts: ResolveOptions): Promise<ResolvedApm> {
  const exec = ctx.exec ?? defaultExec;
  const platform = opts.platform ?? process.platform;
  const arch = opts.arch ?? process.arch;

  if (ctx.apm !== undefined) {
    const path = resolve(ctx.apm);
    if (!isFile(path)) throw new Error(`--apm ${ctx.apm}: no such file.`);
    const version = await probeVersion(exec, path);
    if (version === undefined) ctx.out.warn(`Could not read the version of --apm ${path}; using it anyway.`);
    else if (compareVersions(version, APM_MIN) < 0) ctx.out.warn(`--apm ${path} is APM ${version}; ${APM_MIN} or newer is expected.`);
    return { path, version: version ?? 'unknown', source: 'flag' };
  }

  const onPath = findOnPath('apm', ctx.env, platform);
  if (onPath !== undefined) {
    const version = await probeVersion(exec, onPath);
    if (version !== undefined && compareVersions(version, APM_MIN) >= 0) return { path: onPath, version, source: 'path' };
    ctx.out.warn(`Ignoring ${onPath} (${version === undefined ? 'no readable version' : `APM ${version}`}): need ${APM_MIN} or newer.`);
  }

  const asset = opts.asset ?? assetFor(platform, arch);
  if (!asset) throw new Error(`APM publishes no build for ${platform} ${arch}. ${INSTALL_HINT}`);

  const root = cacheRoot(ctx.env, platform, opts.home ?? homedir());
  const final = join(root, APM_VERSION);
  const exe = join(final, asset.dir, asset.exe);
  if (isComplete(final, exe, asset)) return { path: exe, version: APM_VERSION, source: 'cache' };

  const bytes = await download(ctx, asset);
  await install(bytes, asset, root, final, exe);
  return { path: exe, version: APM_VERSION, source: 'download' };
}

async function download(ctx: ApmCtx, asset: ApmAsset): Promise<Uint8Array> {
  const base = (ctx.env.APM_RELEASE_BASE_URL || APM_RELEASE_BASE_URL).replace(/\/+$/, '');
  const url = `${base}/v${APM_VERSION}/${asset.file}`;
  ctx.out.line(`Downloading APM ${APM_VERSION} from ${url}`);
  let bytes: Uint8Array;
  try {
    const res = await (ctx.fetchImpl ?? fetch)(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    bytes = new Uint8Array(await res.arrayBuffer());
  } catch (e) {
    const why = e instanceof Error && e.name === 'TimeoutError'
      ? `no answer within ${DOWNLOAD_TIMEOUT_MS / 60_000} minutes`
      : e instanceof Error ? e.message : String(e);
    throw new Error(`Could not download APM from ${url}: ${why}. ${INSTALL_HINT}`);
  }
  const sha = createHash('sha256').update(bytes).digest('hex');
  if (sha !== asset.sha256) {
    throw new Error(`Checksum mismatch for ${url}: expected ${asset.sha256}, got ${sha}. Nothing was installed. ${INSTALL_HINT}`);
  }
  return bytes;
}

/** Extracts into a private tmp folder and renames it into place, so the cache never holds a half-written APM. */
async function install(bytes: Uint8Array, asset: ApmAsset, root: string, final: string, exe: string): Promise<void> {
  await mkdir(root, { recursive: true });
  await removeStaleTmp(root);
  if (existsSync(final) && !isComplete(final, exe, asset)) await setAside(root, final);

  const tmp = join(root, `${APM_VERSION}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`);
  try {
    try {
      await extract(bytes, asset.file.endsWith('.zip') ? 'zip' : 'tar.gz', tmp);
    } catch (e) {
      throw new Error(`Could not extract ${asset.file}: ${e instanceof Error ? e.message : String(e)}. ${INSTALL_HINT}`);
    }
    const tmpExe = join(tmp, asset.dir, asset.exe);
    if (!isFile(tmpExe)) throw new Error(`The APM archive has no ${asset.dir}/${asset.exe}. ${INSTALL_HINT}`);
    await chmod(tmpExe, 0o755);
    // written last: a cache folder without it (or with another hash) is never used
    await writeFile(join(tmp, COMPLETE), asset.sha256);
    for (let attempt = 1; ; attempt++) {
      try {
        await rename(tmp, final);
        break;
      } catch (e) {
        if (isComplete(final, exe, asset)) break; // another process won the race: use its copy
        const code = (e as NodeJS.ErrnoException).code;
        // Windows: a virus scanner may briefly hold the fresh files
        if (attempt >= 5 || !['EPERM', 'EACCES', 'EBUSY'].includes(code ?? '')) throw e;
        await new Promise((r) => setTimeout(r, 200 * attempt));
      }
    }
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

/**
 * Drops `<ver>.tmp-*` folders over an hour old (a crash mid-download). Age, not pid: a shared cache can be
 * used from machines or containers with separate pid spaces. Best effort.
 */
async function removeStaleTmp(root: string): Promise<void> {
  const prefix = `${APM_VERSION}.tmp-`;
  for (const name of await readdir(root).catch(() => [] as string[])) {
    if (!name.startsWith(prefix)) continue;
    const dir = join(root, name);
    const age = await stat(dir).then((s) => Date.now() - s.mtimeMs, () => 0);
    if (age > STALE_TMP_MS) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Moves an incomplete `<ver>` folder out of the way, then removes it; if removal fails, the tmp sweep gets it later. */
async function setAside(root: string, final: string): Promise<void> {
  const aside = join(root, `${APM_VERSION}.tmp-old-${process.pid}-${randomBytes(4).toString('hex')}`);
  try {
    await rename(final, aside);
  } catch {
    return; // gone already, or held: the rename into place below reports what matters
  }
  await rm(aside, { recursive: true, force: true }).catch(() => {});
}

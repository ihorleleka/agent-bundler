import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { posix, win32 } from 'node:path';
import { cacheRoot } from './apm/cache.ts';

/** The `latest` dist-tag of this package on the npm registry. */
const REGISTRY_URL = 'https://registry.npmjs.org/@ihorleleka%2Fagent-bundler/latest';
const DAY = 24 * 3_600_000;
const TIMEOUT_MS = 1500;
/** A plain version, nothing else: the answer comes from the network and ends up on a terminal. */
const VERSION = /^(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?$/;

/** Is `latest` newer than `current`? Major, minor and patch compare as numbers; a prerelease is older than its release. */
export function isNewer(latest: string, current: string): boolean {
  const a = VERSION.exec(latest);
  const b = VERSION.exec(current);
  if (!a || !b) return false;
  for (let i = 1; i <= 3; i++) {
    const x = Number(a[i]);
    const y = Number(b[i]);
    if (x !== y) return x > y;
  }
  return !a[4] && Boolean(b[4]);
}

/**
 * Only an installed tool at a terminal checks: never in CI, under npx (which just ran the version it fetched), for the
 * `apm` passthrough (its output is handed on untouched), when stderr is piped, or when the user opted out.
 */
export function shouldCheck(env: NodeJS.ProcessEnv, opts: { stderrIsTTY: boolean; command: string | undefined }): boolean {
  if (!opts.stderrIsTTY || opts.command === 'apm') return false;
  if (env.CI || env.NO_UPDATE_NOTIFIER || env.AGENT_BUNDLER_NO_UPDATE_CHECK) return false;
  return env.npm_command !== 'exec';
}

/** Beside the APM cache: `<cache>/agent-bundler/update-check.json`. */
export function updateCacheFile(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, home: string): string {
  const path = platform === 'win32' ? win32 : posix;
  return path.join(path.dirname(cacheRoot(env, platform, home)), 'update-check.json');
}

export interface UpdateDeps {
  cacheFile: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

interface CacheEntry { checkedAt: number; latest: string }

async function readCache(file: string): Promise<CacheEntry | null> {
  try {
    const v: unknown = JSON.parse(await readFile(file, 'utf8'));
    if (!v || typeof v !== 'object') return null;
    const { checkedAt, latest } = v as Record<string, unknown>;
    return typeof checkedAt === 'number' && Number.isFinite(checkedAt) && typeof latest === 'string' && VERSION.test(latest)
      ? { checkedAt, latest }
      : null;
  } catch {
    return null;
  }
}

async function writeCache(file: string, entry: CacheEntry): Promise<void> {
  try {
    await mkdir(file.slice(0, Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\'))), { recursive: true });
    await writeFile(file, JSON.stringify(entry));
  } catch {
    // nothing to do: the next run simply asks again
  }
}

/**
 * The latest published version, asked of the registry at most once a day and remembered in the cache file.
 * Never throws: offline, slow or odd answers give the last known version, or null.
 */
export async function findLatest(deps: UpdateDeps): Promise<string | null> {
  const now = (deps.now ?? Date.now)();
  const cached = await readCache(deps.cacheFile);
  if (cached && cached.checkedAt <= now && now - cached.checkedAt < DAY) return cached.latest;
  try {
    const res = await (deps.fetchImpl ?? fetch)(REGISTRY_URL, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`registry answered ${res.status}`);
    const body: unknown = await res.json();
    const version = body && typeof body === 'object' ? (body as Record<string, unknown>).version : undefined;
    if (typeof version !== 'string' || !VERSION.test(version)) throw new Error('no version in the answer');
    await writeCache(deps.cacheFile, { checkedAt: now, latest: version });
    return version;
  } catch {
    // a failed attempt counts as a check, so being offline is not a request per run
    if (cached) await writeCache(deps.cacheFile, { checkedAt: now, latest: cached.latest });
    return cached?.latest ?? null;
  }
}

/** Two lines: what is new, then the command alone, so it can be copied as it stands. */
export const noticeText = (current: string, latest: string): string =>
  `agent-bundler ${current} is out of date; ${latest} is available. To update, run:\n  npm install -g @ihorleleka/agent-bundler@latest`;

/** The one-line notice, or null when this is the latest (or newer, like a local build) or nothing is known. */
export async function updateNotice(current: string, deps: UpdateDeps): Promise<string | null> {
  const latest = await findLatest(deps);
  return latest && isNewer(latest, current) ? noticeText(current, latest) : null;
}

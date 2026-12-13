import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import { isSafeRepoPath } from '../core/paths.ts';

export type RepoDirResult = { ok: true; dir: string } | { ok: false; reason: 'missing' | 'outside' | 'unsafe' | 'not-dir' };

/** Case-insensitive file systems are the default on Windows and macOS. */
const fold = (p: string) => (process.platform === 'win32' || process.platform === 'darwin' ? p.toLowerCase() : p);

/** Resolves a repo folder under the root, refusing anything whose real location is outside it (symlinks, junctions). */
export async function resolveRepoDir(root: string, repoPath: string): Promise<RepoDirResult> {
  if (!isSafeRepoPath(repoPath)) return { ok: false, reason: 'unsafe' };
  let realRoot: string;
  let realDir: string;
  try {
    realRoot = await realpath(root);
  } catch {
    return { ok: false, reason: 'missing' };
  }
  try {
    realDir = await realpath(repoPath === '.' ? root : join(root, ...repoPath.split('/')));
  } catch {
    return { ok: false, reason: 'missing' };
  }
  const rel = relative(fold(realRoot), fold(realDir));
  if (rel === '..' || rel.startsWith('..\\') || rel.startsWith('../') || isAbsolute(rel)) {
    return { ok: false, reason: 'outside' };
  }
  const st = await stat(realDir).catch(() => undefined);
  if (!st) return { ok: false, reason: 'missing' };
  if (!st.isDirectory()) return { ok: false, reason: 'not-dir' };
  return { ok: true, dir: realDir };
}

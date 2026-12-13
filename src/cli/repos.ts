import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { Bundle, RepoEntry } from '../core/types.ts';
import { defaultSource } from './load.ts';
import { readInput } from './read.ts';
import { readSource } from './source.ts';
import type { Ctx } from './main.ts';
import { resolveRepoDir } from './root.ts';

/** The repositories of the root: from its `.agentbundle.yaml` (`snapshot`), else its own `apm.yml` as one repo `.`. */
export interface RootBundle { bundle: Bundle; snapshot: boolean }

/**
 * Reads the root's bundle file or apm.yml; prints `nothing` (or the parse issues) and returns undefined when
 * there is none. Not validated: only names, paths and (for `status`) the snapshot text are used.
 */
export async function readRootBundle(ctx: Ctx, nothing: string): Promise<RootBundle | undefined> {
  const source = defaultSource(ctx.root);
  if (!source) {
    ctx.out.error(nothing);
    return undefined;
  }
  const src = await readSource(source, readInput);
  if (!src.bundle || src.issues.length) {
    for (const i of src.issues) ctx.out.error(`${source}: ${i.repo === undefined ? '' : `repository ${i.repo + 1}: `}${i.message}`);
    return undefined;
  }
  return { bundle: src.bundle, snapshot: basename(source) === '.agentbundle.yaml' };
}

export type RepoFile =
  | { ok: true; repo: RepoEntry; dir: string; label: string; text: string }
  | { ok: false; repo: RepoEntry; dir?: string; label: string; reason: string };

/** How a repo is named in output: its path, or its name for the root itself. */
export const repoLabel = (repo: RepoEntry) => (repo.path === '.' ? repo.name : repo.path);

/** Finds the repo folder under the root (refusing anything outside it) and reads its apm.yml. */
export async function readRepoManifest(root: string, repo: RepoEntry): Promise<RepoFile> {
  const label = repoLabel(repo);
  const r = await resolveRepoDir(root, repo.path);
  if (!r.ok) return { ok: false, repo, label, reason: r.reason };
  try {
    return { ok: true, repo, dir: r.dir, label, text: await readFile(join(r.dir, 'apm.yml'), 'utf8') };
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return { ok: false, repo, dir: r.dir, label, reason: code === 'ENOENT' ? 'missing' : `unreadable: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** Resolves every repo folder; returns the folders, or undefined after printing each one that is not usable. */
export async function repoDirs(ctx: Ctx, bundle: Bundle): Promise<{ repo: RepoEntry; dir: string; label: string }[] | undefined> {
  const out: { repo: RepoEntry; dir: string; label: string }[] = [];
  const bad: string[] = [];
  for (const repo of bundle.repos) {
    const r = await resolveRepoDir(ctx.root, repo.path);
    if (r.ok) out.push({ repo, dir: r.dir, label: repoLabel(repo) });
    else bad.push(`${repoLabel(repo)} (${r.reason})`);
  }
  if (!bad.length) return out;
  ctx.out.error(`Not usable: ${bad.join(', ')}. Nothing was run.`);
  return undefined;
}

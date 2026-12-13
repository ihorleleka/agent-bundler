import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { hasApprovals, stripApprovals } from '../../core/approvals.ts';
import { LINK_MAX_BYTES, LINK_WARN_CHARS, encodeLink } from '../../core/link.ts';
import { pinFromLock } from '../../core/pin.ts';
import type { RepoEntry } from '../../core/types.ts';
import { assembleBundle, parseManifest } from '../../core/yaml-io.ts';
import type { Flags } from '../args.ts';
import type { Ctx } from '../main.ts';
import { openUrl } from '../open.ts';
import { readRepoManifest, readRootBundle } from '../repos.ts';

export const DEFAULT_BASE = 'https://ihorleleka.dev/forge/agent-bundler/';

/** The base as a URL without a fragment, or undefined when it is not http(s). */
function parseBase(base: string): string | undefined {
  try {
    const u = new URL(base);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined;
    u.hash = '';
    return u.href;
  } catch {
    return undefined;
  }
}

/**
 * Prints a share link for the root's repositories as they are on disk now: approval records stripped
 * (unless --keep-approvals), git packages pinned from each apm.lock.yaml (--pin). Writes nothing.
 */
export async function share(ctx: Ctx, flags: Pick<Flags, 'pin' | 'open' | 'base' | 'keep-approvals'>): Promise<number> {
  const base = parseBase(flags.base ?? DEFAULT_BASE);
  if (base === undefined) {
    ctx.out.error(`--base must be an http(s) URL, got ${flags.base}`);
    return 2;
  }
  const root = await readRootBundle(ctx, 'Nothing to share: run in a bundle root (with .agentbundle.yaml) or a folder with apm.yml.');
  if (!root) return 2;

  const repos: RepoEntry[] = [];
  const bad: string[] = [];
  let stripped = 0;
  const aliased: string[] = [];
  for (const repo of root.bundle.repos) {
    const file = await readRepoManifest(ctx.root, repo);
    if (!file.ok) { bad.push(`${file.label} (${file.reason})`); continue; }
    const { doc: parsed, issues } = parseManifest(file.text);
    if (!parsed) { bad.push(`${file.label}/apm.yml (${issues.map((i) => i.message).join('; ')})`); continue; }
    let doc = parsed;
    if (!flags['keep-approvals'] && hasApprovals(doc)) {
      doc = stripApprovals(doc);
      stripped++;
      // stripping removes literal keys only; records reached through an alias or merge key are still there
      if (hasApprovals(doc)) aliased.push(file.label);
    }
    if (flags.pin) {
      const lock = await readFile(join(file.dir, 'apm.lock.yaml'), 'utf8').catch(() => undefined);
      if (lock === undefined) ctx.out.warn(`${file.label}: no apm.lock.yaml, packages not pinned (run apm install there first).`);
      else {
        const r = pinFromLock(doc, lock);
        doc = r.doc;
        ctx.out.line(`${file.label}: pinned ${r.pinned} package(s) from apm.lock.yaml`);
      }
    }
    repos.push({ ...repo, doc });
  }
  if (bad.length) {
    ctx.out.error(`Cannot share: ${bad.join(', ')}.`);
    return 2;
  }
  if (aliased.length) {
    ctx.out.warn(`${aliased.join(', ')}: approval records behind YAML aliases could not be removed.`);
    ctx.out.error('Not sharing: the link would carry approvals. Remove them from apm.yml, or re-run with --keep-approvals to share them on purpose.');
    return 2;
  }
  if (stripped) ctx.out.line(`Approval records left out for ${stripped} repository(s); --keep-approvals keeps them.`);

  const text = assembleBundle({ ...root.bundle, repos });
  const bytes = new TextEncoder().encode(text).length;
  if (bytes > LINK_MAX_BYTES) {
    ctx.out.error(`The bundle is ${bytes} bytes, too large for a link (a link opens at most ${LINK_MAX_BYTES}). Share the .agentbundle.yaml file instead.`);
    return 2;
  }
  const url = `${base}#${await encodeLink(text)}`;
  ctx.out.line(url);
  if (url.length > LINK_WARN_CHARS) ctx.out.warn(`This link is ${url.length} characters long; some chat apps and browsers cut links over ${LINK_WARN_CHARS}. Share the .agentbundle.yaml file instead if it breaks.`);
  if (flags.open) (ctx.openUrl ?? openUrl)(url, ctx.out);
  return 0;
}

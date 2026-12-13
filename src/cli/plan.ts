import { randomBytes } from 'node:crypto';
import { lstat, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { isMap, parseDocument } from 'yaml';
import { carryApprovals, ensureGate, hasApprovals, hasGate, stripApprovals } from '../core/approvals.ts';
import type { Bundle } from '../core/types.ts';
import { assembleBundle } from '../core/yaml-io.ts';
import { resolveRepoDir } from './root.ts';

export type RepoState = 'new' | 'changed' | 'unchanged' | 'missing' | 'outside' | 'unsafe' | 'not-dir' | 'unreadable';
export interface PlanRepo {
  name: string;
  path: string;
  dir?: string;
  state: RepoState;
  text: string;
  diff?: string;
  /** Why an `unreadable` apm.yml could not be read. */
  error?: string;
  /** The bundle's approval records for this repo were left out (no --keep-approvals / --trust-all). */
  dropped?: boolean;
  /** Approval records the strip could not reach (behind a YAML alias or merge key): apply refuses. */
  approvalsLeft?: boolean;
  /** `unchanged`, but the apm.yml on disk has no approval gate: `executables: {}` is added (and written). */
  gateAdded?: boolean;
}

/** How approvals are handled: kept from the bundle with either flag; the gate is ensured unless --trust-all. */
export interface PlanOptions { trustAll?: boolean; keepApprovals?: boolean }

/** States that stop `diff`/`apply` (exit 2) before anything is written. */
export const isRefused = (s: RepoState): boolean => s !== 'new' && s !== 'changed' && s !== 'unchanged';
/** The root's `.agentbundle.yaml`: anything but a readable regular file (or none) refuses the plan. */
export type BundleFileState = 'new' | 'changed' | 'unchanged' | 'not-file' | 'unreadable';
export interface PlanBundleFile { file: string; state: BundleFileState; error?: string }
export const isBundleFileRefused = (s: BundleFileState): boolean => s === 'not-file' || s === 'unreadable';
export interface Plan {
  repos: PlanRepo[];
  bundleFile: PlanBundleFile;
  /** The root's `.agentbundle.yaml` as written: the bundle as applied (approvals and gate handled as above). */
  bundleYaml: string;
}
/** Whether `writePlan` writes this repo's apm.yml. */
export const writesRepo = (r: PlanRepo): boolean => r.state === 'new' || r.state === 'changed' || !!r.gateAdded;

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Compares the root's bundle file with `desired` (YAML-equal counts as unchanged). Reads, never writes. */
async function planBundleFile(root: string, desired: string): Promise<PlanBundleFile> {
  const file = join(root, '.agentbundle.yaml');
  try {
    if (!(await lstat(file)).isFile()) return { file, state: 'not-file' };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { file, state: 'new' };
    return { file, state: 'unreadable', error: errText(e) };
  }
  try {
    return { file, state: sameManifest(await readFile(file, 'utf8'), desired) ? 'unchanged' : 'changed' };
  } catch (e) {
    return { file, state: 'unreadable', error: errText(e) };
  }
}

const lf = (s: string) => s.replace(/\r\n/g, '\n');

/**
 * A manifest as compared: approval records stripped and an empty `executables: {}` gate dropped, so
 * approving executables locally (which APM records in apm.yml) is not a change. Throws on invalid YAML.
 */
function comparable(text: string): unknown {
  const doc = parseDocument(text);
  if (doc.errors.length) throw doc.errors[0];
  const stripped = stripApprovals(doc);
  const root = stripped.contents;
  if (isMap(root)) {
    const gate = root.get('executables', true);
    if (isMap(gate) && gate.items.length === 0) root.delete('executables');
  }
  return stripped.toJS();
}

/** The one place existing and desired manifests are compared (YAML-equal, so CRLF and comments do not count). */
export function sameManifest(existing: string, desired: string): boolean {
  try {
    return isDeepStrictEqual(comparable(existing), comparable(desired));
  } catch {
    return false;
  }
}

/** Simple LCS line diff: `-`/`+` lines, runs of unchanged lines collapsed to `  ...` (one line of context each side). */
export function lineDiff(oldText: string, newText: string): string {
  const a = lf(oldText).split('\n');
  const b = lf(newText).split('\n');
  const n = a.length;
  const m = b.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }
  const ops: { t: ' ' | '-' | '+'; s: string }[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { ops.push({ t: ' ', s: a[i]! }); i++; j++; }
    else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) ops.push({ t: '-', s: a[i++]! });
    else ops.push({ t: '+', s: b[j++]! });
  }
  while (i < n) ops.push({ t: '-', s: a[i++]! });
  while (j < m) ops.push({ t: '+', s: b[j++]! });

  const near = ops.map((_, k) => ops.some((o, q) => o.t !== ' ' && Math.abs(q - k) <= 1));
  const lines: string[] = [];
  let skipped = false;
  ops.forEach((o, k) => {
    if (near[k]) { lines.push(`${o.t}${o.s}`); skipped = false; }
    else if (!skipped) { lines.push('  ...'); skipped = true; }
  });
  return lines.join('\n');
}

/**
 * `text` with APM's gate added and nothing else touched: `executables: {}` appended as a last top-level
 * line (its line ending kept) when that reads back as the same mapping plus the gate; otherwise the
 * document re-serialised with the gate (comments kept, layout may change).
 */
export function withGate(text: string): string {
  const doc = parseDocument(text);
  const want = ensureGate(doc);
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const appended = `${text}${text === '' || text.endsWith('\n') ? '' : eol}executables: {}${eol}`;
  const back = parseDocument(appended);
  if (isMap(doc.contents) && !doc.contents.flow && !back.errors.length && isDeepStrictEqual(back.toJS(), want.toJS())) return appended;
  return want.toString();
}

/**
 * Reads what is on disk for each repo and decides what applying the bundle would do. Writes nothing.
 * Approvals (docs/design.md): the bundle's approval records are left out unless `keepApprovals` or
 * `trustAll`; every manifest written has APM's approval gate (`executables: {}`) unless `trustAll`, an
 * `unchanged` one missing it included (`gateAdded`); a changed apm.yml keeps the repo's own approvals.
 */
export async function planApply(root: string, b: Bundle, opts: PlanOptions = {}): Promise<Plan> {
  const repos: PlanRepo[] = [];
  const applied: Bundle['repos'] = [];
  for (const repo of b.repos) {
    let doc = repo.doc;
    let dropped = false;
    if (!opts.trustAll && !opts.keepApprovals && hasApprovals(doc)) {
      doc = stripApprovals(doc);
      dropped = true;
    }
    if (!opts.trustAll) doc = ensureGate(doc);
    applied.push({ ...repo, doc });
    const text = doc.toString();
    const base = {
      name: repo.name,
      path: repo.path,
      text,
      ...(dropped ? { dropped } : {}),
      ...(dropped && hasApprovals(doc) ? { approvalsLeft: true } : {}),
    };
    const r = await resolveRepoDir(root, repo.path);
    if (!r.ok) { repos.push({ ...base, state: r.reason }); continue; }
    const file = join(r.dir, 'apm.yml');
    let existing: string;
    try {
      existing = await readFile(file, 'utf8');
    } catch (e) {
      // only "no such file" means new; anything else (permissions, a folder named apm.yml) must not be overwritten
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') repos.push({ ...base, dir: r.dir, state: 'new' });
      else repos.push({ ...base, dir: r.dir, state: 'unreadable', error: errText(e) });
      continue;
    }
    if (sameManifest(existing, text)) {
      if (!opts.trustAll && !hasGate(existing)) {
        // same content, but APM's gate is off on disk: add only the gate to the file as it is
        const gated = withGate(existing);
        repos.push({ ...base, dir: r.dir, state: 'unchanged', gateAdded: true, text: gated, diff: lineDiff(existing, gated) });
      } else repos.push({ ...base, dir: r.dir, state: 'unchanged' });
    } else {
      const merged = carryApprovals(doc, existing).doc.toString();
      repos.push({ ...base, dir: r.dir, state: 'changed', text: merged, diff: lineDiff(existing, merged) });
    }
  }
  const bundleYaml = assembleBundle({ ...b, repos: applied });
  return { repos, bundleFile: await planBundleFile(root, bundleYaml), bundleYaml };
}

/** Temp file next to the target, then rename, so a crash never leaves half a file. */
async function writeAtomic(file: string, text: string): Promise<void> {
  const tmp = join(dirname(file), `.${randomBytes(6).toString('hex')}.tmp`);
  try {
    await writeFile(tmp, text, 'utf8');
    await rename(tmp, file);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}

/**
 * Writes each new or changed apm.yml (and each one that only gets the gate added), then the bundle file in the root (skipped when YAML-equal, so a
 * re-run, or a committed copy with CRLF or comments, is not churned). Text is kept exactly as given.
 * Checks every repo and the bundle file first: one that cannot be written refuses the whole plan before
 * any file changes.
 */
export async function writePlan(root: string, plan: Plan, bundleYaml: string): Promise<void> {
  const bad = plan.repos.filter((r) => isRefused(r.state) || !r.dir).map((r) => `${r.path} (${r.state})`);
  if (isBundleFileRefused(plan.bundleFile.state)) bad.push(`.agentbundle.yaml (${plan.bundleFile.state})`);
  if (bad.length) throw new Error(`Cannot write ${bad.join(', ')}; nothing was written.`);
  for (const r of plan.repos) {
    if (writesRepo(r)) await writeAtomic(join(r.dir!, 'apm.yml'), r.text);
  }
  const bundleFile = join(root, '.agentbundle.yaml');
  const current = await readFile(bundleFile, 'utf8').catch(() => undefined);
  if (current === undefined || !sameManifest(current, bundleYaml)) await writeAtomic(bundleFile, bundleYaml);
}

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { resolveApm } from '../apm/resolve.ts';
import { runApm } from '../apm/run.ts';
import type { Ctx } from '../main.ts';
import { sameManifest } from '../plan.ts';
import { readRepoManifest, readRootBundle } from '../repos.ts';

/**
 * Per repository: does apm.yml still match the snapshot in .agentbundle.yaml (approval records ignored),
 * then `apm outdated` where there is a lockfile. Exit 1 on drift, a missing repo or an APM failure.
 */
export async function status(ctx: Ctx): Promise<number> {
  const root = await readRootBundle(ctx, 'Nothing to check: run in a bundle root (with .agentbundle.yaml) or a folder with apm.yml.');
  if (!root) return 2;

  const rows: [string, string][] = [];
  const installed: { label: string; dir: string }[] = [];
  const notInstalled: string[] = [];
  let bad = false;
  for (const repo of root.bundle.repos) {
    const file = await readRepoManifest(ctx.root, repo);
    let state: string;
    if (!file.ok) state = file.reason;
    else state = sameManifest(file.text, repo.doc.toString()) ? 'matches' : 'drifted';
    if (state !== 'matches') bad = true;
    rows.push([file.label, state]);
    if (file.dir) {
      if (existsSync(join(file.dir, 'apm.lock.yaml'))) installed.push({ label: file.label, dir: file.dir });
      else notInstalled.push(file.label);
    }
  }
  const width = Math.max(...rows.map(([l]) => l.length));
  for (const [label, state] of rows) ctx.out.line(`${label.padEnd(width)}  ${state}`);
  if (rows.some(([, s]) => s === 'drifted')) ctx.out.line('Drifted from .agentbundle.yaml: re-apply the bundle, or share the new state with `agent-bundler share`.');
  for (const label of notInstalled) ctx.out.line(`${label}: not installed yet (no apm.lock.yaml)`);

  if (!installed.length) return bad ? 1 : 0;
  let apm: string;
  try {
    apm = (await resolveApm(ctx)).path;
  } catch (e) {
    ctx.out.error(`${e instanceof Error ? e.message : String(e)} Could not check for outdated packages.`);
    return 1;
  }
  let failed = false;
  for (const { label, dir } of installed) {
    ctx.out.line('');
    ctx.out.line(`== ${label}: apm outdated`);
    const r = await runApm(apm, ['outdated'], dir, { capture: true, env: ctx.env });
    if (r.stdout.trim()) ctx.out.line(r.stdout.trimEnd());
    if (r.code !== 0) {
      ctx.out.error(`apm outdated failed in ${label} (exit ${r.code}).`);
      failed = true;
    }
  }
  return bad || failed ? 1 : 0;
}

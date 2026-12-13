import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseDocument } from 'yaml';
import { hasApprovals, hasGate } from '../../core/approvals.ts';
import { lifecycleAction, reviewBundle } from '../../core/review.ts';
import { manifestView } from '../../core/yaml-io.ts';
import type { Flags } from '../args.ts';
import { resolveApm } from '../apm/resolve.ts';
import { runApm } from '../apm/run.ts';
import { loadBundle } from '../load.ts';
import type { Ctx } from '../main.ts';
import { planApply, writePlan, writesRepo } from '../plan.ts';
import { printPlan } from '../plan-print.ts';
import { printReview } from '../review-print.ts';

/**
 * What `apm approve --pending` prints (APM 0.39.4) when nothing waits for approval, also when the gate is
 * off (no `executables:` block), so on its own it does not mean anyone approved anything.
 */
export const ALL_APPROVED = 'All packages with executables are approved.';
const INSECURE = 'This bundle uses plain http:// sources. Re-run with --allow-insecure to install them anyway.';
const NOT_A_TERMINAL = 'Not a terminal: re-run with --yes to apply without asking.';
const UNREADABLE_REFUSED = 'A manifest in this bundle could not be checked (see above), so what it installs or runs is unknown. Not applying it without a terminal to confirm, --yes or not; inspect the YAML first.';
const UNREADABLE_ASK = 'A manifest in this bundle could not be checked: what it installs or runs is unknown. Apply it anyway?';
const ALIASED = 'approval records behind YAML aliases could not be removed';
const LIFECYCLE_ASK = (name: string) => `Trust these lifecycle steps for ${name}? They run during apm install, update and uninstall.`;
const LIFECYCLE_SKIPPED = (label: string) =>
  `Lifecycle steps not trusted by this run for ${label}: they run only if this machine trusted this exact block before (re-run with --trust-all, or run "agent-bundler apm lifecycle trust" in that repository).`;

interface Row {
  name: string;
  manifest: 'written' | 'unchanged' | 'gate added';
  install: 'installed' | 'failed' | 'skipped';
  /** `none needed`: the gate is on and nothing waits; `not gated`: no `executables:` block, APM asks nothing. */
  executables: 'approved' | 'none needed' | 'not gated' | 'pending' | 'failed' | '-';
  /** `-`: the apm.yml has no lifecycle steps. */
  lifecycle: 'trusted' | 'skipped' | 'failed' | '-';
}

/**
 * Review, plan, confirm, decide per repo whether to trust its lifecycle steps (--trust-all, or asked in a
 * terminal without --yes; otherwise skipped), write every apm.yml and the bundle file, then per repo: trust
 * lifecycle steps (when decided), install, approve executables (--trust-all, or asked in a terminal) and reinstall after an
 * approval. Exit 2 for anything refused before writing, 1 when APM fails, else 0.
 */
export async function apply(ctx: Ctx, positionals: string[], flags: Pick<Flags, 'target' | 'keep-going' | 'keep-approvals'>): Promise<number> {
  const bundle = await loadBundle(ctx, positionals[0], 'Nothing to apply: give a link or file, or run in a folder with .agentbundle.yaml or apm.yml.');
  if (!bundle) return 2;

  ctx.out.line(`Bundle: ${bundle.name}`);
  const review = reviewBundle(bundle);
  printReview(ctx.out, review);
  if (!ctx.allowInsecure && review.flags.some((f) => f.kind === 'insecure-source')) {
    ctx.out.error(INSECURE);
    return 2;
  }

  // the review could not read a manifest (an alias bomb, a broken reference): never without a person's yes
  if (review.flags.some((f) => f.kind === 'unreadable')) {
    if (!ctx.prompt.interactive) {
      ctx.out.error(UNREADABLE_REFUSED);
      return 2;
    }
    if (!(await ctx.prompt.confirm(UNREADABLE_ASK))) {
      ctx.out.line('Nothing was changed.');
      return 2;
    }
  }

  const plan = await planApply(ctx.root, bundle, { trustAll: ctx.trustAll, keepApprovals: flags['keep-approvals'] ?? false });
  ctx.out.line('');
  if (printPlan(ctx.out, plan)) {
    ctx.out.error('Nothing was written: fix the repositories marked above first.');
    return 2;
  }
  const aliased = plan.repos.filter((r) => r.approvalsLeft).map((r) => (r.path === '.' ? r.name : r.path));
  if (aliased.length) {
    ctx.out.warn(`${aliased.join(', ')}: ${ALIASED}.`);
    ctx.out.error('Nothing was written: the bundle would approve executables for you. Re-run with --keep-approvals to accept its approvals on purpose.');
    return 2;
  }

  const toWrite = plan.repos.filter(writesRepo).length;
  // --trust-all already says "I trust this bundle", so it skips the write-and-install question like --yes
  if (!ctx.yes && !ctx.trustAll) {
    if (!ctx.prompt.interactive) {
      ctx.out.error(NOT_A_TERMINAL);
      return 2;
    }
    if (!(await ctx.prompt.confirm(toWrite ? `Write ${toWrite} apm.yml file(s) and install?` : 'Install?'))) {
      ctx.out.line('Nothing was changed.');
      return 2;
    }
  }

  // per repo with lifecycle steps in the apm.yml it will have (the bundle's: written or unchanged alike):
  // only --trust-all trusts without asking; --yes never answers this question
  const lifecycle: Row['lifecycle'][] = [];
  for (const [i, r] of plan.repos.entries()) {
    const steps = manifestView(bundle.repos[i]!.doc).lifecycle;
    if (!steps.length) lifecycle.push('-');
    else if (ctx.trustAll) lifecycle.push('trusted');
    else if (ctx.prompt.interactive && !ctx.yes) {
      ctx.out.line('');
      ctx.out.line(`Lifecycle steps in ${r.path === '.' ? r.name : r.path}:`);
      for (const step of steps) {
        // continuation lines of a multi-line command are indented further, so none can pass for another step
        const [first, ...rest] = `${step.event}: ${lifecycleAction(step) ?? 'a step of another type (see apm.yml)'}`.split(/\r\n|\r|\n/);
        ctx.out.line(`  ${first}`);
        for (const l of rest) ctx.out.line(`      ${l}`);
      }
      lifecycle.push((await ctx.prompt.confirm(LIFECYCLE_ASK(r.name))) ? 'trusted' : 'skipped');
    } else lifecycle.push('skipped');
  }

  // find APM before writing: if there is none, the folders stay as they were
  let apm: string;
  try {
    apm = (await resolveApm(ctx)).path;
  } catch (e) {
    ctx.out.error(`${e instanceof Error ? e.message : String(e)} Nothing was written.`);
    return 1;
  }

  try {
    await writePlan(ctx.root, plan, plan.bundleYaml);
  } catch (e) {
    ctx.out.error(`Could not write the manifests: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }

  const targets = flags.target?.length ? ['--target', flags.target.join(',')] : []; // APM keeps only the last repeated --target
  const install = [
    'install',
    '--no-frozen',
    ...targets,
    ...(ctx.allowInsecure ? ['--allow-insecure'] : []),
    ...(ctx.trustAll ? ['--trust-transitive-mcp'] : []),
  ];
  // --yes means no questions at all, approvals included; only --trust-all approves without asking
  const askApprovals = ctx.prompt.interactive && !ctx.yes;

  const rows: Row[] = [];
  let failed = false;
  for (const [i, r] of plan.repos.entries()) {
    const manifest = r.gateAdded ? 'gate added' : r.state === 'unchanged' ? 'unchanged' : 'written';
    // a repo left out after a failure never got its trust either
    const row: Row = { name: r.name, manifest, install: 'skipped', executables: '-', lifecycle: lifecycle[i] === 'trusted' ? 'skipped' : lifecycle[i]! };
    rows.push(row);
    if (failed && !flags['keep-going']) continue;
    row.lifecycle = lifecycle[i]!;

    const dir = r.dir!;
    const label = r.path === '.' ? r.name : r.path;
    const run = async (args: string[], capture = false) => {
      const res = await runApm(apm, args, dir, { capture, env: ctx.env });
      if (res.code !== 0) ctx.out.error(`apm ${args.join(' ')} failed in ${label} (exit ${res.code}).`);
      return res;
    };
    const ok = async (args: string[]) => (await run(args)).code === 0;

    ctx.out.line('');
    ctx.out.line(`== ${label}`);
    if (row.lifecycle === 'skipped') ctx.out.line(LIFECYCLE_SKIPPED(label));
    if (row.lifecycle === 'trusted' && !(await ok(['lifecycle', 'trust']))) {
      row.lifecycle = 'failed';
    } else if (!(await ok(install))) {
      row.install = 'failed';
    } else {
      row.install = 'installed';
      let approve = ctx.trustAll;
      row.executables = 'pending';
      if (!ctx.trustAll) {
        // read-only: tells "already approved" from "waiting", and shows what waits
        const pending = await run(['approve', '--pending'], true);
        if (pending.stdout.trim()) ctx.out.line(pending.stdout.trimEnd());
        if (pending.code !== 0) row.executables = 'failed';
        else if (pending.stdout.trim() === ALL_APPROVED) row.executables = await nothingPending(dir);
        else if (askApprovals) approve = await ctx.prompt.confirm(`Approve these for ${r.name}? (recorded in its apm.yml for the team)`);
      }
      if (approve) {
        if (!(await ok(['approve', '--all']))) row.executables = 'failed';
        else {
          row.executables = 'approved';
          if (!(await ok(install))) row.install = 'failed';
        }
      }
    }
    if (row.install === 'failed' || row.executables === 'failed' || row.lifecycle === 'failed') failed = true;
  }

  printSummary(ctx, rows);
  if (rows.some((r) => r.executables === 'pending')) {
    ctx.out.line('Executables still waiting for approval: run `apm approve` in those repositories, or re-run with --trust-all.');
  }
  return failed ? 1 : 0;
}

/**
 * What "nothing pending" means for the apm.yml in `dir`: APM says so also when its gate is off, and
 * "approved" is only claimed when the repository has approval records of its own.
 */
async function nothingPending(dir: string): Promise<Row['executables']> {
  const text = await readFile(join(dir, 'apm.yml'), 'utf8').catch(() => '');
  if (!hasGate(text)) return 'not gated';
  return hasApprovals(parseDocument(text)) ? 'approved' : 'none needed';
}

function printSummary(ctx: Ctx, rows: Row[]): void {
  const table = [
    ['Repository', 'apm.yml', 'Install', 'Executables', 'Lifecycle'],
    ...rows.map((r) => [r.name, r.manifest, r.install, r.executables, r.lifecycle]),
  ];
  const widths = table[0]!.map((_, c) => Math.max(...table.map((row) => row[c]!.length)));
  ctx.out.line('');
  for (const row of table) ctx.out.line(row.map((cell, c) => cell.padEnd(widths[c]!)).join('  ').trimEnd());
}

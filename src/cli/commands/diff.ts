import type { Flags } from '../args.ts';
import type { Ctx } from '../main.ts';
import { loadBundle } from '../load.ts';
import { planApply } from '../plan.ts';
import { printPlan } from '../plan-print.ts';

/** What `apply` with the same flags would write (approvals and the gate handled the same way). Writes nothing. */
export async function diff(ctx: Ctx, positionals: string[], flags: Pick<Flags, 'keep-approvals'> = {}): Promise<number> {
  const bundle = await loadBundle(ctx, positionals[0], 'Nothing to compare: give a link or file, or run in a folder with .agentbundle.yaml or apm.yml.');
  if (!bundle) return 2;
  return printPlan(ctx.out, await planApply(ctx.root, bundle, { trustAll: ctx.trustAll, keepApprovals: flags['keep-approvals'] ?? false })) ? 2 : 0;
}

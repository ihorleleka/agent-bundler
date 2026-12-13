import { reviewBundle } from '../../core/review.ts';
import type { Ctx } from '../main.ts';
import { loadBundle } from '../load.ts';
import { printReview } from '../review-print.ts';

export async function check(ctx: Ctx, positionals: string[]): Promise<number> {
  const bundle = await loadBundle(ctx, positionals[0], 'Nothing to check: give a link or file, or run in a folder with .agentbundle.yaml or apm.yml.');
  if (!bundle) return 2;
  ctx.out.line(`Bundle: ${bundle.name}`);
  printReview(ctx.out, reviewBundle(bundle));
  return 0;
}

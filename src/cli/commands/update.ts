import type { Flags } from '../args.ts';
import { resolveApm } from '../apm/resolve.ts';
import { runApm } from '../apm/run.ts';
import type { Ctx } from '../main.ts';
import { readRootBundle, repoDirs } from '../repos.ts';

export const SHARE_HINT = 'Run `agent-bundler share --pin` to share a link with these versions.';

/** `apm update` in each repository in bundle order (`--yes` passed through), stopping at a failure unless --keep-going. */
export async function update(ctx: Ctx, flags: Pick<Flags, 'keep-going'>): Promise<number> {
  const root = await readRootBundle(ctx, 'Nothing to update: run in a bundle root (with .agentbundle.yaml) or a folder with apm.yml.');
  if (!root) return 2;
  const dirs = await repoDirs(ctx, root.bundle);
  if (!dirs) return 2;

  let apm: string;
  try {
    apm = (await resolveApm(ctx)).path;
  } catch (e) {
    ctx.out.error(e instanceof Error ? e.message : String(e));
    return 1;
  }
  const args = ['update', ...(ctx.yes ? ['--yes'] : [])];
  let failed = false;
  for (const { label, dir } of dirs) {
    ctx.out.line('');
    ctx.out.line(`== ${label}`);
    const r = await runApm(apm, args, dir, { env: ctx.env });
    if (r.code !== 0) {
      ctx.out.error(`apm ${args.join(' ')} failed in ${label} (exit ${r.code}).`);
      failed = true;
      if (!flags['keep-going']) break;
    }
  }
  if (failed) return 1;
  ctx.out.line('');
  ctx.out.line(SHARE_HINT);
  return 0;
}

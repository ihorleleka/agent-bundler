import { resolveApm } from '../apm/resolve.ts';
import { runApm } from '../apm/run.ts';
import type { Ctx } from '../main.ts';

/**
 * Runs the resolved APM in the root (default: the current folder) with `args` exactly as given, and
 * exits with its code. Which APM is used goes to stderr, so stdout stays APM's own.
 */
export async function apm(ctx: Ctx, args: string[]): Promise<number> {
  let path: string;
  try {
    path = (await resolveApm({ ...ctx, out: { ...ctx.out, line: ctx.out.warn } })).path;
  } catch (e) {
    ctx.out.error(e instanceof Error ? e.message : String(e));
    return 1;
  }
  const r = await runApm(path, args, ctx.root, { env: ctx.env });
  return r.code < 0 ? 1 : r.code;
}

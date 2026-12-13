import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Bundle } from '../core/types.ts';
import { validateBundle } from '../core/validate.ts';
import type { Ctx } from './main.ts';
import { readInput } from './read.ts';
import { readSource } from './source.ts';

/** The default source: the root's bundle file, else its apm.yml. */
export const defaultSource = (root: string): string | undefined =>
  ['.agentbundle.yaml', 'apm.yml'].map((f) => join(root, f)).find((p) => existsSync(p));

/**
 * Reads and validates the source (`input`, else the root's default). Prints `nothing` when there is no
 * source, or every issue; either way returns undefined (exit 2 for the caller).
 */
export async function loadBundle(ctx: Ctx, input: string | undefined, nothing: string): Promise<Bundle | undefined> {
  const source = input ?? defaultSource(ctx.root);
  if (!source) {
    ctx.out.error(nothing);
    return undefined;
  }
  const src = await readSource(source, readInput);
  const issues = src.bundle ? [...src.issues, ...validateBundle(src.bundle)] : src.issues;
  if (!src.bundle || issues.length) {
    for (const i of issues) ctx.out.error(`${i.repo === undefined ? '' : `repository ${i.repo + 1}: `}${i.message}`);
    return undefined;
  }
  return src.bundle;
}

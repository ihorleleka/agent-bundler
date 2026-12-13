import type { FlagKind, Review } from '../core/review.ts';
import type { Output } from './output.ts';

export const FLAG_TITLES: Record<FlagKind, string> = {
  unreadable: 'Could not be checked',
  'runs-command': 'Runs a command',
  'possible-secret': 'Possible secret',
  'insecure-source': 'Plain http://',
  'local-path': 'Local folder',
  unpinned: 'Not pinned',
  'pre-approved': 'Pre-approved',
  lifecycle: 'Lifecycle step',
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function printReview(out: Output, r: Review): void {
  out.line(`Repositories: ${r.items.map((i) => `${i.name} (${i.path})`).join(', ') || '(none)'}`);
  out.line(`Targets: ${r.targets.join(', ') || '(none)'}`);
  out.line(`${plural(r.packages, 'package')}, ${plural(r.mcp, 'MCP server')}`);
  for (const f of r.flags) {
    out.line(`! ${FLAG_TITLES[f.kind]}: ${f.label} (in ${r.items[f.repo]?.name ?? `repository ${f.repo + 1}`})`);
  }
}

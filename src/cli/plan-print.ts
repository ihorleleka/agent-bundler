import type { Output } from './output.ts';
import { isBundleFileRefused, isRefused } from './plan.ts';
import type { Plan } from './plan.ts';

/**
 * One line per repo (`<state>: <path>`, `gate added: <path>` for an unchanged one that gets the gate) with
 * its line diff and, when the bundle's approval records are left out, a line saying so, and the root's `.agentbundle.yaml` when it
 * refuses the plan; returns whether anything refuses it.
 */
export function printPlan(out: Output, plan: Plan): boolean {
  let refused = false;
  for (const r of plan.repos) {
    const label = r.path === '.' ? r.name : r.path;
    out.line(`${r.gateAdded ? 'gate added' : r.state}: ${label}${r.error ? ` (${r.error})` : ''}`);
    if (r.diff) for (const l of r.diff.split('\n')) out.line(l);
    if (r.dropped) out.line(`${label}: approval records in the bundle were left out (approve in the repository; --keep-approvals or --trust-all keep them)`);
    if (isRefused(r.state)) refused = true;
  }
  const b = plan.bundleFile;
  if (isBundleFileRefused(b.state)) {
    out.line(`${b.state}: .agentbundle.yaml${b.error ? ` (${b.error})` : ''}`);
    refused = true;
  }
  return refused;
}

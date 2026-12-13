// Approval records APM 0.39.4 writes into apm.yml (see docs/design.md, "Discovered APM 0.39.4 formats").
// Browser-safe: yaml only.
import { isMap, isScalar, parseDocument } from 'yaml';
import type { Document } from 'yaml';

/**
 * Keys holding approvals: `executables.allow` (`apm approve`) and the deprecated top-level
 * `allowExecutables`. `executables.deny` and the `executables:` block itself (APM's approval gate) are
 * not approvals. Lifecycle trust (`apm lifecycle trust`) lives in ~/.apm/scripts-trust.json, not apm.yml.
 */
export const APPROVAL_KEYS: readonly string[] = ['executables.allow', 'allowExecutables'];

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const present = (v: unknown) => v !== undefined && v !== null;

/**
 * Whether the manifest carries approval records. Read with aliases and merge keys resolved (as APM's
 * YAML 1.1 loader does), so `<<: *x` cannot hide them; an unreadable document counts as none.
 */
export function hasApprovals(doc: Document): boolean {
  let root: unknown;
  try {
    root = parseDocument(doc.toString(), { merge: true }).toJS({ maxAliasCount: 100 });
  } catch {
    return false;
  }
  return hasApprovalRecords(root);
}

/** The same check on an already resolved plain value (the review reads the manifest that way). */
export function hasApprovalRecords(root: unknown): boolean {
  return isObj(root) && (present(root.allowExecutables) || (isObj(root.executables) && present(root.executables.allow)));
}

/**
 * A clone without approval records. The approval gate stays on: when approvals were removed and no
 * `executables` mapping is left, `executables: {}` is written, because without the block APM deploys
 * executables with no approval at all. Comments and other keys are kept; the input is not changed.
 */
export function stripApprovals(doc: Document): Document {
  const out = doc.clone();
  const root = out.contents;
  if (!isMap(root)) return out;
  let removed = false;
  if (root.has('allowExecutables')) {
    root.delete('allowExecutables');
    removed = true;
  }
  const block = root.get('executables', true);
  if (isMap(block)) {
    if (block.has('allow')) {
      block.delete('allow');
      removed = true;
    }
  } else if (removed && (block === undefined || (block as { value?: unknown }).value === null)) {
    out.set('executables', out.createNode({}));
  }
  return out;
}

/** Resolved plain value of a manifest text (aliases and merge keys honoured, as APM reads it); undefined when unreadable. */
function resolved(text: string): unknown {
  try {
    const d = parseDocument(text, { merge: true });
    if (d.errors.length) return undefined;
    return d.toJS({ maxAliasCount: 100 });
  } catch {
    return undefined;
  }
}

/** Whether a manifest text has APM's approval gate on: an `executables` block (even `{}`) that is not null. */
export function hasGate(text: string): boolean {
  const root = resolved(text);
  return isObj(root) && present(root.executables);
}

/**
 * A clone with APM's approval gate on: `executables: {}` added when there is no `executables` block (or it
 * is null). An existing block, `deny` and approvals included, is left as it is.
 */
export function ensureGate(doc: Document): Document {
  const out = doc.clone();
  const root = out.contents;
  if (!isMap(root)) return out;
  const block = root.get('executables', true);
  if (block === undefined || block === null || (isScalar(block) && block.value === null)) {
    out.set('executables', out.createNode({}));
  }
  return out;
}

/**
 * A clone of `doc` with the approval records of `existingText` (the repo's own apm.yml on disk) merged in:
 * every `executables.allow` and `allowExecutables` entry, by package key, the on-disk entry winning a key
 * both have. Approvals are the repository's own decisions, so writing a new manifest must not drop them.
 * Nothing is carried when the on-disk text is unreadable or a record is not a mapping, or when `doc`'s
 * `executables` is not a plain mapping (an alias, a scalar).
 */
export function carryApprovals(doc: Document, existingText: string): { doc: Document; carried: number } {
  const out = doc.clone();
  const root = out.contents;
  const disk = resolved(existingText);
  let carried = 0;
  if (!isMap(root) || !isObj(disk)) return { doc: out, carried };
  const merge = (records: unknown, path: string[]) => {
    if (!isObj(records)) return;
    for (const [key, value] of Object.entries(records)) {
      out.setIn([...path, key], out.createNode(value));
      carried++;
    }
  };
  const exe = isObj(disk.executables) ? disk.executables.allow : undefined;
  if (isObj(exe) && Object.keys(exe).length) {
    const block = root.get('executables', true);
    const empty = block === undefined || block === null || (isScalar(block) && block.value === null);
    if (empty) out.set('executables', out.createNode({}));
    const target = root.get('executables', true);
    const allow = isMap(target) ? target.get('allow', true) : undefined;
    if (isMap(target) && (allow === undefined || isMap(allow) || (isScalar(allow) && allow.value === null))) {
      if (!isMap(allow)) target.set('allow', out.createNode({}));
      merge(exe, ['executables', 'allow']);
    }
  }
  const legacy = disk.allowExecutables;
  if (isObj(legacy) && Object.keys(legacy).length) {
    const current = root.get('allowExecutables', true);
    if (current === undefined || isMap(current) || (isScalar(current) && current.value === null)) {
      if (!isMap(current)) out.set('allowExecutables', out.createNode({}));
      merge(legacy, ['allowExecutables']);
    }
  }
  return { doc: out, carried };
}

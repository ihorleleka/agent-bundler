// Pins git packages to the versions an apm.lock.yaml recorded (APM 0.39.4 lock format, see docs/design.md).
// Browser-safe: yaml only.
import { isMap, isScalar, isSeq, parse } from 'yaml';
import type { Document } from 'yaml';

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
/** A ref that names a release (`v1.2.3`, `1.2`, `v2.0.0-rc.1`), as opposed to a branch or a commit. */
const looksLikeTag = (ref: string) => /^v?\d+(\.\d+)*([-+][0-9A-Za-z.-]+)?$/.test(ref) && !/^[0-9a-f]{40}$/i.test(ref);

/**
 * A shorthand `@alias`, which APM 0.39.4 rejects (reference.py `_reject_shorthand_alias`): `@` in the last
 * path segment before `#`, or a ref ending in `@name` where `name` is not version-like (`#pkg@v1.0.1` is a
 * literal ref). Aliases come only from the object form's `alias:` key. Such entries are left as written,
 * so pinning neither hides nor changes the error APM reports.
 */
function hasShorthandAlias(spec: string): boolean {
  const hash = spec.indexOf('#');
  const head = hash < 0 ? spec : spec.slice(0, hash);
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(head) && !/^[^@/:]+@[^:/]+:/.test(head) && head.includes('@')) return true;
  if (hash < 0) return false;
  const ref = spec.slice(hash + 1);
  const at = ref.lastIndexOf('@');
  return at >= 0 && !/^v?\d+(?:\.\d+)*(?:[-+][A-Za-z0-9][A-Za-z0-9._-]*)?$/.test(ref.slice(at + 1));
}

/** `host/owner/repo[/sub/path]`, case folded, without scheme, user part, port, query or `.git`; undefined for local paths. */
function sourceKey(spec: string, subPath?: string): string | undefined {
  let s = spec.trim();
  if (!s || /^(\.{1,2}[\\/]|[\\/]|~|[a-z]:[\\/])/i.test(s)) return undefined;
  s = s.split('?')[0]!;
  let host = 'github.com';
  let rest: string;
  const url = /^[a-z][a-z0-9+.-]*:\/\/(?:[^/@]*@)?([^/:]+)(?::\d+)?\/(.*)$/i.exec(s);
  const scp = /^[^@/:]+@([^:/]+):(.*)$/.exec(s);
  if (url) { host = url[1]!; rest = url[2]!; }
  else if (scp) { host = scp[1]!; rest = scp[2]!; }
  else {
    const parts = s.split('/');
    if (parts.length >= 3 && parts[0]!.includes('.')) { host = parts[0]!; rest = parts.slice(1).join('/'); }
    else rest = s;
  }
  const path = [rest, subPath ?? '']
    .join('/')
    .split('/')
    .filter(Boolean)
    .map((seg) => seg.replace(/\.git$/i, ''));
  if (path.length < 2) return undefined;
  return `${host}/${path.join('/')}`.toLowerCase();
}

/** Lock key -> the ref to pin to (tag preferred, else commit). */
function lockedRefs(lockText: string): Map<string, string> {
  const refs = new Map<string, string>();
  let lock: unknown;
  try {
    lock = parse(lockText);
  } catch {
    return refs;
  }
  const deps = isObj(lock) ? lock.dependencies : undefined;
  if (!Array.isArray(deps)) return refs;
  for (const d of deps) {
    if (!isObj(d) || d.source === 'local' || d.source === 'registry') continue;
    const repo = text(d.repo_url);
    if (!repo) continue;
    const key = sourceKey(`${text(d.host) ?? 'github.com'}/${repo}`, text(d.virtual_path));
    const resolvedRef = text(d.resolved_ref);
    const ref = text(d.resolved_tag) ?? (resolvedRef && looksLikeTag(resolvedRef) ? resolvedRef : undefined) ?? text(d.resolved_commit);
    if (key && ref && !refs.has(key)) refs.set(key, ref);
  }
  return refs;
}

/**
 * A clone with each git or shorthand package in `dependencies` and `devDependencies` that the lock
 * records pinned to the lock's tag, else its commit. Local, registry and unmatched entries are left alone.
 */
export function pinFromLock(doc: Document, lockText: string): { doc: Document; pinned: number } {
  const out = doc.clone();
  const refs = lockedRefs(lockText);
  let pinned = 0;
  const root = out.contents;
  if (!isMap(root) || refs.size === 0) return { doc: out, pinned };
  for (const block of ['dependencies', 'devDependencies']) {
    const deps = root.get(block, true);
    const list = isMap(deps) ? deps.get('apm', true) : undefined;
    if (!isSeq(list)) continue;
    for (const item of list.items) {
      if (isScalar(item) && typeof item.value === 'string') {
        const spec = item.value;
        if (hasShorthandAlias(spec)) continue;
        const hash = spec.lastIndexOf('#');
        const base = hash < 0 ? spec : spec.slice(0, hash);
        const key = sourceKey(base);
        const ref = key ? refs.get(key) : undefined;
        if (ref === undefined) continue;
        item.value = `${base}#${ref}`;
        pinned++;
      } else if (isMap(item) && item.has('git') && !item.has('id') && !item.has('registry')) {
        const git = item.get('git');
        const sub = item.get('path');
        const key = typeof git === 'string' ? sourceKey(git, typeof sub === 'string' ? sub : undefined) : undefined;
        const ref = key ? refs.get(key) : undefined;
        if (ref === undefined) continue;
        item.set('ref', ref);
        pinned++;
      }
    }
  }
  return { doc: out, pinned };
}

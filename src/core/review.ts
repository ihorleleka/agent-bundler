import { parseDocument } from 'yaml';
import { hasApprovalRecords } from './approvals.ts';
import { LIFECYCLE_EVENTS, type Bundle } from './types.ts';
import { depsView, manifestView } from './yaml-io.ts';
import type { PackageEntry } from './types.ts';
import { validateBundle } from './validate.ts';

export type FlagKind = 'unreadable' | 'runs-command' | 'possible-secret' | 'insecure-source' | 'local-path' | 'unpinned' | 'pre-approved' | 'lifecycle';
export interface Flag { repo: number; kind: FlagKind; label: string }
/** One package as the review lists it: shorthand as written, git with its ref (if any), or a local path. */
export type PackageItem =
  | { kind: 'short'; spec: string }
  | { kind: 'git'; git: string; ref?: string }
  | { kind: 'local'; path: string }
  | { kind: 'other' };
/**
 * What one repository pulls in. MCP servers by name ('' when an entry has no readable name).
 * `dev*` are the devDependencies entries (installed locally by APM all the same).
 */
export interface RepoItems { name: string; path: string; packages: PackageItem[]; mcp: string[]; devPackages: PackageItem[]; devMcp: string[] }
export interface Review { repos: number; targets: string[]; packages: number; mcp: number; flags: Flag[]; errors: number; items: RepoItems[] }

export interface ReviewText { unreadable: string; dev: string; credentials: string; localPath: string; preApproved: string; lifecycle: string }
/** The English wording of the review flags; override any part through reviewBundle's second argument. */
export const REVIEW_TEXT: ReviewText = {
  dev: '(dev)',
  unreadable: 'Could not read this manifest safely (too many YAML aliases or a broken reference). Inspect the YAML before you install it.',
  credentials: 'has a user name or password written into its URL',
  localPath: 'is a folder, not part of this bundle',
  preApproved: 'arrives with executables already approved; approvals should be your own decision',
  lifecycle: 'runs once trusted',
};

const BLOCKS = ['dependencies', 'devDependencies'] as const;

const packageItem = (p: PackageEntry): PackageItem => {
  if (p.kind === 'short') return { kind: 'short', spec: p.spec };
  if (p.kind === 'git') return p.ref ? { kind: 'git', git: p.git, ref: p.ref } : { kind: 'git', git: p.git };
  if (p.kind === 'local') return { kind: 'local', path: p.path };
  return { kind: 'other' };
};

/** Per repository: its packages (with refs) and MCP server names, in document order, dependencies and devDependencies apart. */
export function reviewItems(b: Bundle): RepoItems[] {
  return b.repos.map((repo) => {
    const deps = depsView(repo.doc, 'dependencies');
    const dev = depsView(repo.doc, 'devDependencies');
    const names = (list: typeof deps.mcp) => list.map((m) => (m.kind === 'other' ? '' : m.name));
    return {
      name: repo.name,
      path: repo.path,
      packages: deps.packages.map(packageItem),
      mcp: names(deps.mcp),
      devPackages: dev.packages.map(packageItem),
      devMcp: names(dev.mcp),
    };
  });
}

/** A package string that names a folder on disk (`./x`, `../x`, `/x`, `~/x`, `C:\\x`), not a git source. */
const isLocalSpec = (s: string) => /^\s*(\.{1,2}[\\/]|[\\/]|~|[a-z]:[\\/])/i.test(s);
const insecure = (s: unknown) => typeof s === 'string' && /^\s*http:\/\//i.test(s);
const show = (v: unknown): string => (typeof v === 'string' ? v : v === undefined ? '(none)' : JSON.stringify(v));
/** Safe only when empty or a `${VAR}` reference, optionally after an auth scheme prefix such as `Bearer `. Anything else (any type) is possibly literal. */
const isLiteral = (val: unknown): boolean => {
  if (val === '') return false;
  if (typeof val !== 'string') return true;
  const rest = val.replace(/\$\{[^}]*\}/g, '');
  if (rest === val) return true; // no reference at all
  return !/^(\s*(Bearer|Basic|Token)\s+)?\s*$/i.test(rest);
};
const USERINFO = /^\s*([a-z][a-z0-9+.-]*):\/\/([^/?#@\s]*)@/i;
/**
 * A URL carrying a literal password (`user:pass@`), or any literal user part over
 * http(s), where a token is often passed as the user name. `ssh://git@host` is fine,
 * and so are `${VAR}` references.
 */
const hasCredentials = (s: unknown): boolean => {
  if (typeof s !== 'string') return false;
  const m = USERINFO.exec(s);
  if (!m) return false;
  const info = m[2]!.replace(/\$\{[^}]*\}/g, '');
  if (info.includes(':') && info.split(':').slice(1).join(':') !== '') return true;
  return /^https?$/i.test(m[1]!) && info.replace(/:/g, '') !== '';
};
/** The URL with its user part hidden, so the flag does not repeat the secret. */
const redact = (s: string) => s.replace(USERINFO, (_m, scheme: string) => `${scheme}://***@`);

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const listAt = (root: unknown, block: string, key: string): unknown[] => {
  const deps = isObj(root) ? root[block] : undefined;
  const list = isObj(deps) ? deps[key] : undefined;
  return Array.isArray(list) ? list : [];
};

/** Every distinct command variant a step carries, so APM's Unix variant cannot hide behind `command`. */
const runsLabel = (step: LifecycleStepFields): string => {
  const base = step.command ?? step.bash ?? step.run;
  let out = `runs ${show(base)}`;
  if (step.bash !== undefined && step.bash !== base) out += ` | Unix: ${show(step.bash)}`;
  if (step.run !== undefined && step.run !== base && step.run !== step.bash) out += ` | run: ${show(step.run)}`;
  return out;
};

/** The fields of a lifecycle step that say what it does, raw (from YAML) or from `manifestView`. */
export interface LifecycleStepFields { type?: unknown; url?: unknown; command?: unknown; bash?: unknown; run?: unknown }

/**
 * What a lifecycle step does, as the review words it: `runs <cmd>` with every distinct command variant
 * (`| Unix: …`, `| run: …`), or `calls <url>` with any user part of the URL hidden; undefined for another type.
 * An absent `type` is http when `url` is set, else command.
 */
export function lifecycleAction(step: LifecycleStepFields): string | undefined {
  const type = step.type === undefined ? (step.url !== undefined ? 'http' : 'command') : step.type;
  if (type === 'http') return `calls ${typeof step.url === 'string' ? redact(step.url) : show(step.url)}`;
  if (type === 'command') return runsLabel(step);
  return undefined;
}

export function reviewBundle(b: Bundle, text: Partial<ReviewText> = {}): Review {
  const flags: Flag[] = [];
  const targets = new Set<string>();
  let packages = 0;
  let mcp = 0;
  const copy = { ...REVIEW_TEXT, ...text };
  b.repos.forEach((repo, i) => {
    const add = (kind: FlagKind, label: string) => flags.push({ repo: i, kind, label });
    manifestView(repo.doc).targets.forEach((t) => targets.add(t));
    for (const block of BLOCKS) {
      const v = depsView(repo.doc, block);
      packages += v.packages.length;
      mcp += v.mcp.length;
    }
    // Flags come from the raw YAML with aliases and merge keys (`<<: *a`, which
    // APM's YAML 1.1 loader honours) resolved, so no entry shape, dependency
    // block, anchor or merge can hide a command, a source or a secret.
    let root: unknown;
    try {
      root = parseDocument(repo.doc.toString(), { merge: true }).toJS({ maxAliasCount: 100 });
    } catch {
      add('unreadable', copy.unreadable);
      return;
    }
    if (hasApprovalRecords(root)) {
      add('pre-approved', `${repo.name}'s apm.yml ${copy.preApproved}`);
    }
    const lifecycle = isObj(root) ? root.lifecycle : undefined;
    for (const event of LIFECYCLE_EVENTS) {
      const steps = isObj(lifecycle) ? lifecycle[event] : undefined;
      if (!Array.isArray(steps)) continue;
      for (const step of steps) {
        if (!isObj(step)) continue;
        const type = step.type === undefined ? (step.url !== undefined ? 'http' : 'command') : step.type;
        const what = lifecycleAction(step);
        if (what) add('lifecycle', `${repo.name}: ${event} ${what} (${copy.lifecycle})`);
        if (type !== 'http' && type !== 'command') continue;
        for (const [field, label] of [['env', 'env'], ['headers', 'header']] as const) {
          const bag = step[field];
          if (bag === undefined || bag === null) continue;
          const entries: [string, unknown][] = isObj(bag) ? Object.entries(bag) : [[field, bag]];
          for (const [k, val] of entries) {
            if (isLiteral(val)) add('possible-secret', `${repo.name}: ${event} step ${label} ${k} looks like a literal secret, not a \${VAR} reference`);
          }
        }
      }
    }
    for (const block of BLOCKS) {
      const dev = block === 'devDependencies' ? ` ${copy.dev}` : '';
      for (const p of listAt(root, block, 'apm')) {
        if (typeof p === 'string' && isLocalSpec(p)) {
          add('local-path', `Local package ${p}${dev} ${copy.localPath}`);
        } else if (typeof p === 'string') {
          const spec = redact(p);
          if (insecure(p)) add('insecure-source', `Package ${spec}${dev} is fetched over http://`);
          if (hasCredentials(p)) add('possible-secret', `Package ${spec}${dev} ${copy.credentials}`);
          if (!p.includes('#')) add('unpinned', `Package ${spec}${dev} has no #ref pin`);
        } else if (isObj(p) && p.git !== undefined) {
          const git = typeof p.git === 'string' ? redact(p.git) : show(p.git);
          if (insecure(p.git)) add('insecure-source', `Git source ${git}${dev} uses http://`);
          if (hasCredentials(p.git)) add('possible-secret', `Git source ${git}${dev} ${copy.credentials}`);
          if (p.ref === undefined || p.ref === null || p.ref === '') add('unpinned', `Git package ${git}${dev} has no ref pin`);
        } else if (isObj(p) && p.path !== undefined && p.id === undefined && p.registry === undefined) {
          add('local-path', `Local package ${show(p.path)}${dev} ${copy.localPath}`);
        }
      }
      for (const m of listAt(root, block, 'mcp')) {
        if (!isObj(m)) continue;
        const name = `${show(m.name)}${dev}`;
        if (m.command !== undefined || m.transport === 'stdio') {
          const args = m.args === undefined ? [] : Array.isArray(m.args) ? m.args : [m.args];
          add('runs-command', `MCP server ${name} runs a command on your machine: ${[show(m.command), ...args.map(show)].join(' ')}`);
        }
        if (insecure(m.url)) add('insecure-source', `MCP server ${name} connects over http://: ${redact(m.url as string)}`);
        if (hasCredentials(m.url)) add('possible-secret', `MCP server ${name}: url ${copy.credentials}`);
        for (const [field, label] of [['env', 'env'], ['headers', 'header']] as const) {
          const bag = m[field];
          if (bag === undefined || bag === null) continue;
          const entries: [string, unknown][] = isObj(bag) ? Object.entries(bag) : [[field, bag]];
          for (const [k, val] of entries) {
            if (isLiteral(val)) add('possible-secret', `MCP server ${name}: ${label} ${k} looks like a literal value, not a \${VAR} reference`);
          }
        }
      }
    }
  });
  return { repos: b.repos.length, targets: [...targets].sort(), packages, mcp, flags, errors: validateBundle(b).length, items: reviewItems(b) };
}

import { Document, Scalar, isAlias, isMap, isScalar, isSeq, parseAllDocuments, parseDocument } from 'yaml';
import type { Node, Pair, YAMLMap } from 'yaml';
import { TRANSPORTS } from './types.ts';
import type { Bundle, Edit, Issue, LifecycleStep, ManifestView, McpEntry, PackageEntry, RepoEntry, Transport } from './types.ts';

/** Top-level apm.yml keys the form edits; everything else is YAML-only. */
const FORM_KEYS = new Set(['name', 'version', 'description', 'targets', 'dependencies', 'lifecycle']);

export const rangeOf = (node: unknown): [number, number] | undefined => {
  const r = (node as Node | null | undefined)?.range;
  return r ? [r[0], r[1]] : undefined;
};

const issue = (message: string, node?: unknown, path?: (string | number)[]): Issue => {
  const out: Issue = { message };
  if (path) out.path = path;
  const range = rangeOf(node);
  if (range) out.range = range;
  return out;
};

const errorIssues = (doc: Document, prefix = ''): Issue[] =>
  doc.errors.map((e) => ({ message: `${prefix}YAML parse error: ${e.message.split('\n')[0]}`, range: [e.pos[0], e.pos[1]] }));

export function newManifest(name: string): Document {
  return new Document({ name, version: '1.0.0', targets: ['claude'] });
}

/** Parses one apm.yml. Any issue (YAML error, several documents, non-mapping root) means no `doc`. */
export function parseManifest(text: string): { doc?: Document; issues: Issue[] } {
  const docs = parseAllDocuments(text) as Document[];
  if (docs.length === 0) return { issues: [{ message: 'apm.yml is empty: expected a mapping such as "name: my-repo"', range: [0, 0] }] };
  const issues = docs.flatMap((d) => errorIssues(d));
  if (docs.length > 1) {
    const start = docs[1]?.range?.[0] ?? 0;
    issues.push({ message: `apm.yml must be one document, found ${docs.length} (remove the "---" separator)`, range: [start, start] });
  }
  if (issues.length) return { issues };
  const doc = docs[0];
  if (!doc || !isMap(doc.contents)) {
    return { issues: [{ message: 'apm.yml must be a mapping of keys such as "name:" and "version:"', range: rangeOf(doc?.contents) ?? [0, text.length] }] };
  }
  return { doc, issues: [] };
}

// ---- reading -------------------------------------------------------------

const str = (node: unknown): string | undefined => {
  if (!isScalar(node) || node.value == null) return undefined;
  return typeof node.value === 'string' ? node.value : (node.source ?? String(node.value));
};

const strList = (node: unknown): string[] | undefined => {
  if (isScalar(node)) { const s = str(node); return s === undefined ? undefined : [s]; }
  if (!isSeq(node)) return undefined;
  return node.items.map(str).filter((s): s is string => s !== undefined);
};

const strMap = (node: unknown): Record<string, string> | undefined => {
  if (!isMap(node)) return undefined;
  const out: Record<string, string> = {};
  for (const p of node.items) {
    // keys added by setIn are plain strings, not Scalar nodes
    const k = typeof p.key === 'string' ? p.key : str(p.key);
    const v = str(p.value);
    if (k !== undefined && v !== undefined) out[k] = v;
  }
  return out;
};

const has = (map: YAMLMap, key: string) => map.has(key);

/** Which of the three dependency object shapes match (the schema's `oneOf`). */
export function depShapes(map: YAMLMap): { git: boolean; registry: boolean; local: boolean } {
  const git = has(map, 'git'), id = has(map, 'id'), reg = has(map, 'registry');
  return {
    git: git && !id && !reg,
    registry: id && has(map, 'version') && !git,
    local: has(map, 'path') && !git && !id && !reg,
  };
}

function packageEntry(node: unknown): PackageEntry {
  if (isScalar(node) && typeof node.value === 'string') return { kind: 'short', spec: node.value };
  if (!isMap(node)) return { kind: 'other' };
  const s = depShapes(node);
  if (s.git && !s.registry && !s.local) {
    const git = str(node.get('git', true));
    if (git === undefined) return { kind: 'other' };
    const entry: PackageEntry = { kind: 'git', git };
    for (const k of ['path', 'ref', 'alias'] as const) {
      const v = str(node.get(k, true));
      if (v !== undefined) entry[k] = v;
    }
    const skills = strList(node.get('skills', true));
    if (skills) entry.skills = skills;
    return entry;
  }
  if (s.local && !s.registry && node.items.length === 1) {
    const path = str(node.get('path', true));
    if (path !== undefined) return { kind: 'local', path };
  }
  return { kind: 'other' };
}

function mcpEntry(node: unknown): McpEntry {
  if (isScalar(node) && typeof node.value === 'string') return { kind: 'registry', name: node.value };
  if (!isMap(node)) return { kind: 'other' };
  const name = str(node.get('name', true));
  if (name === undefined) return { kind: 'other' };
  if (node.get('registry') === false) {
    const entry: McpEntry = { kind: 'self', name };
    const transport = str(node.get('transport', true));
    if (transport && (TRANSPORTS as readonly string[]).includes(transport)) entry.transport = transport as Transport;
    const command = str(node.get('command', true));
    if (command !== undefined) entry.command = command;
    const url = str(node.get('url', true));
    if (url !== undefined) entry.url = url;
    const args = strList(node.get('args', true));
    if (args) entry.args = args;
    const env = strMap(node.get('env', true));
    if (env) entry.env = env;
    const headers = strMap(node.get('headers', true));
    if (headers) entry.headers = headers;
    return entry;
  }
  if (node.items.length === 1) return { kind: 'registry', name };
  return { kind: 'other' };
}

/** The packages and MCP servers of one dependency block (`dependencies` or `devDependencies`). */
export function depsView(doc: Document, block: 'dependencies' | 'devDependencies'): { packages: PackageEntry[]; mcp: McpEntry[] } {
  const out: { packages: PackageEntry[]; mcp: McpEntry[] } = { packages: [], mcp: [] };
  const root = doc.contents;
  const deps = isMap(root) ? root.get(block, true) : undefined;
  if (!isMap(deps)) return out;
  const apm = deps.get('apm', true);
  if (isSeq(apm)) out.packages = apm.items.map(packageEntry);
  const mcp = deps.get('mcp', true);
  if (isSeq(mcp)) out.mcp = mcp.items.map(mcpEntry);
  return out;
}

const num = (node: unknown): number | undefined =>
  isScalar(node) && typeof node.value === 'number' ? node.value : undefined;

const MAX_DEPTH = 20;

/** The node an alias points at (or the node itself); undefined when unresolvable. */
export function resolveNode(node: unknown, doc: Document): unknown {
  if (!isAlias(node)) return node;
  try { return node.resolve(doc); } catch { return undefined; }
}

/**
 * The effective fields of a mapping as APM's YAML 1.1 loader sees them: `<<`
 * merge keys (an alias or a list of them) are folded in below the map's own
 * keys, and alias values are resolved. Never throws; depth-limited.
 */
export function fields(map: YAMLMap, doc: Document, memo = new Map<YAMLMap, Map<string, unknown>>(), active = new Set<YAMLMap>()): Map<string, unknown> {
  const done = memo.get(map);
  if (done) return done; // shared anchors are expanded once, so fan-out bombs stay linear
  const out = new Map<string, unknown>();
  if (active.size > MAX_DEPTH || active.has(map)) return out; // too deep, or a cycle
  active.add(map);
  const merges: unknown[] = [];
  for (const p of map.items) {
    const k = isScalar(p.key) ? p.key.value : p.key;
    if (k === '<<') { merges.push(p.value); continue; }
    if (typeof k === 'string') out.set(k, resolveNode(p.value, doc));
  }
  for (const m of merges) {
    const target = resolveNode(m, doc);
    const sources = isSeq(target) ? target.items.map((i) => resolveNode(i, doc)) : [target];
    for (const src of sources) {
      if (!isMap(src)) continue;
      for (const [k, v] of fields(src, doc, memo, active)) if (!out.has(k)) out.set(k, v);
    }
  }
  active.delete(map);
  memo.set(map, out);
  return out;
}

/** The type APM gives a step: explicit `type`, else http when `url` is set, else command. */
export function stepType(f: Map<string, unknown>): string | undefined {
  if (!f.has('type')) return f.has('url') ? 'http' : 'command';
  return str(f.get('type'));
}

function lifecycleStep(event: string, index: number, node: unknown, doc: Document): LifecycleStep {
  const other: LifecycleStep = { event, index, type: 'other' };
  const step = resolveNode(node, doc);
  if (!isMap(step)) return other;
  const f = fields(step, doc);
  const type = stepType(f);
  if (type !== 'command' && type !== 'http') return other;
  const advanced = ['env', 'headers', 'allowedEnvVars'].some((k) => f.has(k));
  const timeoutSec = num(f.get('timeoutSec')) ?? num(f.get('timeout'));
  const description = str(f.get('description'));
  const common = { event, index, advanced, ...(timeoutSec === undefined ? {} : { timeoutSec }), ...(description === undefined ? {} : { description }) };
  if (type === 'http') {
    const url = str(f.get('url'));
    return { ...common, type, ...(url === undefined ? {} : { url }) };
  }
  const out: LifecycleStep = { ...common, type };
  for (const k of ['command', 'bash', 'run', 'cwd'] as const) {
    const v = str(f.get(k));
    if (v !== undefined) out[k] = v;
  }
  return out;
}

/** Steps of the `lifecycle:` block (also one reached through a root `<<` merge key); empty or malformed events yield none. */
function lifecycleView(root: YAMLMap, doc: Document): LifecycleStep[] {
  const block = fields(root, doc).get('lifecycle');
  if (!isMap(block)) return [];
  const out: LifecycleStep[] = [];
  for (const [event, list] of fields(block, doc)) {
    if (!isSeq(list)) continue;
    list.items.forEach((item, i) => out.push(lifecycleStep(event, i, item, doc)));
  }
  return out;
}

/** The form's projection of an apm.yml document. Never throws on odd content. */
export function manifestView(doc: Document): ManifestView {
  const root = doc.contents;
  const view: ManifestView = { name: '', version: '', description: '', targets: [], packages: [], mcp: [], lifecycle: [], extraKeys: [] };
  if (!isMap(root)) return view;
  view.name = str(root.get('name', true)) ?? '';
  view.version = str(root.get('version', true)) ?? '';
  view.description = str(root.get('description', true)) ?? '';
  view.targets = strList(root.get('targets', true)) ?? [];
  const deps = depsView(doc, 'dependencies');
  view.packages = deps.packages;
  view.mcp = deps.mcp;
  view.lifecycle = lifecycleView(root, doc);
  for (const p of root.items) {
    const k = isScalar(p.key) ? String(p.key.value) : String(p.key);
    if (!FORM_KEYS.has(k)) view.extraKeys.push(k);
  }
  return view;
}

// ---- writing -------------------------------------------------------------

const isEmptyScalar = (node: unknown) => node == null || (isScalar(node) && node.value == null);

/** Replaces missing or null parents along `path` with empty maps/seqs. */
function ensureParents(doc: Document, path: (string | number)[]) {
  for (let i = 0; i < path.length - 1; i++) {
    const prefix = path.slice(0, i + 1);
    if (isEmptyScalar(doc.getIn(prefix, true))) {
      doc.setIn(prefix, doc.createNode(typeof path[i + 1] === 'number' ? [] : {}));
    }
  }
}

const isPlain = (v: unknown) => v === null || ['string', 'number', 'boolean'].includes(typeof v);

/** Applies one form edit; comments and unrelated keys are untouched. */
export function applyEdit(doc: Document, edit: Edit): void {
  const { path } = edit;
  if (edit.op === 'delete') {
    if (doc.getIn(path, true) !== undefined) doc.deleteIn(path); // missing path: no-op
    return;
  }
  ensureParents(doc, path);
  const current = doc.getIn(path, true);
  if (edit.op === 'set') {
    if (isScalar(current) && isPlain(edit.value)) {
      // `""` only had quotes because it was empty: emit the new value plain when it can be
      if (current.value === '') current.type = undefined;
      current.value = edit.value; // keeps the scalar's inline comment
    } else {
      doc.setIn(path, doc.createNode(edit.value));
    }
    return;
  }
  if (isSeq(current)) current.add(doc.createNode(edit.value));
  else if (isEmptyScalar(current)) doc.setIn(path, doc.createNode([edit.value]));
  else throw new Error(`cannot append to ${path.join('.')}: not a list`);
}

// ---- bundles -------------------------------------------------------------

export function newBundle(): Bundle {
  return { name: 'my-setup', repos: [{ name: 'my-repo', path: '.', doc: newManifest('my-repo') }] };
}

/**
 * The `.agentbundle.yaml` text. Each repo's apm.yml node is cloned under
 * `apm`; the document's leading comment rides on the `apm` key and its
 * trailing comment on the embedded map, so `splitBundle` can restore both.
 */
export function assembleBundle(b: Bundle): string {
  const out = new Document({ schemaVersion: 1, name: b.name, repositories: [] });
  const root = out.contents as YAMLMap;
  const seq = out.get('repositories', true);
  if (!isSeq(seq)) throw new Error('unreachable');
  for (const repo of b.repos) {
    const item = out.createNode({ name: repo.name, path: repo.path }) as YAMLMap;
    const key = new Scalar('apm');
    if (repo.doc.commentBefore) key.commentBefore = repo.doc.commentBefore;
    const contents = repo.doc.contents;
    const value = contents ? (contents as Node).clone() : out.createNode({});
    const trailing = [value.comment, repo.doc.comment].filter(Boolean).join('\n');
    if (trailing) value.comment = trailing;
    item.set(key, value);
    for (const p of repo.extra ?? []) item.items.push(p.clone());
    seq.items.push(item);
  }
  for (const p of b.extra ?? []) root.items.push(p.clone());
  return out.toString();
}

const keyName = (p: Pair) => (isScalar(p.key) ? p.key.value : p.key);
const BUNDLE_KEYS = new Set<unknown>(['schemaVersion', 'name', 'repositories']);
const REPO_KEYS = new Set<unknown>(['name', 'path', 'apm']);
/** Clones of the pairs whose keys are not `known`, or undefined when there are none. */
const extraPairs = (map: YAMLMap, known: Set<unknown>): Pair[] | undefined => {
  const out = map.items.filter((p) => !known.has(keyName(p))).map((p) => p.clone());
  return out.length ? out : undefined;
};

/** Splits a `.agentbundle.yaml` back into per-repo apm.yml documents. */
export function splitBundle(text: string): { bundle?: Bundle; issues: Issue[] } {
  const src = parseDocument(text);
  const issues = errorIssues(src);
  if (issues.length) return { issues };
  const root = src.contents;
  if (!isMap(root)) return { issues: [issue('bundle must be a mapping with "name" and "repositories"', root)] };
  const version = root.get('schemaVersion', true);
  if ((isScalar(version) ? (version.value as unknown) : undefined) !== 1) {
    return { issues: [issue('unsupported bundle schemaVersion: expected schemaVersion: 1', version ?? root, ['schemaVersion'])] };
  }
  const repos = root.get('repositories', true);
  if (!isSeq(repos)) return { issues: [issue('bundle needs a "repositories" list', repos ?? root, ['repositories'])] };

  /** A string field: missing is '' (validateBundle reports it), any other type is an issue. */
  const text_ = (map: YAMLMap, key: string, path: (string | number)[], repo?: number): string => {
    const node = map.get(key, true);
    if (node === undefined) return '';
    if (isScalar(node) && typeof node.value === 'string') return node.value;
    issues.push({ ...issue(`${key} must be a string`, node, path), ...(repo === undefined ? {} : { repo }) });
    return '';
  };

  const bundle: Bundle = { name: text_(root, 'name', ['name']), repos: [] };
  const extra = extraPairs(root, BUNDLE_KEYS);
  if (extra) bundle.extra = extra;
  repos.items.forEach((item, i) => {
    if (!isMap(item)) { issues.push({ ...issue(`repositories[${i}] must be a mapping`, item), repo: i }); return; }
    const pair = item.items.find((p) => isScalar(p.key) && p.key.value === 'apm') as Pair<Scalar, Node> | undefined;
    if (!pair || !isMap(pair.value)) {
      issues.push({ ...issue(`repositories[${i}] needs an "apm" mapping`, pair?.value ?? item), repo: i });
      return;
    }
    const draft = new Document();
    const contents = pair.value.clone() as YAMLMap;
    if (contents.comment) { draft.comment = contents.comment; contents.comment = undefined; }
    if (pair.key.commentBefore) draft.commentBefore = pair.key.commentBefore;
    draft.contents = contents;
    // re-parse so node ranges point into this repo's apm.yml text, not the bundle
    const doc = parseDocument(draft.toString());
    const name = text_(item, 'name', ['repositories', i, 'name'], i);
    const path = text_(item, 'path', ['repositories', i, 'path'], i);
    const entry: RepoEntry = { name, path, doc };
    const repoExtra = extraPairs(item, REPO_KEYS);
    if (repoExtra) entry.extra = repoExtra;
    bundle.repos.push(entry);
  });
  return issues.length ? { issues } : { bundle, issues };
}

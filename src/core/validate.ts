import { isMap, isScalar, isSeq, parseDocument } from 'yaml';
import type { Document, Node, YAMLMap } from 'yaml';
import { isSafeRepoPath } from './paths.ts';
import { LIFECYCLE_EVENTS, TARGETS, TRANSPORTS } from './types.ts';
import type { Bundle, Issue } from './types.ts';
import { depShapes, fields, rangeOf, resolveNode, stepType } from './yaml-io.ts';

type Path = (string | number)[];

const BUNDLE_FILE = '.agentbundle.yaml';

/** Semver 2.0.0, as in the APM manifest schema 0.1.48. */
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;
const HTTP_TRANSPORTS = ['http', 'sse', 'streamable-http'];

const isStr = (node: unknown): node is { value: string } =>
  isScalar(node) && typeof node.value === 'string';
const nonEmpty = (node: unknown) => isStr(node) && node.value.trim() !== '';

class Collector {
  issues: Issue[] = [];
  /** Issue on `node`; `node` is the offending value, or the parent of a missing key. */
  add(message: string, node: unknown, path: Path, collapse = false) {
    const out: Issue = { message, path };
    const r = rangeOf(node);
    out.range = r ? (collapse ? [r[0], r[0]] : r) : [0, 0];
    this.issues.push(out);
  }
}

function checkTargets(c: Collector, root: YAMLMap) {
  const node = root.get('targets', true) as Node | undefined;
  if (node === undefined) return;
  const items: unknown[] = isSeq(node) ? node.items : [node];
  if (isSeq(node) && items.length === 0) c.add('targets must list at least one target', node, ['targets']);
  items.forEach((item, i) => {
    const path: Path = isSeq(node) ? ['targets', i] : ['targets'];
    if (!isStr(item)) { c.add('each target must be a string', item, path); return; }
    if (item.value !== 'all' && !(TARGETS as readonly string[]).includes(item.value)) {
      c.add(`unknown target '${item.value}' (known: ${TARGETS.join(', ')})`, item, path);
    }
  });
}

function checkDep(c: Collector, item: unknown, path: Path) {
  if (isScalar(item)) {
    if (!nonEmpty(item)) c.add('dependency must be a non-empty string like owner/repo#ref', item, path);
    return;
  }
  if (!isMap(item)) { c.add('dependency must be a string or a mapping', item, path); return; }
  for (const key of ['git', 'id', 'registry', 'version', 'ref', 'path', 'alias']) {
    const v = item.get(key, true);
    if (v !== undefined && !nonEmpty(v)) c.add(`${key} must be a non-empty string`, v, [...path, key]);
  }
  const skills = item.get('skills', true);
  if (skills !== undefined && !(isSeq(skills) && skills.items.every(isStr))) {
    c.add('skills must be a list of names', skills, [...path, 'skills']);
  }
  const s = depShapes(item);
  if (Number(s.git) + Number(s.registry) + Number(s.local) !== 1) {
    c.add('dependency needs exactly one of git / id+version / path (git may add a path subfolder)', item, path);
  }
}

function checkStringMap(c: Collector, node: unknown, path: Path, what: string) {
  if (node === undefined) return;
  if (!isMap(node)) { c.add(`${what} must be a mapping`, node, path); return; }
  for (const p of node.items) {
    if (!isStr(p.value)) c.add(`${what} values must be strings (quote them)`, p.value ?? p.key, [...path, String((p.key as { value?: unknown })?.value ?? p.key)]);
  }
}

/** The `<VAR>` form APM 1.0.0 removed from MCP config (its `_REMOVED_PLACEHOLDER_RE`). */
const REMOVED_PLACEHOLDER = /<([A-Z_][A-Z0-9_]*)>/;

/** `apm install` refuses `<VAR>` in an MCP server's env, headers, args and url; aliases and merge keys count. */
function checkPlaceholders(c: Collector, item: YAMLMap, path: Path, doc: Document) {
  const check = (node: unknown, at: Path) => {
    const v = resolveNode(node, doc);
    const name = isStr(v) ? REMOVED_PLACEHOLDER.exec(v.value)?.[1] : undefined;
    if (name) c.add(`APM no longer accepts <${name}> placeholders: write \${${name}} instead`, v, [...path, ...at]);
  };
  const f = fields(item, doc);
  for (const key of ['env', 'headers', 'args']) {
    const node = f.get(key);
    if (isMap(node)) for (const [k, v] of fields(node, doc)) check(v, [key, k]);
    else if (key === 'args' && isSeq(node)) node.items.forEach((v, i) => check(v, [key, i]));
  }
  check(f.get('url'), ['url']);
}

function checkMcp(c: Collector, item: unknown, path: Path, doc: Document) {
  const entry = resolveNode(item, doc);
  if (isMap(entry)) checkPlaceholders(c, entry, path, doc);
  if (isScalar(item)) {
    if (!nonEmpty(item)) c.add('MCP server must be a non-empty registry name', item, path);
    return;
  }
  if (!isMap(item)) { c.add('MCP server must be a string or a mapping', item, path); return; }
  const name = item.get('name', true);
  if (name === undefined) c.add('MCP server needs a name', item, path, true);
  else if (!nonEmpty(name)) c.add('MCP server name must be a non-empty string', name, [...path, 'name']);

  const transport = item.get('transport', true);
  const t = isStr(transport) ? transport.value : undefined;
  if (transport !== undefined && !(TRANSPORTS as readonly unknown[]).includes(t)) {
    c.add(`transport must be one of ${TRANSPORTS.join(', ')}`, transport, [...path, 'transport']);
  }
  const url = item.get('url', true);
  if (url !== undefined && !(isStr(url) && /^https?:/i.test(url.value))) {
    c.add('url must start with http:// or https://', url, [...path, 'url']);
  }
  checkStringMap(c, item.get('env', true), [...path, 'env'], 'env');
  checkStringMap(c, item.get('headers', true), [...path, 'headers'], 'headers');

  if (item.get('registry') !== false) return;
  // self-defined server
  if (transport === undefined) { c.add('self-defined MCP server needs a transport (stdio, http, sse or streamable-http)', item, path, true); return; }
  const command = item.get('command', true);
  if (t === 'stdio') {
    if (command === undefined) c.add('stdio MCP server needs a command', item, path, true);
    else if (!nonEmpty(command)) c.add('command must be a non-empty string', command, [...path, 'command']);
    else if (!item.has('args') && /\s/.test((command as { value: string }).value.trim())) {
      c.add('put command arguments in args, not in command', command, [...path, 'command']);
    }
  }
  if (t && HTTP_TRANSPORTS.includes(t) && url === undefined) {
    c.add(`${t} MCP server needs a url`, item, path, true);
  }
}

function checkDeps(c: Collector, root: YAMLMap, key: 'dependencies' | 'devDependencies', doc: Document) {
  const deps = root.get(key, true);
  if (deps === undefined || (isScalar(deps) && deps.value == null)) return;
  if (!isMap(deps)) { c.add(`${key} must be a mapping with apm and/or mcp lists`, deps, [key]); return; }
  for (const [list, check] of [['apm', checkDep], ['mcp', checkMcp]] as const) {
    const node = deps.get(list, true);
    if (node === undefined || (isScalar(node) && node.value == null)) continue;
    if (!isSeq(node)) { c.add(`${key}.${list} must be a list`, node, [key, list]); continue; }
    node.items.forEach((item, i) => check(c, item, [key, list, i], doc));
  }
}

const isNull = (node: unknown) => node == null || (isScalar(node) && node.value == null);

function checkStep(c: Collector, item: unknown, path: Path, doc: Document) {
  const step = resolveNode(item, doc);
  if (!isMap(step)) { c.add('lifecycle step must be a mapping', item, path); return; }
  const f = fields(step, doc);
  const type = stepType(f);
  if (type !== 'command' && type !== 'http') {
    c.add("step type must be 'command' or 'http'", f.get('type') ?? item, [...path, 'type']);
  } else if (type === 'command') {
    const keys = ['command', 'bash', 'run'].filter((k) => f.has(k));
    if (keys.length === 0) c.add('command step needs command (or run)', item, path, true);
    for (const k of keys) {
      const v = f.get(k);
      if (!nonEmpty(v)) c.add(`${k} must be a non-empty string`, v ?? item, [...path, k]);
    }
  } else {
    const url = f.get('url');
    if (!f.has('url')) c.add('http step needs a url', item, path, true);
    else if (!isStr(url) || !/^https:\/\//i.test(url.value)) c.add('url must start with https://', url ?? item, [...path, 'url']);
    else if (/^https:\/\/[^/?#]*@/i.test(url.value)) c.add('url must not carry credentials (user:password@)', url, [...path, 'url']);
  }
  for (const k of ['timeoutSec', 'timeout']) {
    if (!f.has(k)) continue;
    const v = f.get(k);
    if (!(isScalar(v) && typeof v.value === 'number' && v.value > 0 && Number.isFinite(v.value))) {
      c.add(`${k} must be a positive number of seconds`, v ?? item, [...path, k]);
    }
  }
  checkStringMap(c, f.get('env'), [...path, 'env'], 'env');
  checkStringMap(c, f.get('headers'), [...path, 'headers'], 'headers');
  if (f.has('allowedEnvVars')) {
    const allowed = f.get('allowedEnvVars');
    if (!(isSeq(allowed) && allowed.items.every(isStr))) {
      c.add('allowedEnvVars must be a list of variable names', allowed ?? item, [...path, 'allowedEnvVars']);
    }
  }
}

function checkLifecycle(c: Collector, root: YAMLMap, doc: Document) {
  // merge-aware, like APM's YAML 1.1 loader: a root `<<: *base` can carry the block
  const block = fields(root, doc).get('lifecycle');
  const raw = root.get('lifecycle', true) ?? block;
  if (raw === undefined || isNull(raw)) return;
  if (!isMap(block)) { c.add('lifecycle must be a mapping of event to a list of steps', raw, ['lifecycle']); return; }
  const keyNodes = new Map<string, unknown>();
  for (const p of block.items) {
    const k = isScalar(p.key) ? p.key.value : undefined;
    if (k === '<<') continue;
    if (typeof k !== 'string') { c.add('lifecycle event names must be strings', p.key ?? p.value ?? block, ['lifecycle']); continue; }
    keyNodes.set(k, p.key);
  }
  for (const [event, list] of fields(block, doc)) {
    const keyNode = keyNodes.get(event) ?? list ?? raw;
    if (!(LIFECYCLE_EVENTS as readonly string[]).includes(event)) {
      c.add(`unknown lifecycle event '${event}' (known: ${LIFECYCLE_EVENTS.join(', ')})`, keyNode, ['lifecycle', event]);
      continue;
    }
    if (isNull(list)) continue;
    if (!isSeq(list)) { c.add(`lifecycle.${event} must be a list of steps`, list, ['lifecycle', event]); continue; }
    list.items.forEach((step, i) => checkStep(c, step, ['lifecycle', event, i], doc));
  }
}

/**
 * Our rules for one apm.yml; every issue carries a `range` for lint markers.
 * Validates a re-parse of `doc.toString()`, so ranges always index into the
 * current text even after form edits (new nodes have no range, old ones go stale).
 */
export function validateManifest(doc: Document): Issue[] {
  const c = new Collector();
  const current = parseDocument(doc.toString());
  for (const e of current.errors) {
    c.issues.push({ message: `YAML parse error: ${e.message.split('\n')[0]}`, range: [e.pos[0], e.pos[1]] });
  }
  const root = current.contents;
  if (!isMap(root)) {
    c.add('apm.yml must be a mapping of keys such as "name:" and "version:"', root, []);
    return c.issues;
  }
  const name = root.get('name', true);
  if (name === undefined) c.add('name is required', root, ['name'], true);
  else if (!nonEmpty(name)) c.add('name must be a non-empty string', name, ['name']);

  const version = root.get('version', true);
  if (version === undefined) c.add('version is required (semver, e.g. 1.0.0)', root, ['version'], true);
  else if (!(isStr(version) && SEMVER.test(version.value))) {
    c.add('version must be a semver string like 1.0.0', version, ['version']);
  }

  const description = root.get('description', true);
  if (description !== undefined && !isStr(description)) c.add('description must be a string', description, ['description']);

  if (root.has('target') && root.has('targets')) {
    const pair = root.items.find((p) => isScalar(p.key) && p.key.value === 'target');
    c.add('use targets only: target and targets together make APM refuse the manifest', pair?.key ?? root, ['target']);
  }
  checkTargets(c, root);
  checkDeps(c, root, 'dependencies', current);
  checkDeps(c, root, 'devDependencies', current);
  checkLifecycle(c, root, current);
  return c.issues;
}

/** Per-repo issues (tagged with `repo`) plus bundle-level ones (no `repo`). */
export function validateBundle(b: Bundle): Issue[] {
  const issues: Issue[] = [];
  if (!b.name.trim()) issues.push({ message: 'bundle name is required' });
  if (b.repos.length === 0) issues.push({ message: 'bundle needs at least one repository' });
  const names = new Map<string, number>();
  const paths = new Map<string, number>();
  // case-insensitive: Svc and svc are the same folder on Windows and macOS
  b.repos.forEach((repo, i) => {
    const name = repo.name.toLowerCase();
    if (!repo.name.trim()) issues.push({ repo: i, message: 'repository name is required' });
    else if (names.has(name)) issues.push({ repo: i, message: `duplicate repo name '${repo.name}' (also repository ${names.get(name)! + 1})` });
    else names.set(name, i);

    const path = repo.path.toLowerCase();
    if (!isSafeRepoPath(repo.path)) {
      issues.push({ repo: i, message: `path '${repo.path}' must be . or a relative child path like apps/web (no .., no leading / or ./, / separators)` });
    } else if (paths.has(path)) {
      issues.push({ repo: i, message: `duplicate path '${repo.path}' (also repository ${paths.get(path)! + 1})` });
    } else paths.set(path, i);

    for (const issue of validateManifest(repo.doc)) issues.push({ ...issue, repo: i });
  });
  // The zip writes `.agentbundle.yaml` and each repo's `<path>/apm.yml`: a repo
  // folder must not be (or sit inside) one of those files.
  const written = [
    { file: BUNDLE_FILE, owner: -1 },
    ...b.repos.map((r, j) => ({ file: (r.path === '.' ? 'apm.yml' : `${r.path}/apm.yml`).toLowerCase(), owner: j })),
  ];
  b.repos.forEach((repo, i) => {
    if (repo.path === '.' || !isSafeRepoPath(repo.path)) return;
    const path = repo.path.toLowerCase();
    const hit = written.find((w) => w.owner !== i && (path === w.file || path.startsWith(`${w.file}/`)));
    if (!hit) return;
    const what = hit.owner < 0 ? `the bundle file ${BUNDLE_FILE}` : `${hit.file} of repository ${hit.owner + 1}`;
    issues.push({ repo: i, message: `path '${repo.path}' collides with ${what} in the .zip: pick another folder` });
  });
  return issues;
}

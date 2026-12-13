import { basename, dirname, resolve } from 'node:path';
import { isMap, parseDocument } from 'yaml';
import { decodeLink } from '../core/link.ts';
import type { Bundle, Issue } from '../core/types.ts';
import { parseManifest, splitBundle } from '../core/yaml-io.ts';

export type SourceKind = 'link' | 'bundle' | 'manifest';
export interface Source { bundle?: Bundle; issues: Issue[]; kind: SourceKind }

const DECODE_MESSAGES = {
  none: 'This link has no bundle in it. If you pasted it into a shell, put it in quotes or use `apply -`.',
  version: 'This link was made by a newer Agent Bundler; update the CLI.',
  damaged: 'This link is damaged: it could not be decoded. Copy it again from the Agent Bundler.',
  'too-large': 'This link unpacks to more than 1 MiB, which is more than a bundle should hold.',
} as const;

/** A link is a URL, or anything with `b=` after a `#`, or a bare `b=…` / `#b=…` fragment. */
const isLink = (s: string) => /^https?:\/\//i.test(s) || /^#?b=/.test(s) || /#.*\bb=/.test(s);

async function fromLink(text: string): Promise<Source> {
  const hash = text.includes('#') ? text.slice(text.indexOf('#')) : text;
  const r = await decodeLink(hash);
  if (!r.ok) return { kind: 'link', issues: [{ message: DECODE_MESSAGES[r.error] }] };
  const { bundle, issues } = splitBundle(r.text);
  return bundle ? { kind: 'link', bundle, issues } : { kind: 'link', issues };
}

/**
 * Reads a share link, a `.agentbundle.yaml` or a single `apm.yml`; `read` fetches the file text. For `-`
 * (stdin) the text read may itself be a link (`echo '<link>' | agent-bundler apply -`).
 */
export async function readSource(input: string, read: (p: string) => Promise<string>): Promise<Source> {
  const text = input.trim();
  if (isLink(text)) return fromLink(text);

  let body: string;
  try {
    body = await read(input);
  } catch (e) {
    return { kind: 'manifest', issues: [{ message: `Could not read ${input}: ${e instanceof Error ? e.message : String(e)}` }] };
  }
  if (input === '-') {
    // one line, perhaps still in the quotes of a copied command
    const line = body.trim().replace(/^(["'])(.*)\1$/s, '$2').trim();
    if (!line.includes('\n') && isLink(line)) return fromLink(line);
  }

  const root = parseDocument(body).contents;
  if (isMap(root) && root.has('schemaVersion') && root.has('repositories')) {
    const { bundle, issues } = splitBundle(body);
    return bundle ? { kind: 'bundle', bundle, issues } : { kind: 'bundle', issues };
  }

  const { doc, issues } = parseManifest(body);
  if (!doc) return { kind: 'manifest', issues };
  const named = doc.get('name');
  const name = typeof named === 'string' && named.trim() ? named : basename(dirname(resolve(input)));
  return { kind: 'manifest', bundle: { name, repos: [{ name, path: '.', doc }] }, issues };
}

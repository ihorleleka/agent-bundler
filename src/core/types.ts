import type { Document, Pair } from 'yaml';

/** Target values from the APM manifest schema 0.1.48 (`pi` and the singular `target` are not offered). */
export const TARGETS = ['claude', 'codex', 'cursor', 'copilot', 'opencode', 'gemini', 'windsurf', 'kiro', 'antigravity', 'hermes', 'grok-build', 'grok-bot', 'agent-skills'] as const;
export type Target = (typeof TARGETS)[number];

export const TRANSPORTS = ['stdio', 'http', 'sse', 'streamable-http'] as const;
export type Transport = (typeof TRANSPORTS)[number];

export type PackageEntry =
  | { kind: 'short'; spec: string } // owner/repo[/path][#ref] or a URL string
  | { kind: 'git'; git: string; path?: string; ref?: string; alias?: string; skills?: string[] }
  | { kind: 'local'; path: string }
  | { kind: 'other' }; // registry id/version etc: YAML only

export type McpEntry =
  | { kind: 'registry'; name: string }
  | { kind: 'self'; name: string; transport?: Transport; command?: string; args?: string[]; url?: string; env?: Record<string, string>; headers?: Record<string, string> }
  | { kind: 'other' };

export const LIFECYCLE_EVENTS = ['pre-install', 'post-install', 'pre-update', 'post-update', 'pre-uninstall', 'post-uninstall', 'pre-compile'] as const;
export type LifecycleEvent = (typeof LIFECYCLE_EVENTS)[number];

/** `advanced`: the step has env, headers or allowedEnvVars, which the form leaves to YAML. */
export type LifecycleStep = { event: string; index: number } & (
  | { type: 'command'; command?: string; bash?: string; run?: string; cwd?: string; timeoutSec?: number; description?: string; advanced: boolean }
  | { type: 'http'; url?: string; timeoutSec?: number; description?: string; advanced: boolean }
  | { type: 'other' }
);

export interface ManifestView {
  name: string;
  version: string;
  description: string;
  targets: string[];
  packages: PackageEntry[];
  mcp: McpEntry[];
  /** Lifecycle steps in document order (events in key order, steps by index). */
  lifecycle: LifecycleStep[];
  /** Top-level keys the form does not cover, in document order. */
  extraKeys: string[];
}

/** `extra`: unknown keys of the repositories[] item, re-emitted after name/path/apm. */
export interface RepoEntry { name: string; path: string; doc: Document; extra?: Pair[] }
/** `extra`: unknown bundle-level keys, re-emitted after schemaVersion/name/repositories. */
export interface Bundle { name: string; repos: RepoEntry[]; extra?: Pair[] }

export interface Issue {
  /** Repository index within the bundle, for per-repo issues. */
  repo?: number;
  message: string;
  path?: (string | number)[];
  /** Character offsets [start, end) in the repo's apm.yml text, for lint markers. */
  range?: [number, number];
}

export type Edit =
  | { op: 'set'; path: (string | number)[]; value: unknown }
  | { op: 'delete'; path: (string | number)[] }
  | { op: 'append'; path: (string | number)[]; value: unknown };

import { parseArgs } from 'node:util';

/** Every flag any command takes; a command reads the ones it needs. */
const OPTIONS = {
  root: { type: 'string' },
  yes: { type: 'boolean', short: 'y' },
  'trust-all': { type: 'boolean' },
  'allow-insecure': { type: 'boolean' },
  apm: { type: 'string' },
  target: { type: 'string', multiple: true },
  'keep-going': { type: 'boolean' },
  'no-color': { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean' },
  // command flags
  pin: { type: 'boolean' },
  open: { type: 'boolean' },
  base: { type: 'string' },
  'keep-approvals': { type: 'boolean' },
} as const;

export type Flags = ReturnType<typeof parse>['values'];
export interface Parsed { values: Flags; positionals: string[] }

function parse(argv: string[]) {
  return parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
}

/**
 * `agent-bundler [global flags] apm <anything>`: everything after `apm` belongs to APM, so it is split off
 * before flag parsing (APM's own flags such as --help or --yes must not be read as ours). Only flags may
 * come before `apm`. Returns undefined for any other command.
 */
export function splitApmArgs(argv: string[]): { head: string[]; rest: string[] } | undefined {
  let i = 0;
  while (i < argv.length && argv[i]!.startsWith('-') && argv[i] !== '--') {
    const arg = argv[i]!;
    const name = arg.startsWith('--') ? arg.slice(2) : '';
    const opt = Object.hasOwn(OPTIONS, name) ? OPTIONS[name as keyof typeof OPTIONS] : undefined;
    i += opt?.type === 'string' ? 2 : 1; // --name=value and boolean flags take one slot
  }
  return argv[i] === 'apm' ? { head: argv.slice(0, i), rest: argv.slice(i + 1) } : undefined;
}

/** Throws a TypeError-like error with a readable message on an unknown or malformed flag. */
export function parseCli(argv: string[]): Parsed {
  const { values, positionals } = parse(argv);
  return { values, positionals };
}

export const USAGE = `Usage: agent-bundler <command> [source] [options]

Commands:
  apply [source]   Write each repository's apm.yml and install it with APM
                   (--keep-approvals: keep the bundle's approval records)
  check [source]   Validate a bundle and list what it pulls in
  diff [source]    Show what applying a bundle would change in the root
  status           Does each apm.yml still match .agentbundle.yaml; apm outdated
  update           apm update in each repository (--yes passed through)
  share            Print a link to the repositories as they are now
                   (--pin: versions from apm.lock.yaml, --open, --base <url>,
                   --keep-approvals: keep approval records in the link)
  apm <args...>    Run the APM this tool uses; arguments go to APM unchanged

A source is a share link (quote it), a .agentbundle.yaml, an apm.yml, or - for stdin
(a link or a bundle; questions then go to the terminal).

Options:
  --root <dir>        Folder the bundle's repositories live under (default: current folder)
  -y, --yes           Do not ask for confirmation (lifecycle steps are skipped unless --trust-all)
  --trust-all         Trust lifecycle steps, transitive MCP servers and executables without asking (also skips the confirmation)
                      (keeps the bundle's approvals; adds no approval gate)
  --allow-insecure    Allow plain http:// sources
  --apm <path>        Use this APM binary
  --target <name>     Install for this target (repeatable); personal unless listed in targets:
  --keep-going        Continue after a repository fails
  --no-color          Plain output
  -h, --help          Show this help
  --version           Show the version`;

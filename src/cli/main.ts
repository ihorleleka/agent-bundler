#!/usr/bin/env node
import { realpathSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { USAGE, parseCli, splitApmArgs } from './args.ts';
import type { Flags } from './args.ts';
import { apm } from './commands/apm.ts';
import { apply } from './commands/apply.ts';
import { check } from './commands/check.ts';
import { diff } from './commands/diff.ts';
import { share } from './commands/share.ts';
import { status } from './commands/status.ts';
import { update } from './commands/update.ts';
import type { Exec } from './apm/resolve.ts';
import { createOutput } from './output.ts';
import type { Output } from './output.ts';
import { createPrompt } from './prompt.ts';
import { shouldCheck, updateCacheFile, updateNotice } from './update-notice.ts';
import type { Prompt } from './prompt.ts';

export interface Ctx {
  root: string;
  yes: boolean;
  trustAll: boolean;
  allowInsecure: boolean;
  apm?: string;
  color: boolean;
  out: Output;
  prompt: Prompt;
  env: NodeJS.ProcessEnv;
  /** Runs a program without a shell (tests inject a fake); default: real spawn. */
  exec?: Exec;
  /** fetch for the APM download (tests inject a stub); default: global fetch. */
  fetchImpl?: typeof fetch;
  /** Opens a link in the browser (tests inject a recorder); default: open.ts. */
  openUrl?: (url: string, out: Output) => void;
}

/** A command gets the context, its positionals and the parsed flags (for command-specific ones). */
export type Command = (ctx: Ctx, positionals: string[], flags: Flags) => Promise<number>;

/** Add a command here; its flags go in args.ts. */
const COMMANDS: Record<string, Command> = {
  apply: (ctx, positionals, flags) => apply(ctx, positionals, flags),
  check: (ctx, positionals) => check(ctx, positionals),
  diff: (ctx, positionals, flags) => diff(ctx, positionals, flags),
  status: (ctx) => status(ctx),
  update: (ctx, _positionals, flags) => update(ctx, flags),
  share: (ctx, _positionals, flags) => share(ctx, flags),
  apm: (ctx, positionals) => apm(ctx, positionals),
};

const version = () =>
  (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }).version;

export async function main(argv: string[], io: Partial<Ctx> = {}): Promise<number> {
  const env = io.env ?? process.env;
  const color = io.color ?? false;
  const out = io.out ?? createOutput(color);

  // `apm` hands the rest of the line to APM untouched, so it is cut off before flag parsing
  const passthrough = splitApmArgs(argv);
  let parsed;
  try {
    parsed = parseCli(passthrough ? passthrough.head : argv);
  } catch (e) {
    out.error(e instanceof Error ? e.message : String(e));
    out.error(USAGE);
    return 2;
  }
  const { values, positionals } = parsed;

  if (values.version) { out.line(version()); return 0; }
  if (values.help) { out.line(USAGE); return 0; }

  const [name, ...rest] = passthrough ? ['apm', ...passthrough.rest] : positionals;
  const command = name === undefined ? undefined : Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
  if (!command) {
    out.error(name === undefined ? 'No command given.' : `Unknown command: ${name}`);
    out.error(USAGE);
    return 2;
  }

  const ctx: Ctx = {
    root: resolve(values.root ?? process.cwd()),
    yes: values.yes ?? false,
    trustAll: values['trust-all'] ?? false,
    allowInsecure: values['allow-insecure'] ?? false,
    ...(values.apm === undefined ? {} : { apm: values.apm }),
    color,
    out,
    // `apply -` reads the source from stdin, so a question goes to the controlling terminal instead
    prompt: createPrompt({ stdinTaken: rest[0] === '-' }),
    env,
    ...io,
  };
  return command(ctx, rest, values);
}

/** Color only for a terminal, with NO_COLOR unset and no --no-color. */
const wantsColor = (argv: string[]) =>
  Boolean(process.stdout.isTTY) && !process.env.NO_COLOR && !argv.includes('--no-color');

const isEntry = () => {
  try {
    return process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
};

/** How long a finished command waits for a slow version check: long commands never wait, quick ones barely do. */
const NOTICE_GRACE_MS = 500;
/** A cached answer comes back within a few milliseconds; anything slower is a network check and waits for the end. */
const EARLY_NOTICE_MS = 50;

if (isEntry()) {
  const argv = process.argv.slice(2);
  const color = wantsColor(argv);
  // Ask the registry (at most once a day) while the command runs, so the check adds no wait of its own.
  const notice = shouldCheck(process.env, { stderrIsTTY: Boolean(process.stderr.isTTY), command: splitApmArgs(argv) ? 'apm' : undefined })
    ? updateNotice(version(), { cacheFile: updateCacheFile(process.env, process.platform, homedir()) }).catch(() => null)
    : Promise.resolve(null);
  const wait = (ms: number) => new Promise<null>((done) => setTimeout(() => done(null), ms).unref());
  // A known answer (the daily cache) is shown before the command starts, where it is seen; a slow fresh check
  // is shown after the command instead, so nothing waits for the network.
  let text = await Promise.race([notice, wait(EARLY_NOTICE_MS)]);
  if (text) createOutput(color).warn(text);
  const early = Boolean(text);
  const code = await main(argv, { color });
  if (!early) {
    text = await Promise.race([notice, wait(NOTICE_GRACE_MS)]);
    if (text) createOutput(color).warn(text);
  }
  process.exit(code);
}

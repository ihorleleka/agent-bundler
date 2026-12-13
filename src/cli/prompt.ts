import { closeSync, openSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { ReadStream, WriteStream, isatty } from 'node:tty';
import { sanitize } from './output.ts';

export interface Prompt {
  confirm(question: string): Promise<boolean>;
  /** A person can answer: stdin and stdout are terminals, or (stdin taken) the controlling terminal opens. */
  interactive: boolean;
}

/** Where a question is asked: stdin/stdout, the controlling terminal opened by path, or nowhere. */
export type PromptChannel = { kind: 'stdio' } | { kind: 'tty'; input: string; output: string } | { kind: 'none' };

export interface TerminalProbe {
  /** stdin was read for the source (`apply -`), so it cannot also carry the answer. */
  stdinTaken: boolean;
  stdinTTY: boolean;
  stdoutTTY: boolean;
  platform: NodeJS.Platform;
  /** Both paths open and are terminals. */
  canOpen(input: string, output: string): boolean;
}

/** The controlling terminal: `/dev/tty` on POSIX; the console input and output buffers on Windows. */
export const terminalPaths = (platform: NodeJS.Platform): { input: string; output: string } =>
  platform === 'win32' ? { input: '\\\\.\\CONIN$', output: '\\\\.\\CONOUT$' } : { input: '/dev/tty', output: '/dev/tty' };

/**
 * Normally stdin/stdout when both are terminals. When stdin held the source, the question goes to the
 * controlling terminal if one can be opened; with none (CI, a detached process) nobody can answer.
 */
export function promptChannel(p: TerminalProbe): PromptChannel {
  if (!p.stdinTaken) return p.stdinTTY && p.stdoutTTY ? { kind: 'stdio' } : { kind: 'none' };
  const { input, output } = terminalPaths(p.platform);
  return p.canOpen(input, output) ? { kind: 'tty', input, output } : { kind: 'none' };
}

/**
 * Both opened read-write: Windows treats a CONOUT$ handle without read access as no console, and a CONIN$
 * handle without write access cannot switch the console mode readline needs (setRawMode EPERM).
 */
const FLAGS = 'r+';

function canOpen(input: string, output: string): boolean {
  let i: number | undefined;
  let o: number | undefined;
  try {
    i = openSync(input, FLAGS);
    o = openSync(output, FLAGS);
    return isatty(i) && isatty(o);
  } catch {
    return false;
  } finally {
    if (i !== undefined) closeSync(i);
    if (o !== undefined) closeSync(o);
  }
}

const YES = /^y(es)?$/i;

export function createPrompt(opts: { stdinTaken?: boolean } = {}): Prompt {
  const channel = promptChannel({
    stdinTaken: opts.stdinTaken ?? false,
    stdinTTY: Boolean(process.stdin.isTTY),
    stdoutTTY: Boolean(process.stdout.isTTY),
    platform: process.platform,
    canOpen,
  });
  return {
    interactive: channel.kind !== 'none',
    async confirm(question) {
      const q = `${sanitize(question)} [y/N] `;
      if (channel.kind === 'none') return false;
      if (channel.kind === 'stdio') {
        const rl = createInterface({ input: process.stdin, output: process.stdout });
        try {
          return YES.test((await rl.question(q)).trim());
        } finally {
          rl.close();
        }
      }
      let input: ReadStream | undefined;
      let output: WriteStream | undefined;
      try {
        input = new ReadStream(openSync(channel.input, FLAGS));
        output = new WriteStream(openSync(channel.output, FLAGS));
        const rl = createInterface({ input, output });
        try {
          return YES.test((await rl.question(q)).trim());
        } finally {
          rl.close();
        }
      } catch {
        return false; // the terminal went away: no answer is a no
      } finally {
        input?.destroy();
        output?.destroy();
      }
    },
  };
}

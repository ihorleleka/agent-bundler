import { spawn } from 'node:child_process';
import { apmCommand } from './resolve.ts';

export interface RunOptions {
  /** Capture stdout (stderr still goes to the terminal) instead of passing it through. */
  capture?: boolean;
  env?: NodeJS.ProcessEnv;
}

/**
 * Runs APM in `cwd`, never through a shell. Output goes straight to the terminal unless `capture`.
 * A program that cannot start resolves with code -1 rather than throwing.
 */
export function runApm(apm: string, args: string[], cwd: string, opts: RunOptions = {}): Promise<{ code: number; stdout: string }> {
  const cmd = apmCommand(apm, args);
  return new Promise((done) => {
    const child = spawn(cmd.file, cmd.args, {
      cwd,
      env: opts.env ?? process.env,
      shell: false,
      stdio: ['inherit', opts.capture ? 'pipe' : 'inherit', 'inherit'],
      windowsHide: true,
    });
    let stdout = '';
    child.stdout?.setEncoding('utf8').on('data', (d: string) => (stdout += d));
    child.on('error', (e) => {
      process.stderr.write(`Could not run ${apm}: ${e.message}\n`);
      done({ code: -1, stdout });
    });
    child.on('close', (code) => done({ code: code ?? -1, stdout }));
  });
}

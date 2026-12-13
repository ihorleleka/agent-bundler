export interface Output {
  line(s: string): void;
  warn(s: string): void;
  error(s: string): void;
}

const wrap = (on: boolean, code: number, s: string) => (on ? `\x1b[${code}m${s}\x1b[0m` : s);

/**
 * Makes text safe for a terminal: every C0/C1 control except newline and tab (ESC, CR, backspace, CSI...)
 * becomes visible text such as `\x1b`, so bundle text cannot erase lines, move the cursor or forge a prompt.
 * CRLF line ends become plain newlines first.
 */
export const sanitize = (s: string): string =>
  s.replace(/\r\n/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`);

/** stdout for results, stderr for warnings and errors; text sanitised, then colored only when `color`. */
export function createOutput(color: boolean): Output {
  return {
    line: (s) => { process.stdout.write(`${sanitize(s)}\n`); },
    warn: (s) => { process.stderr.write(`${wrap(color, 33, sanitize(s))}\n`); },
    error: (s) => { process.stderr.write(`${wrap(color, 31, sanitize(s))}\n`); },
  };
}

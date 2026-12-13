import { spawn } from 'node:child_process';
import type { SpawnOptions } from 'node:child_process';
import { win32 } from 'node:path';
import type { Output } from './output.ts';

/** The part of a child process `openUrl` uses. */
export interface Opened { unref(): void; on(event: 'error', fn: (e: Error) => void): unknown }
export type Spawner = (file: string, args: string[], opts: SpawnOptions) => Opened;

export interface OpenOptions { platform?: NodeJS.Platform; spawner?: Spawner; env?: NodeJS.ProcessEnv }

/**
 * Printable ASCII only, no `"`; on Windows also no `%` or `!`, which `cmd` expands even inside quotes
 * (`!` with delayed expansion on). Our links (base + base64url) pass; a `--base` with such characters is
 * refused rather than handed to a shell.
 */
const isSafe = (url: string, platform: NodeJS.Platform) =>
  /^[\x21-\x7e]+$/.test(url) && !url.includes('"') && (platform !== 'win32' || !/[%!]/.test(url));

/**
 * Opens `url` in the default browser, detached: Windows `%SystemRoot%\System32\cmd.exe /c start "" "<url>"`
 * (absolute, so a `cmd.exe` in the current folder is never picked; verbatim arguments, the URL quoted),
 * macOS `open`, elsewhere `xdg-open`. Never throws: problems become a warning.
 */
export function openUrl(url: string, out: Output, opts: OpenOptions = {}): void {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const spawner: Spawner = opts.spawner ?? ((file, args, o) => spawn(file, args, o));
  if (!isSafe(url, platform)) {
    out.warn('Not opening the link: it has characters a browser launcher cannot be trusted with. Copy it from above.');
    return;
  }
  const base: SpawnOptions = { shell: false, detached: true, stdio: 'ignore' };
  const [file, args, extra]: [string, string[], SpawnOptions] =
    platform === 'win32'
      ? [win32.join(env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe'), ['/c', 'start', '""', `"${url}"`], { windowsVerbatimArguments: true, windowsHide: true }]
      : [platform === 'darwin' ? 'open' : 'xdg-open', [url], {}];
  const fail = (e: unknown) => out.warn(`Could not open the browser (${e instanceof Error ? e.message : String(e)}). Copy the link from above.`);
  try {
    const child = spawner(file, args, { ...base, ...extra });
    child.on('error', fail);
    child.unref();
  } catch (e) {
    fail(e);
  }
}

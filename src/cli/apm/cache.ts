import { posix, win32 } from 'node:path';

/**
 * Where downloaded APM releases live. Windows: %LOCALAPPDATA%\agent-bundler\apm.
 * Elsewhere (macOS included, for one rule): $XDG_CACHE_HOME/agent-bundler/apm or ~/.cache/agent-bundler/apm.
 */
export function cacheRoot(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, home: string): string {
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA || win32.join(home, 'AppData', 'Local');
    return win32.join(local, 'agent-bundler', 'apm');
  }
  const xdg = env.XDG_CACHE_HOME;
  // the XDG spec says a relative value is invalid and must be ignored
  const base = xdg && posix.isAbsolute(xdg) ? xdg : posix.join(home, '.cache');
  return posix.join(base, 'agent-bundler', 'apm');
}

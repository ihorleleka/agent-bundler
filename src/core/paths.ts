/**
 * A repository path relative to the bundle root: `.` (the root itself) or
 * `/`-separated child segments. No absolute paths, drive letters, `..`, `.`
 * segments, empty segments, backslashes or control characters (no zip-slip).
 */
export function isSafeRepoPath(p: string): boolean {
  if (p === '.') return true;
  if (typeof p !== 'string' || p === '') return false;
  // backslash, colon (drive letters, URLs) and control characters
  if (/[\\:\u0000-\u001f\u007f]/.test(p)) return false;
  return p.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..');
}

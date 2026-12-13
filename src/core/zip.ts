import type { Bundle } from './types.ts';
import { isSafeRepoPath } from './paths.ts';

export interface ZipFile { path: string; data: Uint8Array }

const encoder = new TextEncoder();

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A relative path whose directory part is a safe repo path and whose last segment is a safe file name. */
export function isSafeZipPath(p: string): boolean {
  if (typeof p !== 'string' || p === '') return false;
  const i = p.lastIndexOf('/');
  const dir = i < 0 ? '' : p.slice(0, i);
  const file = p.slice(i + 1);
  if (file === '' || file === '.' || file === '..' || /[\\:/\u0000-\u001f\u007f]/.test(file)) return false;
  if (i < 0) return true;
  return dir !== '.' && isSafeRepoPath(dir);
}

// Fixed DOS timestamp 1980-01-01 00:00 keeps the output byte-identical.
const DOS_TIME = 0;
const DOS_DATE = (0 << 9) | (1 << 5) | 1;
const UTF8_FLAG = 0x0800;

/** Builds a store-only (uncompressed) zip archive. */
export function createZip(files: ZipFile[]): Uint8Array {
  // case-insensitive: A/apm.yml and a/apm.yml are one file on Windows and macOS
  const seen = new Set<string>();
  const entries = files.map((f) => {
    if (!isSafeZipPath(f.path)) throw new Error(`unsafe path: ${f.path}`);
    const key = f.path.toLowerCase();
    if (seen.has(key)) throw new Error(`duplicate path: ${f.path}`);
    seen.add(key);
    return { name: encoder.encode(f.path), data: f.data, crc: crc32(f.data), offset: 0 };
  });
  let total = 22;
  for (const e of entries) total += 30 + e.name.length + e.data.length + 46 + e.name.length;
  const out = new Uint8Array(total);
  const v = new DataView(out.buffer);
  let p = 0;
  for (const e of entries) {
    e.offset = p;
    v.setUint32(p, 0x04034b50, true);
    v.setUint16(p + 4, 20, true);
    v.setUint16(p + 6, UTF8_FLAG, true);
    v.setUint16(p + 8, 0, true);
    v.setUint16(p + 10, DOS_TIME, true);
    v.setUint16(p + 12, DOS_DATE, true);
    v.setUint32(p + 14, e.crc, true);
    v.setUint32(p + 18, e.data.length, true);
    v.setUint32(p + 22, e.data.length, true);
    v.setUint16(p + 26, e.name.length, true);
    v.setUint16(p + 28, 0, true);
    out.set(e.name, p + 30);
    out.set(e.data, p + 30 + e.name.length);
    p += 30 + e.name.length + e.data.length;
  }
  const cdStart = p;
  for (const e of entries) {
    v.setUint32(p, 0x02014b50, true);
    v.setUint16(p + 4, 20, true);
    v.setUint16(p + 6, 20, true);
    v.setUint16(p + 8, UTF8_FLAG, true);
    v.setUint16(p + 10, 0, true);
    v.setUint16(p + 12, DOS_TIME, true);
    v.setUint16(p + 14, DOS_DATE, true);
    v.setUint32(p + 16, e.crc, true);
    v.setUint32(p + 20, e.data.length, true);
    v.setUint32(p + 24, e.data.length, true);
    v.setUint16(p + 28, e.name.length, true);
    // extra, comment, disk, internal attrs, external attrs stay 0
    v.setUint32(p + 42, e.offset, true);
    out.set(e.name, p + 46);
    p += 46 + e.name.length;
  }
  v.setUint32(p, 0x06054b50, true);
  v.setUint16(p + 8, entries.length, true);
  v.setUint16(p + 10, entries.length, true);
  v.setUint32(p + 12, p - cdStart, true);
  v.setUint32(p + 16, cdStart, true);
  return out;
}

/** The files a bundle downloads as: each repo's apm.yml plus `.agentbundle.yaml`. */
export function bundleFiles(b: Bundle, bundleYaml: string): ZipFile[] {
  const files = b.repos.map((r) => ({
    path: r.path === '.' ? 'apm.yml' : `${r.path}/apm.yml`,
    data: encoder.encode(r.doc.toString()),
  }));
  files.push({ path: '.agentbundle.yaml', data: encoder.encode(bundleYaml) });
  return files;
}

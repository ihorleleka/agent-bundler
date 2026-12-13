import { copyFile, mkdir, realpath, stat, symlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { gunzipSync, inflateRawSync } from 'node:zlib';

type Entry =
  | { kind: 'file'; name: string; data: Uint8Array; mode: number }
  | { kind: 'dir'; name: string }
  | { kind: 'symlink' | 'hardlink'; name: string; target: string };

const utf8 = new TextDecoder();
const cstring = (b: Uint8Array) => {
  const end = b.indexOf(0);
  return utf8.decode(end < 0 ? b : b.subarray(0, end));
};

/**
 * Extracts a release archive into `dest` with Node built-ins only. Every entry and symlink target must
 * stay inside `dest`, else it throws (and may leave a partial `dest` for the caller to remove).
 */
export async function extract(archive: Uint8Array, kind: 'zip' | 'tar.gz', dest: string): Promise<void> {
  const entries = kind === 'zip' ? readZip(archive) : readTar(new Uint8Array(gunzipSync(archive)));
  const root = resolve(dest);
  await mkdir(root, { recursive: true });

  const located = entries.map((e) => ({ e, full: inside(root, e.name) }));
  // links last, so no file is ever written through a link made by the archive
  for (const { e, full } of located) {
    if (e.kind === 'dir') await mkdir(full, { recursive: true });
    else if (e.kind === 'file') {
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, e.data, { mode: e.mode });
    }
  }
  for (const { e, full } of located) {
    if (e.kind !== 'hardlink') continue;
    await mkdir(dirname(full), { recursive: true });
    await copyFile(inside(root, e.target), full);
  }
  const links: string[] = [];
  for (const { e, full } of located) {
    if (e.kind !== 'symlink') continue;
    if (isAbsolute(e.target) || /^[a-zA-Z]:/.test(e.target) || e.target.includes('\\') || e.target.includes('\0')) {
      throw new Error(`unsafe symlink target: ${e.name} -> ${e.target}`);
    }
    const to = resolve(dirname(full), e.target);
    if (!within(root, to)) throw new Error(`symlink points outside the folder: ${e.name} -> ${e.target}`);
    await mkdir(dirname(full), { recursive: true });
    const isDir = await stat(to).then((s) => s.isDirectory(), () => false);
    await symlink(e.target, full, isDir ? 'dir' : 'file');
    links.push(full);
  }
  // a link can still escape through another link (a -> ., b -> a/../..): check where each really goes
  if (links.length) {
    const realRoot = await realpath(root);
    for (const l of links) {
      const real = await realpath(l).catch(() => undefined);
      if (real !== undefined && !within(realRoot, real)) throw new Error(`symlink points outside the folder: ${relative(root, l)}`);
    }
  }
}

/** `p` is `root` or below it. Only a first segment that is exactly `..` leaves; `..foo` is an ordinary name. */
const within = (root: string, p: string) => {
  const rel = relative(root, p);
  const first = rel.split(/[\\/]/)[0];
  return rel === '' || (first !== '..' && !isAbsolute(rel));
};

/** The absolute path of an archive entry name inside `root`, or a throw for anything that could leave it. */
function inside(root: string, name: string): string {
  const bad = name === '' || name.includes('\\') || name.includes('\0') || name.startsWith('/') || /^[a-zA-Z]:/.test(name)
    || (process.platform === 'win32' && name.includes(':'));
  const segs = name.split('/').filter((s) => s !== '' && s !== '.');
  if (bad || segs.includes('..')) throw new Error(`unsafe path in archive: ${name}`);
  const full = resolve(root, ...segs);
  if (!within(root, full)) throw new Error(`path outside the folder: ${name}`);
  return segs.length ? full : root;
}

// --- zip ---

function readZip(buf: Uint8Array): Entry[] {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = -1;
  for (let p = buf.length - 22; p >= Math.max(0, buf.length - 22 - 0xffff); p--) {
    if (v.getUint32(p, true) === 0x06054b50) { eocd = p; break; }
  }
  if (eocd < 0) throw new Error('not a zip archive');
  const count = v.getUint16(eocd + 10, true);
  let p = v.getUint32(eocd + 16, true);
  if (count === 0xffff || p === 0xffffffff) throw new Error('zip64 archives are not supported');
  const out: Entry[] = [];
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || v.getUint32(p, true) !== 0x02014b50) throw new Error('corrupt zip central directory');
    const madeBy = v.getUint16(p + 4, true) >> 8;
    const flags = v.getUint16(p + 8, true);
    const method = v.getUint16(p + 10, true);
    const csize = v.getUint32(p + 20, true);
    const usize = v.getUint32(p + 24, true);
    const nlen = v.getUint16(p + 28, true);
    const xlen = v.getUint16(p + 30, true);
    const clen = v.getUint16(p + 32, true);
    const attrs = v.getUint32(p + 38, true);
    const local = v.getUint32(p + 42, true);
    const name = utf8.decode(buf.subarray(p + 46, p + 46 + nlen));
    p += 46 + nlen + xlen + clen;

    if (flags & 1) throw new Error(`encrypted zip entry: ${name}`);
    if (name.endsWith('/')) { out.push({ kind: 'dir', name }); continue; }
    if (local + 30 > buf.length || v.getUint32(local, true) !== 0x04034b50) throw new Error(`corrupt zip entry: ${name}`);
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    if (start + csize > buf.length) throw new Error(`truncated zip entry: ${name}`);
    const raw = buf.subarray(start, start + csize);
    let data: Uint8Array;
    if (method === 0) data = raw;
    else if (method === 8) data = new Uint8Array(inflateRawSync(raw));
    else throw new Error(`unsupported zip compression ${method}: ${name}`);
    if (data.length !== usize) throw new Error(`corrupt zip entry: ${name}`);

    const unixMode = madeBy === 3 ? attrs >>> 16 : 0;
    if ((unixMode & 0o170000) === 0o120000) out.push({ kind: 'symlink', name, target: utf8.decode(data) });
    else out.push({ kind: 'file', name, data, mode: unixMode & 0o777 || 0o644 });
  }
  return out;
}

// --- tar (ustar, GNU long names, pax) ---

function octal(b: Uint8Array): number {
  if (b[0] & 0x80) { // GNU base-256
    let n = 0;
    for (let i = 1; i < b.length; i++) n = n * 256 + b[i];
    return n;
  }
  const s = cstring(b).trim();
  const n = s === '' ? 0 : parseInt(s, 8);
  if (Number.isNaN(n)) throw new Error('corrupt tar header');
  return n;
}

function pax(data: Uint8Array): Record<string, string> {
  const out: Record<string, string> = {};
  let p = 0;
  while (p < data.length) {
    const sp = data.indexOf(0x20, p);
    if (sp < 0) break;
    const len = parseInt(utf8.decode(data.subarray(p, sp)), 10);
    if (!(len > 0) || p + len > data.length) throw new Error('corrupt pax header');
    const rec = utf8.decode(data.subarray(sp + 1, p + len - 1));
    const eq = rec.indexOf('=');
    if (eq > 0) out[rec.slice(0, eq)] = rec.slice(eq + 1);
    p += len;
  }
  return out;
}

function readTar(buf: Uint8Array): Entry[] {
  const out: Entry[] = [];
  let p = 0;
  let longName: string | undefined, longLink: string | undefined, paxPath: string | undefined, paxLink: string | undefined;
  for (;;) {
    if (p + 512 > buf.length) throw new Error('truncated tar archive');
    const h = buf.subarray(p, p + 512);
    if (h.every((b) => b === 0)) {
      const next = buf.subarray(p + 512, p + 1024);
      if (next.length === 0 || next.every((b) => b === 0)) break;
      p += 512;
      continue;
    }
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 0x20 : h[i];
    if (sum !== octal(h.subarray(148, 156))) throw new Error('corrupt tar header checksum');

    const size = octal(h.subarray(124, 136));
    const flag = String.fromCharCode(h[156]);
    const start = p + 512;
    if (start + size > buf.length) throw new Error('truncated tar archive');
    const data = buf.subarray(start, start + size);
    p = start + Math.ceil(size / 512) * 512;

    if (flag === 'L') { longName = cstring(data); continue; }
    if (flag === 'K') { longLink = cstring(data); continue; }
    if (flag === 'x') { const r = pax(data); paxPath = r.path ?? paxPath; paxLink = r.linkpath ?? paxLink; continue; }
    if (flag === 'g') continue;

    const ustar = utf8.decode(h.subarray(257, 262)) === 'ustar';
    const prefix = ustar ? cstring(h.subarray(345, 500)) : '';
    const base = cstring(h.subarray(0, 100));
    const name = paxPath ?? longName ?? (prefix ? `${prefix}/${base}` : base);
    const link = paxLink ?? longLink ?? cstring(h.subarray(157, 257));
    longName = longLink = paxPath = paxLink = undefined;

    if (flag === '0' || flag === '\0' || flag === '7') out.push({ kind: 'file', name, data, mode: octal(h.subarray(100, 108)) & 0o777 || 0o644 });
    else if (flag === '5') out.push({ kind: 'dir', name });
    else if (flag === '2') out.push({ kind: 'symlink', name, target: link });
    else if (flag === '1') out.push({ kind: 'hardlink', name, target: link });
    else throw new Error(`unsupported tar entry type '${flag}': ${name}`); // devices, fifos, …: not in a release
  }
  return out;
}

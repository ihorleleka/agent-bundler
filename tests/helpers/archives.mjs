import { deflateRawSync, gzipSync } from 'node:zlib';

const enc = new TextEncoder();

/**
 * A minimal ustar writer for test archives. Entries: { name, type?: 'file'|'dir'|'symlink'|'longname'|'pax'|'other',
 * data?, mode?, linkname?, flag? }. Names are written as given (no safety checks) so tests can build hostile archives.
 */
export function createTar(entries) {
  const blocks = [];
  const header = (name, { size = 0, mode = 0o644, flag = '0', linkname = '' } = {}) => {
    const h = new Uint8Array(512);
    const put = (s, off, len) => h.set(enc.encode(s).subarray(0, len), off);
    put(name, 0, 100);
    put(mode.toString(8).padStart(7, '0') + '\0', 100, 8);
    put('0000000\0', 108, 8);
    put('0000000\0', 116, 8);
    put(size.toString(8).padStart(11, '0') + '\0', 124, 12);
    put('00000000000\0', 136, 12);
    put('        ', 148, 8);
    put(flag, 156, 1);
    put(linkname, 157, 100);
    put('ustar\0', 257, 6);
    put('00', 263, 2);
    let sum = 0;
    for (const b of h) sum += b;
    put(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
    return h;
  };
  const pushData = (data) => {
    const padded = new Uint8Array(Math.ceil(data.length / 512) * 512);
    padded.set(data);
    blocks.push(padded);
  };
  for (const e of entries) {
    const data = typeof e.data === 'string' ? enc.encode(e.data) : (e.data ?? new Uint8Array());
    if (e.type === 'longname') {
      const n = enc.encode(e.name + '\0');
      blocks.push(header('././@LongLink', { size: n.length, flag: 'L' }));
      pushData(n);
      blocks.push(header('placeholder', { size: data.length, mode: e.mode ?? 0o644 }));
      pushData(data);
    } else if (e.type === 'pax') {
      const rec = (k, v) => {
        const body = ` ${k}=${v}\n`;
        let len = body.length + 1;
        while (String(len).length + body.length !== len) len = String(len).length + body.length;
        return `${len}${body}`;
      };
      const p = enc.encode(rec('path', e.name));
      blocks.push(header('PaxHeader', { size: p.length, flag: 'x' }));
      pushData(p);
      blocks.push(header('placeholder', { size: data.length, mode: e.mode ?? 0o644 }));
      pushData(data);
    } else if (e.type === 'other') {
      blocks.push(header(e.name, { flag: e.flag }));
    } else if (e.type === 'dir') {
      blocks.push(header(e.name, { flag: '5', mode: e.mode ?? 0o755 }));
    } else if (e.type === 'symlink') {
      blocks.push(header(e.name, { flag: '2', linkname: e.linkname, mode: 0o777 }));
    } else {
      blocks.push(header(e.name, { size: data.length, mode: e.mode ?? 0o644 }));
      pushData(data);
    }
  }
  blocks.push(new Uint8Array(1024));
  const out = new Uint8Array(blocks.reduce((n, b) => n + b.length, 0));
  let p = 0;
  for (const b of blocks) { out.set(b, p); p += b.length; }
  return out;
}

export const createTarGz = (entries) => new Uint8Array(gzipSync(createTar(entries)));

/** A deflate (method 8) zip with names written as given; no CRC check is done by the extractor, so CRC is 0. */
export function createDeflateZip(files) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.path);
    const raw = typeof f.data === 'string' ? enc.encode(f.data) : (f.data ?? new Uint8Array());
    const isDir = f.path.endsWith('/');
    const data = isDir ? new Uint8Array() : new Uint8Array(deflateRawSync(raw));
    const method = isDir ? 0 : 8;
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, method, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, raw.length, true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);
    const cd = new Uint8Array(46 + name.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, method, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, isDir ? 0 : raw.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    cd.set(name, 46);
    parts.push(local, data);
    central.push(cd);
    offset += local.length + data.length;
  }
  const cdSize = central.reduce((n, c) => n + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  const all = [...parts, ...central, eocd];
  const out = new Uint8Array(all.reduce((n, b) => n + b.length, 0));
  let p = 0;
  for (const b of all) { out.set(b, p); p += b.length; }
  return out;
}

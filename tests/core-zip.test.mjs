import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crc32 } from 'node:zlib';
import { createZip, isSafeZipPath, bundleFiles } from '../src/core/zip.ts';
import { newBundle, newManifest } from '../src/core/yaml-io.ts';

const enc = new TextEncoder();
const dec = new TextDecoder();

function parseZip(buf) {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const eocd = buf.length - 22;
  assert.equal(v.getUint32(eocd, true), 0x06054b50);
  const count = v.getUint16(eocd + 10, true);
  assert.equal(v.getUint16(eocd + 8, true), count);
  const cdSize = v.getUint32(eocd + 12, true);
  const cdOff = v.getUint32(eocd + 16, true);
  assert.equal(cdOff + cdSize, eocd);
  const entries = [];
  let p = cdOff;
  for (let i = 0; i < count; i++) {
    assert.equal(v.getUint32(p, true), 0x02014b50);
    const flags = v.getUint16(p + 8, true);
    const method = v.getUint16(p + 10, true);
    const crc = v.getUint32(p + 16, true);
    const csize = v.getUint32(p + 20, true);
    const usize = v.getUint32(p + 24, true);
    const nlen = v.getUint16(p + 28, true);
    const elen = v.getUint16(p + 30, true);
    const clen = v.getUint16(p + 32, true);
    const lho = v.getUint32(p + 42, true);
    const name = dec.decode(buf.subarray(p + 46, p + 46 + nlen));
    assert.equal(v.getUint32(lho, true), 0x04034b50);
    assert.equal(v.getUint16(lho + 6, true), flags);
    const lnlen = v.getUint16(lho + 26, true);
    const lelen = v.getUint16(lho + 28, true);
    assert.equal(v.getUint32(lho + 14, true), crc);
    assert.equal(v.getUint32(lho + 18, true), csize);
    const data = buf.subarray(lho + 30 + lnlen + lelen, lho + 30 + lnlen + lelen + csize);
    entries.push({ name, flags, method, crc, csize, usize, data });
    p += 46 + nlen + elen + clen;
  }
  assert.equal(p, cdOff + cdSize);
  return entries;
}

test('createZip writes a valid store-only archive', () => {
  const files = [
    { path: 'apm.yml', data: enc.encode('name: a\n') },
    { path: 'apps/web/apm.yml', data: enc.encode('name: web\n') },
    { path: 'пример/файл.txt', data: enc.encode('привіт') },
    { path: 'empty.txt', data: new Uint8Array(0) },
  ];
  const entries = parseZip(createZip(files));
  assert.equal(entries.length, 4);
  entries.forEach((e, i) => {
    assert.equal(e.name, files[i].path);
    assert.equal(e.method, 0);
    assert.equal(e.crc, crc32(files[i].data));
    assert.equal(e.csize, files[i].data.length);
    assert.equal(e.usize, files[i].data.length);
    assert.deepEqual([...e.data], [...files[i].data]);
    assert.ok(e.flags & 0x0800, 'UTF-8 flag');
  });
});

test('output is deterministic', () => {
  const f = [{ path: 'a.txt', data: enc.encode('x') }];
  assert.deepEqual(createZip(f), createZip(f));
});

test('unsafe paths are rejected', () => {
  assert.throws(() => createZip([{ path: '../x', data: new Uint8Array(1) }]), /unsafe path/);
  for (const p of ['', '/a', 'a/', 'a\\b', 'a/b\\c', './a', 'a/../b', 'C:/a', '.', '..', 'a/..']) {
    assert.equal(isSafeZipPath(p), false, p);
  }
  for (const p of ['a', 'a/b.yml', '.agentbundle.yaml', 'apps/web/apm.yml']) {
    assert.equal(isSafeZipPath(p), true, p);
  }
});

test('bundleFiles names', () => {
  const b = newBundle();
  b.repos.push({ name: 'web', path: 'apps/web', doc: newManifest('web') });
  const files = bundleFiles(b, 'name: x\n');
  assert.deepEqual(files.map((f) => f.path), ['apm.yml', 'apps/web/apm.yml', '.agentbundle.yaml']);
  assert.equal(dec.decode(files[2].data), 'name: x\n');
  assert.equal(dec.decode(files[1].data), b.repos[1].doc.toString());
});

test('duplicate entry names are rejected, case-insensitively', () => {
  const one = new Uint8Array(1);
  assert.throws(() => createZip([{ path: 'a/apm.yml', data: one }, { path: 'a/apm.yml', data: one }]), /duplicate/);
  assert.throws(() => createZip([{ path: 'A/apm.yml', data: one }, { path: 'a/APM.yml', data: one }]), /duplicate/);
  assert.doesNotThrow(() => createZip([{ path: 'a/apm.yml', data: one }, { path: 'b/apm.yml', data: one }]));
});

// Regenerates the committed archive fixtures: node tests/fixtures/make-archives.mjs
import { writeFileSync } from 'node:fs';
import { createZip } from '../../src/core/zip.ts';
import { createTarGz, createDeflateZip } from '../helpers/archives.mjs';

const enc = new TextEncoder();
const out = (name, bytes) => writeFileSync(new URL(`./archives/${name}`, import.meta.url), bytes);

// Same shape as a release: apm-<plat>/ with the executable and a PyInstaller _internal/ folder.
out('apm-test.zip', createZip([
  { path: 'apm-windows-x86_64/apm.exe', data: enc.encode('fake exe\n') },
  { path: 'apm-windows-x86_64/_internal/base_library.zip', data: enc.encode('lib\n') },
  { path: 'apm-windows-x86_64/_internal/sub/data.txt', data: enc.encode('data\n') },
]));

out('apm-test-deflate.zip', createDeflateZip([
  { path: 'apm-windows-x86_64/' },
  { path: 'apm-windows-x86_64/apm.exe', data: 'fake exe '.repeat(50) },
  { path: 'apm-windows-x86_64/_internal/' },
  { path: 'apm-windows-x86_64/_internal/base_library.zip', data: 'lib '.repeat(100) },
]));

out('apm-test.tar.gz', createTarGz([
  { name: 'apm-linux-x86_64/', type: 'dir' },
  { name: 'apm-linux-x86_64/apm', data: '#!/bin/sh\necho fake\n', mode: 0o755 },
  { name: 'apm-linux-x86_64/_internal/', type: 'dir' },
  { name: 'apm-linux-x86_64/_internal/lib.txt', data: 'lib\n', mode: 0o644 },
  { name: `apm-linux-x86_64/_internal/${'long-name-'.repeat(12)}.txt`, type: 'longname', data: 'long\n' },
  { name: 'apm-linux-x86_64/_internal/pax-named.txt', type: 'pax', data: 'pax\n' },
]));

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeLink, decodeLink, LINK_VERSION, LINK_WARN_CHARS } from '../src/core/link.ts';

const BUNDLE = '# bundle\nname: demo\nversion: 1.0.0\ndependencies:\n  apm:\n    - a/b\n';

test('constants', () => {
  assert.equal(LINK_VERSION, '1');
  assert.equal(LINK_WARN_CHARS, 8000);
});

test('round-trips a bundle string, with or without leading #', async () => {
  const frag = await encodeLink(BUNDLE);
  assert.deepEqual(await decodeLink(`#${frag}`), { ok: true, text: BUNDLE });
  assert.deepEqual(await decodeLink(frag), { ok: true, text: BUNDLE });
});

test('payload is base64url without padding', async () => {
  assert.match(await encodeLink(BUNDLE), /^b=1\.[A-Za-z0-9_-]+$/);
});

test('unknown version reports version', async () => {
  assert.deepEqual(await decodeLink('#b=2.xxx'), { ok: false, error: 'version' });
});

test('missing or foreign fragment reports none', async () => {
  assert.deepEqual(await decodeLink('#foo'), { ok: false, error: 'none' });
  assert.deepEqual(await decodeLink(''), { ok: false, error: 'none' });
  assert.deepEqual(await decodeLink('#'), { ok: false, error: 'none' });
});

test('truncated payload reports damaged instead of throwing', async () => {
  const frag = await encodeLink(BUNDLE.repeat(20));
  assert.deepEqual(await decodeLink(`#${frag.slice(0, -10)}`), { ok: false, error: 'damaged' });
});

test('garbage payloads report damaged', async () => {
  assert.deepEqual(await decodeLink('#b=1.'), { ok: false, error: 'damaged' });
  assert.deepEqual(await decodeLink('#b=1.!!!!'), { ok: false, error: 'damaged' });
  assert.deepEqual(await decodeLink('#b=1.AAAA'), { ok: false, error: 'damaged' });
});

test('non-ASCII text round-trips exactly', async () => {
  const text = 'name: Сервіс 🚀\n# коментар\n';
  assert.deepEqual(await decodeLink(`#${await encodeLink(text)}`), { ok: true, text });
});

test('a few hundred KB round-trips under the size cap', async () => {
  const lines = [];
  for (let i = 0, n = 0; n < 300_000; i++) {
    const line = `    - acme/pkg-${i}#v${i % 97}.${(i * 7919) % 1000}.0 # note ${(i * 104729).toString(36)}`;
    lines.push(line);
    n += line.length + 1;
  }
  const text = `name: big\nversion: 1.0.0\ndependencies:\n  apm:\n${lines.join('\n')}\n`;
  assert.ok(text.length > 300_000 && text.length < 1_048_576);
  assert.deepEqual(await decodeLink(await encodeLink(text)), { ok: true, text });
});

test('decompressed output above 1 MB reports too-large', async () => {
  const { LINK_MAX_BYTES } = await import('../src/core/link.ts');
  assert.equal(LINK_MAX_BYTES, 1_048_576);
  const frag = await encodeLink('name: x # padding padding padding\n'.repeat(60_000)); // ~2 MB
  assert.ok(frag.length < 20_000, `compressed to ${frag.length}`);
  assert.deepEqual(await decodeLink(frag), { ok: false, error: 'too-large' });
  const exact = 'a'.repeat(1_048_576);
  assert.deepEqual(await decodeLink(await encodeLink(exact)), { ok: true, text: exact });
  assert.deepEqual(await decodeLink(await encodeLink(exact + 'a')), { ok: false, error: 'too-large' });
});

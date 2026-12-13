// Share-link codec: bundle YAML text <-> URL fragment `b=1.<base64url(deflate-raw(utf8))>`.
// Pure text round-trip; runs in browsers and Node 20.12+ ('deflate-raw' in Compression/DecompressionStream
// landed in Node 20.12.0, nodejs/node#50097, see doc/changelogs/CHANGELOG_V20.md).

export const LINK_VERSION = '1';
export const LINK_WARN_CHARS = 8000;
/** Decompressed size cap: a small link must not inflate into a huge bundle (deflate bomb). */
export const LINK_MAX_BYTES = 1_048_576;

export type DecodeResult =
  | { ok: true; text: string }
  | { ok: false; error: 'none' | 'version' | 'damaged' | 'too-large' };

class TooLarge extends Error {}

/** Runs `input` through the stream; with `max`, stops reading and throws TooLarge once output exceeds it. */
async function pipe(format: 'compress' | 'decompress', input: Uint8Array, max = Infinity): Promise<Uint8Array> {
  const stream = format === 'compress'
    ? new CompressionStream('deflate-raw')
    : new DecompressionStream('deflate-raw');
  const writer = stream.writable.getWriter();
  // A broken stream can reject the writer side too; observe it so nothing goes unhandled.
  const written = writer.write(input as Uint8Array<ArrayBuffer>).then(() => writer.close());
  written.catch(() => {});
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    const reader = stream.readable.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.length;
      if (size > max) {
        await reader.cancel().catch(() => {});
        throw new TooLarge();
      }
    }
    await written;
  } catch (e) {
    await written.catch(() => {});
    throw e;
  }
  const out = new Uint8Array(size);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(s: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(s) || s.length % 4 === 1) throw new Error('bad base64url');
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function encodeLink(bundleYaml: string): Promise<string> {
  const packed = await pipe('compress', new TextEncoder().encode(bundleYaml));
  return `b=${LINK_VERSION}.${toBase64Url(packed)}`;
}

export async function decodeLink(hash: string): Promise<DecodeResult> {
  const frag = hash.startsWith('#') ? hash.slice(1) : hash;
  const m = /^b=([^.]*)\.(.*)$/s.exec(frag);
  if (!m) return { ok: false, error: 'none' };
  if (m[1] !== LINK_VERSION) return { ok: false, error: 'version' };
  try {
    const bytes = await pipe('decompress', fromBase64Url(m[2]), LINK_MAX_BYTES);
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return { ok: true, text };
  } catch (e) {
    return { ok: false, error: e instanceof TooLarge ? 'too-large' : 'damaged' };
  }
}

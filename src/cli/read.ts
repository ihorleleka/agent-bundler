import { readFile } from 'node:fs/promises';

/** Reads a source file, or all of stdin for `-`. */
export async function readInput(p: string): Promise<string> {
  if (p !== '-') return readFile(p, 'utf8');
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

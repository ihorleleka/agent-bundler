import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeLink } from '../src/core/link.ts';
import { assembleBundle, newBundle } from '../src/core/yaml-io.ts';
import { readSource } from '../src/cli/source.ts';

const bundle = { ...newBundle(), name: 'round-trip' };
const text = assembleBundle(bundle);
const never = async () => { throw new Error('must not read a file'); };

test('full link, bare b= and #b= all decode', async () => {
  const frag = await encodeLink(text);
  for (const input of [`https://ihorleleka.dev/forge/#${frag}`, frag, `#${frag}`]) {
    const r = await readSource(input, never);
    assert.equal(r.kind, 'link');
    assert.deepEqual(r.issues, []);
    assert.equal(r.bundle.name, 'round-trip');
  }
});

test('`-` reads stdin, which may hold a link (decoded) or bundle YAML', async () => {
  const frag = await encodeLink(text);
  const r = await readSource('-', async () => `  https://ihorleleka.dev/forge/#${frag}\n`);
  assert.equal(r.kind, 'link');
  assert.equal(r.bundle.name, 'round-trip');
  // pasted with the quotes from the copied command
  for (const q of ['"', "'"]) {
    const quoted = await readSource('-', async () => `${q}https://ihorleleka.dev/forge/#${frag}${q}\r\n`);
    assert.equal(quoted.bundle?.name, 'round-trip', q);
  }
  const y = await readSource('-', async () => text);
  assert.equal(y.kind, 'bundle');
  assert.equal(y.bundle.name, 'round-trip');
});

test('a link whose fragment was lost to the shell says so', async () => {
  const r = await readSource('https://ihorleleka.dev/forge/', never);
  assert.equal(r.kind, 'link');
  assert.equal(r.bundle, undefined);
  assert.match(r.issues[0].message, /^This link has no bundle in it/);
});

test('newer link version', async () => {
  const r = await readSource('b=9.xx', never);
  assert.match(r.issues[0].message, /newer Agent Bundler/);
});

test('damaged link', async () => {
  const r = await readSource('#b=1.!!', never);
  assert.equal(r.bundle, undefined);
  assert.match(r.issues[0].message, /damaged/i);
});

test('bundle file', async () => {
  const r = await readSource('x/.agentbundle.yaml', async () => text);
  assert.equal(r.kind, 'bundle');
  assert.equal(r.bundle.name, 'round-trip');
});

test('plain apm.yml becomes a one-repo bundle', async () => {
  const r = await readSource('proj/apm.yml', async () => 'name: svc\nversion: 1.0.0\n');
  assert.equal(r.kind, 'manifest');
  assert.equal(r.bundle.repos.length, 1);
  assert.equal(r.bundle.repos[0].path, '.');
  assert.equal(r.bundle.repos[0].name, 'svc');
});

test('manifest without a name takes the folder name', async () => {
  const r = await readSource('proj/apm.yml', async () => 'version: 1.0.0\n');
  assert.equal(r.bundle.repos[0].name, 'proj');
});

test('unreadable file is an issue', async () => {
  const r = await readSource('nope.yaml', async () => { throw new Error('ENOENT'); });
  assert.equal(r.bundle, undefined);
  assert.match(r.issues[0].message, /nope\.yaml/);
});

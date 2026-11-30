import test from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';

// Executable dependencies in privileged workflows must have immutable identities.
test('external workflow actions are pinned to immutable commits', () => {
  const directory = new URL('../.github/workflows/', import.meta.url);
  let checked = 0;
  for (const name of readdirSync(directory).filter(name => /\.ya?ml$/.test(name))) {
    const source = readFileSync(new URL(name, directory), 'utf8');
    for (const match of source.matchAll(/^\s*(?:-\s*)?uses:\s*([^\s#]+)/gm)) {
      const reference = match[1].replace(/^['"]|['"]$/g, '');
      if (reference.startsWith('./')) continue;
      if (reference.startsWith('docker://')) {
        assert.match(reference, /@sha256:[a-f0-9]{64}$/, `${name}: immutable container digest required`);
      } else {
        assert.match(reference, /^[^@]+@[a-f0-9]{40}$/, `${name}: immutable action commit required for ${reference}`);
      }
      checked++;
    }
  }
  assert.ok(checked > 0, 'expected external workflow actions');
});

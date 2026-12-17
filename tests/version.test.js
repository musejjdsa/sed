// The UI version (src/version.js) and package.json must never drift:
// bump both together when cutting a release.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { RELEASE_URL, VERSION } from '../src/version.js';

test('package.json version matches src/version.js', () => {
  const packageJson = JSON.parse(readFileSync(
    fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8',
  ));
  assert.equal(packageJson.version, VERSION);
  assert.match(VERSION, /^\d+\.\d+\.\d+$/);
  assert.equal(
    RELEASE_URL,
    `https://github.com/musejjdsa/sed/releases/tag/v${VERSION}`,
  );
});

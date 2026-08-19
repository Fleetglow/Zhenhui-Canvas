import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, 'build-tokens.mjs'), 'utf8');

assert.match(
  source,
  /LOCAL_TOKENS_DIR\s*=\s*path\.join\(OUTPUT_DIR,\s*'tokens',\s*'figma'\)/,
  'token builder should define a project-local Figma token source directory'
);

assert.match(
  source,
  /process\.env\.FIGMA_TOKENS_DIR\s*\|\|\s*LOCAL_TOKENS_DIR/,
  'token builder should default to the project-local token source, with env override only'
);

assert.doesNotMatch(
  source,
  /F:\/Users\/Desktop|E:\/Users\/Desktop/,
  'token builder should not depend on desktop export paths'
);

console.log('token source is project-local');

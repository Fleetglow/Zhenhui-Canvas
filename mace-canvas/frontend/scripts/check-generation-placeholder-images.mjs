import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, '..', 'src', 'NodeManager.js'), 'utf8');

assert.match(source, /const GENERATION_PLACEHOLDER_IMAGES = \[[\s\S]*?generated-placeholders\/1\.jpg[\s\S]*?generated-placeholders\/5\.jpg[\s\S]*?\]/);
assert.match(source, /setGenerationPreview\(id, value\)[\s\S]*?url: status === 'success'/);
assert.match(source, /data\.results = Array\.from\([\s\S]*?url: GENERATION_PLACEHOLDER_IMAGES\[index % GENERATION_PLACEHOLDER_IMAGES\.length\]/);

console.log('generation success placeholder images are wired');

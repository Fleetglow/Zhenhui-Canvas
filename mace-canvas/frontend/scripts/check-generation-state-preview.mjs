import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, '..', 'src', 'NodeManager.js'), 'utf8');

assert.match(source, /import\.meta\.env\.DEV[\s\S]*?renderGenerationParamGroup\(node, 'preview'/);
assert.match(source, /空闲[\s\S]*?生成中[\s\S]*?单图成功[\s\S]*?多图成功[\s\S]*?单图失败[\s\S]*?多图混合/);
assert.match(source, /setGenerationPreview\(id, value\)[\s\S]*?data\.status[\s\S]*?data\.results[\s\S]*?refreshGenerationNode\(node\)/);
assert.match(source, /option\('previewState'/);

console.log('generation state preview is wired');

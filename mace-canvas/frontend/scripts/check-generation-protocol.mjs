import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, '..', 'src', 'NodeManager.js'), 'utf8');
const runGeneration = source.match(/  async runGeneration\(id\) \{[\s\S]*?\n  \}/)?.[0] ?? '';
const runTextGeneration = source.match(/  async runTextGeneration\(id\) \{[\s\S]*?\n  \}/)?.[0] ?? '';
const resolveAutomaticRatio = source.match(/  async resolveAutomaticGenerationRatio\(node\) \{[\s\S]*?\n  \}/)?.[0] ?? '';
const restoreNodes = source.match(/  restoreNodes\(savedNodes = \[\]\) \{[\s\S]*?\n  \}/)?.[0] ?? '';

assert.match(runGeneration, /fetch\('\/api\/generate\/image'/);
assert.match(runGeneration, /platformId:\s*data\.platformId/);
assert.match(runGeneration, /model:\s*data\.model/);
assert.match(runGeneration, /prompt:\s*snapshot\.prompt/);
assert.match(runGeneration, /count:\s*Number\(data\.count\)/);
assert.match(runGeneration, /width:\s*Number\(data\.customWidth\)/);
assert.match(runGeneration, /height:\s*Number\(data\.customHeight\)/);
assert.match(runGeneration, /quality:\s*data\.quality/);
assert.match(runGeneration, /referenceImages:\s*snapshot\.refs\.map\(\(ref\) => ref\.url\)/);
assert.match(runGeneration, /AbortController/);
assert.match(runGeneration, /controller = new AbortController\(\)[\s\S]*?generationTimers\.set\(id, \{ controller, interval: null \}\)[\s\S]*?await this\.resolveAutomaticGenerationRatio\(node\)[\s\S]*?controller\.signal\.aborted[\s\S]*?generationTimers\.get\(id\)\?\.controller !== controller/);
assert.match(runGeneration, /const automaticRatio = await this\.resolveAutomaticGenerationRatio\(node\)[\s\S]*?generationTimers\.get\(id\)\?\.controller !== controller[\s\S]*?if \(automaticRatio\)[\s\S]*?automaticRatioWidth = automaticRatio\.width[\s\S]*?calculateGenerationSize\(node\)/);
assert.match(runGeneration, /controller\?\.signal\.aborted[\s\S]*?generationTimers\.get\(id\)\?\.controller !== controller[\s\S]*?!this\.nodes\.has\(id\)/);
assert.doesNotMatch(runGeneration, /apiKey|baseURL|apiConfig/);
assert.match(runTextGeneration, /fetch\('\/api\/generate\/text'/);
assert.match(runTextGeneration, /platformId:\s*node\.data\.platformId/);
assert.match(runTextGeneration, /model:\s*node\.data\.model/);
assert.match(runTextGeneration, /prompt/);
assert.doesNotMatch(runTextGeneration, /apiKey|baseURL|apiConfig/);
assert.match(source, /this\.runTextGeneration\(id\)/);
assert.match(source, /const platformOptions = this\.platformsForKind\('text'\)/);
assert.match(source, /const platforms = this\.platformsForKind\('image'\)/);
assert.match(resolveAutomaticRatio, /return resolveAutomaticRatio\(this\.getGenerationPrompt\(node\), images\)/);
assert.doesNotMatch(resolveAutomaticRatio, /automaticRatioWidth|automaticRatioHeight|calculateGenerationSize/);
assert.match(restoreNodes, /Array\.from\(this\.generationTimers\.keys\(\)\)\.forEach\(\(id\) => this\.clearGenerationTimer\(id\)\)/);

console.log('image generation frontend protocol is wired without provider credentials');

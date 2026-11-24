import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  createPromptTemplateState,
  duplicateTemplate,
  filterTemplates,
  restorePromptTemplateState,
  saveTemplate,
  toggleTemplateFavorite,
} from '../src/promptTemplateState.js';

const inspirationPage = await readFile(new URL('../src/inspiration-page.js', import.meta.url), 'utf8');
const inspirationCss = await readFile(new URL('../src/inspiration-page.css', import.meta.url), 'utf8');

function localFunction(name) {
  const start = inspirationPage.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} exists`);
  const end = inspirationPage.indexOf('\n}', start) + 2;
  return new Function(`return (${inspirationPage.slice(start, end)});`)();
}

test('prompt template state supports favorite, source defaults, filtering, and duplication', () => {
  const restored = restorePromptTemplateState({
    version: 1,
    groups: [{ id: 'group-default', name: '默认', isDefault: true, order: 0 }],
    templates: [
      { id: 'template-100', name: '官方案例', groupId: 'group-default', content: '赛博霓虹', updatedAt: 10, favorite: true, source: 'official' },
      { id: 'template-101', name: '旧版自定义', groupId: 'group-default', content: '水彩森林', updatedAt: 20 },
    ],
  });

  assert.equal(restored.templates[0].favorite, true);
  assert.equal(restored.templates[0].source, 'official');
  assert.equal(restored.templates[1].favorite, false);
  assert.equal(restored.templates[1].source, '');

  assert.deepEqual(
    filterTemplates(restored, { favoriteOnly: true }).map((item) => item.id),
    ['template-100'],
  );
  assert.deepEqual(
    filterTemplates(restored, { source: 'custom' }).map((item) => item.id),
    ['template-101'],
  );
  assert.deepEqual(
    filterTemplates(restored, { source: 'official', query: '霓虹' }).map((item) => item.id),
    ['template-100'],
  );

  toggleTemplateFavorite(restored, 'template-101');
  assert.equal(restored.templates[1].favorite, true);

  const created = saveTemplate(restored, { name: '新模板', groupId: 'group-default', content: '极简海报' });
  assert.equal(created.favorite, false);
  assert.equal(created.source, 'custom');

  const copy = duplicateTemplate(restored, 'template-100');
  assert.equal(copy.favorite, false);
  assert.equal(copy.source, 'custom');
});

test('inspiration editableDraft keeps composer settings and omits runtime fields', () => {
  const editableDraft = localFunction('editableDraft');
  const draft = editableDraft({
    prompt: '海报设计',
    mode: 'agent',
    platformId: 'p1',
    model: 'img-1',
    textPlatformId: 'tp1',
    textModel: 'txt-1',
    skillId: 'sk1',
    attachments: [{ id: 'a1' }],
    imageSpec: { ratio: '3:4', resolution: '2K' },
    agentSpec: { ratio: '16:9', resolution: '1K', extra: 'ignore' },
    clientTasks: { stale: true },
  });

  assert.equal(draft.prompt, '海报设计');
  assert.equal(draft.skillId, 'sk1');
  assert.deepEqual(draft.imageSpec, { resolution: '2K', ratio: '3:4' });
  assert.deepEqual(draft.agentSpec, { resolution: '1K', ratio: '16:9' });
  assert.equal(draft.attachments, undefined);
  assert.equal(draft.clientTasks, undefined);
});

test('inspiration submit preserves created conversation, caches uploads, and isolates post-submit cleanup', () => {
  assert.match(inspirationPage, /targetConversationId\s*=\s*created\.id/);
  assert.match(inspirationPage, /pending\.uploads\s*\|\|=\s*new Map\(\)/);
  assert.match(inspirationPage, /navigating\s*=\s*true;/);
  assert.match(inspirationPage, /try\s*\{\s*await store\.save\([\s\S]*?\}\s*catch\s*\{\}/);
  assert.match(inspirationPage, /try\s*\{\s*await store\.dispose\(\);\s*\}\s*catch\s*\{\}[\s\S]*location\.hash\s*=\s*'#\/chat'/);
});

test('inspiration favorite persistence serializes queue and prevents stale load/event overwrite', () => {
  assert.match(inspirationPage, /origin:\s*'inspiration'/);
  assert.match(inspirationPage, /if\s*\(!active\s*\|\|\s*event\.detail\?\.origin\s*===\s*'inspiration'\)\s*return;/);
  assert.match(inspirationPage, /if\s*\(templatePersistPending\s*>\s*0\)\s*return;/);
  assert.match(inspirationPage, /if\s*\(!active\s*\|\|\s*seqAtStart\s*!==\s*templatePersistSeq\)\s*return;/);
  assert.match(inspirationCss, /@media\s*\(max-width:\s*480px\)[\s\S]*\.inspiration-projects\s+\.inspiration-projects-error\s*\{\s*grid-column:\s*auto;/);
});

test('createPromptTemplateState initializes empty templates with default group', () => {
  const state = createPromptTemplateState();
  assert.equal(state.groups.length, 1);
  assert.equal(state.templates.length, 0);
});

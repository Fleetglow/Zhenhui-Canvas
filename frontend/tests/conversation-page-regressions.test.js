import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const page = await readFile(new URL('../src/conversation-page.js', import.meta.url), 'utf8');
const panel = await readFile(new URL('../src/AgentPanel.js', import.meta.url), 'utf8');
const css = await readFile(new URL('../src/agent-panel.css', import.meta.url), 'utf8');
// Execute page-local pure functions without importing browser-only SVG dependencies.
function localFunction(name, bindings = {}) {
  const start = page.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} exists`);
  const end = page.indexOf('\n  }', start) + 4;
  return new Function(...Object.keys(bindings), `return (${page.slice(start, end)});`)(...Object.values(bindings));
}
const normalizeConversationAttachments = items => items;

test('composer reads and writes editable fields only, preserving model settings', () => {
  const editableDraft = localFunction('editableDraft');
  const bindings = { editableDraft, normalizeConversationAttachments, pendingFiles: new Map(), initializedConversations: new Set(['chat']) };
  const value = { prompt: 'poster', model: 'm', textModel: 't', imageCandidates: [{ model: 'i' }], attachments: [], mode: 'agent', clientTasks: { stale: {} }, jobIds: ['stale'], contextMeta: { version: 1 } };
  const read = localFunction('draftValue', bindings)({ id: 'chat', draft: value, mode: 'agent', attachments: [] });
  const saved = localFunction('persistedDraft', bindings)(value);
  for (const draft of [read, saved.draft]) {
    assert.equal(draft.prompt, 'poster'); assert.equal(draft.model, 'm');
    assert.equal(draft.clientTasks, undefined); assert.equal(draft.jobIds, undefined); assert.equal(draft.contextMeta, undefined);
  }
  assert.deepEqual(saved.draft.imageCandidates, [{ model: 'i' }]);
  assert.deepEqual(localFunction('draftValue', bindings)({ id: 'other', draft: value, attachments: [] }).attachments, []);
  assert.equal(localFunction('draftValue', bindings)({ id: 'other', draft: value }).clientTasks, undefined);
});

test('search highlighting keeps nonmatching children from an already matched group', () => {
  const block = { dataset: { group: 'parent' }, matches: () => false, querySelector: () => null, removed: false, remove() { this.removed = true; } };
  const records = { children: [block], append() {} };
  const document = { createTreeWalker: () => ({ nextNode: () => null }), createElement: () => ({ dataset: {}, setAttribute() {}, append() {} }) };
  localFunction('filterSearchResults', { records, document, NodeFilter: { SHOW_TEXT: 4 } })('poster');
  assert.equal(block.removed, false);
});

test('assistant context token estimate is not rendered', () => {
  assert.doesNotMatch(page, /agentContextLabel|conversation-context-meta/);
});

test('canvas agent generating placeholder uses boxes and a separate model label', () => {
  assert.match(panel, /loading\.innerHTML\s*=\s*'[^']*generation-loader-boxes/);
  assert.match(panel, /loading\.querySelector\("\.agent-result-generating-label"\)/);
  assert.match(css, /\.agent-result-generating\s+\.generation-loader-boxes/);
});

test('image footer omits errors already visible in failed slots but preserves different errors', () => {
  const imageFooterError = localFunction('imageFooterError');
  const record = { error: 'failed', failed: [{ index: 0, reason: 'failed' }] };
  assert.equal(imageFooterError(record, [undefined], false), '');
  assert.equal(imageFooterError({ ...record, error: 'different' }, [undefined], false), 'different');
  assert.equal(imageFooterError(record, [{ url: 'ok' }], false), 'failed');
  assert.equal(imageFooterError(record, [undefined], true), 'failed');
});

test('parent assistant and children remain one searchable paginated group', () => {
  const groupedBlocks = localFunction('groupedBlocks');
  const blocks = [
    { kind: 'message', record: { id: 'user', jobId: 'agent', role: 'user' }, time: 9 },
    { kind: 'message', record: { id: 'parent', jobId: 'agent', role: 'assistant' }, time: 10 },
    { kind: 'image', record: { id: 'normal' }, time: 20 },
    { kind: 'image', record: { id: 'child2', parentJobId: 'agent' }, time: 40 },
    { kind: 'image', record: { id: 'child1', parentJobId: 'agent' }, time: 30 },
    { kind: 'image', record: { id: 'missing-parent', parentJobId: 'missing' }, time: 50 },
  ];
  const groups = groupedBlocks(blocks);
  assert.deepEqual(groups.map(group => group.map(block => block.record.id)), [['user'], ['parent', 'child1', 'child2'], ['normal'], ['missing-parent']]);
  const matching = groups.filter(group => group.some(block => block.record.id === 'child1'));
  assert.deepEqual(matching.slice(-1).flat().map(block => block.record.id), ['parent', 'child1', 'child2']);
  assert.deepEqual(groups.slice(-2).flat().map(block => block.record.id), ['normal', 'missing-parent']);
});

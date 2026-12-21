import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { STORAGE_KEYS } from '../src/storageKeys.js';
import { readInspirationBackup, readLocalFavorites, restoreInspirationBackup, writeLocalFavorites } from '../src/inspiration-preferences.js';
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

function localFunction(name, bindings = {}) {
  const start = inspirationPage.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} exists`);
  const end = inspirationPage.indexOf('\n}', start) + 2;
  return new Function(...Object.keys(bindings), `return (${inspirationPage.slice(start, end)});`)(...Object.values(bindings));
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

test('inspiration forwards the first prompt when creating a conversation', async () => {
  const start = inspirationPage.indexOf('async onSubmit(value, options = {})');
  const end = inspirationPage.indexOf('\n    },', start);
  assert.ok(start >= 0 && end > start);
  const prompts = [];
  const makeSubmit = new Function('store', 'updateComposerBusy', 'hideNotice',     'let active = false, submitting = false, uploading = false, targetConversationId = "new";' +
    'return ({' + inspirationPage.slice(start, end) + '}}).onSubmit;');
  const submit = makeSubmit({ create: async prompt => { prompts.push(prompt); return { id: 'chat' }; } }, () => {}, () => {});
  await submit({ prompt: '春季新品海报', mode: 'image', platformId: 'p', model: 'm' });
  assert.deepEqual(prompts, ['春季新品海报']);
});

test('external favorites round-trip without losing previously saved favorites', () => {
  const key = STORAGE_KEYS.inspirationFavorites;
  const values = new Map([[key, JSON.stringify({ builtin: ['leader-image:old'], skills: ['legacy-skill'] })]]);
  const storage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) };
  const favorites = readLocalFavorites(storage);
  favorites.builtin.add('leader-image:new');
  writeLocalFavorites(favorites, storage);
  assert.deepEqual(readLocalFavorites(storage), { builtin: new Set(['leader-image:old', 'leader-image:new']), skills: new Set(['legacy-skill']) });
});

test('inspiration backup sends browser preferences and restores them only from a successful import', async () => {
  const settings = await readFile(new URL('../src/SettingsPanel.js', import.meta.url), 'utf8');
  const stored = new Map([
    [STORAGE_KEYS.inspirationFavorites, JSON.stringify({ builtin: ['site:old'], skills: [] })],
    [STORAGE_KEYS.inspirationHiddenSource, 'legacy-source'],
  ]);
  const storage = {
    getItem: key => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, value),
  };
  const requests = [];
  let result = { success: true, path: 'backup.zip' };
  let status = 200;
  let headers = new Headers();
  const methods = settings.slice(settings.indexOf('  confirmStorageAction('), settings.indexOf('  async loadApiSettings()'));
  const makePanel = new Function('fetch', 'readInspirationBackup', 'restoreInspirationBackup', `return new (class {${methods}})()`);
  const panel = makePanel(async (url, options) => {
    requests.push({ url, options });
    return { ok: status === 200, status, headers, json: async () => result };
  }, () => readInspirationBackup(storage), data => restoreInspirationBackup(data, storage));
  Object.assign(panel, {
    storageExportConfig: true, storageExportProject: false,
    storageImportConfig: true, storageImportProject: false,
    render() {}, reloadProject() {},
  });
  const backupPassword = ' 中文备份密码用于回归测试 ';
  const passwordInput = { value: '', focus() {} };
  const confirmationInput = { value: '', focus() {} };
  const error = { hidden: true, textContent: '' };
  const fields = {
    '[data-backup-password]': passwordInput,
    '[data-backup-password-confirmation]': confirmationInput,
    '.settings-storage-password-error': error,
  };
  const form = { querySelector: selector => fields[selector] };
  panel.storageConfirmation = { action: 'export' };
  for (const [password, confirmation] of [['短密码', '短密码'], ['甲'.repeat(129), '甲'.repeat(129)], ['　'.repeat(6), '　'.repeat(6)], [backupPassword, backupPassword.trim()]]) {
    passwordInput.value = password;
    confirmationInput.value = confirmation;
    panel.confirmStorageAction(form);
    assert.equal(requests.length, 0);
    assert.equal(error.hidden, false);
  }
  passwordInput.value = confirmationInput.value = backupPassword;
  const exportRequest = panel.confirmStorageAction(form);
  panel.confirmStorageAction(form);
  assert.equal(requests.length, 1);
  await exportRequest;
  assert.deepEqual(JSON.parse(requests[0].options.body ?? 'null'), {
    inspiration: { favorites: { builtin: ['site:old'], skills: [] }, sources: [{ id: 'legacy-source', enabled: false }] },
    backupPassword,
  });
  assert.equal(requests[0].url, '/api/storage/export?includeConfig=true&includeProject=false');
  panel.storageExportConfig = false;
  panel.storageExportProject = true;
  await panel.exportStorage();
  assert.equal(requests[1].options.body, undefined);

  const favorites = { builtin: ['site:new'], skills: ['legacy-skill'] };
  const sources = [{ id: 'first', name: '收藏来源', enabled: false }, { id: 'second', enabled: true }];
  const unchanged = [...stored];
  const file = new Blob();
  status = 500;
  result = { imported: { config: true }, inspiration: { favorites, sources } };
  await panel.importStorage(file);
  assert.deepEqual([...stored], unchanged);
  assert.equal(panel.storageConfirmation, null);
  assert.equal(requests[2].options.headers['X-Backup-Password'], undefined);

  status = 400;
  headers = new Headers({ 'X-Backup-Password-Required': '1' });
  result = { detail: '备份密码不正确' };
  await panel.importStorage(file, backupPassword);
  assert.deepEqual(panel.storageConfirmation, { action: 'import', error: result.detail });
  assert.equal(panel.storageFile, file);
  assert.equal(panel.storageBusy, false);
  assert.equal(requests[3].url, '/api/storage/import?includeConfig=true&includeProject=false');
  assert.equal(requests[3].options.body, file);
  assert.equal(requests[3].options.headers['X-Backup-Password'], Buffer.from(backupPassword, 'utf8').toString('base64'));
  assert.deepEqual([...stored], unchanged);

  status = 200;
  result = { imported: { config: true } };
  passwordInput.value = '';
  await panel.confirmStorageAction(form);
  assert.equal(panel.storageConfirmation, null);
  assert.equal(panel.storageFile, null);
  assert.equal(requests[4].options.body, file);
  assert.equal(requests[4].options.headers['X-Backup-Password'], undefined);
  assert.deepEqual([...stored], unchanged);
  panel.storageBusy = false; // 浏览器刷新后会重新创建面板。
  result = { imported: { config: true }, inspiration: { favorites, sources } };
  await panel.importStorage(file, backupPassword);
  assert.deepEqual(JSON.parse(stored.get(STORAGE_KEYS.inspirationFavorites)), favorites);
  assert.deepEqual(JSON.parse(stored.get(STORAGE_KEYS.inspirationSourcePreferences)), sources);
});

test('closing settings discards an import password prompt that arrives after reopening', async () => {
  const source = await readFile(new URL('../src/SettingsPanel.js', import.meta.url), 'utf8');
  const importer = source.slice(source.indexOf('  async importStorage('), source.indexOf('  async loadApiSettings()'));
  const lifecycle = source.slice(source.indexOf('  open(trigger) {'), source.indexOf('  closeModelSelector() {'));
  const makePanel = new Function('fetch', 'document', 'loadGeneralSettings', `return new (class {${importer}${lifecycle}})()`);
  let respond;
  const panel = makePanel(() => new Promise(resolve => { respond = resolve; }), {}, async () => {});
  const classes = new Set();
  const noop = () => {};
  Object.assign(panel, {
    root: { classList: { add: name => classes.add(name), remove: name => classes.delete(name), contains: name => classes.has(name) }, querySelector: noop },
    storageImportConfig: true, storageFile: null, storageConfirmation: null, storageSession: 0,
    render: noop, loadApiSettings: noop, closePreferenceMenu: noop, pendingModelPreferences: {},
    cancelApiVerification: noop, cancelFetch: noop, closeSupplierEditor: noop, closeModelSelector: noop,
  });
  panel.open();
  const pending = panel.importStorage(new Blob(), '测试用备份密码');
  panel.close(true);
  panel.open();
  respond({
    ok: false, status: 400, headers: new Headers({ 'X-Backup-Password-Required': '1' }),
    json: async () => ({ detail: '备份密码不正确' }),
  });
  await pending;
  assert.equal(panel.storageConfirmation, null);
  assert.equal(panel.storageFile, null);
  assert.equal(panel.storageBusy, false);
});

test('inspiration project errors fit in the mobile layout', () => {
  assert.match(inspirationCss, /@media\s*\(max-width:\s*480px\)[\s\S]*\.inspiration-projects\s+\.inspiration-projects-error\s*\{\s*grid-column:\s*auto;/);
});

test('canvas inspiration import keeps its retry link after a failed save and never duplicates a recovered send', async () => {
  const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const start = source.indexOf('async function importInspiration(url)');
  const end = source.indexOf('\nfunction openHistoryAsset(', start);
  assert.ok(start >= 0 && end > start);
  const location = new URL('https://example.test/canvas.html?projectId=p&inspiration=leader-image%3Aitem&inspirationImage=2&inspirationVersion=17&inspirationImport=send-1');
  const calls = [];
  const writes = [];
  const errors = [];
  const nodes = new Map();
  const manager = {
    nodes,
    createNode(type, x, y) {
      const id = nodes.size + 1;
      nodes.set(id, { type, x, y, w: 100, h: 100, data: {} });
      return id;
    },
    prepareGenerationImageFile: async (file, persist) => {
      assert.equal(persist, false);
      return { width: 100, height: 100, name: file.name };
    },
    getIdleGenerationSize: () => ({ width: 100, height: 100 }),
    setGenerationNodeImage() {},
  };
  let saved = false;
  const state = {
    projectId: 'p', nodeManager: manager, position: { x: 0, y: 0 }, scale: 1,
    app: { canvas: { getBoundingClientRect: () => ({ width: 1000, height: 800 }) } },
  };
  const bindings = {
    state, location, projectReady: true, STORAGE_KEYS,
    localStorage: { setItem() {}, removeItem() {} },
    window: { history: { replaceState: (_, __, href) => { location.href = href; } } },
    fetch: async (url) => {
      calls.push(url);
      return url.includes('/prompt/') ? new Response(null, { status: 404 })
        : new Response('image', { headers: { 'Content-Type': 'image/webp' } });
    },
    persistAsset: async (file, kind, name) => {
      writes.push({ kind, name, size: file.size });
      return '/api/assets/imported.webp';
    },
    saveProject: async () => saved,
    createSingleNodeAt: (...args) => manager.createNode(...args),
    beginCanvasHistoryBatch() {}, endCanvasHistoryBatch() {}, updateTransform() {},
    IMPORTED_NODE_GAP: 40, DEFAULT_NODE_WIDTH: 240, NODE_H: 200,
    errorHandler: { show: (message) => errors.push(message) },
  };
  const run = new Function(...Object.keys(bindings), `
    let pendingInspiration = Promise.resolve();
    const inspirationImports = new Map();
    const scheduledInspiration = new Set();
    ${source.slice(start, end)}
    return () => { queueInspirationImport(); return pendingInspiration; };
  `);
  await run(...Object.values(bindings))();
  assert.equal(nodes.size, 1, 'missing prompt imports only the image');
  assert.match(location.href, /inspirationImport=send-1/);
  assert.match(errors[0], /未确认导入已保存/);
  assert.deepEqual(calls, [
    '/api/inspiration/preview/leader-image%3Aitem?v=17&image=2',
    '/api/inspiration/prompt/leader-image%3Aitem?v=17',
  ]);
  saved = true;
  await run(...Object.values(bindings))();
  assert.equal(nodes.size, 1, 'a restored, already imported send is not inserted again');
  assert.equal(calls.length, 2);
  assert.deepEqual(writes, [{ kind: 'input', name: '灵感成品图.webp', size: 5 }]);
  assert.equal(location.href, 'https://example.test/canvas.html?projectId=p');
});

test('canvas only queues inspiration for the original project and restores queued deliveries after reopening', async () => {
  const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const storage = new Map();
  const calls = [];
  const notices = [];
  const start = source.indexOf('const inspirationParams =');
  const end = source.indexOf('\nfunction openHistoryAsset(', start);
  const open = new Function('storage', 'calls', 'notices', 'location', 'projectReady', 'STORAGE_KEYS', `
    const inspirationImports = new Map();
    const scheduledInspiration = new Set();
    let pendingInspiration = Promise.resolve();
    const state = { projectId: 'current' };
    const localStorage = {
      get length() { return storage.size; }, key: (index) => [...storage.keys()][index],
      getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value), removeItem: (key) => storage.delete(key),
    };
    const errorHandler = { show: (message) => notices.push(message) };
    const window = { history: { replaceState: (_, __, href) => { location.href = href; } } };
    const importInspiration = (url) => { calls.push(url.searchParams.get('inspiration')); };
    ${source.slice(start, end)}
    return () => { queueInspirationImport(); return pendingInspiration; };
  `);
  const revisit = (url, ready) => open(storage, calls, notices, new URL(url), ready, STORAGE_KEYS)();
  const base = 'https://example.test/canvas.html';
  await revisit(`${base}?projectId=deleted&inspiration=wrong&inspirationImport=send-wrong`, true);
  assert.deepEqual(calls, []);
  assert.match(notices[0], /画布/);
  await revisit(`${base}?projectId=current&inspiration=right&inspirationImport=send-right`, false);
  assert.deepEqual(calls, []);
  await revisit(`${base}?projectId=current`, true);
  assert.deepEqual(calls, ['right']);
});

test('createPromptTemplateState initializes empty templates with default group', () => {
  const state = createPromptTemplateState();
  assert.equal(state.groups.length, 1);
  assert.equal(state.templates.length, 0);
});

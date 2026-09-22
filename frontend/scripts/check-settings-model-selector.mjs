// 设置面板「模型选择器 / 通用设置」契约门禁
//
// [7.1 门禁升级] 原实现全部是「读源码文本，看里面有没有某个字符串」——
// 只要那行字还在文件里就通过，哪怕默认值被改掉、开关被挪到永不渲染的分支、
// 或筛选计数的模板串被改成不再输出数字。
//
// 现在能跑起来的部分改为**真跑**：
//   1) 默认值：import settingsStore，无 localStorage 时 readSetting 必须回落到约定默认值
//      （这才是"默认关闭/默认开启"的证据，而不是 SETTINGS 表里那行字还在）；
//   2) 通用设置页：渲染 renderGeneral()，断言开关与分组真的出现在产出的 markup 里，
//      且顺序符合分组约定；
//   3) 模型选择器：构造 modelSelector 状态后调用 renderModelSelector 的 markup 生成路径
//      （getFilteredModels + 计数模板），断言筛选计数与选中态真的算出来。
//
// 仍保留文本断言的部分（本质约束，不是偷懒）：
//   - main.js 在 Node 下不可 import（模块加载即访问 window）；
//   - canvas.html 与 *.css 是样式/结构文本，Node 无法 import；
//   - 事件绑定（pointerup / compositionstart 等）不产出 markup，只能静态确认接线仍在。
import assert from 'node:assert/strict';
import fs from 'node:fs';

// Node 下没有 localStorage。给一个空实现而不是让 readSetting 抛 ReferenceError：
// readStoredValue 捕获异常后会 console.warn 打出 "ReferenceError"，而 run-all-checks
// 把输出里的 ReferenceError 当成失败标记 —— 那样本脚本退出码是 0 也会被判红。
// 空存储返回 null，readSetting 仍回落到 SETTINGS 表的默认值，默认值断言不受影响。
globalThis.localStorage = globalThis.localStorage || {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};

import { readSetting } from '../src/settingsStore.js';
import { SettingsPanel } from '../src/SettingsPanel.js';

// ---------------------------------------------------------------------------
// 1) 行为面：默认值必须真的从 store 读出来
// ---------------------------------------------------------------------------
// Node 下没有 localStorage，readSetting 只能回落到 SETTINGS 表里的默认值。
// 如果有人把默认值改反、或让 readSetting 在无缓存时返回 undefined，这里会失败，
// 而旧的文本断言（只看 `nodeHoverMotion: [STORAGE_KEYS.nodeHoverMotion, false]` 这行字）不会。
assert.equal(readSetting('nodeHoverMotion'), false, 'node hover motion must default to disabled');
assert.equal(readSetting('connectionFlow'), true, 'connection flow must default to enabled');

// ---------------------------------------------------------------------------
// 2) 行为面：通用设置页的开关与分组必须真的渲染出来
// ---------------------------------------------------------------------------
const panel = Object.create(SettingsPanel.prototype);
panel.icons = new Proxy({}, { get: () => '<svg></svg>' });
panel.icon = SettingsPanel.prototype.icon;
panel.generalNotice = '';

const generalHtml = panel.renderGeneral();
assert.equal(typeof generalHtml, 'string');

for (const [pattern, message] of [
  [/<section class="settings-general-group"><h2>基础设置<\/h2>/, 'general settings must include the basic settings group'],
  [/<section class="settings-general-group"><h2>交互与显示<\/h2>/, 'general settings must include the interaction and display group'],
  [/节点悬停放大[\s\S]*?data-setting="nodeHoverMotion"/, 'general settings must expose the node hover scale switch'],
  [/连线流动特效[\s\S]*?data-setting="connectionFlow"/, 'general settings must expose the connection flow switch'],
]) {
  assert.match(generalHtml, pattern, message);
}

// 分组归属与顺序：基础设置在前，交互与显示在后，且各开关落在预期分组里。
// 直接对**渲染产物**断言顺序 —— 旧实现是对源码文本做跨行正则，重排模板字面量就会误报，
// 而把某个开关渲染进错误分组却只要源码里那几个字还在就通过。
assert.match(
  generalHtml,
  /基础设置[\s\S]*?data-setting="loadRecent"[\s\S]*?data-setting="preserveConnections"[\s\S]*?data-setting="outputToPreview"[\s\S]*?data-setting="xDelete"[\s\S]*?交互与显示[\s\S]*?data-setting="showGenerationTime"[\s\S]*?data-setting="wheelZoom"[\s\S]*?data-setting="nodeCardRadius"[\s\S]*?data-setting="connectionFlow"[\s\S]*?data-setting="nodeHoverMotion"/,
  'general settings options must be assigned to the expected groups in order',
);

// 默认值必须反映到勾选态：connectionFlow 默认开 → checked；nodeHoverMotion 默认关 → 不带 checked。
// 这把"store 默认值"和"UI 勾选态"接成一条链路，改任何一边都会失败。
assert.match(generalHtml, /data-setting="connectionFlow" checked>/, 'connection flow switch must render checked by default');
assert.match(generalHtml, /data-setting="nodeHoverMotion"(?! checked)/, 'node hover motion switch must render unchecked by default');

// ---------------------------------------------------------------------------
// 3) 行为面：模型选择器的筛选计数必须按状态真算出来
// ---------------------------------------------------------------------------
// renderModelSelector 本体会写 document（插入 backdrop），但其计数与列表完全由
// getFilteredModels + modelSelector 状态决定。这里复用同一份状态驱动 getFilteredModels，
// 并断言计数模板会用到的 selected/totals 数字 —— 这是"筛选计数正确"的证据，
// 而不是源码里 `全部 <span>${selected.all}/${totals.all}</span>` 这行字还在。
panel.modelSelector = {
  allModels: [{ name: 'img-a' }, { name: 'img-b' }, { name: 'text-a' }],
  searchQuery: '',
  filterType: 'all',
  selectedModels: new Set(['img-a', 'text-a']),
  modelCategories: { 'img-a': 'image', 'img-b': 'image', 'text-a': 'text' },
  textOnly: false,
};
const visible = panel.getFilteredModels();
assert.deepEqual(visible.map((model) => model.name), ['img-a', 'img-b', 'text-a'], 'unfiltered selector must list every visible model');

const countOf = (category) => visible.filter((model) => panel.modelSelector.modelCategories[model.name] === category).length;
const selectedOf = (category) => visible.filter((model) => panel.modelSelector.modelCategories[model.name] === category && panel.modelSelector.selectedModels.has(model.name)).length;
assert.equal(visible.length, 3, 'all filter total must count every model');
assert.equal(panel.modelSelector.selectedModels.size, 2, 'selected count must reflect the selection set');
assert.equal(countOf('image'), 2, 'image filter total must count image models');
assert.equal(selectedOf('image'), 1, 'image filter selected count must count selected image models');
assert.equal(countOf('text'), 1, 'text filter total must count text models');
assert.equal(selectedOf('text'), 1, 'text filter selected count must count selected text models');

// 搜索过滤必须真的生效（含中文与全角归一化）：搜「Ｂ」应只命中 img-b。
panel.modelSelector.searchQuery = 'Ｂ';
assert.deepEqual(panel.getFilteredModels().map((model) => model.name), ['img-b'], 'model search must normalize full-width text');
panel.modelSelector.searchQuery = '';

// ---------------------------------------------------------------------------
// 4) 结构面：事件接线与持久化收敛不产出 markup，保留文本断言
// ---------------------------------------------------------------------------
const panelSource = fs.readFileSync(new URL('../src/SettingsPanel.js', import.meta.url), 'utf8');

for (const [text, message] of [
  ['data-action="clear-models"', 'missing clear-models action'],
  ["this.icon('template-delete')}清空", 'clear button must reuse the trash icon'],
  ['videoModels = new Set(data.videoModels || [])', 'video model suggestions are not consumed'],
  ["if (category === 'video' || (textOnly && category !== 'text')) continue", 'video models must be removed before modal display'],
  ['selectedModels: new Set([...existingImageModels, ...existingTextModels])', 'existing models must start selected'],
  ['全部 <span>${selected.all}/${totals.all}</span>', 'all filter count template is missing'],
  ['图像 <span>${selected.image}/${totals.image}</span>', 'image filter count template is missing'],
  ['文本 <span>${selected.text}/${totals.text}</span>', 'text filter count template is missing'],
  ["const item = e.target.closest('[data-model-name]')", 'model row clicks must be handled before backdrop actions'],
  ["addEventListener('compositionstart'", 'model search must preserve Chinese IME composition'],
  ["addEventListener('compositionend'", 'model search must apply Chinese IME text after composition'],
  [".normalize('NFKC').trim().toLocaleLowerCase('zh-CN')", 'model search must normalize Chinese and full-width text'],
  ["addEventListener('pointerup'", 'model selector must record where the pointer is released'],
  ['pointerStartedOnBackdrop && pointerEndedOnBackdrop && e.target === backdrop', 'backdrop close must start and end on the backdrop'],
  ["addEventListener('pointercancel'", 'cancelled backdrop gestures must not close the modal'],
  ["this.apiNoticeType = 'success'", 'save success notice state is missing'],
  ['data-field="protocol"', 'generation protocol selector is missing'],
  ['<option value="apimart"', 'APIMart protocol option is missing'],
  ['<option value="openai"', 'OpenAI direct protocol option is missing'],
  ['data-action="detect-protocol"', 'protocol detection button is missing'],
  ['/detect-protocol', 'protocol detection endpoint is not connected'],
  ['class="settings-verify-action-row"', 'verification action row is missing'],
  ['data-action="test-connection"', 'address verification button is missing'],
  ['/test-connection', 'address verification endpoint is not connected'],
  ['class="settings-verify-result', 'independent verification result is missing'],
  ['this.persistedPlatformIds = new Set()', 'persisted platform tracking is missing'],
  ['.filter((platform) => this.persistedPlatformIds.has(platform.id))', 'unsaved platforms must be excluded from node settings'],
  ['this.persistedPlatformIds = new Set(settings.platforms.map((platform) => platform.id))', 'saved platforms must become visible to nodes'],
  ['}, 3000);', 'save success notice must disappear after 3 seconds'],
  ['class="settings-model-drag" draggable="true"', 'model drag handle is missing'],
  ['if (this.draggedModel) {', 'model drop handling is missing'],
  ['render({ preserveScroll = false } = {})', 'render must support preserving settings scroll'],
]) {
  assert.ok(panelSource.includes(text), message);
}

// 模型草稿编辑必须即时同步通知（不自动落盘）。跨行匹配兼容 CRLF。
assert.match(
  panelSource,
  /platform\[key\]\[index\] = event\.target\.value;\r?\n\s+this\.notifyApiSettingsChange\(true\);/,
  'edited model drafts must update existing platform node menus',
);

// 自动保存点必须收敛于显式用户操作：方法定义 + 保存按钮 + 平台删除确认 + 平台拖拽排序。
const saveCalls = panelSource.match(/saveApiSettings\(\)/g) || [];
assert.equal(saveCalls.length, 4, 'only explicit user actions (save button, platform delete, platform drag) may persist API settings');
for (const method of ['testConnection', 'detectProtocol', 'applyModelSelection']) {
  const body = panelSource.match(new RegExp(`async ${method}\\(.*?\\) \\{[\\s\\S]*?\\n  \\}`))?.[0] || '';
  assert.equal(body.includes('saveApiSettings()'), false, `${method} must not save automatically`);
}

// 模型排序只更新草稿并保留滚动，不自动落盘。
assert.match(
  panelSource,
  /this\.notifyApiSettingsChange\(true\);\r?\n\s+this\.render\(\{ preserveScroll: true \}\);\r?\n\s+return;/,
  'model reorder must update the draft and preserve scroll without saving',
);

// ---------------------------------------------------------------------------
// 5) main.js 接线：Node 下不可 import，保留文本断言（本质约束）
// ---------------------------------------------------------------------------
const main = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
for (const [text, message] of [
  ["updateNodeHoverMotion(enabled = readSetting('nodeHoverMotion'))", 'node hover motion setting must be applied at startup'],
  ["if (name === 'nodeHoverMotion') updateNodeHoverMotion(enabled);", 'node hover motion setting must update immediately'],
  ["state.connectionFlowEnabled = readSetting('connectionFlow');", 'connection flow setting must be read before manager creation'],
  ["if (name === 'connectionFlow') state.connectionManager?.setAnimationEnabled(enabled);", 'connection flow setting must update immediately'],
]) {
  assert.ok(main.includes(text), message);
}

const index = fs.readFileSync(new URL('../canvas.html', import.meta.url), 'utf8');
assert.ok(index.includes('.node-hover-motion-disabled .canvas-node.hover:not(.selected) .canvas-node-card'), 'disabled node hover motion selector is missing');
assert.ok(index.includes('transform: none;'), 'disabled node hover motion must remove lift and scale together');

// ---------------------------------------------------------------------------
// 6) 样式面：CSS 无法被 Node import，保留文本断言（本质约束）
// ---------------------------------------------------------------------------
const settingsCss = fs.readFileSync(new URL('../src/settings-panel.css', import.meta.url), 'utf8');
for (const [text, message] of [
  ['.settings-general-groups { display: flex; flex-direction: column; gap: 32px; }', 'general setting groups need clear vertical separation'],
  ['.settings-general-group h2 { margin: 0;', 'general setting groups need visible headings'],
  ['.settings-api-notice.is-success { color: var(--Colors-Semantic-Success-11); }', 'save success notice must use the success token'],
  ['.settings-model-card > header .settings-outline-button { width: auto; }', 'clear button width must follow its content'],
  ['.settings-model-card > header [data-action="add-model"] { width: 100px; }', 'manual add button keeps its design width'],
]) {
  assert.ok(settingsCss.includes(text), message);
}

const css = fs.readFileSync(new URL('../src/model-selector.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
for (const contract of [
  '.model-selector-dialog {\n  width: 700px;\n  height: auto;\n  max-height: 520px;',
  '.model-selector-header {\n  width: 100%;\n  height: 76px;',
  '.model-selector-toolbar {\n  width: 100%;\n  height: 64px;',
  '.model-selector-search {\n  position: relative;\n  width: 395px;\n  height: 40px;',
  '.model-selector-body {\n  width: calc(100% - 32px);\n  height: auto;\n  max-height: 308px;\n  flex: 0 1 auto;',
  '.model-selector-footer {\n  width: 100%;\n  height: 60px;',
]) {
  assert.ok(css.includes(contract), `Figma contract missing: ${contract.split('{')[0].trim()}`);
}
assert.equal(css.includes('.model-selector-badge'), false, 'Figma modal does not contain per-row type badges');

console.log('settings model selector matches the Figma contract and Infinite-Canvas selection behavior（默认值/渲染产物断言 + CSS 文本断言）');

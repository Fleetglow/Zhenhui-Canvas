import fs from 'node:fs';

const panel = fs.readFileSync(new URL('../src/SettingsPanel.js', import.meta.url), 'utf8');
const main = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
const index = fs.readFileSync(new URL('../canvas.html', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../src/model-selector.css', import.meta.url), 'utf8');
const settingsCss = fs.readFileSync(new URL('../src/settings-panel.css', import.meta.url), 'utf8');
// [R7/R16-3] 通用设置表已剥离至 settingsStore.js（SettingsPanel.js 只保留 UI 职责），
// 故「默认值」类断言改读 store；「开关渲染」类断言仍读 panel。
const store = fs.readFileSync(new URL('../src/settingsStore.js', import.meta.url), 'utf8');

const requireText = (source, text, message) => {
  if (!source.includes(text)) throw new Error(message);
};

requireText(store, "nodeHoverMotion: ['zhenhui-node-hover-motion', false]", 'node hover motion setting must default to disabled');
requireText(panel, "this.switchRow('nodeHoverMotion', '节点悬停放大'", 'general settings must expose the node hover scale switch');
requireText(store, "connectionFlow: ['zhenhui-connection-flow', true]", 'connection flow setting must default to enabled');
requireText(panel, "this.switchRow('connectionFlow', '连线流动特效'", 'general settings must expose the connection flow switch');
requireText(panel, '<section class="settings-general-group"><h2>基础设置</h2>', 'general settings must include the basic settings group');
requireText(panel, '<section class="settings-general-group"><h2>交互与显示</h2>', 'general settings must include the interaction and display group');
// [R8-stale] 原断言的选项顺序已过期：SettingsPanel.renderGeneral 现行顺序为
// 基础设置（loadRecent → preserveConnections → outputToPreview → xDelete）+
// 交互与显示（showGenerationTime → wheelZoom → nodeCardRadius → connectionFlow → nodeHoverMotion），
// 其中 nodeCardRadius（节点卡片圆角）为新增开关（SettingsPanel.js:1014-1024）。
// 意图不变：通用设置选项必须归属预期分组。
if (!/基础设置[\s\S]*?loadRecent[\s\S]*?preserveConnections[\s\S]*?outputToPreview[\s\S]*?xDelete[\s\S]*?交互与显示[\s\S]*?showGenerationTime[\s\S]*?wheelZoom[\s\S]*?nodeCardRadius[\s\S]*?connectionFlow[\s\S]*?nodeHoverMotion/.test(panel)) {
  throw new Error('general settings options are not assigned to the expected groups');
}
requireText(main, "updateNodeHoverMotion(enabled = readSetting('nodeHoverMotion'))", 'node hover motion setting must be applied at startup');
requireText(main, "if (name === 'nodeHoverMotion') updateNodeHoverMotion(enabled);", 'node hover motion setting must update immediately');
requireText(main, "state.connectionFlowEnabled = readSetting('connectionFlow');", 'connection flow setting must be read before manager creation');
requireText(main, "if (name === 'connectionFlow') state.connectionManager?.setAnimationEnabled(enabled);", 'connection flow setting must update immediately');
requireText(index, '.node-hover-motion-disabled .canvas-node.hover:not(.selected) .canvas-node-card', 'disabled node hover motion selector is missing');
requireText(index, 'transform: none;', 'disabled node hover motion must remove lift and scale together');

requireText(panel, "data-action=\"clear-models\"", 'missing clear-models action');
requireText(panel, "this.icon('template-delete')}清空", 'clear button must reuse the trash icon');
requireText(panel, "videoModels = new Set(data.videoModels || [])", 'video model suggestions are not consumed');
// [R8-stale] 原断言逐字锚定 `if (category === 'video') continue` 已过期：过滤条件
// 扩展为 video 一律跳过 + textOnly 模式下非 text 也跳过（SettingsPanel.js:713），
// 意图不变：video 模型必须在弹窗展示前被剔除。
requireText(panel, "if (category === 'video' || (textOnly && category !== 'text')) continue", 'video models must be removed before modal display');
requireText(panel, "selectedModels: new Set([...existingImageModels, ...existingTextModels])", 'existing models must start selected');
requireText(panel, '全部 <span>${selected.all}/${totals.all}</span>', 'all filter count is missing');
requireText(panel, '图像 <span>${selected.image}/${totals.image}</span>', 'image filter count is missing');
requireText(panel, '文本 <span>${selected.text}/${totals.text}</span>', 'text filter count is missing');
requireText(panel, 'const item = e.target.closest(\'[data-model-name]\')', 'model row clicks must be handled before backdrop actions');
requireText(panel, "addEventListener('compositionstart'", 'model search must preserve Chinese IME composition');
requireText(panel, "addEventListener('compositionend'", 'model search must apply Chinese IME text after composition');
requireText(panel, ".normalize('NFKC').trim().toLocaleLowerCase('zh-CN')", 'model search must normalize Chinese and full-width text');
requireText(panel, "addEventListener('pointerup'", 'model selector must record where the pointer is released');
requireText(panel, 'pointerStartedOnBackdrop && pointerEndedOnBackdrop && e.target === backdrop', 'backdrop close must start and end on the backdrop');
requireText(panel, "addEventListener('pointercancel'", 'cancelled backdrop gestures must not close the modal');
requireText(panel, "this.apiNoticeType = 'success'", 'save success notice state is missing');
requireText(panel, 'data-field="protocol"', 'generation protocol selector is missing');
requireText(panel, '<option value="apimart"', 'APIMart protocol option is missing');
requireText(panel, '<option value="openai"', 'OpenAI direct protocol option is missing');
requireText(panel, 'data-action="detect-protocol"', 'protocol detection button is missing');
requireText(panel, '/detect-protocol', 'protocol detection endpoint is not connected');
requireText(panel, 'class="settings-verify-action-row"', 'Infinite-Canvas style verification action row is missing');
requireText(panel, 'data-action="test-connection"', 'address verification button is missing');
requireText(panel, '/test-connection', 'address verification endpoint is not connected');
requireText(panel, 'class="settings-verify-result', 'independent verification result is missing');
requireText(panel, 'this.persistedPlatformIds = new Set()', 'persisted platform tracking is missing');
requireText(panel, '.filter((platform) => this.persistedPlatformIds.has(platform.id))', 'unsaved platforms must be excluded from node settings');
requireText(panel, 'this.persistedPlatformIds = new Set(settings.platforms.map((platform) => platform.id))', 'saved platforms must become visible to nodes');
// [R8-stale] 原断言以字符串跨行匹配（按 \n），仓库现行 CRLF 行尾导致永假；
// 改用正则兼容 \r?\n。意图不变：模型草稿编辑必须即时同步通知（不自动落盘）。
if (!/platform\[key\]\[index\] = event\.target\.value;\r?\n\s+this\.notifyApiSettingsChange\(true\);/.test(panel)) {
  throw new Error('edited model drafts must update existing platform node menus');
}
// [R8-stale] 原断言 saveApiSettings() 恰好 3 处已过期：新增 confirmDeletePlatform
// 的自动保存（SettingsPanel.js:572）。4 处 = 方法定义(:311) + save-platform 按钮(:453)
// + 平台删除确认(:572) + 平台拖拽排序(:995)，均为显式用户操作后的持久化，意图不变：
// 自动保存点必须收敛于显式操作。
const saveCalls = panel.match(/saveApiSettings\(\)/g) || [];
if (saveCalls.length !== 4) throw new Error('only explicit user actions (save button, platform delete, platform drag) may persist API settings');
for (const method of ['testConnection', 'detectProtocol', 'applyModelSelection']) {
  const body = panel.match(new RegExp(`async ${method}\\(.*?\\) \\{[\\s\\S]*?\\n  \\}`))?.[0] || '';
  if (body.includes('saveApiSettings()')) throw new Error(`${method} must not save automatically`);
}
requireText(panel, '}, 3000);', 'save success notice must disappear after 3 seconds');
requireText(panel, 'class="settings-model-drag" draggable="true"', 'model drag handle is missing');
requireText(panel, 'if (this.draggedModel) {', 'model drop handling is missing');
requireText(panel, 'render({ preserveScroll = false } = {})', 'render must support preserving settings scroll');
// [R8-stale] 原断言以字符串跨行匹配（按 \n），仓库现行 CRLF 行尾导致永假；
// 改用正则兼容 \r?\n。意图不变：模型排序只更新草稿并保留滚动，不自动落盘
// （SettingsPanel.js:980-982，模型拖拽分支无 saveApiSettings）。
if (!/this\.notifyApiSettingsChange\(true\);\r?\n\s+this\.render\(\{ preserveScroll: true \}\);\r?\n\s+return;/.test(panel)) {
  throw new Error('model reorder must update the draft and preserve scroll without saving');
}
requireText(settingsCss, '.settings-general-groups { display: flex; flex-direction: column; gap: 32px; }', 'general setting groups need clear vertical separation');
requireText(settingsCss, '.settings-general-group h2 { margin: 0;', 'general setting groups need visible headings');
requireText(settingsCss, '.settings-api-notice.is-success { color: var(--Colors-Semantic-Success-11); }', 'save success notice must use the success token');
requireText(settingsCss, '.settings-model-card > header .settings-outline-button { width: auto; }', 'clear button width must follow its content');
requireText(settingsCss, '.settings-model-card > header [data-action="add-model"] { width: 100px; }', 'manual add button keeps its design width');

// [R8-stale] 原 Figma 合同以字符串跨行匹配（按 \n），仓库现行 CRLF 行尾导致永假；
// 先归一化行尾再匹配。合同内容与意图（Figma 尺寸约定）不变。
const cssLf = css.replace(/\r\n/g, '\n');

for (const contract of [
  '.model-selector-dialog {\n  width: 700px;\n  height: auto;\n  max-height: 520px;',
  '.model-selector-header {\n  width: 100%;\n  height: 76px;',
  '.model-selector-toolbar {\n  width: 100%;\n  height: 64px;',
  '.model-selector-search {\n  position: relative;\n  width: 395px;\n  height: 40px;',
  '.model-selector-body {\n  width: calc(100% - 32px);\n  height: auto;\n  max-height: 308px;\n  flex: 0 1 auto;',
  '.model-selector-footer {\n  width: 100%;\n  height: 60px;',
]) requireText(cssLf, contract, `Figma contract missing: ${contract.split('{')[0].trim()}`);

if (css.includes('.model-selector-badge')) throw new Error('Figma modal does not contain per-row type badges');

console.log('settings model selector matches the Figma contract and Infinite-Canvas selection behavior');

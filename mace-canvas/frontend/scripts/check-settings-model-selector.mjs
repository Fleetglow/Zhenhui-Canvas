import fs from 'node:fs';

const panel = fs.readFileSync(new URL('../src/SettingsPanel.js', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../src/model-selector.css', import.meta.url), 'utf8');
const settingsCss = fs.readFileSync(new URL('../src/settings-panel.css', import.meta.url), 'utf8');

const requireText = (source, text, message) => {
  if (!source.includes(text)) throw new Error(message);
};

requireText(panel, "data-action=\"clear-models\"", 'missing clear-models action');
requireText(panel, "this.icon('template-delete')}清空", 'clear button must reuse the trash icon');
requireText(panel, "videoModels = new Set(data.videoModels || [])", 'video model suggestions are not consumed');
requireText(panel, "if (category === 'video') continue", 'video models must be removed before modal display');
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
requireText(panel, "platform[key][index] = event.target.value;\n        this.notifyApiSettingsChange(true);", 'edited model drafts must update existing platform node menus');
const saveCalls = panel.match(/saveApiSettings\(\)/g) || [];
if (saveCalls.length !== 3) throw new Error('only the save button and platform drag may persist API settings');
for (const method of ['testConnection', 'detectProtocol', 'applyModelSelection', 'confirmDeletePlatform']) {
  const body = panel.match(new RegExp(`async ${method}\\(.*?\\) \\{[\\s\\S]*?\\n  \\}`))?.[0] || '';
  if (body.includes('saveApiSettings()')) throw new Error(`${method} must not save automatically`);
}
requireText(panel, '}, 3000);', 'save success notice must disappear after 3 seconds');
requireText(panel, 'class="settings-model-drag" draggable="true"', 'model drag handle is missing');
requireText(panel, 'if (this.draggedModel) {', 'model drop handling is missing');
requireText(panel, 'render({ preserveScroll = false } = {})', 'render must support preserving settings scroll');
requireText(panel, 'this.notifyApiSettingsChange(true);\n      this.render({ preserveScroll: true });\n      return;', 'model reorder must update the draft and preserve scroll without saving');
requireText(settingsCss, '.settings-api-notice.is-success { color: var(--Colors-Semantic-Success-11); }', 'save success notice must use the success token');
requireText(settingsCss, '.settings-model-card > header .settings-outline-button { width: auto; }', 'clear button width must follow its content');
requireText(settingsCss, '.settings-model-card > header [data-action="add-model"] { width: 100px; }', 'manual add button keeps its design width');

for (const contract of [
  '.model-selector-dialog {\n  width: 700px;\n  height: auto;\n  max-height: 520px;',
  '.model-selector-header {\n  width: 100%;\n  height: 76px;',
  '.model-selector-toolbar {\n  width: 100%;\n  height: 64px;',
  '.model-selector-search {\n  position: relative;\n  width: 395px;\n  height: 40px;',
  '.model-selector-body {\n  width: calc(100% - 32px);\n  height: auto;\n  max-height: 308px;\n  flex: 0 1 auto;',
  '.model-selector-footer {\n  width: 100%;\n  height: 60px;',
]) requireText(css, contract, `Figma contract missing: ${contract.split('{')[0].trim()}`);

if (css.includes('.model-selector-badge')) throw new Error('Figma modal does not contain per-row type badges');

console.log('settings model selector matches the Figma contract and Infinite-Canvas selection behavior');

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PromptTemplateLibrary } from '../src/PromptTemplateLibrary.js';
import { DEFAULT_GROUP_ID, addGroup, createPromptTemplateState, saveTemplate } from '../src/promptTemplateState.js';

const [component, css, icons, html, main, nodeManager, eventRouter] = await Promise.all([
  readFile(new URL('../src/PromptTemplateLibrary.js', import.meta.url), 'utf8'),
  readFile(new URL('../src/prompt-template-library.css', import.meta.url), 'utf8'),
  readFile(new URL('../src/icons.js', import.meta.url), 'utf8'),
  readFile(new URL('../canvas.html', import.meta.url), 'utf8'),
  readFile(new URL('../src/main.js', import.meta.url), 'utf8'),
  readFile(new URL('../src/NodeManager.js', import.meta.url), 'utf8'),
  readFile(new URL('../src/EventRouter.js', import.meta.url), 'utf8'),
]);

for (const token of ['role="dialog"', 'aria-modal="true"', 'prompt-template-dialog', 'prompt-group-dialog']) {
  assert.ok(component.includes(token), `missing ${token}`);
}

for (const icon of ['close', 'delete', 'copy', 'search', 'replace', 'add', 'edit', 'append', 'sort', 'chevron-down', 'check', 'cancel', 'list-view', 'grid-view', 'back', 'eye']) {
  assert.ok(icons.includes(`"template-${icon}"`), `missing template-${icon}`);
}
assert.match(icons, /"template-check":[\s\S]{0,900}var\(--Colors-Neutral-Neutral-12/);
assert.match(icons, /"template-cancel":[\s\S]{0,1000}var\(--Colors-Neutral-Neutral-12/);
assert.match(icons, /"template-eye":[\s\S]{0,3000}var\(--Colors-Neutral-Neutral-12/);

const templateIconSource = icons.slice(icons.indexOf('"template-close"'));
assert.doesNotMatch(templateIconSource, /fill="#(?:1C2024|FCFCFD)"/i, 'template icons must use CSS variables');
assert.ok(css.includes('var(--Panel-default'));
assert.match(css, /\.prompt-delete-popover\s*\{[^}]*background:\s*var\(--Panel-solid\)/s);
assert.ok(css.includes('var(--Colors-Neutral-Neutral-Alpha-4'));
assert.ok(html.includes('/src/prompt-template-library.css'));
assert.ok(main.includes('new PromptTemplateLibrary'));
assert.match(eventRouter, /closest\?\.\('\.canvas-text-template/);
assert.ok(nodeManager.includes('getNodePrompt(id)'));
assert.ok(nodeManager.includes('setNodePrompt(id, value)'));
assert.match(component, /replace\([^\n]+\$1="currentColor"/);

const bubbleEffectClass = "primary-bubble-effect";
const runButtonClasses = nodeManager.match(/<button class="([^"]*text-node-run-btn[^"]*)"/)?.[1] || "";
const replaceButtonClasses = [...component.matchAll(
  /<button class="([^"]*prompt-primary-button[^"]*)"[^>]*data-action="apply-template"[^>]*data-mode="replace"/g,
)].map((match) => match[1]);

assert.ok(runButtonClasses.includes(bubbleEffectClass), "text node run button must use bubble effect");
assert.equal(replaceButtonClasses.length, 2, "grid and detail replace buttons must both exist");
assert.ok(
  replaceButtonClasses.every((classes) => classes.includes(bubbleEffectClass)),
  "all replace buttons must use bubble effect",
);
assert.match(html, /\.primary-bubble-effect\s*\{[^}]*--primary-bubble-color:\s*var\(--Colors-Neutral-Neutral-12\)/s);
assert.match(html, /\.primary-bubble-effect:hover::before\s*\{/);
assert.match(html, /\.primary-bubble-effect:hover::after\s*\{/);
assert.match(html, /@keyframes primaryBubbleTop/);
assert.match(html, /@keyframes primaryBubbleBottom/);
assert.match(html, /@media \(prefers-reduced-motion:\s*reduce\)[\s\S]*\.primary-bubble-effect:active/s);
assert.doesNotMatch(html, /#7d2ae8/i, "bubble effect must not hardcode the source color");

const detailPaneStart = component.indexOf('  renderDetailPane() {');
const detailPaneEnd = component.indexOf('  renderTemplateForm() {', detailPaneStart);
const detailPane = component.slice(detailPaneStart, detailPaneEnd);
const detailHeader = detailPane.slice(
  detailPane.indexOf('prompt-template-detail-header'),
  detailPane.indexOf('prompt-template-detail-content'),
);
const detailActions = detailPane.slice(
  detailPane.indexOf('<div class="prompt-template-content-actions">'),
);
assert.doesNotMatch(detailHeader, /data-action="apply-template"/);
assert.ok(detailActions.includes('data-action="apply-template"'), 'missing bottom action apply-template');
assert.doesNotMatch(detailActions, /data-action="copy-template"/, 'detail bottom copy action was intentionally removed');
assert.match(detailPane, /prompt-template-detail-content\$\{template\.image \? ' has-image' : ''\}/);
assert.match(detailPane, /prompt-template-image-column[\s\S]*prompt-template-label">图片/);
assert.match(detailPane, /prompt-template-prompt-column[\s\S]*prompt-template-label">提示词/);
assert.match(css, /\.prompt-template-detail-content\.has-image\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*240px\)\s+minmax\(0,\s*1fr\)/s);
assert.match(css, /\.prompt-template-detail-content:not\(\.has-image\)\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/s);
assert.match(css, /\.prompt-template-content-actions\s*\{[^}]*margin-top:\s*auto/s);
assert.match(css, /\.prompt-template-detail-card\s*\{[^}]*overflow:\s*hidden/s);
assert.match(css, /\.prompt-template-detail-body\s*\{[^}]*overflow-y:\s*auto/s);
assert.match(css, /\.prompt-template-detail\s*\{[^}]*min-height:\s*0[^}]*overflow:\s*hidden/s);
assert.match(css, /\.prompt-template-workspace\s*\{[^}]*grid-template-rows:\s*minmax\(0,\s*1fr\)[^}]*overflow:\s*hidden/s);
assert.match(css, /\.prompt-template-list\s*\{[^}]*overflow-x:\s*hidden/s);
assert.match(css, /\.prompt-secondary-button:hover/);
assert.match(css, /\.prompt-primary-button:hover/);
assert.match(css, /\.prompt-group-dialog\s*\{[^}]*position:\s*absolute[^}]*left:\s*50%[^}]*transform:\s*translate\(-50%,\s*-50%\)/s);
assert.match(component, /applyTemplate\(mode, templateId = this\.ui\.selectedTemplateId\)[\s\S]*this\.close\(\)/);
assert.match(component, /navigator\.clipboard\.writeText\(template\.content\)/);
assert.doesNotMatch(component, /copy-template'[\s\S]{0,180}duplicateTemplate/);
assert.match(component, /setTimeout\([\s\S]{0,160}notice[\s\S]{0,80}2000/);
assert.ok(nodeManager.includes('getNodeText(id)'));
assert.ok(nodeManager.includes('setNodeText(id, value)'));
assert.match(main, /getNodeText\(nodeId\)[\s\S]{0,160}setNodeText\(nodeId/);
assert.match(css, /\.prompt-template-form (?:input|input,)\s*[\s\S]{0,240}background:\s*var\(--Colors-Neutral-Neutral-2\)/);
assert.match(css, /\.prompt-template-form\s*\{[^}]*height:\s*100%[^}]*min-height:\s*0[^}]*box-sizing:\s*border-box/s);
assert.match(css, /\.prompt-template-form textarea\s*\{[^}]*min-height:\s*140px/s);
assert.match(css, /\.prompt-template-form-actions\s*\{[^}]*flex:\s*0 0 auto/s);
assert.match(css, /\.prompt-category\s*\{[^}]*font:\s*inherit[^}]*color:\s*var\(--Text-Main\)/s);
assert.match(css, /\.prompt-template-categories\s*\{[^}]*gap:\s*0/s);
assert.match(component, /data-tooltip="追加到文本"/);
assert.match(component, /data-tooltip="替换文本内容"/);
assert.match(component, /prompt-template-tooltip-layer/);
assert.match(component, /showTooltip\(trigger\)/);
assert.match(component, /hideTooltip\(\)/);
assert.match(css, /\.prompt-template-tooltip-layer\s*\{[^}]*position:\s*fixed[^}]*transform:\s*translate\(-50%,\s*-100%\)/s);
assert.match(css, /\.prompt-template-tooltip-layer\.is-visible\s*\{[^}]*opacity:\s*1/s);
assert.match(css, /\.prompt-template-backdrop,[\s\S]{0,80}\.prompt-layer-backdrop\s*\{[^}]*background:\s*var\(--modal-backdrop\)[^}]*backdrop-filter:\s*var\(--modal-backdrop-blur\)/s);
assert.match(css, /scrollbar-color:\s*var\(--Colors-Neutral-Neutral-Alpha-8\)\s+var\(--Colors-Neutral-Neutral-Alpha-3\)/);
assert.match(css, /::-webkit-scrollbar-thumb[^\{]*\{[^}]*background:\s*var\(--Colors-Neutral-Neutral-Alpha-8\)/s);
assert.match(css, /\.prompt-template-top-actions\s*\{[^}]*flex-shrink:\s*0/s);
assert.match(component, /name="name"[^>]*maxlength="\$\{MAX_TEMPLATE_NAME_LENGTH\}"/);
assert.equal(component.match(/maxlength="\$\{MAX_GROUP_NAME_LENGTH\}"/g)?.length, 2);
assert.match(component, /prompt-category-name/);
assert.match(css, /\.prompt-category-name\s*\{[^}]*text-overflow:\s*ellipsis/s);
assert.match(css, /\.prompt-template-list-item strong\s*\{[^}]*text-overflow:\s*ellipsis/s);
assert.match(css, /\.prompt-template-toolbar\s*\{[^}]*display:\s*flex[^}]*gap:\s*10px/s);
assert.match(css, /\.prompt-template-search\s*\{[^}]*flex:\s*1/s);
assert.match(css, /\.prompt-template-view-toggle\s*\{[^}]*width:\s*36px[^}]*height:\s*36px/s);
assert.match(css, /\.prompt-template-grid\s*\{[^}]*grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*1fr\)\)[^}]*gap:\s*16px/s);
assert.match(css, /\.prompt-template-grid-card\s*\{[^}]*min-height:\s*200px/s);
assert.match(css, /\.prompt-template-grid-image\s*\{[^}]*aspect-ratio:\s*4 \/ 3/s);
assert.match(css, /\.prompt-template-grid-image img\s*\{[^}]*object-fit:\s*cover/s);
assert.match(css, /\.prompt-template-grid-card:hover,[\s\S]{0,300}background:\s*var\(--Colors-Neutral-Neutral-Alpha-3\)/s);
assert.match(css, /box-shadow:\s*0 0 0 6px var\(--Colors-Neutral-Neutral-Alpha-3\)/);
assert.match(css, /\.prompt-template-grid-overlay\s*\{/);
assert.match(css, /\.prompt-template-grid-actions\s*\{/);
assert.match(css, /\.prompt-template-grid-card\.is-new \.prompt-template-grid-new-image\s*\{[^}]*width:\s*100%/s);
assert.match(css, /\.prompt-template-grid-page\s*\{[^}]*display:\s*flex[^}]*flex-direction:\s*row/s);
assert.match(css, /\.prompt-template-back-button\s*\{/s);
assert.match(css, /\.prompt-template-detail-card\s*\{/s);
assert.match(css, /\.prompt-template-form-card\s*\{/s);
assert.match(css, /@media \(max-width: 720px\)[\s\S]*\.prompt-template-grid\s*\{[^}]*grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(160px,\s*1fr\)\)/s);
assert.match(css, /\.prompt-group-name\s*\{[^}]*text-overflow:\s*ellipsis/s);
assert.match(component, /prompt-category-scroller/);
assert.match(component, /data-action="scroll-categories"[^>]*data-direction="-1"/);
assert.match(component, /data-action="scroll-categories"[^>]*data-direction="1"/);
assert.match(component, /updateCategoryScrollControls\(\)/);
assert.match(component, /ensureCategoryVisible\(groupId\)/);
assert.match(component, /handleCategoryWheel\(event\)/);
assert.match(component, /categoryScroll:\s*this\.root\.querySelector\('\.prompt-template-categories'\)\?\.scrollLeft/);
assert.match(component, /pendingCategoryId/);
assert.match(css, /\.prompt-category-scroll-button/);
assert.match(css, /\.prompt-category-scroller\.can-scroll-right/);
assert.match(css, /\.prompt-category-scroller\.can-scroll-left/);
assert.match(css, /\.prompt-group-row\s*\{[^}]*height:\s*36px[^}]*margin-bottom:\s*8px/s);
assert.match(css, /\.prompt-group-footer\s*\{[^}]*padding:\s*16px 28px/s);
assert.match(css, /\.prompt-group-footer \.prompt-primary-button\s*\{[^}]*width:\s*100%/s);
assert.match(component, /prompt-group-label[\s\S]{0,500}prompt-group-name[\s\S]{0,160}prompt-group-count/);
assert.match(css, /\.prompt-group-label\s*\{[^}]*display:\s*flex[^}]*gap:\s*8px/s);
assert.match(css, /\.prompt-add-group-form \.prompt-primary-button:hover\s*\{[^}]*background:\s*var\(--Colors-Neutral-Neutral-Alpha-3\)[^}]*opacity:\s*1/s);
assert.match(component, /prompt-group-actions[\s\S]{0,1200}data-action="edit-group"[\s\S]{0,360}data-action="delete-group"/);
assert.match(css, /\.prompt-group-actions\s*\{[^}]*display:\s*flex[^}]*gap:\s*4px/s);
assert.match(component, /prompt-group-edit-actions[\s\S]{0,500}data-action="confirm-edit-group"/);
assert.match(component, /data-action="cancel-edit-group"/);
assert.match(component, /prompt-group-edit-actions[\s\S]{0,700}data-action="delete-group"/);
assert.match(component, /this\.icon\('check'\)/);
assert.match(component, /this\.icon\('cancel'\)/);
assert.match(css, /\.prompt-inline-icon\s*\{[^}]*width:\s*28px[^}]*height:\s*28px/s);
assert.match(css, /\.prompt-group-rename input\s*\{[^}]*height:\s*36px/s);
const addGroupSubmitStart = component.indexOf("} else if (form.matches('[data-role=\"add-group-form\"]')) {");
const addGroupSubmitEnd = component.indexOf("} else if (form.matches('[data-role=\"rename-group-form\"]')) {", addGroupSubmitStart);
const addGroupSubmit = component.slice(addGroupSubmitStart, addGroupSubmitEnd);
assert.doesNotMatch(addGroupSubmit, /this\.ui\.notice\s*=/);
assert.match(addGroupSubmit, /this\.showNotice\('分组已新增'\)/);
assert.match(component, /captureScrollPositions\(\)[\s\S]{0,500}\.prompt-template-list[\s\S]{0,300}\.prompt-group-list/);
assert.match(component, /templateGrid:\s*this\.root\.querySelector\('\.prompt-template-grid'\)\?\.scrollTop/);
assert.match(component, /querySelector\('\.prompt-template-grid'\)[\s\S]{0,300}scrollTop\s*=\s*templateGrid/);
assert.match(component, /render\(\)[\s\S]{0,180}const scrollPositions = this\.captureScrollPositions\(\)/);
assert.match(component, /this\.root\.innerHTML\s*=[\s\S]{0,700}this\.restoreScrollPositions\(scrollPositions\)/);
const renderMethod = component.slice(component.indexOf('  render() {'), component.indexOf('  renderMainDialog() {'));
const mainDialogMethod = component.slice(component.indexOf('  renderMainDialog() {'), component.indexOf('  renderCategoryBar() {'));
assert.match(renderMethod, /prompt-template-notice/);
assert.doesNotMatch(mainDialogMethod, /prompt-template-notice/);
assert.match(css, /\.prompt-template-notice\s*\{[^}]*position:\s*fixed[^}]*z-index:\s*6/s);
const searchInputStart = component.indexOf('  handleInput(event) {');
const searchInputEnd = component.indexOf('  handleChange(event) {', searchInputStart);
const searchInputHandler = component.slice(searchInputStart, searchInputEnd);
assert.doesNotMatch(searchInputHandler, /this\.render\(\)/, 'search input must not replace the active IME input');
assert.match(searchInputHandler, /querySelector\('\.prompt-template-workspace, \.prompt-template-grid'\)/);
assert.match(searchInputHandler, /workspace\.outerHTML\s*=\s*this\.renderWorkspace\(\)/);
assert.match(searchInputHandler, /const gridScroll = workspace\.matches\('\.prompt-template-grid'\) \? workspace\.scrollTop : 0/);
assert.match(searchInputHandler, /querySelector\('\.prompt-template-grid'\)\?\.scrollTo\(0, gridScroll\)/);
assert.ok(component.includes('ui.confirmation'));
assert.ok(component.includes('renderDeleteConfirmation()'));
assert.doesNotMatch(component, /prompt-confirm-backdrop/);
assert.match(component, /delete-template'[\s\S]{0,180}requestDeleteTemplate/);
assert.match(component, /serializeState\(\)[\s\S]*?JSON\.parse\(JSON\.stringify\(this\.state\)\)/);
assert.match(component, /restoreState\(payload\)[\s\S]*?restorePromptTemplateState\(payload\)/);
assert.match(component, /onPersistImage[\s\S]*?await this\.onPersistImage\(file, 'input'/);
assert.match(main, /fetch\('\/api\/prompt-templates'\)/);
assert.match(main, /state\.promptTemplateLibrary\?\.restoreState\(await response\.json\(\)\)/);
assert.match(main, /fetch\('\/api\/prompt-templates', \{[\s\S]*?method: 'PUT'/);
assert.match(main, /onPersistState:\s*savePromptTemplates/);
assert.match(main, /onPersistImage:\s*persistTemplateImage/);
assert.match(component, /delete-group'[\s\S]{0,180}requestDeleteGroup/);
assert.ok(css.includes('.prompt-delete-popover'));
assert.match(eventRouter, /deleteSelectedNode\(\)/);
assert.match(component, /type="radio"[\s\S]{0,320}value="delete-templates"/);
assert.match(component, /type="radio"[\s\S]{0,320}value="move-to-default"/);
assert.match(component, /data-role="delete-group-strategy"/);
assert.match(component, /strategy:\s*count \? 'delete-templates' : 'delete-empty'/);
assert.match(css, /\.prompt-danger-button\s*\{[^}]*var\(--Colors-Semantic-Error-9\)/s);
assert.match(css, /\.prompt-danger-button\s*\{[^}]*color:\s*var\(--Colors-Default-white\)/s);
assert.match(css, /\.prompt-delete-popover\.is-group-choice\s*\{[^}]*width:\s*min\(360px,[^}]*padding:\s*16px/s);
assert.doesNotMatch(css, /\.prompt-delete-popover\.is-group-choice h3/);
assert.match(css, /\.prompt-delete-option\s*\{[^}]*font-size:\s*13px[^}]*line-height:\s*20px/s);
assert.match(component, /getConfirmationAnchor\(trigger, count \? 360 : 280, count \? 220 : 190\)/);
assert.match(component, /data-action="open-template-image"/);
assert.match(component, /data-action="close-template-image"/);
assert.match(component, /prompt-template-image-viewer/);
assert.match(css, /\.prompt-template-detail-image\s*\{[^}]*max-width:\s*240px/s);
assert.match(css, /\.prompt-template-image-viewer\s*\{[^}]*position:\s*fixed[^}]*z-index:\s*20/s);

const businessHandlers = component.slice(component.indexOf('  handleSubmit(event) {'));
assert.doesNotMatch(businessHandlers, /this\.ui\.notice\s*=/, 'business handlers must use showNotice');
assert.match(businessHandlers, /showNotice\(this\.ui\.editingTemplateId \? '模板已更新' : '模板已新增'\)/);
assert.match(businessHandlers, /showNotice\('目标文本节点不存在'\)/);
const applyTemplateStart = component.indexOf('  applyTemplate(mode, templateId = this.ui.selectedTemplateId) {');
const applyTemplateEnd = component.indexOf('  requestDeleteTemplate(templateId, trigger) {', applyTemplateStart);
const applyTemplate = component.slice(applyTemplateStart, applyTemplateEnd);
assert.doesNotMatch(applyTemplate, /已替换提示词|已追加提示词/);

const createLibraryHarness = () => {
  const library = Object.create(PromptTemplateLibrary.prototype);
  library.state = createPromptTemplateState();
  library.state.groups.push(
    { id: 'group-storyboard', name: '分镜', isDefault: false, order: 1 },
    { id: 'group-view', name: '视角', isDefault: false, order: 2 },
  );
  saveTemplate(library.state, { name: '网格一', groupId: DEFAULT_GROUP_ID, content: '内容一' });
  saveTemplate(library.state, { name: '网格二', groupId: DEFAULT_GROUP_ID, content: '内容二' });
  library.icons = {};
  library.persistQueue = Promise.resolve();
  library.onPersistState = async () => {};
  library.ui = {
    groupId: 'all',
    query: '',
    viewMode: 'list',
    mode: 'detail',
    selectedTemplateId: library.state.templates[0].id,
    confirmation: null,
    notice: '',
    imageLoading: false,
    imageError: '',
    imageViewerOpen: false,
  };
  library.render = () => {};
  library.showNotice = (message) => { library.lastNotice = message; };
  library.root = {
    classList: { contains: () => true },
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  return library;
};

const preferenceLibrary = Object.create(PromptTemplateLibrary.prototype);
let storedView = null;
preferenceLibrary.storage = {
  getItem: () => storedView,
  setItem: (_, value) => { storedView = value; },
};
assert.equal(preferenceLibrary.readViewMode(), 'list');
storedView = 'list';
assert.equal(preferenceLibrary.readViewMode(), 'list');
storedView = 'grid';
assert.equal(preferenceLibrary.readViewMode(), 'grid');
storedView = 'unknown';
assert.equal(preferenceLibrary.readViewMode(), 'list');
preferenceLibrary.ui = { viewMode: 'grid' };
preferenceLibrary.setViewMode('list');
assert.equal(preferenceLibrary.ui.viewMode, 'list');
assert.equal(storedView, 'list');
preferenceLibrary.storage.setItem = () => { throw new Error('blocked'); };
preferenceLibrary.setViewMode('grid');
assert.equal(preferenceLibrary.ui.viewMode, 'grid');

const gridLibrary = createLibraryHarness();
gridLibrary.ui.viewMode = 'grid';
gridLibrary.ui.selectedTemplateId = null;
gridLibrary.state.templates[0].image = 'data:image/png;base64,Z3JpZA==';
const gridDialog = gridLibrary.renderMainDialog();
assert.match(gridDialog, /prompt-template-toolbar/);
assert.match(gridDialog, /data-action="toggle-template-view"/);
assert.match(gridDialog, /aria-label="切换到列表视图"/);
assert.match(gridDialog, /prompt-template-grid/);
assert.match(gridDialog, /data-action="new-template"/);
assert.match(gridDialog, /data-action="select-template"/);
assert.match(gridDialog, /prompt-template-grid-image/);
assert.match(gridDialog, /prompt-template-grid-overlay[\s\S]*查看详情/);
assert.match(gridDialog, /prompt-template-grid-actions/);
assert.match(gridDialog, /data-action="apply-template"[^>]*data-mode="append"[^>]*data-template-id=/);
assert.match(gridDialog, /data-action="apply-template"[^>]*data-mode="replace"[^>]*data-template-id=/);
let gridStoredView = 'grid';
gridLibrary.storage = {
  getItem: () => gridStoredView,
  setItem: (_, value) => { gridStoredView = value; },
};
const gridTemplateButton = { disabled: false, dataset: { action: 'select-template', templateId: gridLibrary.state.templates[1].id } };
gridLibrary.handleClick({
  target: {
    closest: (selector) => selector === '[data-action]' ? gridTemplateButton : null,
  },
});
assert.equal(gridLibrary.ui.viewMode, 'grid');
assert.equal(gridLibrary.ui.selectedTemplateId, gridLibrary.state.templates[1].id);
assert.equal(gridStoredView, 'grid');
assert.match(component, /open\(\{ target, trigger \}\)[\s\S]{0,300}this\.ui\.viewMode\s*=\s*this\.readViewMode\(\)/);
gridLibrary.ui.viewMode = 'list';
const listDialog = gridLibrary.renderMainDialog();
assert.match(listDialog, /aria-label="切换到网格视图"/);
assert.match(listDialog, /prompt-template-list-pane/);
assert.match(listDialog, /prompt-template-detail/);

const draftLibrary = createLibraryHarness();
draftLibrary.ui = {
  ...draftLibrary.ui,
  mode: 'new',
  formErrors: {},
  groupId: 'group-storyboard',
  templateDraft: null,
};
assert.deepEqual(draftLibrary.createTemplateDraft(), {
  name: '',
  groupId: 'group-storyboard',
  content: '',
  image: '',
});
draftLibrary.ui.groupId = 'all';
assert.equal(draftLibrary.createTemplateDraft().groupId, DEFAULT_GROUP_ID);
const draftImage = 'data:image/png;base64,dHJhZnQ=';
draftLibrary.ui.templateDraft = {
  name: '未保存名称',
  groupId: 'group-view',
  content: '未保存内容',
  image: draftImage,
};
const draftForm = draftLibrary.renderTemplateForm();
assert.match(draftForm, /value="未保存名称"/);
assert.match(draftForm, /name="groupId" value="group-view"/);
assert.match(draftForm, /prompt-template-group-option is-selected"[^>]*data-group-id="group-view"/);
assert.match(draftForm, />未保存内容<\/textarea>/);
assert.match(draftForm, /上传图片（选填）/);
assert.match(draftForm, /data-role="template-image-input"/);
assert.match(draftForm, /accept="image\/\*"/);
assert.match(draftForm, /data-action="paste-template-image"/);
assert.match(draftForm, /data-action="choose-template-image"/);
assert.match(draftForm, /data-action="remove-template-image"/);
assert.ok(draftForm.includes(`src="${draftImage}"`));
draftLibrary.updateTemplateDraftField('content', '修改后的未保存内容');
assert.equal(draftLibrary.ui.templateDraft.content, '修改后的未保存内容');
draftLibrary.updateTemplateDraftField('image', 'data:image/png;base64,bmV3');
assert.equal(draftLibrary.ui.templateDraft.image, 'data:image/png;base64,bmV3');

const savedTemplate = draftLibrary.state.templates[0];
savedTemplate.image = draftImage;
const isolatedDraft = draftLibrary.createTemplateDraft(savedTemplate);
isolatedDraft.image = 'changed-draft-image';
assert.equal(savedTemplate.image, draftImage);

const uploadLibrary = createLibraryHarness();
uploadLibrary.ui = {
  ...uploadLibrary.ui,
  mode: 'new',
  templateDraft: { name: '', groupId: DEFAULT_GROUP_ID, content: '', image: 'old-image' },
  imageLoading: false,
  imageError: '',
};
const pngFile = new File([Uint8Array.from([137, 80, 78, 71])], 'n.png', { type: 'image/png' });
uploadLibrary.onPersistImage = async () => 'data:image/png;base64,bmV3';
uploadLibrary.decodeImage = async () => {};
await uploadLibrary.setTemplateImageFromFile(pngFile);
assert.equal(uploadLibrary.ui.templateDraft.image, 'data:image/png;base64,bmV3');
assert.equal(uploadLibrary.ui.imageError, '');

uploadLibrary.decodeImage = async () => { throw new Error('decode'); };
await uploadLibrary.setTemplateImageFromFile(pngFile);
assert.equal(uploadLibrary.ui.templateDraft.image, 'data:image/png;base64,bmV3');
assert.equal(uploadLibrary.ui.imageError, '无法识别该图片');

uploadLibrary.decodeImage = async () => {};
await uploadLibrary.setTemplateImageFromFile({ type: 'image/png' });
assert.equal(uploadLibrary.ui.templateDraft.image, 'data:image/png;base64,bmV3');
assert.equal(uploadLibrary.ui.imageError, '图片读取失败，请重试');

uploadLibrary.onPersistImage = async () => null;
await uploadLibrary.setTemplateImageFromFile(pngFile);
assert.equal(uploadLibrary.ui.templateDraft.image, 'data:image/png;base64,bmV3');
assert.equal(uploadLibrary.ui.imageError, '图片保存失败，请重试');

let pastedFile = null;
uploadLibrary.setTemplateImageFromFile = async (file) => { pastedFile = file; };
const clipboardImage = { type: 'image/webp' };
await uploadLibrary.handleClipboardItems([{ type: 'image/webp', getAsFile: () => clipboardImage }]);
assert.equal(pastedFile, clipboardImage);
const explorerImageFile = { type: '', name: 'copied-image.png' };
await uploadLibrary.handleClipboardItems([], [explorerImageFile]);
assert.equal(pastedFile, explorerImageFile);
const explorerFileItem = { kind: 'file', type: '', getAsFile: () => explorerImageFile };
await uploadLibrary.handleClipboardItems([explorerFileItem]);
assert.equal(pastedFile, explorerImageFile);
await uploadLibrary.handleClipboardItems([]);
assert.equal(uploadLibrary.ui.imageError, '剪贴板中没有可用图片');

Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: {
    clipboard: {
      read: async () => [{ types: ['text/uri-list'], getType: async () => ({}) }],
    },
  },
});
await uploadLibrary.pasteTemplateImage();
assert.equal(uploadLibrary.ui.imageError, '未读取到图片；从资源管理器复制文件后请按 Ctrl+V 粘贴');
globalThis.navigator.clipboard.read = async () => { throw new Error('not allowed'); };
await uploadLibrary.pasteTemplateImage();
assert.equal(uploadLibrary.ui.imageError, '未读取到图片；从资源管理器复制文件后请按 Ctrl+V 粘贴');
delete globalThis.navigator;

let pastePrevented = false;
uploadLibrary.root = { querySelector: () => ({}) };
uploadLibrary.handleClipboardItems = (items, files) => {
  uploadLibrary.pastedItems = items;
  uploadLibrary.pastedFiles = files;
};
uploadLibrary.handlePaste({
  clipboardData: { items: [], files: [explorerImageFile] },
  preventDefault: () => { pastePrevented = true; },
});
assert.equal(pastePrevented, true);
assert.equal(uploadLibrary.pastedFiles[0], explorerImageFile);
pastePrevented = false;
uploadLibrary.handlePaste({
  clipboardData: { items: [{ type: 'text/plain' }], files: [] },
  preventDefault: () => { pastePrevented = true; },
});
assert.equal(pastePrevented, false);

const dropLibrary = createLibraryHarness();
dropLibrary.ui = {
  ...dropLibrary.ui,
  mode: 'new',
  templateDraft: { name: '', groupId: DEFAULT_GROUP_ID, content: '', image: '' },
  imageDragging: false,
};
let droppedFile = null;
dropLibrary.setTemplateImageFromFile = (file) => { droppedFile = file; };
dropLibrary.render = () => {};
const dropZone = { matches: (selector) => selector === '[data-role="template-image-dropzone"]' };
let dragPrevented = false;
dropLibrary.handleImageDragEnter({
  target: dropZone,
  dataTransfer: { types: ['Files'] },
  preventDefault: () => { dragPrevented = true; },
});
assert.equal(dragPrevented, true);
assert.equal(dropLibrary.ui.imageDragging, true);
dragPrevented = false;
const imageDragTransfer = { types: ['Files'], dropEffect: 'none' };
dropLibrary.handleDragOver({
  target: dropZone,
  dataTransfer: imageDragTransfer,
  preventDefault: () => { dragPrevented = true; },
});
assert.equal(dragPrevented, true);
assert.equal(imageDragTransfer.dropEffect, 'copy');
dropLibrary.handleImageDrop({
  target: dropZone,
  dataTransfer: { files: [explorerImageFile] },
  preventDefault: () => {},
});
assert.equal(droppedFile, explorerImageFile);
assert.equal(dropLibrary.ui.imageDragging, false);

const draggedGroup = addGroup(dropLibrary.state, '拖拽分组');
const sourceClasses = new Set();
const sourceRow = {
  dataset: { groupId: draggedGroup.id },
  classList: { add: (...names) => names.forEach((name) => sourceClasses.add(name)), remove: (...names) => names.forEach((name) => sourceClasses.delete(name)) },
};
const groupDragTransfer = { types: ['text/plain'], dropEffect: 'none', effectAllowed: 'none', setData: () => {} };
dropLibrary.handleDragStart({ target: { closest: () => sourceRow }, dataTransfer: groupDragTransfer });
assert.equal(sourceClasses.has('is-dragging'), true);
assert.equal(groupDragTransfer.effectAllowed, 'move');
const targetClasses = new Set();
const targetRow = {
  dataset: { groupId: dropLibrary.state.groups[1].id },
  classList: { add: (...names) => names.forEach((name) => targetClasses.add(name)), remove: (...names) => names.forEach((name) => targetClasses.delete(name)) },
};
dropLibrary.root.querySelectorAll = (selector) => selector.includes('is-dragging') ? [sourceRow] : [targetRow];
let groupDragPrevented = false;
dropLibrary.handleDragOver({
  target: { closest: () => targetRow },
  dataTransfer: groupDragTransfer,
  preventDefault: () => { groupDragPrevented = true; },
});
assert.equal(groupDragPrevented, true);
assert.equal(groupDragTransfer.dropEffect, 'move');
assert.equal(targetClasses.has('is-drop-before'), true);
dropLibrary.handleDragEnd();
assert.equal(sourceClasses.has('is-dragging'), false);
assert.equal(targetClasses.has('is-drop-before'), false);

const draggingForm = draftLibrary.renderTemplateForm();
assert.match(draggingForm, /data-role="template-image-dropzone"/);
draftLibrary.ui.imageDragging = true;
assert.match(draftLibrary.renderTemplateForm(), /prompt-template-image-field is-dragging/);
assert.match(draftLibrary.renderTemplateForm(), /松开上传图片/);
assert.match(css, /\.prompt-template-image-field\.is-dragging/);
assert.match(css, /\.prompt-group-row\.is-dragging\s*\{[^}]*opacity:\s*\.4/s);
assert.match(css, /\.prompt-group-row\.is-drop-before::before,[\s\S]*background:\s*var\(--Colors-Accent-Accent-9\)/s);
assert.match(css, /\.prompt-group-row\.is-drop-before::before\s*\{[^}]*top:\s*-5px/s);
assert.match(css, /\.prompt-group-row\.is-drop-after::after\s*\{[^}]*bottom:\s*-5px/s);

const viewerLibrary = createLibraryHarness();
const viewerImage = 'data:image/png;base64,dmlld2Vy';
viewerLibrary.state.templates[0].image = viewerImage;
viewerLibrary.ui.selectedTemplateId = viewerLibrary.state.templates[0].id;
viewerLibrary.ui.imageViewerOpen = false;
assert.ok(viewerLibrary.renderDetailPane().includes(`src="${viewerImage}"`));
assert.match(viewerLibrary.renderDetailPane(), /aria-label="查看模板大图"/);
let viewerFocused = false;
const viewerTrigger = { focus: () => { viewerFocused = true; } };
viewerLibrary.root = {
  querySelector: () => ({ focus: () => {} }),
  classList: { contains: () => true },
};
globalThis.requestAnimationFrame = (callback) => callback();
viewerLibrary.openImageViewer(viewerTrigger);
assert.equal(viewerLibrary.ui.imageViewerOpen, true);
viewerLibrary.closeImageViewer();
assert.equal(viewerLibrary.ui.imageViewerOpen, false);
assert.equal(viewerFocused, true);
let libraryClosed = false;
viewerLibrary.close = () => { libraryClosed = true; };
viewerLibrary.ui.imageViewerOpen = true;
viewerLibrary.imageViewerTrigger = viewerTrigger;
viewerLibrary.handleKeydown({ key: 'Escape' });
assert.equal(viewerLibrary.ui.imageViewerOpen, false);
assert.equal(libraryClosed, false);

globalThis.window = { innerWidth: 1280, innerHeight: 800 };
const trigger = { getBoundingClientRect: () => ({ top: 100, right: 600, bottom: 132 }) };
const templateLibrary = createLibraryHarness();
const initialTemplateCount = templateLibrary.state.templates.length;
templateLibrary.requestDeleteTemplate(templateLibrary.ui.selectedTemplateId, trigger);
assert.equal(templateLibrary.state.templates.length, initialTemplateCount);
assert.match(templateLibrary.renderDeleteConfirmation(), /prompt-delete-popover/);
assert.doesNotMatch(templateLibrary.renderDeleteConfirmation(), /prompt-confirm-backdrop/);
templateLibrary.handleClick({ target: { closest: () => null } });
assert.equal(templateLibrary.ui.confirmation, null);
templateLibrary.requestDeleteTemplate(templateLibrary.ui.selectedTemplateId, trigger);
templateLibrary.handleKeydown({ key: 'Escape' });
assert.equal(templateLibrary.ui.confirmation, null);
templateLibrary.requestDeleteTemplate(templateLibrary.ui.selectedTemplateId, trigger);
templateLibrary.confirmDeleteTemplate();
assert.equal(templateLibrary.state.templates.length, initialTemplateCount - 1);
assert.equal(templateLibrary.lastNotice, '模板已删除');

const groupLibrary = createLibraryHarness();
const emptyGroup = addGroup(groupLibrary.state, '空分组');
groupLibrary.requestDeleteGroup(emptyGroup.id, trigger);
assert.equal(groupLibrary.ui.confirmation.strategy, 'delete-empty');
assert.equal((groupLibrary.renderDeleteConfirmation().match(/data-action="confirm-delete-group"/g) || []).length, 1);
groupLibrary.confirmDeleteGroup();
assert.equal(groupLibrary.state.groups.some((group) => group.id === emptyGroup.id), false);

const populatedGroup = addGroup(groupLibrary.state, '非空分组');
const groupedTemplate = saveTemplate(groupLibrary.state, {
  name: '待迁移模板',
  groupId: populatedGroup.id,
  content: '测试内容',
});
groupLibrary.requestDeleteGroup(populatedGroup.id, trigger);
const populatedConfirmation = groupLibrary.renderDeleteConfirmation();
assert.match(populatedConfirmation, /type="radio"[^>]*value="delete-templates"/);
assert.match(populatedConfirmation, /type="radio"[^>]*value="move-to-default"/);
assert.equal((populatedConfirmation.match(/data-action="confirm-delete-group"/g) || []).length, 1);
assert.equal(groupLibrary.ui.confirmation.strategy, 'delete-templates');
groupLibrary.handleChange({
  target: {
    matches: (selector) => selector === '[data-role="delete-group-strategy"]',
    value: 'move-to-default',
  },
});
assert.equal(groupLibrary.ui.confirmation.strategy, 'move-to-default');
groupLibrary.confirmDeleteGroup();
assert.equal(groupLibrary.state.groups.some((group) => group.id === populatedGroup.id), false);
assert.equal(groupLibrary.state.templates.find((template) => template.id === groupedTemplate.id)?.groupId, DEFAULT_GROUP_ID);

const deleteChoiceGroup = addGroup(groupLibrary.state, '删除模板分组');
const deletedWithGroup = saveTemplate(groupLibrary.state, {
  name: '随分组删除模板',
  groupId: deleteChoiceGroup.id,
  content: '测试删除内容',
});
groupLibrary.ui.editingGroupId = deleteChoiceGroup.id;
groupLibrary.requestDeleteGroup(deleteChoiceGroup.id, trigger);
assert.equal(groupLibrary.ui.confirmation.strategy, 'delete-templates');
groupLibrary.confirmDeleteGroup();
assert.equal(groupLibrary.state.groups.some((group) => group.id === deleteChoiceGroup.id), false);
assert.equal(groupLibrary.state.templates.some((template) => template.id === deletedWithGroup.id), false);
assert.equal(groupLibrary.ui.editingGroupId, null);

const categoryClasses = new Set();
const leftCategoryButton = { disabled: false };
const rightCategoryButton = { disabled: false };
const categoryScroller = {
  classList: {
    toggle: (name, enabled) => enabled ? categoryClasses.add(name) : categoryClasses.delete(name),
  },
  querySelector: (selector) => selector.endsWith('.is-left') ? leftCategoryButton : rightCategoryButton,
};
const categories = {
  scrollWidth: 600,
  clientWidth: 200,
  scrollLeft: 0,
  scrollByOptions: null,
  scrollBy(options) { this.scrollByOptions = options; },
};
let visibleCategoryOptions = null;
const visibleCategory = {
  dataset: { groupId: 'group-hidden' },
  scrollIntoView(options) { visibleCategoryOptions = options; },
};
const categoryLibrary = Object.create(PromptTemplateLibrary.prototype);
categoryLibrary.root = {
  querySelector: (selector) => selector === '.prompt-template-categories' ? categories : categoryScroller,
  querySelectorAll: () => [visibleCategory],
};
categoryLibrary.updateCategoryScrollControls();
assert.equal(categoryClasses.has('can-scroll-left'), false);
assert.equal(categoryClasses.has('can-scroll-right'), true);
assert.equal(leftCategoryButton.disabled, true);
assert.equal(rightCategoryButton.disabled, false);
categories.scrollLeft = 200;
categoryLibrary.updateCategoryScrollControls();
assert.equal(categoryClasses.has('can-scroll-left'), true);
assert.equal(categoryClasses.has('can-scroll-right'), true);
assert.equal(leftCategoryButton.disabled, false);
assert.equal(rightCategoryButton.disabled, false);
categoryLibrary.scrollCategories(1);
assert.deepEqual(categories.scrollByOptions, { left: 140, behavior: 'smooth' });
let wheelPrevented = false;
categoryLibrary.handleCategoryWheel({
  target: { closest: () => categories },
  deltaX: 0,
  deltaY: 40,
  preventDefault: () => { wheelPrevented = true; },
});
assert.equal(categories.scrollLeft, 240);
assert.equal(wheelPrevented, true);
categoryLibrary.ensureCategoryVisible('group-hidden');
assert.deepEqual(visibleCategoryOptions, { behavior: 'smooth', block: 'nearest', inline: 'nearest' });

const noticeLibrary = Object.create(PromptTemplateLibrary.prototype);
noticeLibrary.ui = { notice: '' };
noticeLibrary.noticeTimer = null;
noticeLibrary.render = () => {};
noticeLibrary.showNotice('自动消失通知');
assert.equal(noticeLibrary.ui.notice, '自动消失通知');
await new Promise((resolve) => setTimeout(resolve, 2100));
assert.equal(noticeLibrary.ui.notice, '');
delete globalThis.window;

console.log('prompt template UI checks passed');

// 设置面板「API 配置页」交互契约门禁
//
// [7.1 门禁升级] 原实现全部是「读 SettingsPanel.js 源码文本，看里面有没有某个字符串」——
// 这有两个问题：
//   1) **太弱**：只要 `data-action="select-platform"` 这行字还在文件里就通过，哪怕它
//      被挪到一个永不渲染的分支、或被注释掉；
//   2) **太脆**：把标记从模板串改成 DOM API 构造（等价重构）就会误报。
//
// 现在改为**渲染后断言**：import SettingsPanel，用最小桩驱动 `renderApi()`，
// 直接断言**产出的 markup** 里有这些交互钩子 —— 这才是"UI 真的会渲染出这个按钮"的证据。
//
// CSS 部分（`.settings-api-body` 的栅格等）保留文本断言：Node 无法 import 样式表，
// 这是本质约束，不是偷懒。
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { SettingsPanel } from '../src/SettingsPanel.js';

// ---------------------------------------------------------------------------
// 渲染 API 配置页（最小桩：不引入 jsdom —— 本仓 vitest 刻意使用 node 环境）
// ---------------------------------------------------------------------------
const renderApiPage = () => {
  const panel = Object.create(SettingsPanel.prototype);
  panel.icons = new Proxy({}, { get: () => '<svg></svg>' });
  panel.icon = SettingsPanel.prototype.icon;
  panel.root = { innerHTML: '', querySelector: () => null };
  panel.page = 'api';
  panel.apiTab = 'generate';
  panel.apiLoaded = true;
  panel.sponsorOpen = false;
  panel.apiNotice = '';
  panel.apiNoticeType = '';
  panel.apiVerifyResult = '';
  panel.apiVerifyType = '';
  panel.apiVerifying = '';
  panel.generalNotice = '';
  panel.deleteConfirmation = null;
  panel.storageConfirmation = null;
  panel.storage = {
    dataDir: '/tmp/data',
    defaultDataDir: '/tmp/data',
    configDir: '/tmp/cfg',
    appConfigDir: '/tmp/cfg',
    usingDefault: true,
    platform: 'win32',
    freeSpace: 1024,
  };
  panel.apiSettings = {
    activePlatformId: 'p1',
    platforms: [{
      id: 'p1',
      name: '示例平台',
      baseURL: 'https://api.example.com',
      apiKey: '',
      protocol: 'openai',
      imageModels: ['img-a'],
      textModels: ['text-a'],
    }],
    translationPlatform: null,
  };
  panel.persistedPlatformIds = new Set(['p1']);
  // 删除确认弹层是独立渲染分支（renderDeleteConfirmation），需先进入确认态才会产出 markup
  panel.deleteConfirmation = { platformId: 'p1', anchor: { placement: 'below', left: 10, top: 20 } };

  const html = panel.renderApi() + panel.renderDeleteConfirmation();
  assert.ok(typeof html === 'string' && html.length > 0, 'renderApi() 应产出非空 markup');
  return html;
};

const apiHtml = renderApiPage();

// ---------------------------------------------------------------------------
// 行为面：渲染产物里必须带这些交互钩子
// ---------------------------------------------------------------------------
for (const [pattern, message] of [
  [/data-action="select-platform"/, 'platform rows should switch the active platform'],
  [/data-field="name"/, 'platform name should be editable'],
  [/data-field="baseURL"/, 'request URL should be editable'],
  [/data-field="apiKey"/, 'API key should be editable without returning the saved secret'],
  [/data-action="save-platform"/, 'save should persist the active platform'],
  [/data-action="add-platform"/, 'platforms should be addable'],
  [/data-action="delete-platform"/, 'platforms should be deletable'],
  [/data-action="confirm-delete-platform"/, 'platform deletion should use an anchored confirmation popover'],
  [/data-action="add-model"/, 'models should support manual addition'],
  [/data-action="delete-model"/, 'models should be removable'],
  [/draggable="true"[^>]*data-platform-id=/, 'platform drag handle should be draggable'],
]) {
  assert.match(apiHtml, pattern, message);
}

// 渲染产物里不得出现「被禁用的平台行」——平台列表必须始终可操作
assert.doesNotMatch(
  apiHtml,
  /class="settings-platform-item[^>]*"\s+disabled/,
  'platform rows must not be disabled',
);

// 删除确认必须走锚定弹层，不得回退到浏览器原生 confirm
assert.doesNotMatch(apiHtml, /window\.confirm\(/, 'platform deletion should not use the browser confirm dialog');

// ---------------------------------------------------------------------------
// 结构面：handleDrop 是事件处理器（不产出 markup），保留文本断言
// ---------------------------------------------------------------------------
const source = fs.readFileSync(new URL('../src/SettingsPanel.js', import.meta.url), 'utf8');
assert.match(source, /handleDrop\(event\)/, 'platform order should update on drop');
assert.doesNotMatch(source, /window\.confirm\(/, 'SettingsPanel 源码不应使用浏览器原生 confirm');

// ---------------------------------------------------------------------------
// 样式面：CSS 无法被 Node import，保留文本断言（本质约束）
// ---------------------------------------------------------------------------
const styles = fs.readFileSync(new URL('../src/settings-panel.css', import.meta.url), 'utf8');

assert.doesNotMatch(styles, /\.settings-platforms\s*\{[^}]*height:/, 'platform list height should follow the number of platform rows');
assert.match(styles, /\.settings-api-body\s*\{[^}]*grid-template-columns:\s*clamp\(180px,\s*25\.862%,\s*240px\)\s+minmax\(0,\s*1fr\)/, 'API sidebar should shrink while details fill the remaining width');
assert.match(styles, /\.settings-api-content\s*\{[^}]*width:\s*100%/, 'API detail stack should use the available column width');
assert.match(styles, /\.settings-api-card\s*\{[^}]*width:\s*100%/, 'API cards should fill the detail column');
assert.match(styles, /\.settings-api-heading p\s*\{[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap/, 'API heading description should not overflow its fixed-height card');
assert.match(styles, /\.settings-sections button\s*\{[^}]*white-space:\s*nowrap/, 'data-management button labels should never wrap');

console.log('settings API interaction contract is wired（渲染产物断言 + CSS 文本断言）');

// [7.1 门禁升级] 本脚本的主体是模态遮罩的主题 token 与 lightbox 元数据显隐，
// 前者是 CSS 变量（Node 无法 import 样式表），后者深度依赖真实 DOM（this.elements、
// hidden 属性），两者都是本质约束，保留文本断言。
//
// 但"删除确认弹层的 markup"是可以真渲染的：GenerationLog.renderDeleteConfirmation 只读
// this.confirmation 就返回字符串。改为真渲染后断言——旧的文本断言只看源码里有没有
// "彻底删除"这几个字，把弹层改成永远返回空串也会通过。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { GenerationLog } from '../src/GenerationLog.js';

// ---------------------------------------------------------------------------
// 行为面：删除确认弹层必须真的渲染出来
// ---------------------------------------------------------------------------
const log = Object.create(GenerationLog.prototype);
log.icon = () => '<svg></svg>';

// 没有确认态时必须什么都不渲染（否则会常驻一个不可见的弹层）
log.confirmation = null;
assert.equal(log.renderDeleteConfirmation(), '', 'without a pending confirmation nothing must be rendered');

log.confirmation = { anchor: { placement: 'below', left: 12, top: 34 }, logs: [{ id: 'a' }, { id: 'b' }] };
const html = log.renderDeleteConfirmation();
assert.match(html, /prompt-delete-popover/, 'the confirmation must use the anchored popover');
assert.match(html, /彻底删除/, 'the confirmation must name the destructive action');
assert.match(html, /data-action="confirm-delete-log"/, 'the confirmation must expose a confirm action');
assert.match(html, /data-action="cancel-delete-confirmation"/, 'the confirmation must expose a cancel action');
assert.match(html, /彻底删除 2 条记录/, 'the confirmation must count the records it will delete');
assert.match(html, /left:12px;top:34px/, 'the popover must be positioned at the anchor');
assert.doesNotMatch(html, /window\.confirm/, 'deletion must not fall back to the native confirm dialog');

// 锚点在上方时必须带对应的定位 class
log.confirmation.anchor.placement = 'above';
assert.match(log.renderDeleteConfirmation(), /is-above/, 'an anchor above the trigger must flip the popover');

const lightbox = readFileSync(new URL('../src/ImageLightbox.js', import.meta.url), 'utf8');
const index = readFileSync(new URL('../canvas.html', import.meta.url), 'utf8');
const styles = ['prompt-template-library.css', 'generation-log.css', 'settings-panel.css', 'image-lightbox.css']
  .map((file) => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8'));

// [R8-stale] 原断言"--modal-backdrop 直接取 Colors/Neutral/Neutral/Alpha/2"已过期：
// backdrop 已重构为两级变量（canvas.html:26-29）—— --Custom-modal-backdrop 定义
// 具体色值（亮色 rgba(248,250,252,0.42)，暗色由 [data-theme="dark"] 覆盖），
// --modal-backdrop 引用之。意图不变：模态遮罩走主题化 token 而非硬编码。
assert.match(index, /--Custom-modal-backdrop:\s*rgba\(248, 250, 252, 0\.42\)/);
assert.match(index, /--modal-backdrop:\s*var\(--Custom-modal-backdrop\)/);
assert.match(index, /--modal-backdrop-blur: blur\(18px\)/);
styles.forEach((source) => assert.match(source, /var\(--modal-backdrop\)/));
assert.match(lightbox, /data-il="elapsed-separator"/);
assert.match(lightbox, /const hasElapsed = Number\(image\.elapsed\) > 0/);
assert.match(lightbox, /this\.paramsSection\.hidden = !Object\.values\(params\)\.some\(Boolean\)/);
assert.match(lightbox, /this\.elements\.created\.hidden = !this\.elements\.created\.textContent/);
assert.match(lightbox, /this\.elements\.size\.parentElement\.hidden = false/);
assert.doesNotMatch(lightbox.slice(lightbox.indexOf('  renderMeasuredData() {'), lightbox.indexOf('  applyResultGeometry(image) {')), /paramsSection/);

console.log('modal overlay and image metadata visibility are wired');

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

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

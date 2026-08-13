import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const lightbox = readFileSync(new URL('../src/ImageLightbox.js', import.meta.url), 'utf8');
const index = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const styles = ['prompt-template-library.css', 'generation-log.css', 'settings-panel.css', 'image-lightbox.css']
  .map((file) => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8'));

assert.match(index, /--modal-backdrop: var\(--Colors-Neutral-Neutral-Alpha-2\)/);
assert.match(index, /--modal-backdrop-blur: blur\(18px\)/);
styles.forEach((source) => assert.match(source, /var\(--modal-backdrop\)/));
assert.match(lightbox, /data-il="elapsed-separator"/);
assert.match(lightbox, /const hasElapsed = Number\(image\.elapsed\) > 0/);
assert.match(lightbox, /this\.paramsSection\.hidden = !Object\.values\(params\)\.some\(Boolean\)/);
assert.match(lightbox, /this\.elements\.created\.hidden = !this\.elements\.created\.textContent/);
assert.match(lightbox, /this\.elements\.size\.parentElement\.hidden = false/);
assert.doesNotMatch(lightbox.slice(lightbox.indexOf('  renderMeasuredData() {'), lightbox.indexOf('  applyResultGeometry(image) {')), /paramsSection/);

console.log('modal overlay and image metadata visibility are wired');

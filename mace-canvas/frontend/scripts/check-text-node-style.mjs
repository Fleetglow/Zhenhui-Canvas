import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, '..', 'src', 'NodeManager.js'), 'utf8');

assert.match(
  source,
  /function readTextNodeStyle\(theme\)[\s\S]*?radius:\s*theme\.radius12[\s\S]*?contentPadding:\s*theme\.space16[\s\S]*?toolbarPaddingX:\s*theme\.space12[\s\S]*?toolbarPaddingY:\s*theme\.space8/,
  'text node style should preserve the Figma 300x200 card using runtime Theme radius and spacing tokens'
);

assert.match(
  source,
  /textMain:\s*colorToken\(cssVar\('--text-main'[\s\S]*?textSecond:\s*colorToken\(cssVar\('--text-second'[\s\S]*?textDisable:\s*colorToken\(cssVar\('--text-disable'[\s\S]*?panelSolid:\s*colorToken\(cssVar\('--panel-solid'/,
  'text node should read semantic Theme CSS variables for text and panel colors'
);

assert.match(
  source,
  /neutral1:\s*colorToken\(cssVar\('--colors-neutral-neutral-1'[\s\S]*?neutral12:\s*colorToken\(cssVar\('--colors-neutral-neutral-12'[\s\S]*?neutralAlpha4:\s*colorToken\(cssVar\('--colors-neutral-neutral-alpha-4'[\s\S]*?neutralAlpha12:\s*colorToken\(cssVar\('--colors-neutral-neutral-alpha-12'/,
  'text node should read Theme Neutral CSS variables instead of static token values'
);

assert.match(
  source,
  /radius12:\s*numberToken\(cssVar\('--radius-12'[\s\S]*?space4:\s*numberToken\(cssVar\('--spacing-4'[\s\S]*?space8:\s*numberToken\(cssVar\('--spacing-8'[\s\S]*?space12:\s*numberToken\(cssVar\('--spacing-12'[\s\S]*?space16:\s*numberToken\(cssVar\('--spacing-16'/,
  'text node should read Theme Radius and Spacing CSS variables'
);

assert.match(
  source,
  /text:\s*'\/icons\/text-icon\.svg'[\s\S]*?template:\s*'\/icons\/template-icon\.svg'[\s\S]*?translate:\s*'\/icons\/translate-icon\.svg'[\s\S]*?optimize:\s*'\/icons\/optimize-icon\.svg'/,
  'text node should use the Figma-matched text, template, translate, and optimize icons'
);

assert.match(
  source,
  /drawTextContent\(container, w, h\)[\s\S]*?const S = this\.textNodeStyle[\s\S]*?hint\.anchor\.set\(0, 0\)[\s\S]*?hint\.position\.set\(S\.contentPadding, S\.contentPadding\)/,
  'text node placeholder should be top-left aligned at 16px, not centered'
);

assert.match(
  source,
  /addIcon\(container, 'template'[\s\S]*?addIcon\(container, 'translate'[\s\S]*?addIcon\(container, 'optimize'/,
  'text node toolbar should use template, translate, and optimize icons'
);

assert.match(
  source,
  /const showTextPorts = type === 'text' \? selected : true/,
  'text node connection points should appear only when the text node is selected'
);

assert.match(
  source,
  /drawBackground\(g, w, h, selected, state = 'default'\)[\s\S]*?const C = this\.theme[\s\S]*?C\.neutralAlpha4/,
  'node background should use the Theme default border token matching the Figma text node'
);

assert.match(
  source,
  /drawBackground\(g, w, h, selected, state = 'default'\)[\s\S]*?const C = this\.theme[\s\S]*?C\.neutralAlpha12/,
  'node background should use the Theme selected border token matching the Figma text node'
);

console.log('text node style matches Figma source rules');

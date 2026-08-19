import assert from 'node:assert/strict';
import fs from 'node:fs';

const source = fs.readFileSync(new URL('../src/SettingsPanel.js', import.meta.url), 'utf8');
const styles = fs.readFileSync(new URL('../src/settings-panel.css', import.meta.url), 'utf8');

assert.match(source, /data-action="select-platform"/, 'platform rows should switch the active platform');
assert.match(source, /data-field="name"/, 'platform name should be editable');
assert.match(source, /data-field="baseURL"/, 'request URL should be editable');
assert.match(source, /data-field="apiKey"/, 'API key should be editable without returning the saved secret');
assert.match(source, /data-action="save-platform"/, 'save should persist the active platform');
assert.match(source, /data-action="add-platform"/, 'platforms should be addable');
assert.match(source, /data-action="delete-platform"/, 'platforms should be deletable');
assert.match(source, /data-action="confirm-delete-platform"/, 'platform deletion should use an anchored confirmation popover');
assert.doesNotMatch(source, /window\.confirm\(/, 'platform deletion should not use the browser confirm dialog');
assert.match(source, /draggable="true"[^>]*data-platform-id=/, 'platform drag handle should be draggable');
assert.match(source, /handleDrop\(event\)/, 'platform order should update on drop');
assert.match(source, /data-action="add-model"/, 'models should support manual addition');
assert.match(source, /data-action="delete-model"/, 'models should be removable');
assert.doesNotMatch(source, /class="settings-platform-item[^>]*" disabled/, 'platform rows must not be disabled');
assert.doesNotMatch(styles, /\.settings-platforms\s*\{[^}]*height:/, 'platform list height should follow the number of platform rows');
assert.match(styles, /\.settings-api-body\s*\{[^}]*grid-template-columns:\s*clamp\(180px,\s*25\.862%,\s*240px\)\s+minmax\(0,\s*1fr\)/, 'API sidebar should shrink while details fill the remaining width');
assert.match(styles, /\.settings-api-content\s*\{[^}]*width:\s*100%/, 'API detail stack should use the available column width');
assert.match(styles, /\.settings-api-card\s*\{[^}]*width:\s*100%/, 'API cards should fill the detail column');
assert.match(styles, /\.settings-api-heading p\s*\{[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap/, 'API heading description should not overflow its fixed-height card');
assert.match(styles, /\.settings-sections button\s*\{[^}]*white-space:\s*nowrap/, 'data-management button labels should never wrap');

console.log('settings API interaction contract is wired');

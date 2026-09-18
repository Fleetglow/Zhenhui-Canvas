import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
const start = source.indexOf('function applyProject(');
const end = source.indexOf('\nasync function loadProjectIndex()', start);
assert.ok(start >= 0 && end > start, 'applyProject implementation was not found');

let restores = 0;
const state = {
  projectRevision: 3,
  position: {},
  generationLogs: [],
  selectedNodeId: 7,
  selectedNodeIds: new Set([7]),
  nodeManager: {
    selectedIds: new Set([7]),
    openGenerationMenu: '7:resolution',
    openGenerationParamsNodeId: 7,
    forceOpenGenerationParams: true,
    // [R16-2] applyProject 现通过显式契约读写浮层状态（不再直读私有字段）
    getUiState() {
      return {
        openGenerationMenu: this.openGenerationMenu,
        openGenerationParamsNodeId: this.openGenerationParamsNodeId,
        forceOpenGenerationParams: this.forceOpenGenerationParams,
      };
    },
    setUiState(uiState = {}) {
      Object.assign(this, uiState);
    },
    refreshTheme() {},
    restoreNodes() {
      restores += 1;
      this.selectedIds.clear();
      this.openGenerationMenu = null;
      this.openGenerationParamsNodeId = null;
      this.forceOpenGenerationParams = false;
    },
    restoreSelection(ids) {
      this.selectedIds = new Set(ids);
      state.selectedNodeIds = new Set(ids);
      state.selectedNodeId = ids.at(-1) ?? null;
    },
    resumeGenerations() {},
  },
  connectionManager: { restoreConnections() {} },
  agentPanel: { loadProject() {}, resumeTasks() {} },
};
const context = vm.createContext({
  state,
  updateThemeButton() {},
  applyThemeToCanvas() {},
  updateTransform() {},
  updateColorPanel() {},
  console,
});
new vm.Script(`${source.slice(start, end)}\nglobalThis.applyProject = applyProject;`).runInContext(context);

context.applyProject({ revision: 3, nodes: [], connections: [] }, true);
assert.equal(restores, 0, 'project sync should ignore snapshots that are not newer');

context.applyProject({ revision: 4, nodes: [{ id: 7 }], connections: [] }, true);
assert.deepEqual([...state.nodeManager.selectedIds], [7], 'newer remote snapshots should preserve selected nodes');
assert.equal(state.nodeManager.openGenerationMenu, '7:resolution', 'newer remote snapshots should preserve the open generation menu');
assert.equal(state.nodeManager.openGenerationParamsNodeId, 7, 'newer remote snapshots should preserve the open generation parameter panel');
assert.equal(state.nodeManager.forceOpenGenerationParams, true, 'newer remote snapshots should preserve forced parameter visibility');

console.log('project sync preserves active generation controls');

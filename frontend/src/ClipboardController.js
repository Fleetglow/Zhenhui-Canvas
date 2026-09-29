import { isGenerationNode } from './constants.js';
import { cloneSerializable } from './NodeSerializer.js';
import { readSetting } from './settingsStore.js';

export class ClipboardController {
  constructor(nodeManager) {
    this.nm = nodeManager;

  }

  preserveCopiedConnections() {
    // 统一走 settingsStore：直读 localStorage 会绕过后端 SSE 同步下来的值，
    // 导致「设置改了不生效」，且默认语义（!== '0'）与 readSetting 的（=== '1' + fallback）不一致。
    return readSetting('preserveConnections');
  }

  selectedSnapshots() {
    const ids = new Set(this.nm.selectedIds);
    for (const id of ids) this.nm.containerDescendants(id).forEach((memberId) => ids.add(memberId));
    return this.nm.serializeNodes().filter((node) => ids.has(node.id));
  }

  normalizeCopiedGeneration(snapshot) {
    if (!isGenerationNode(snapshot) || snapshot.data?.status !== 'generating') return snapshot;
    Object.assign(snapshot.data, {
      status: 'idle', results: [], elapsed: 0, error: '', generationJobId: '', generationStartedAt: 0,
      generationBatchId: '', generationPreviewIds: [], generationRequest: null, generationSnapshot: null,
    });
    return snapshot;
  }

  copySelectedNodes() {
    const nodes = this.selectedSnapshots();
    if (!nodes.length) return false;
    const selected = new Set(nodes.map((node) => node.id));
    this.nm.clipboard = {
      nodes: cloneSerializable(nodes).map((node) => this.normalizeCopiedGeneration(node)),
      connections: this.preserveCopiedConnections()
        ? this.nm.state.connectionManager.serializeConnections()
          .filter((connection) => selected.has(connection.fromNodeId) || selected.has(connection.toNodeId))
        : [],
    };
    return true;
  }

  duplicateSnapshots(snapshots, connections, dx, dy, captureHistory = true) {
    if (!snapshots.length) return new Map();
    const idMap = new Map();
    const copies = snapshots.map((snapshot) => {
      const copy = this.nm.createNodeFromSnapshot(snapshot, snapshot.x + dx, snapshot.y + dy);
      idMap.set(snapshot.id, copy.id);
      return copy;
    });
    copies.forEach((copy) => {
      if (!Array.isArray(copy.data?.memberIds)) return;
      copy.data.memberIds = copy.data.memberIds
        .map((memberId) => idMap.get(Number(memberId)))
        .filter((memberId) => memberId != null);
    });
    this.nm.sanitizeContainerMembers();
    this.nm.applyContainerVisibility();
    connections.forEach((connection) => {
      this.nm.state.connectionManager?.createConnection(
        idMap.get(connection.fromNodeId) || connection.fromNodeId,
        idMap.get(connection.toNodeId) || connection.toNodeId,
        false,
      );
    });
    this.nm.deselectAll(false);
    copies.forEach((copy) => {
      if (this.nm.isCanvasHidden(copy.id)) return;
      this.nm.selectedIds.add(copy.id);
      this.nm.setSelected(copy.id, true);
      this.nm.selectedId = copy.id;
    });
    this.nm.setSelection(this.nm.selectedIds, { active: this.nm.selectedId });
    this.nm.updateParamPanels();
    this.nm.state.connectionManager?.redraw();
    this.nm.requestMinimapRender();
    if (captureHistory) this.nm.scheduleHistory();
    return idMap;
  }

  pasteCopiedNodes(x, y) {
    const snapshots = cloneSerializable(this.nm.clipboard.nodes || []);
    if (!snapshots.length) return false;
    const xs = snapshots.map((node) => node.x);
    const ys = snapshots.map((node) => node.y);
    const centerX = (Math.min(...xs) + Math.max(...xs)) / 2;
    const centerY = (Math.min(...ys) + Math.max(...ys)) / 2;
    this.duplicateSnapshots(snapshots, cloneSerializable(this.nm.clipboard.connections || []), x - centerX, y - centerY);
    return true;
  }

  duplicateSelectedNodes() {
    const snapshots = this.selectedSnapshots();
    if (!snapshots.length) return new Map();
    const selected = new Set(snapshots.map((node) => node.id));
    const connections = this.preserveCopiedConnections()
      ? this.nm.state.connectionManager.serializeConnections()
        .filter((connection) => selected.has(connection.fromNodeId) || selected.has(connection.toNodeId))
      : [];
    return this.duplicateSnapshots(snapshots, connections, 0, 0, false);
  }
}

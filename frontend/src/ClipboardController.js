import { isGenerationNode, NODE_CONFIG } from './constants.js';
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
    delete snapshot.data.generationPendingSubmission;
    return snapshot;
  }

  copySelectedNodes() {
    const nodes = this.selectedSnapshots();
    if (!nodes.length) return false;
    const selected = new Set(nodes.map((node) => node.id));
    this.nm.clipboard = {
      version: 1,
      projectId: this.nm.state.projectId || null,
      nodes: cloneSerializable(nodes).map((node) => this.normalizeCopiedGeneration(node)),
      connections: this.preserveCopiedConnections()
        ? this.nm.state.connectionManager.serializeConnections()
          .filter((connection) => selected.has(connection.fromNodeId) || selected.has(connection.toNodeId))
        : [],
    };
    return true;
  }

  serializeCopiedNodes() {
    return JSON.stringify(this.nm.clipboard);
  }

  parseCopiedNodes(serialized) {
    let payload;
    try {
      payload = JSON.parse(serialized);
    } catch {
      return null;
    }
    const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
    const validId = (id) => Number.isSafeInteger(id) && id > 0;
    if (!isObject(payload) || payload.version !== 1
      || (payload.projectId != null && typeof payload.projectId !== 'string')
      || !Array.isArray(payload.nodes) || !payload.nodes.length || !Array.isArray(payload.connections)) return null;
    const ids = new Set();
    for (const node of payload.nodes) {
      if (!isObject(node) || !validId(node.id) || ids.has(node.id)
        || typeof node.type !== 'string' || !Object.hasOwn(NODE_CONFIG, node.type)
        || ![node.x, node.y, node.w, node.h].every(Number.isFinite)
        || node.w <= 0 || node.h <= 0 || !isObject(node.data)) return null;
      const data = node.data;
      if (['text', 'prompt', 'image'].some((key) => data[key] != null && typeof data[key] !== 'string')
        || ['localReferences', 'inputOrder'].some((key) => data[key] != null
          && (!Array.isArray(data[key]) || data[key].some((value) => typeof value !== 'string')))
        || ['images', 'results'].some((key) => data[key] != null
          && (!Array.isArray(data[key]) || data[key].some((image) => !isObject(image)
            || (image.url != null && typeof image.url !== 'string'))))) return null;
      ids.add(node.id);
    }
    for (const connection of payload.connections) {
      if (!isObject(connection) || !validId(connection.fromNodeId) || !validId(connection.toNodeId)
        || connection.fromNodeId === connection.toNodeId
        || (!ids.has(connection.fromNodeId) && !ids.has(connection.toNodeId))) return null;
    }
    const sameProject = typeof payload.projectId === 'string' && payload.projectId.length > 0
      && payload.projectId === this.nm.state.projectId;
    // 外部端点及排序键必须在创建前确认存在，避免旧 ID 命中新副本。
    const retainedSource = (id) => ids.has(id) || (sameProject && this.nm.nodes.has(id));
    payload.connections = payload.connections.filter((connection) =>
      retainedSource(connection.fromNodeId) && retainedSource(connection.toNodeId));
    for (const node of payload.nodes) {
      if (!Array.isArray(node.data.inputOrder)) continue;
      node.data.inputOrder = node.data.inputOrder.filter((key) => {
        const match = /^(\d+):/.exec(key);
        return !match || retainedSource(Number(match[1]));
      });
    }
    return payload;
  }

  duplicateSnapshots(snapshots, connections, dx, dy, captureHistory = true) {
    if (!snapshots.length) return new Map();
    const idMap = new Map();
    const copies = [];
    const nextId = this.nm.nextId;
    try {
      for (const snapshot of snapshots) {
        const copy = this.nm.createNodeFromSnapshot(snapshot, snapshot.x + dx, snapshot.y + dy);
        copies.push(copy);
        idMap.set(snapshot.id, copy.id);
      }
    } catch {
      for (let id = nextId; id < this.nm.nextId; id++) {
        this.nm.nodes.get(id)?.container?.remove();
        this.nm.nodes.delete(id);
      }
      this.nm.nextId = nextId;
      return new Map();
    }
    copies.forEach((copy) => {
      const split = copy.data?.layerSplit;
      if (split) {
        split.sourceNodeId = idMap.get(split.sourceNodeId) ?? split.sourceNodeId;
        if (Array.isArray(split.childIds)) {
          split.childIds = split.childIds.map((id) => idMap.get(id)).filter((id) => id != null);
        }
      }
      if (Array.isArray(copy.data?.memberIds)) {
        copy.data.memberIds = copy.data.memberIds
          .map((memberId) => idMap.get(Number(memberId)))
          .filter((memberId) => memberId != null);
      }
      if (Array.isArray(copy.data?.inputOrder)) {
        copy.data.inputOrder = copy.data.inputOrder.map((key) => {
          const match = /^(\d+)(:.*)$/.exec(key);
          return match && idMap.has(Number(match[1])) ? `${idMap.get(Number(match[1]))}${match[2]}` : key;
        });
      }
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

  pasteCopiedNodes(x, y, serialized) {
    const clipboard = serialized === undefined ? this.nm.clipboard : this.parseCopiedNodes(serialized);
    if (!clipboard || !Number.isFinite(x) || !Number.isFinite(y)) return false;
    const snapshots = cloneSerializable(clipboard.nodes || []).map((node) => this.normalizeCopiedGeneration(node));
    if (!snapshots.length) return false;
    const xs = snapshots.map((node) => node.x);
    const ys = snapshots.map((node) => node.y);
    const centerX = Math.min(...xs) / 2 + Math.max(...xs) / 2;
    const centerY = Math.min(...ys) / 2 + Math.max(...ys) / 2;
    const dx = x - centerX;
    const dy = y - centerY;
    if (snapshots.some((node) => !Number.isFinite(node.x + dx) || !Number.isFinite(node.y + dy))) return false;
    this.nm.state.beginHistoryBatch?.();
    try {
      const idMap = this.duplicateSnapshots(snapshots, cloneSerializable(clipboard.connections || []), dx, dy, false);
      if (!idMap.size) return false;
      this.nm.adoptNodesAtExpandedCollection([...idMap.values()]);
      this.nm.scheduleHistory();
      return true;
    } finally {
      this.nm.state.endHistoryBatch?.();
    }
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

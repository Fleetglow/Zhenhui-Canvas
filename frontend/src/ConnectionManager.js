import * as PIXI from 'pixi.js';
import { icons as svgIcons } from './icons.js';
import { prefersReducedMotion, readSetting } from './settingsStore.js';
import { IMAGE_GENERATION_TYPE, LAYER_SPLIT_TYPE } from './constants.js';

function closestPointOnSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSquared)) : 0;
  const x = ax + dx * t;
  const y = ay + dy * t;
  return { x, y, distanceSquared: (px - x) ** 2 + (py - y) ** 2 };
}

function pointSegmentDistanceSquared(px, py, ax, ay, bx, by) {
  return closestPointOnSegment(px, py, ax, ay, bx, by).distanceSquared;
}

function segmentIntersection(a, b, c, d) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const ex = d.x - c.x;
  const ey = d.y - c.y;
  const denominator = dx * ey - dy * ex;
  if (!denominator) return null;
  const t = ((c.x - a.x) * ey - (c.y - a.y) * ex) / denominator;
  const u = ((c.x - a.x) * dy - (c.y - a.y) * dx) / denominator;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1
    ? { x: a.x + t * dx, y: a.y + t * dy, progress: t }
    : null;
}

// [R31] 按主题缓存 token 描边：键 = 主题标识 + token。网格/连线颜色由 CSS 变量
// 决定、只随主题变化，主题切换后 dataset.theme 改变使缓存键失效、自动重读，
// 免去每条连线重绘时的 getComputedStyle 读取，无需接主题切换事件钩子。
const strokeCache = new Map();

function readTokenStroke(token, fallback) {
  if (typeof document === 'undefined') return fallback;
  const cacheKey = `${document.documentElement.dataset.theme || 'light'}:${token}`;
  const cached = strokeCache.get(cacheKey);
  if (cached) return cached;
  const value = getComputedStyle(document.documentElement)
    .getPropertyValue(token)
    .trim();
  const rgba = value.match(/^rgba?\(([^)]+)\)$/i);
  if (!rgba) return fallback;
  const [r, g, b, a] = rgba[1].split(',').map((part) => Number(part.trim()));
  if (![r, g, b].every(Number.isFinite)) return fallback;
  const stroke = {
    color: (r << 16) + (g << 8) + b,
    alpha: Number.isFinite(a) ? a : 1,
  };
  strokeCache.set(cacheKey, stroke);
  return stroke;
}

function readConnectionStroke() {
  return readTokenStroke(
    '--Colors-Neutral-Neutral-Alpha-8',
    { color: 0x000830, alpha: 0.27450981736183167 }
  );
}

function readAnimationStroke() {
  return readTokenStroke(
    '--Colors-Neutral-Neutral-Alpha-12',
    { color: 0x000509, alpha: 0.8901960849761963 }
  );
}

function rectOverlapArea(ax, ay, aw, ah, bx, by, bw, bh) {
  const ox = Math.min(ax + aw, bx + bw) - Math.max(ax, bx);
  const oy = Math.min(ay + ah, by + bh) - Math.max(ay, by);
  return ox > 0 && oy > 0 ? ox * oy : 0;
}

export function getCurvePoint(from, to, t) {
  const inverse = 1 - t;
  const controlOffset = Math.abs(to.x - from.x) * 0.5;
  return {
    x: inverse ** 3 * from.x
      + 3 * inverse ** 2 * t * (from.x + controlOffset)
      + 3 * inverse * t ** 2 * (to.x - controlOffset)
      + t ** 3 * to.x,
    y: inverse ** 3 * from.y
      + 3 * inverse ** 2 * t * from.y
      + 3 * inverse * t ** 2 * to.y
      + t ** 3 * to.y,
  };
}

function drawCurveRange(graphics, from, to, start, end, steps = 12) {
  const first = getCurvePoint(from, to, start);
  graphics.moveTo(first.x, first.y);
  for (let index = 1; index <= steps; index += 1) {
    const point = getCurvePoint(from, to, start + ((end - start) * index) / steps);
    graphics.lineTo(point.x, point.y);
  }
}

const ANIMATION_DURATION = 1500;

// connection manager (PixiJS v8)
// Manages node-to-node Bezier connections.
export class ConnectionManager {
  constructor(state) {
    this.state = state;
    this.connections = [];
    this.drawingConnection = null;
    this.selectedConnection = null;
    this.hoveredConnection = null;
    this.lastHoverPoint = null;
    this.snapConnection = null;
    this.disconnectButton = this.createDisconnectButton();
    this.animationElapsed = 0;
    this.animationTickerAttached = false;
    this.animationTick = (ticker) => this.updateAnimations(ticker?.deltaMS || 16.67);
    this.reducedMotionQuery = typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : null;
    this.reducedMotion = prefersReducedMotion();
    this.reducedMotionQuery?.addEventListener?.('change', (event) => {
      this.reducedMotion = event.matches || readSetting('reduceMotion');
      this.syncAnimationTicker();
    });
    if (this.state.connectionLayer) this.state.connectionLayer.sortableChildren = true;
    this.syncAnimationTicker();
  }

  createDisconnectButton() {
    if (typeof document === 'undefined') return null;
    const layer = document.getElementById('connection-control-layer');
    if (!layer) return null;
    const button = document.createElement('button');
    button.className = 'connection-disconnect-btn';
    button.type = 'button';
    button.title = '断开连线';
    button.setAttribute('aria-label', '断开连线');
    button.innerHTML = svgIcons['template-close']
      ?.replace(/(fill|stroke)="var\([^"]+\)"/g, '$1="currentColor"') || '';
    button.addEventListener('pointerdown', (event) => event.stopPropagation());
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const connection = this.hoveredConnection;
      if (connection) {
        this.removeConnection(connection.fromNodeId, connection.toNodeId);
        this.setHoveredConnection(null);
      }
    });
    layer.appendChild(button);
    return button;
  }

  updateTransform() {
    const layer = this.disconnectButton?.parentElement;
    if (!layer) return;
    layer.style.transform = `translate(${this.state.position.x}px, ${this.state.position.y}px) scale(${this.state.scale})`;
  }

  setHoveredConnection(connection) {
    if (connection === this.hoveredConnection) return;
    const previous = this.hoveredConnection;
    this.hoveredConnection = connection;
    if (previous) this.redrawConnection(previous);
    if (connection) this.redrawConnection(connection);
    this.updateDisconnectButton();
  }

  disconnectButtonBlockedRects() {
    const nm = this.state.nodeManager;
    const nodes = nm?.nodes;
    if (!nodes) return [];
    const rects = [];
    const addRect = (x, y, w, h) => {
      if (w > 0 && h > 0) rects.push({ x, y, w, h });
    };
    for (const node of nodes.values()) {
      if (nm.isCanvasHidden?.(node.id)) continue;
      if (node.type !== 'collection' && node.type !== 'group') {
        addRect(node.x, node.y, node.w, node.h);
        addRect(node.x - 10, node.y + node.h / 2 - 10, 18, 20);
        addRect(node.x + node.w - 8, node.y + node.h / 2 - 10, 18, 20);
        addRect(node.x + node.w - 26, node.y + node.h - 26, 28, 28);
      } else if (node.type === 'collection' && node.data?.collapsed) {
        addRect(node.x, node.y, node.w, node.h);
      } else if (node.type === 'collection') {
        addRect(node.x, node.y, node.w, 46);
        addRect(node.x + node.w - 26, node.y + node.h - 26, 28, 28);
      } else if (node.type === 'group') {
        addRect(node.x, node.y, node.w, 52);
        addRect(node.x + node.w - 8, node.y + node.h / 2 - 10, 18, 20);
        addRect(node.x + node.w - 26, node.y + node.h - 26, 28, 28);
      }
    }
    if (nm.selectedIds?.size >= 2) {
      const selected = [...nm.selectedIds]
        .map((id) => nodes.get(id))
        .filter((node) => node && !nm.isCanvasHidden?.(node.id));
      if (selected.length >= 2) {
        const left = Math.min(...selected.map((node) => node.x));
        const top = Math.min(...selected.map((node) => node.y));
        const right = Math.max(...selected.map((node) => node.x + node.w));
        const bottom = Math.max(...selected.map((node) => node.y + node.h));
        const band = 14;
        addRect(left - band / 2, top - band / 2, right - left + band, band);
        addRect(left - band / 2, bottom - band / 2, right - left + band, band);
        addRect(left - band / 2, top - band / 2, band, bottom - top + band);
        addRect(right - band / 2, top - band / 2, band, bottom - top + band);
      }
    }
    return rects;
  }

  findDisconnectButtonPoint(from, to) {
    const rects = this.disconnectButtonBlockedRects();
    const mid = getCurvePoint(from, to, 0.5);
    if (!rects.length) return mid;
    const overlapAt = (point) => {
      let total = 0;
      for (const rect of rects) {
        total += rectOverlapArea(point.x - 12, point.y - 12, 24, 24, rect.x, rect.y, rect.w, rect.h);
      }
      return total;
    };
    const midOverlap = overlapAt(mid);
    if (midOverlap === 0) return mid;
    let anchorT = 0.5;
    if (this.lastHoverPoint) {
      let bestDist = Infinity;
      for (let t = 0.08; t <= 0.921; t += 0.04) {
        const pt = getCurvePoint(from, to, t);
        const dist = (pt.x - this.lastHoverPoint.x) ** 2 + (pt.y - this.lastHoverPoint.y) ** 2;
        if (dist < bestDist) {
          bestDist = dist;
          anchorT = t;
        }
      }
    }
    const candidates = [anchorT];
    for (let t = 0.08; t <= 0.921; t += 0.04) {
      candidates.push(Number(t.toFixed(2)));
    }
    candidates.sort((a, b) => Math.abs(a - anchorT) - Math.abs(b - anchorT));
    let bestPoint = mid;
    let bestOverlap = midOverlap;
    for (const t of candidates) {
      const point = getCurvePoint(from, to, t);
      const overlap = overlapAt(point);
      if (overlap === 0) return point;
      if (overlap < bestOverlap) {
        bestOverlap = overlap;
        bestPoint = point;
      }
    }
    return bestPoint;
  }

  updateDisconnectButton() {
    const button = this.disconnectButton;
    const connection = this.hoveredConnection;
    if (!button || !connection || !this.connections.includes(connection)) {
      button?.classList.remove('is-visible');
      return;
    }
    const ends = this.visualEnds(connection);
    if (!ends) {
      button.classList.remove('is-visible');
      return;
    }
    const { from, to } = ends;
    const point = this.findDisconnectButtonPoint(from, to);
    button.style.left = `${point.x}px`;
    button.style.top = `${point.y}px`;
    button.classList.add('is-visible');
  }

  isHoverSurfaceTarget(target) {
    if (!target?.closest) return false;
    if (target.closest('#canvas-container canvas')) return true;
    const nodeEl = target.closest('.canvas-node');
    if (!nodeEl) return false;
    if (nodeEl.classList.contains('canvas-node-collection') && !nodeEl.classList.contains('is-collapsed')) {
      return !target.closest('.canvas-collection-toggle, .canvas-container-title-input, .canvas-node-resize-handle, .canvas-node-port');
    }
    if (nodeEl.classList.contains('canvas-node-group')) {
      return !target.closest('.preview-node-header, .preview-columns-control, .canvas-container-title-input, .canvas-node-resize-handle, .canvas-node-port');
    }
    return false;
  }

  updateHoverAt(x, y, target) {
    if (
      this.drawingConnection
      || this.state.isPanning
      || this.state.isKnifeCutting
      || this.state.isBoxSelecting
      || this.state.nodeManager?.dragging
      || this.state.nodeManager?.resizing
      || this.state.nodeManager?.multiSelectionResizing
    ) {
      this.setHoveredConnection(null);
      return;
    }
    if (target?.closest?.('.connection-disconnect-btn')) return;
    if (!this.isHoverSurfaceTarget(target)) {
      this.lastHoverPoint = null;
      this.setHoveredConnection(null);
      return;
    }
    this.lastHoverPoint = { x, y };
    const threshold = 12 / Math.max(this.state.scale || 1, 0.1);
    this.setHoveredConnection(this.findConnectionAt(x, y, threshold));
  }

  serializeConnections() {
    return this.connections.map(({ fromNodeId, toNodeId }) => ({ fromNodeId, toNodeId }));
  }

  restoreConnections(savedConnections = []) {
    this.cancelDrawConnection();
    this.setHoveredConnection(null);
    this.snapConnection = null;
    this.connections.forEach((connection) => {
      connection.graphics?.destroy();
      connection.animationGraphics?.destroy();
    });
    this.connections = [];
    this.selectedConnection = null;
    savedConnections.forEach((connection) => {
      this.addConnection(Number(connection.fromNodeId), Number(connection.toNodeId));
    });
    this.redraw();
    this.state.nodeManager?.updateParamPanels();
  }

  setReducedMotion(enabled) {
    this.reducedMotion = Boolean(enabled || this.reducedMotionQuery?.matches);
    this.syncAnimationTicker();
  }

  setAnimationEnabled(enabled) {
    this.state.connectionFlowEnabled = enabled;
    this.syncAnimationTicker();
  }

  syncAnimationTicker() {
    const ticker = this.state.app?.ticker;
    const shouldRun = Boolean(ticker && !this.reducedMotion && this.state.connectionFlowEnabled !== false);
    if (shouldRun && !this.animationTickerAttached) {
      ticker.add(this.animationTick);
      this.animationTickerAttached = true;
    } else if (!shouldRun && this.animationTickerAttached) {
      ticker.remove(this.animationTick);
      this.animationTickerAttached = false;
    }
    if (!shouldRun) this.clearAnimationGraphics();
  }

  clearAnimationGraphics(conn = null) {
    const connections = conn ? [conn] : this.connections;
    connections.forEach((connection) => connection.animationGraphics?.clear());
  }

  isConnectionAnimated(conn) {
    const selectedIds = this.state.nodeManager?.selectedIds || this.state.selectedNodeIds;
    return selectedIds instanceof Set
      && (selectedIds.has(conn.fromNodeId) || selectedIds.has(conn.toNodeId));
  }

  ensureAnimationGraphics(conn) {
    if (!conn.animationGraphics) {
      conn.animationGraphics = new PIXI.Graphics();
      conn.animationGraphics.zIndex = 1;
      this.state.connectionLayer.addChild(conn.animationGraphics);
    }
    return conn.animationGraphics;
  }

  drawAnimationRange(graphics, from, to, start, length) {
    const end = start + length;
    if (end <= 1) {
      drawCurveRange(graphics, from, to, start, end);
      return;
    }
    drawCurveRange(graphics, from, to, start, 1);
    drawCurveRange(graphics, from, to, 0, end - 1);
  }

  drawConnectionAnimation(conn, progress) {
    const ends = this.visualEnds(conn);
    if (!ends) {
      this.clearAnimationGraphics(conn);
      return;
    }
    const { from, to } = ends;
    const graphics = this.ensureAnimationGraphics(conn);
    const stroke = readAnimationStroke();
    graphics.clear();
    this.drawAnimationRange(graphics, from, to, progress, 0.15);
    graphics.setStrokeStyle({ width: 2, color: stroke.color, alpha: stroke.alpha });
    graphics.stroke();
  }

  updateAnimations(deltaMS) {
    if (this.reducedMotion) return;
    this.animationElapsed = (this.animationElapsed + deltaMS) % ANIMATION_DURATION;
    const progress = this.animationElapsed / ANIMATION_DURATION;
    this.connections.forEach((conn) => {
      if (this.isConnectionAnimated(conn)) this.drawConnectionAnimation(conn, progress);
      else this.clearAnimationGraphics(conn);
    });
  }

  visualEnds(conn) {
    const nodes = this.state.nodeManager;
    const fromOwner = nodes?.collapsedCollectionAncestor(conn.fromNodeId);
    const toOwner = nodes?.collapsedCollectionAncestor(conn.toNodeId);
    if (fromOwner != null || toOwner != null) {
      // ponytail: 折叠连线逐条查重；大量重合连线出现性能问题时再按容器端点建索引。
      const from = fromOwner ?? conn.fromNodeId;
      const to = toOwner ?? conn.toNodeId;
      for (const other of this.connections) {
        if (other === conn) break;
        if ((nodes.collapsedCollectionAncestor(other.fromNodeId) ?? other.fromNodeId) === from
          && (nodes.collapsedCollectionAncestor(other.toNodeId) ?? other.toNodeId) === to) return null;
      }
    }
    return nodes?.connectionVisualPoints(conn.fromNodeId, conn.toNodeId) || null;
  }

  canConnectTypes(fromType, toType) {
    if (!fromType || !toType || fromType === 'preview' || fromType === 'collection' || toType === 'collection' || toType === 'group') return false;
    if (toType === LAYER_SPLIT_TYPE) return fromType === IMAGE_GENERATION_TYPE;
    if (fromType === LAYER_SPLIT_TYPE) return toType === 'preview' || toType === IMAGE_GENERATION_TYPE;
    if (fromType === 'group') return toType === 'text' || toType === 'image-generation' || toType === 'junction';
    if (toType === 'preview' && fromType !== 'image-generation' && fromType !== 'junction' && fromType !== LAYER_SPLIT_TYPE) return false;
    return true;
  }

  canConnect(fromNodeId, toNodeId) {
    const fromNode = this.state.nodeManager?.nodes?.get(fromNodeId);
    const toNode = this.state.nodeManager?.nodes?.get(toNodeId);
    if (!fromNode || !toNode || fromNodeId === toNodeId || !this.canConnectTypes(fromNode.type, toNode.type)) return false;
    if (toNode.data?.layerOutput && fromNode.type !== LAYER_SPLIT_TYPE) return false;
    if ((toNode.type === LAYER_SPLIT_TYPE || toNode.data?.layerOutput)
      && this.connections.some((edge) => edge.toNodeId === toNodeId)) return false;
    const memberIds = fromNode.data?.memberIds;
    if (fromNode.type === 'group' && Array.isArray(memberIds) && memberIds.some((id) => Number(id) === Number(toNodeId))) return false;
    const constrainedTypes = ['junction', LAYER_SPLIT_TYPE];
    if (!constrainedTypes.includes(fromNode.type) && !constrainedTypes.includes(toNode.type)) return true;
    const visited = new Set([toNodeId]);
    const pending = [toNodeId];
    for (let i = 0; i < pending.length; i += 1) {
      for (const edge of this.connections) {
        if (edge.fromNodeId !== pending[i]) continue;
        if (edge.toNodeId === fromNodeId) return false;
        if (!visited.has(edge.toNodeId)) {
          visited.add(edge.toNodeId);
          pending.push(edge.toNodeId);
        }
      }
    }
    return true;
  }

  // Only junctions are transparent: ordinary nodes keep their own output semantics.
  getIncomingSources(nodeId, incomingByNode) {
    const sources = [];
    const seenSources = new Set();
    const visitedJunctions = new Set();
    const visit = (id) => {
      if (visitedJunctions.has(id)) return;
      visitedJunctions.add(id);
      for (const edge of incomingByNode?.get(id) || this.connections) {
        if (edge.toNodeId !== id) continue;
        const source = this.state.nodeManager?.nodes?.get(edge.fromNodeId);
        if (!source) continue;
        if (source.type === 'junction') visit(source.id);
        else if (!seenSources.has(source.id)) {
          seenSources.add(source.id);
          sources.push(source);
        }
      }
    };
    visit(nodeId);
    return sources;
  }

  getDownstreamPreviews(nodeId) {
    const previews = [];
    const visited = new Set([nodeId]);
    const pending = [nodeId];
    const nodes = this.state.nodeManager;
    const owner = nodes?.nodes?.get(nodes.containerParentId?.(nodeId));
    if (owner?.type === 'group') {
      visited.add(owner.id);
      pending.push(owner.id);
    }
    for (let i = 0; i < pending.length; i += 1) {
      for (const edge of this.connections) {
        if (edge.fromNodeId !== pending[i] || visited.has(edge.toNodeId)) continue;
        visited.add(edge.toNodeId);
        const node = this.state.nodeManager?.nodes?.get(edge.toNodeId);
        if (node?.type === 'junction') pending.push(node.id);
        else if (node?.type === 'preview') previews.push(node.id);
      }
    }
    return previews;
  }

  splitConnection(connection, x, y, junctionId = null) {
    const index = this.connections.indexOf(connection);
    if (index < 0) return null;
    if (junctionId != null && (this.connections.some((edge) => edge.fromNodeId === junctionId || edge.toNodeId === junctionId)
      || !this.canConnect(connection.fromNodeId, junctionId) || !this.canConnect(junctionId, connection.toNodeId))) return null;
    const id = junctionId ?? this.state.nodeManager.createNode('junction', x - 12, y - 12);
    const node = this.state.nodeManager.nodes.get(id);
    node.x = x - node.w / 2;
    node.y = y - node.h / 2;
    node.container.style.left = `${node.x}px`;
    node.container.style.top = `${node.y}px`;
    const downstreamId = connection.toNodeId;
    connection.toNodeId = id;
    const next = { fromNodeId: id, toNodeId: downstreamId };
    this.connections.splice(index + 1, 0, next);
    if (junctionId == null) {
      const nm = this.state.nodeManager;
      const fromCol = nm?.collectionAncestor?.(connection.fromNodeId);
      const toCol = nm?.collectionAncestor?.(downstreamId);
      const colId = [fromCol, toCol].find((cid) => {
        if (cid == null) return false;
        const col = nm.nodes?.get(cid);
        return col && !col.data?.collapsed
          && x >= col.x && x <= col.x + col.w
          && y >= col.y && y <= col.y + col.h;
      });
      if (colId != null) {
        const col = nm.nodes.get(colId);
        if (!Array.isArray(col.data.memberIds)) col.data.memberIds = [];
        if (!col.data.memberIds.includes(id)) {
          col.data.memberIds.push(id);
          nm.fitContainerBounds?.(col);
          nm.refreshNode?.(col);
        }
      }
    }
    this.redraw();
    this.state.nodeManager.updateParamPanels();
    this.state.nodeManager.requestMinimapRender();
    this.state.scheduleHistoryCapture?.();
    this.state.saveProject?.();
    return id;
  }

  bypassJunction(id) {
    const original = [...this.connections];
    const incoming = original.filter((edge) => edge.toNodeId === id);
    this.removeConnectionsForNode(id);
    const existing = new Set(this.connections.map((edge) => `${edge.fromNodeId}:${edge.toNodeId}`));
    const rebuilt = [];
    for (const edge of original) {
      if (edge.fromNodeId === id) {
        for (const source of incoming) {
          const from = source.fromNodeId;
          const to = edge.toNodeId;
          const key = `${from}:${to}`;
          if (existing.has(key) || !this.canConnect(from, to)) continue;
          const next = { fromNodeId: from, toNodeId: to };
          rebuilt.push(next);
          existing.add(key);
        }
      } else if (edge.toNodeId !== id) rebuilt.push(edge);
    }
    this.connections = rebuilt;
    this.redraw();
    this.state.nodeManager?.updateParamPanels();
    this.state.scheduleHistoryCapture?.();
    this.state.saveProject?.();
  }

  addConnection(fromNodeId, toNodeId) {
    if (!this.canConnect(fromNodeId, toNodeId) || this.connections.some((connection) =>
      connection.fromNodeId === fromNodeId && connection.toNodeId === toNodeId
    )) return null;
    const conn = { fromNodeId, toNodeId };
    this.connections.push(conn);
    return conn;
  }

  createConnection(fromNodeId, toNodeId, captureHistory = true) {
    const conn = this.addConnection(fromNodeId, toNodeId);
    if (!conn) return false;
    this.redrawConnection(conn);
    // 刻意不清空 target.data.prompt：生成取值优先连接文本，断开后旧 prompt 应可恢复
    // （与 updateParamPanels 的保留语义一致；此前在建立连线时清空会永久销毁用户输入）。
    // 编辑器显示的清空由紧随其后的 updateParamPanels 处理。
    this.state.nodeManager?.updateParamPanels();
    const target = this.state.nodeManager?.nodes?.get(toNodeId);
    if (captureHistory && target?.type === 'image-generation') void this.state.nodeManager.fitGenerationRatioToFirstImage(target.id, { automatic: true });
    if (captureHistory) {
      this.state.scheduleHistoryCapture?.();
      this.state.saveProject?.();
    }
    return true;
  }

  setSnapConnection(connection) {
    if (this.snapConnection === connection) return;
    const previous = this.snapConnection;
    this.snapConnection = connection;
    if (previous && this.connections.includes(previous)) this.redrawConnection(previous);
    if (connection) this.redrawConnection(connection);
  }

  redrawConnection(conn) {
    const ends = this.visualEnds(conn);
    if (!conn.graphics) {
      conn.graphics = new PIXI.Graphics();
      this.state.connectionLayer.addChild(conn.graphics);
    }
    const g = conn.graphics;
    g.clear();
    if (!ends) return;
    const { from, to } = ends;

    const dx = Math.abs(to.x - from.x) * 0.5;
    g.moveTo(from.x, from.y);
    g.bezierCurveTo(from.x + dx, from.y, to.x - dx, to.y, to.x, to.y);
    const stroke = conn === this.snapConnection
      ? { color: 0x22c55e, alpha: 1 }
      : conn === this.hoveredConnection
      ? readTokenStroke('--Colors-Neutral-Neutral-Alpha-11', { color: 0x000000, alpha: 1 })
      : readConnectionStroke();
    const width = conn === this.snapConnection || conn === this.hoveredConnection ? 3 : 2;
    g.setStrokeStyle({ width, color: stroke.color, alpha: stroke.alpha });
    g.stroke();
    if (conn === this.hoveredConnection) this.updateDisconnectButton();
  }

  isConnectionNear(conn, x, y, threshold) {
    const ends = this.visualEnds(conn);
    if (!ends) return false;
    const { from, to } = ends;

    // [R31] 包围盒粗筛：三次贝塞尔控制点为 from.x+dx / to.x-dx（dx=|Δx|/2）。
    // 反向连线（to.x < from.x）时控制点落在端点包围盒外、曲线向外鼓出，
    // 故 x 轴范围必须纳入两个控制点，否则外凸段的合法命中会被提前拒绝。
    const bboxControlOffset = Math.abs(to.x - from.x) * 0.5;
    if (
      x < Math.min(from.x, to.x, from.x + bboxControlOffset, to.x - bboxControlOffset) - threshold ||
      x > Math.max(from.x, to.x, from.x + bboxControlOffset, to.x - bboxControlOffset) + threshold ||
      y < Math.min(from.y, to.y) - threshold ||
      y > Math.max(from.y, to.y) + threshold
    ) {
      return false;
    }

    const thresholdSquared = threshold * threshold;
    let previous = from;
    for (let step = 1; step <= 24; step += 1) {
      const current = getCurvePoint(from, to, step / 24);
      if (pointSegmentDistanceSquared(x, y, previous.x, previous.y, current.x, current.y) <= thresholdSquared) {
        return true;
      }
      previous = current;
    }
    return false;
  }

  findConnectionAt(x, y, threshold = 8 / Math.max(this.state.scale || 1, 0.1)) {
    for (let index = this.connections.length - 1; index >= 0; index -= 1) {
      if (this.isConnectionNear(this.connections[index], x, y, threshold)) {
        return this.connections[index];
      }
    }
    return null;
  }

  closestPointOnConnection(connection, x, y) {
    const ends = this.visualEnds(connection);
    if (!ends) return null;
    const { from, to } = ends;
    let previous = from;
    let nearest = null;
    for (let step = 1; step <= 48; step += 1) {
      const current = getCurvePoint(from, to, step / 48);
      const point = closestPointOnSegment(x, y, previous.x, previous.y, current.x, current.y);
      if (!nearest || point.distanceSquared < nearest.distanceSquared) nearest = point;
      previous = current;
    }
    return nearest;
  }

  findSnapTarget(x, y, junctionId = null) {
    if (junctionId != null && this.connections.some((edge) => edge.fromNodeId === junctionId || edge.toNodeId === junctionId)) return null;
    const threshold = 12 / Math.max(this.state.scale || 1, 0.1);
    let nearest = null;
    for (const connection of this.connections) {
      if (connection.fromNodeId === junctionId || connection.toNodeId === junctionId || !this.isConnectionNear(connection, x, y, threshold)) continue;
      if (junctionId != null && (!this.canConnect(connection.fromNodeId, junctionId) || !this.canConnect(junctionId, connection.toNodeId))) continue;
      const point = this.closestPointOnConnection(connection, x, y);
      if (point && (!nearest || point.distanceSquared < nearest.point.distanceSquared)) nearest = { connection, point };
    }
    return nearest;
  }

  findConnectionsCrossing(from, to, excluded = new Set()) {
    const hits = [];
    for (const connection of this.connections) {
      if (excluded.has(connection)) continue;
      const ends = this.visualEnds(connection);
      if (!ends) continue;
      const { from: start, to: end } = ends;
      let previous = start;
      let hit = null;
      for (let step = 1; step <= 24; step += 1) {
        const current = getCurvePoint(start, end, step / 24);
        const crossing = segmentIntersection(from, to, previous, current);
        if (crossing && (!hit || crossing.progress < hit.progress)) hit = crossing;
        previous = current;
      }
      if (hit) hits.push({ connection, point: hit });
    }
    return hits.sort((a, b) => a.point.progress - b.point.progress);
  }

  selectConnectionAt(x, y) {
    const selected = this.findConnectionAt(x, y);
    this.selectConnection(selected);
    return Boolean(selected);
  }

  selectConnection(connection) {
    if (connection === this.selectedConnection) return;
    const previous = this.selectedConnection;
    this.selectedConnection = connection;
    if (previous) this.redrawConnection(previous);
    if (connection) this.redrawConnection(connection);
  }

  clearSelection() {
    this.selectConnection(null);
  }

  deleteSelectedConnection() {
    const connection = this.selectedConnection;
    if (!connection) return false;
    return this.removeConnection(connection.fromNodeId, connection.toNodeId);
  }

  removeConnectionAt(x, y) {
    const connection = this.findConnectionAt(x, y);
    if (!connection) return false;
    return this.removeConnection(connection.fromNodeId, connection.toNodeId);
  }

  redraw(nodeIds = null) {
    for (const conn of this.connections) {
      if (!nodeIds || nodeIds.has(conn.fromNodeId) || nodeIds.has(conn.toNodeId)) this.redrawConnection(conn);
    }
    if (!nodeIds) this.updateDisconnectButton();
  }

  removeConnection(fromNodeId, toNodeId) {
    const index = this.connections.findIndex((connection) =>
      connection.fromNodeId === fromNodeId && connection.toNodeId === toNodeId
    );
    if (index < 0) return false;
    const folded = this.state.nodeManager?.collapsedCollectionAncestor(fromNodeId) != null
      || this.state.nodeManager?.collapsedCollectionAncestor(toNodeId) != null;
    const [connection] = this.connections.splice(index, 1);
    if (this.selectedConnection === connection) this.selectedConnection = null;
    if (this.hoveredConnection === connection) this.setHoveredConnection(null);
    if (this.snapConnection === connection) this.snapConnection = null;
    connection.graphics?.destroy();
    connection.animationGraphics?.destroy();
    if (folded) this.redraw();
    this.state.nodeManager?.updateParamPanels();
    // 切割模式下不自动捕获历史（由切割函数统一管理）
    if (!this.state.isKnifeCutting) {
      this.state.scheduleHistoryCapture?.();
      this.state.saveProject?.();
    }
    return true;
  }

  removeConnectionsForNode(nodeId) {
    if (this.selectedConnection?.fromNodeId === nodeId || this.selectedConnection?.toNodeId === nodeId) {
      this.selectedConnection = null;
    }
    if (this.hoveredConnection?.fromNodeId === nodeId || this.hoveredConnection?.toNodeId === nodeId) {
      this.setHoveredConnection(null);
    }
    if (this.snapConnection?.fromNodeId === nodeId || this.snapConnection?.toNodeId === nodeId) this.snapConnection = null;
    this.connections.forEach(conn => {
      if (conn.fromNodeId === nodeId || conn.toNodeId === nodeId) {
        conn.graphics?.destroy();
        conn.animationGraphics?.destroy();
      }
    });
    this.connections = this.connections.filter(conn =>
      conn.fromNodeId !== nodeId && conn.toNodeId !== nodeId
    );
    this.redraw();
    this.state.nodeManager?.updateParamPanels();
  }

  startDrawConnection(nodeId, direction = 'output') {
    this.cancelDrawConnection();
    this.clearSelection();
    this.setHoveredConnection(null);
    this.drawingConnection = direction === 'input' ? { toNodeId: nodeId } : { fromNodeId: nodeId };
    this.drawingConnection.graphics = new PIXI.Graphics();
    this.state.connectionLayer.addChild(this.drawingConnection.graphics);
  }

  updateDrawingConnection(mouseX, mouseY) {
    if (!this.drawingConnection) return;
    const { fromNodeId, toNodeId } = this.drawingConnection;
    const from = fromNodeId != null ? this.state.nodeManager.getOutputPoint(fromNodeId) : { x: mouseX, y: mouseY };
    const to = toNodeId != null ? this.state.nodeManager.getInputPoint(toNodeId) : { x: mouseX, y: mouseY };
    if (!from || !to) return;

    const g = this.drawingConnection.graphics;
    g.clear();
    const dx = Math.abs(to.x - from.x) * 0.5;
    g.moveTo(from.x, from.y);
    g.bezierCurveTo(from.x + dx, from.y, to.x - dx, to.y, to.x, to.y);
    const stroke = readConnectionStroke();
    g.setStrokeStyle({ width: 2, color: stroke.color, alpha: stroke.alpha, dashPattern: [6, 4] });
    g.stroke();
  }

  finishDrawConnection(otherNodeId) {
    if (!this.drawingConnection) return;
    const { fromNodeId, toNodeId, graphics } = this.drawingConnection;
    graphics.destroy();
    this.drawingConnection = null;
    const sourceId = fromNodeId ?? otherNodeId;
    const targetId = toNodeId ?? otherNodeId;
    if (sourceId === targetId) return;
    this.createConnection(sourceId, targetId);
  }

  cancelDrawConnection() {
    if (!this.drawingConnection) return;
    this.drawingConnection.graphics.destroy();
    this.drawingConnection = null;
  }
}

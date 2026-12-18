import { NODE_CONFIG, GROUP_TYPE } from './constants.js';
import { groupRowGeometry } from './groupLayout.js';
import { prefersReducedMotion } from './settingsStore.js';

const DURATION = 300;
const styleNames = { x: 'left', y: 'top', w: 'width', h: 'height' };

export class GroupDragPreview {
  constructor(nodeManager) {
    this.nm = nodeManager;
    this.entries = new Map();
    this.frame = null;
  }

  // 预览几何用于绘制；排序仍以保存的行布局为基准。
  rect(node) {
    const entry = this.entries.get(node.id);
    if (entry?.node !== node) return node;
    const { x = node.x, y = node.y, w = node.w, h = node.h } = entry.current;
    return { x, y, w, h };
  }

  containsExpansion(group, x, y) {
    const entry = this.entries.get(group.id);
    if (entry?.node !== group || x < group.x || y < group.y + 40) return false;
    return (x > group.x + group.w || y > group.y + group.h)
      && x <= group.x + entry.to.w && y <= group.y + entry.to.h;
  }

  show(group, drop, { draggedIds }) {
    const targets = new Map();
    const left = group.x + 12;
    const rows = groupRowGeometry(drop.rows, this.nm.nodes, left, group.y + 52);
    const right = Math.max(...rows.map((row) => row.right));
    let guide;
    for (const row of rows) {
      for (const { member, x, y } of row.slots) {
        if (member.id === drop.firstId) {
          guide = drop.newRow
            ? { axis: 'y', pos: y - 4, start: left, end: right }
            : { axis: 'x', pos: x - 4, start: y, end: row.bottom };
        } else if (!draggedIds.has(member.id)) targets.set(member, { x, y });
      }
    }
    targets.set(group, {
      w: right - group.x + 12,
      h: Math.max(NODE_CONFIG[GROUP_TYPE].h, rows.at(-1).bottom - group.y + 12),
    });
    this.retarget(targets);
    return guide;
  }

  retarget(targets = new Map()) {
    for (const { node, keys } of this.entries.values()) {
      if (!targets.has(node)) targets.set(node, Object.fromEntries(keys.map((key) => [key, node[key]])));
    }
    const now = performance.now();
    let started = false;
    for (const [node, to] of targets) {
      if (this.nm.nodes.get(node.id) !== node) {
        this.entries.delete(node.id);
        continue;
      }
      const entry = this.entries.get(node.id);
      const keys = Object.keys(to);
      const keep = keys.some((key) => to[key] !== node[key]);
      if (entry?.node === node && keys.every((key) => entry.to[key] === to[key])) {
        entry.keep = keep;
        this.paint(node, entry.current);
        if (!keep && entry.done) this.entries.delete(node.id);
        continue;
      }
      const from = Object.fromEntries(keys.map((key) => [key, entry?.current[key] ?? node[key]]));
      const done = keys.every((key) => from[key] === to[key]);
      if (done && !keep) this.entries.delete(node.id);
      else this.entries.set(node.id, { node, keys, from, to, current: { ...from }, start: now, keep, done });
      if (entry || !done) this.paint(node, from);
      started ||= !done;
    }
    if (!started) return;
    if (typeof requestAnimationFrame !== 'function' || prefersReducedMotion()) {
      if (this.frame !== null) cancelAnimationFrame(this.frame);
      this.tick(Infinity);
    } else if (this.frame === null) {
      this.frame = requestAnimationFrame(this.tick);
    }
  }

  paint(node, values) {
    for (const [key, value] of Object.entries(values)) node.container.style[styleNames[key]] = `${value}px`;
  }

  tick = (time) => {
    this.frame = null;
    const changed = new Set();
    let active = false;
    for (const [id, entry] of this.entries) {
      if (this.nm.nodes.get(id) !== entry.node) {
        this.entries.delete(id);
        continue;
      }
      if (entry.done) continue;
      const t = Math.min(1, Math.max(0, (time - entry.start) / DURATION));
      const eased = t * (2 - t);
      for (const key of entry.keys) entry.current[key] = entry.from[key] + (entry.to[key] - entry.from[key]) * eased;
      this.paint(entry.node, entry.current);
      changed.add(id);
      entry.done = t === 1;
      active ||= !entry.done;
      if (entry.done && !entry.keep) this.entries.delete(id);
    }
    if (changed.size) this.nm.state.connectionManager?.redraw(changed);
    if (active) this.frame = requestAnimationFrame(this.tick);
  };

  clear() {
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
    const changed = new Set();
    for (const { node, keys } of this.entries.values()) {
      if (this.nm.nodes.get(node.id) !== node) continue;
      this.paint(node, Object.fromEntries(keys.map((key) => [key, node[key]])));
      changed.add(node.id);
    }
    this.entries.clear();
    if (changed.size) this.nm.state.connectionManager?.redraw(changed);
  }
}

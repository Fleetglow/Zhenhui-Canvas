// Mace Canvas - 节点管理器 (PixiJS v8)
// 颜色全部来自 Figma Variables（design-tokens.js）
// 修改 Figma 变量 → 重新导出 .tokens.json → 运行 npm run tokens → 自动同步

import * as PIXI from 'pixi.js';

// ===== Figma Token 工具 =====

function hexToNum(hex) {
  if (!hex || hex === 'transparent') return 0x000000;
  const h = hex.replace('#', '');
  return parseInt(h.length === 6 ? h : h + h.slice(1), 16);
}

function numToHex(value) {
  return `#${value.toString(16).padStart(6, '0').toUpperCase()}`;
}

function parseColorToken(value) {
  if (typeof value !== 'string') return { color: 0x000000, alpha: 1 };
  const rgba = value.match(/^rgba\(([^)]+)\)$/i);
  if (rgba) {
    const [r, g, b, a = '1'] = rgba[1].split(',').map((part) => part.trim());
    return {
      color: (Number(r) << 16) + (Number(g) << 8) + Number(b),
      alpha: Number(a),
    };
  }
  return { color: hexToNum(value), alpha: 1 };
}

function colorToken(value) {
  return parseColorToken(value);
}

function numberToken(value) {
  return parseFloat(value) || 0;
}

function cssVar(name, fallback) {
  if (typeof document === 'undefined') return fallback;
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

const neutralSvgColors = new Set([
  '#1C2024',
  '#1F2533',
  '#000830',
  '#000714',
  '#000509',
  '#00002D',
]);

function normalizeSvgColor(value) {
  return value.trim().toUpperCase();
}

// ===== 语义化颜色常量（匹配 Figma 设计）=====
function readThemeColors() {
  return {
    gray1:   hexToNum(cssVar('--colors-gray-1', '#FCFCFC')),
    gray2:   hexToNum(cssVar('--colors-gray-2', '#F9F9F9')),
    gray3:   hexToNum(cssVar('--colors-gray-3', '#F0F0F0')),
    gray4:   hexToNum(cssVar('--colors-gray-4', '#E8E8E8')),
    gray5:   hexToNum(cssVar('--colors-gray-5', '#E0E0E0')),
    gray9:   hexToNum(cssVar('--colors-gray-9', '#8D8D8D')),
    gray10:  hexToNum(cssVar('--colors-gray-10', '#838383')),
    gray12:  hexToNum(cssVar('--colors-gray-12', '#202020')),
    accent6: hexToNum(cssVar('--colors-mauve-6', '#DBD8E0')),
    accent9: hexToNum(cssVar('--colors-mauve-9', '#8E8C99')),
    accent12:hexToNum(cssVar('--colors-mauve-12', '#211F26')),
    error9:  hexToNum(cssVar('--colors-red-9', '#E5484D')),
    white:   0xFFFFFF,
    green:   0x10B981,
    textMain:       colorToken(cssVar('--text-main', 'rgba(0, 5, 9, 0.8901960849761963)')),
    textSecond:     colorToken(cssVar('--text-second', 'rgba(0, 7, 20, 0.6235294342041016)')),
    textDisable:    colorToken(cssVar('--text-disable', 'rgba(0, 8, 48, 0.27450981736183167)')),
    panelSolid:     colorToken(cssVar('--panel-solid', '#FFFFFF')),
    neutral1:       colorToken(cssVar('--colors-neutral-neutral-1', '#FCFCFD')),
    neutral12:      colorToken(cssVar('--colors-neutral-neutral-12', '#1C2024')),
    neutralAlpha4:  colorToken(cssVar('--colors-neutral-neutral-alpha-4', 'rgba(0, 0, 45, 0.09019608050584793)')),
    neutralAlpha12: colorToken(cssVar('--colors-neutral-neutral-alpha-12', 'rgba(0, 5, 9, 0.8901960849761963)')),
    radius12:       numberToken(cssVar('--radius-12', '12')),
    space4:         numberToken(cssVar('--spacing-4', '4')),
    space8:         numberToken(cssVar('--spacing-8', '8')),
    space12:        numberToken(cssVar('--spacing-12', '12')),
    space16:        numberToken(cssVar('--spacing-16', '16')),
  };
}

const NODE_W = 300;
const NODE_H = 200;
function readTextNodeStyle(theme) {
  return {
    radius: theme.radius12,
    contentPadding: theme.space16,
    toolbarPaddingX: theme.space12,
    toolbarPaddingY: theme.space8,
    toolbarHeight: 48,
    buttonHeight: 32,
    iconSize: 16,
    iconGap: theme.space4,
    actionGap: theme.space8,
  };
}

const TEXT_NODE_STYLE = {
  radius: 12,
  contentPadding: 16,
  toolbarPaddingX: 12,
  toolbarPaddingY: 8,
  toolbarHeight: 48,
  buttonHeight: 32,
  iconSize: 16,
  iconGap: 4,
  actionGap: 8,
};

const NODE_CONFIG = {
  text:      { w: NODE_W, h: NODE_H },
  generation: { w: NODE_W, h: NODE_H },
  image:     { w: NODE_W, h: NODE_H },
  text2img:  { w: NODE_W, h: NODE_H },
  img2img:   { w: NODE_W, h: NODE_H },
  preview:   { w: NODE_W, h: NODE_H },
};

export class NodeManager {
  constructor(state) {
    this.state = state;
    this.theme = readThemeColors();
    this.textNodeStyle = readTextNodeStyle(this.theme);
    this.nodes = new Map();
    this.nextId = 1;
    this.selectedId = null;
    this.selectedIds = new Set();
    this.dragging = null;
    // 预加载图标纹理
    this.iconTextures = {};
    this.themeIconHex = numToHex(this.theme.neutral12.color);
    this.loadIcons();
  }

  // ===== 加载图标纹理 =====
  async loadIcons() {
    try {
      const iconPaths = {
        text:       '/icons/text-icon.svg',
        template:   '/icons/template-icon.svg',
        translate:  '/icons/translate-icon.svg',
        optimize:   '/icons/optimize-icon.svg',
        port:       '/icons/port-icon.svg',
        textNode:   '/icons/text-node.svg',
        generate:   '/icons/generate.svg',
      };
      for (const [key, path] of Object.entries(iconPaths)) {
        try {
          this.iconTextures[key] = await this.loadIconTexture(path);
        } catch {
          // 忽略单个图标加载失败
        }
      }
      this.refreshAllNodeVisuals();
    } catch {
      // 忽略加载失败
    }
  }

  async loadIconTexture(path) {
    const response = await fetch(path);
    if (!response.ok) throw new Error(`Failed to load icon: ${path}`);
    const svg = await response.text();
    const coloredSvg = this.themeSvgIcon(svg);
    const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(coloredSvg)}`;
    return PIXI.Assets.load({
      src: dataUrl,
      alias: `${path}?color=${this.themeIconHex}`,
    });
  }

  themeSvgIcon(svg) {
    return svg.replace(/(fill|stroke)="([^"]+)"/gi, (match, attr, value) => {
      if (neutralSvgColors.has(normalizeSvgColor(value))) {
        return `${attr}="${this.themeIconHex}"`;
      }
      return match;
    });
  }

  refreshTheme() {
    this.theme = this.readThemeColors();
    this.themeIconHex = numToHex(this.theme.neutral12.color);
    this.textNodeStyle = readTextNodeStyle(this.theme);
    this.iconTextures = {};
    this.loadIcons();
    this.refreshAllNodeVisuals();
  }

  readThemeColors() {
    return readThemeColors();
  }

  // ===== 创建节点 =====
  createNode(type, x, y) {
    const id = this.nextId++;
    const cfg = NODE_CONFIG[type] || NODE_CONFIG.text;
    const container = new PIXI.Container();
    container.position.set(x, y);
    container.eventMode = 'static';
    container.cursor = 'grab';
    container._nodeId = id;

    // 背景
    const bg = new PIXI.Graphics();
    this.drawBackground(bg, cfg.w, cfg.h, false, 'default');
    container.addChild(bg);

    // 内容
    this.drawContent(container, cfg.w, cfg.h, type);

    // 连接点
    this.drawConnectionPoints(container, cfg.w, cfg.h, type);

    // 节点类型标签（节点左上角外侧）
    this.drawNodeLabel(container, type);

    // 事件
    this.bindEvents(container, id);

    this.state.nodeLayer.addChild(container);

    this.nodes.set(id, {
      id, type, x, y,
      container,
      bgGraphics: bg,
      data: { text: '', image: null, status: 'idle' },
    });
    this.selectNode(id);
    this.requestMinimapRender();
    return id;
  }

  // ===== 节点背景 =====
  drawBackground(g, w, h, selected, state = 'default') {
    const C = this.theme;
    const S = this.textNodeStyle;
    g.clear();
    g.roundRect(0, 0, w, h, S.radius);
    g.setFillStyle(C.panelSolid);

    if (selected) {
      g.setStrokeStyle({ width: 2, ...C.neutralAlpha12 });
    } else if (state === 'hover') {
      g.setStrokeStyle({ width: 1, ...C.neutralAlpha12 });
    } else {
      g.setStrokeStyle({ width: 1, ...C.neutralAlpha4 });
    }
    g.fill();
    g.stroke();
  }

  // ===== 节点内容 =====
  drawContent(container, w, h, type) {
    if (type === 'text' || type === 'text2img') {
      this.drawTextContent(container, w, h);
    } else if (type === 'generation' || type === 'img2img') {
      this.drawGenContent(container, w, h);
    } else if (type === 'image') {
      this.drawImageContent(container, w, h);
    } else if (type === 'preview') {
      this.drawPreviewContent(container, w, h);
    }
  }

  // ===== 文本节点内容（匹配 Figma 设计）=====
  drawTextContent(container, w, h) {
    const C = this.theme;
    const S = this.textNodeStyle;
    const hint = this.mkText(
      '双击输入文本，单击使用LLM生成',
      S.contentPadding, S.contentPadding,
      14, C.textDisable, '400'
    );
    hint.anchor.set(0, 0);
    hint.position.set(S.contentPadding, S.contentPadding);
    hint.style.lineHeight = 20;
    hint.style.wordWrapWidth = w - S.contentPadding * 2;
    container.addChild(hint);

    const toolbarY = h - S.toolbarHeight;
    const iconY = toolbarY + S.toolbarPaddingY + S.buttonHeight / 2;

    let templateX = S.toolbarPaddingX;
    templateX = this.addIcon(container, 'template', templateX, iconY - S.iconSize / 2, S.iconSize, C.textMain.alpha);
    const tplBtn = this.mkText('模板库', templateX + S.iconGap, iconY, 13, C.textMain, '400');
    tplBtn.anchor.set(0, 0.5);
    tplBtn.style.lineHeight = 20;
    container.addChild(tplBtn);

    const optimizeX = w - S.toolbarPaddingX - S.iconSize;
    const translateX = optimizeX - S.actionGap - S.iconSize;

    this.addIcon(container, 'translate', translateX, iconY - S.iconSize / 2, S.iconSize, C.textMain.alpha);
    this.addIcon(container, 'optimize', optimizeX, iconY - S.iconSize / 2, S.iconSize, C.textMain.alpha);
  }

  // ===== 生成节点内容 =====
  drawGenContent(container, w, h) {
    const C = this.theme;
    // 上传区（虚线边框）
    const area = new PIXI.Graphics();
    area.roundRect(16, 16, w - 32, h - 72, 8);
    area.setStrokeStyle({ width: 1, color: C.accent6, alpha: 0.5, dashPattern: [4, 4] });
    area.stroke();
    area.eventMode = 'none';
    container.addChild(area);

    // 图标（✨ 或用图标文件）
    const icon = this.mkText('✨', w / 2, h / 2 - 24, 28, C.gray9);
    container.addChild(icon);

    const hint = this.mkText('双击可上传素材，可直接生成', w / 2, h / 2 + 8, 11, C.gray9);
    container.addChild(hint);

    // 生成按钮（底部，只圆底部两角）
    const btn = new PIXI.Graphics();
    btn.roundRect(16, h - 56, w - 32, 40, [0, 0, 12, 12]);
    btn.setFillStyle({ color: C.accent9, alpha: 1 });
    btn.fill();
    btn.eventMode = 'none';
    container.addChild(btn);

    const btnLabel = this.mkText('⚡ 生成', w / 2, h - 56 + 20, 13, C.white, '500');
    container.addChild(btnLabel);
  }

  // ===== 图像节点内容 =====
  drawImageContent(container, w, h) {
    const label = this.mkText('双击上传图片', w / 2, h / 2, 12, 0x448866);
    container.addChild(label);
  }

  // ===== 预览节点内容 =====
  drawPreviewContent(container, w, h) {
    const C = this.theme;
    const label = this.mkText('预览节点（拖入图像）', w / 2, h / 2, 12, C.gray9);
    container.addChild(label);
  }

  // ===== 节点类型标签（节点左上角外侧）=====
  drawNodeLabel(container, type) {
    const C = this.theme;
    const labels = {
      text: '文本',
      generation: '生成',
      image: '图像',
      text2img: '文生图',
      img2img: '图生图',
      preview: '预览',
    };
    const labelIcon = this.iconTextures[type === 'text' ? 'text' : type];
    if (labelIcon) {
      const icon = new PIXI.Sprite(labelIcon);
      icon.width = 14;
      icon.height = 14;
      icon.position.set(0, -21);
      icon.alpha = C.textSecond.alpha;
      icon.eventMode = 'none';
      container.addChild(icon);
    }

    const label = this.mkText(labels[type] || type, labelIcon ? 18 : 0, -14, 12, C.textSecond, '400');
    label.anchor.set(0, 1);
    label.style.lineHeight = 16;
    container.addChild(label);
  }

  // ===== 连接点（匹配 Figma 设计）=====
  drawConnectionPoints(container, w, h, type, selected = false) {
    const showTextPorts = type === 'text' ? selected : true;
    const inp = this.createConnectionPoint('input', -8, h / 2);
    inp.visible = showTextPorts;
    container.addChild(inp);
    container.inPoint = inp;

    const out = this.createConnectionPoint('output', w + 8, h / 2);
    out.visible = showTextPorts;
    container.addChild(out);
    container.outPoint = out;
  }

  createConnectionPoint(kind, x, y) {
    const C = this.theme;
    const point = new PIXI.Graphics();
    point.position.set(x, y);
    point.circle(0, 0, 8);
    point.setFillStyle(C.neutral1);
    point.fill();
    point.setStrokeStyle({ width: 1, ...C.neutral12 });
    point.stroke();
    point.eventMode = 'static';
    point.cursor = 'crosshair';
    point._isConnectionPoint = kind;
    return point;
  }

  setConnectionPointsVisible(node, visible) {
    if (node?.container?.inPoint) node.container.inPoint.visible = visible;
    if (node?.container?.outPoint) node.container.outPoint.visible = visible;
  }

  addIcon(container, key, x, y, size, alpha = 1) {
    const C = this.theme;
    const texture = this.iconTextures[key];
    if (texture) {
      const icon = new PIXI.Sprite(texture);
      icon.width = size;
      icon.height = size;
      icon.position.set(x, y);
      icon.alpha = alpha;
      icon.eventMode = 'none';
      container.addChild(icon);
      return x + size;
    }

    const fallback = new PIXI.Graphics();
    fallback.roundRect(x + 3, y + 3, size - 6, size - 6, 2);
    fallback.setStrokeStyle({ width: 1, ...C.textSecond });
    fallback.stroke();
    fallback.eventMode = 'none';
    container.addChild(fallback);
    return x + size;
  }

  refreshAllNodeVisuals() {
    for (const [id, node] of this.nodes) {
      const cfg = NODE_CONFIG[node.type];
      if (!cfg) continue;
      const selected = this.selectedIds.has(id);
      const childrenToKeep = [];
      if (node.bgGraphics) childrenToKeep.push(node.bgGraphics);
      node.container.removeChildren();
      for (const child of childrenToKeep) node.container.addChild(child);
      this.drawBackground(node.bgGraphics, cfg.w, cfg.h, selected);
      this.drawContent(node.container, cfg.w, cfg.h, node.type);
      this.drawConnectionPoints(node.container, cfg.w, cfg.h, node.type, selected);
      this.drawNodeLabel(node.container, node.type);
      if (node.type === 'text') this.setConnectionPointsVisible(node, selected);
    }
    this.requestMinimapRender();
  }

  // ===== 工具：创建文本 =====
  mkText(text, x, y, size, color, weight, alpha = 1) {
    const fill = typeof color === 'object' ? color.color : color;
    const textAlpha = typeof color === 'object' ? color.alpha : alpha;
    const t = new PIXI.Text({
      text,
      style: {
        fontFamily: 'PingFang SC, sans-serif',
        fontSize: size,
        fill,
        fontWeight: weight || '400',
        wordWrap: true,
        wordWrapWidth: 260,
      }
    });
    t.anchor.set(0.5);
    t.position.set(x, y);
    t.alpha = textAlpha;
    t.eventMode = 'none';
    return t;
  }

  // ===== 选中/取消选中 =====
  selectNode(id, additive = false) {
    if (!this.nodes.has(id)) return;
    if (!additive) this.deselectAll(false);
    this.selectedIds.add(id);
    this.selectedId = id;
    this.state.selectedNodeId = id;
    this.state.selectedNodeIds = new Set(this.selectedIds);
    this.setSelected(id, true);
    this.requestMinimapRender();
  }

  toggleNodeSelection(id) {
    if (!this.nodes.has(id)) return;
    if (this.selectedIds.has(id)) {
      this.selectedIds.delete(id);
      this.setSelected(id, false);
      this.selectedId = this.selectedIds.size ? Array.from(this.selectedIds).at(-1) : null;
    } else {
      this.selectedIds.add(id);
      this.selectedId = id;
      this.setSelected(id, true);
    }
    this.state.selectedNodeId = this.selectedId;
    this.state.selectedNodeIds = new Set(this.selectedIds);
    this.requestMinimapRender();
  }

  selectAllNodes() {
    if (this.nodes.size === 0) return false;
    for (const id of this.nodes.keys()) {
      this.selectedIds.add(id);
      this.setSelected(id, true);
      this.selectedId = id;
    }
    this.state.selectedNodeId = this.selectedId;
    this.state.selectedNodeIds = new Set(this.selectedIds);
    this.requestMinimapRender();
    return true;
  }

  selectNodesInRect(rect, additive = true) {
    if (!additive) this.deselectAll(false);
    let changed = false;
    for (const [id, node] of this.nodes) {
      const cfg = NODE_CONFIG[node.type];
      if (!cfg) continue;
      const nodeRect = { x: node.x, y: node.y, w: cfg.w, h: cfg.h };
      if (!this.rectsIntersect(rect, nodeRect)) continue;
      this.selectedIds.add(id);
      this.setSelected(id, true);
      this.selectedId = id;
      changed = true;
    }
    this.state.selectedNodeId = this.selectedId;
    this.state.selectedNodeIds = new Set(this.selectedIds);
    if (changed) this.requestMinimapRender();
    return changed;
  }

  rectsIntersect(a, b) {
    return a.x < b.x + b.w &&
      a.x + a.w > b.x &&
      a.y < b.y + b.h &&
      a.y + a.h > b.y;
  }

  setSelected(id, on) {
    const node = this.nodes.get(id);
    if (!node || !node.bgGraphics) return;
    const cfg = NODE_CONFIG[node.type];
    this.drawBackground(node.bgGraphics, cfg.w, cfg.h, on);
    if (node.type === 'text') this.setConnectionPointsVisible(node, on);
  }

  deselectAll(refresh = true) {
    for (const id of this.selectedIds) {
      this.setSelected(id, false);
    }
    this.selectedIds.clear();
    this.selectedId = null;
    this.state.selectedNodeId = null;
    this.state.selectedNodeIds = new Set();
    if (refresh) this.requestMinimapRender();
  }

  // ===== 拖拽：开始 =====
  deleteSelectedNode() {
    const ids = this.selectedIds.size ? Array.from(this.selectedIds) : (this.selectedId ? [this.selectedId] : []);
    if (!ids.length) return false;
    let deleted = false;
    for (const id of ids) {
      deleted = this.deleteNode(id, false) || deleted;
    }
    this.selectedId = this.selectedIds.size ? Array.from(this.selectedIds).at(-1) : null;
    this.state.selectedNodeId = this.selectedId;
    this.state.selectedNodeIds = new Set(this.selectedIds);
    this.requestMinimapRender();
    return deleted;
  }

  deleteNode(id, refresh = true) {
    const node = this.nodes.get(id);
    if (!node) return false;

    this.state.connectionManager?.removeConnectionsForNode(id);
    if (this.dragging?.id === id) this.dragging = null;
    node.container.destroy({ children: true });
    this.nodes.delete(id);

    this.selectedIds.delete(id);
    if (this.selectedId === id) this.selectedId = null;
    this.state.selectedNodeId = this.selectedId;
    this.state.selectedNodeIds = new Set(this.selectedIds);

    if (refresh) this.requestMinimapRender();
    return true;
  }

  startDrag(id, nodeX, nodeY, pointerX, pointerY) {
    const node = this.nodes.get(id);
    if (!node) return;
    this.dragging = {
      id,
      nodeX,        // 节点当前坐标
      nodeY,
      pointerX,     // 鼠标在舞台上的坐标
      pointerY,
    };
  }

  // ===== 拖拽：移动 =====
  updateDrag(pointerX, pointerY) {
    if (!this.dragging) return;
    const { id, nodeX, nodeY, pointerX: px, pointerY: py } = this.dragging;
    const node = this.nodes.get(id);
    if (!node) return;
    const newX = nodeX + (pointerX - px);
    const newY = nodeY + (pointerY - py);
    node.x = newX;
    node.y = newY;
    node.container.position.set(newX, newY);
    this.requestMinimapRender();
  }

  // ===== 拖拽：结束 =====
  endDrag() {
    this.requestMinimapRender();
    this.dragging = null;
  }

  requestMinimapRender() {
    if (typeof this.state.requestMinimapRender === 'function') {
      this.state.requestMinimapRender();
    }
  }

  // ===== 事件绑定 =====
  bindEvents(container, id) {
    container.on('pointerdown', (e) => {
      if (this.state.isSpacePanning) return;
      e.stopPropagation();
      if (e.shiftKey) {
        this.toggleNodeSelection(id);
      } else if (!this.selectedIds.has(id) || this.selectedIds.size !== 1) {
        this.selectNode(id);
      }
      const node = this.nodes.get(id);
      // e.global 是舞台坐标，转为世界坐标（与 main.js 的 updateDrag 保持一致）
      const worldMouse = e.getLocalPosition(this.state.world);
      this.startDrag(id, node.x, node.y, worldMouse.x, worldMouse.y);
      container.cursor = 'grabbing';
    });

    container.on('pointerover', () => {
      const node = this.nodes.get(id);
      if (!node || this.selectedIds.has(id)) return;
      const cfg = NODE_CONFIG[node.type];
      this.drawBackground(node.bgGraphics, cfg.w, cfg.h, false, 'hover');
      if (node.type === 'text') this.setConnectionPointsVisible(node, true);
    });

    container.on('pointerout', () => {
      const node = this.nodes.get(id);
      if (!node || this.selectedIds.has(id)) return;
      const cfg = NODE_CONFIG[node.type];
      this.drawBackground(node.bgGraphics, cfg.w, cfg.h, false, 'default');
      if (node.type === 'text') this.setConnectionPointsVisible(node, false);
    });

    container.on('pointerup', () => {
      this.endDrag();
      container.cursor = 'grab';
    });

    container.on('pointerupoutside', () => {
      this.endDrag();
      container.cursor = 'grab';
    });
  }

  // ===== 点击检测 =====
  getNodeAt(wx, wy) {
    for (const [, node] of this.nodes) {
      const cfg = NODE_CONFIG[node.type];
      if (!cfg) continue;
      if (wx >= node.x && wx <= node.x + cfg.w &&
          wy >= node.y && wy <= node.y + cfg.h) return node;
    }
    return null;
  }

  getInputPoint(nodeId) {
    const node = this.nodes.get(nodeId);
    if (!node || !node.container?.inPoint) return null;
    const p = node.container.inPoint;
    return {
      x: node.container.position.x + p.position.x,
      y: node.container.position.y + p.position.y,
    };
  }

  getOutputPoint(nodeId) {
    const node = this.nodes.get(nodeId);
    if (!node || !node.container?.outPoint) return null;
    const p = node.container.outPoint;
    return {
      x: node.container.position.x + p.position.x,
      y: node.container.position.y + p.position.y,
    };
  }
}

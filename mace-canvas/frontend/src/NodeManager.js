// Mace Canvas - 节点管理器 (PixiJS v8)
// 颜色全部来自 Figma Variables（design-tokens.js）
// 修改 Figma 变量 → 重新导出 .tokens.json → 运行 npm run tokens → 自动同步

import * as PIXI from 'pixi.js';
import tokens from './design-tokens.js';

// ===== Figma Token 工具 =====

function hexToNum(hex) {
  if (!hex || hex === 'transparent') return 0x000000;
  const h = hex.replace('#', '');
  return parseInt(h.length === 6 ? h : h + h.slice(1), 16);
}

function t(path) {
  const parts = path.split('.');
  let cur = tokens;
  for (const p of parts) {
    if (cur == null) return '#000000';
    cur = cur[p];
  }
  return cur || '#000000';
}

// ===== 语义化颜色常量（匹配 Figma 设计）=====
const C = {
  gray1:   hexToNum(t('Colors.Gray.1')),
  gray2:   hexToNum(t('Colors.Gray.2')),
  gray3:   hexToNum(t('Colors.Gray.3')),
  gray4:   hexToNum(t('Colors.Gray.4')),
  gray5:   hexToNum(t('Colors.Gray.5')),
  gray9:   hexToNum(t('Colors.Gray.9')),
  gray10:  hexToNum(t('Colors.Gray.10')),
  gray12:  hexToNum(t('Colors.Gray.12')),
  accent6: hexToNum(t('Colors.Mauve.6')),
  accent9: hexToNum(t('Colors.Mauve.9')),
  accent12:hexToNum(t('Colors.Mauve.12')),
  error9:  hexToNum(t('Colors.Red.9')),
  white:   0xFFFFFF,
  green:   0x10B981,
  // 从 Figma 设计提取的颜色
  nodeBorder:   0x00002D,  // rgba(0,0,45,0.09) → 近似 #00002D
  nodeBorderSel: 0x000714,  // rgba(0,7,20,0.62) → 近似 #000714
  placeholder:   0x000830,  // rgba(0,8,48,0.27)
  labelText:     0x000714,  // rgba(0,7,20,0.62)
  portBorder:    hexToNum(t('Colors.Gray.12') || '#1C2024'),
};

const NODE_W = 300;
const NODE_H = 200;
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
    this.nodes = new Map();
    this.nextId = 1;
    this.selectedId = null;
    this.selectedIds = new Set();
    this.dragging = null;
    // 预加载图标纹理
    this.iconTextures = {};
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
          this.iconTextures[key] = await PIXI.Assets.load(path);
        } catch {
          // 忽略单个图标加载失败
        }
      }
    } catch {
      // 忽略加载失败
    }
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
    this.drawBackground(bg, cfg.w, cfg.h, false);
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
  drawBackground(g, w, h, selected) {
    g.clear();
    g.roundRect(0, 0, w, h, 12);
    g.setFillStyle({ color: C.white, alpha: 1 });

    if (selected) {
      g.setStrokeStyle({ width: 2, color: C.nodeBorderSel, alpha: 0.62 });
    } else {
      // rgba(0,0,45,0.09) → 非常淡的边框
      g.setStrokeStyle({ width: 1, color: C.nodeBorder, alpha: 0.09 });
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
    // 占位文本（居中，灰色）
    const hint = this.mkText(
      '双击输入文本，单击使用LLM生成',
      w / 2, h / 2 - 4,
      14, C.placeholder
    );
    container.addChild(hint);

    // 底部按钮区
    const btnY = h - 48;
    const btnH = 32;

    // "模板库" 按钮（左侧，ghost 样式）
    const tplBtn = this.mkText('模板库', 12 + 40, btnY + btnH / 2, 13, C.labelText);
    tplBtn.anchor.set(0, 0.5);
    container.addChild(tplBtn);

    // 右侧图标按钮（翻译、优化提示词）
    const iconSize = 16;
    const iconY = btnY + btnH / 2;

    // 翻译按钮
    const trBtn = this.mkText('翻译', w - 12 - 16 - 4 - 24, iconY, 11, C.gray9);
    trBtn.anchor.set(1, 0.5);
    container.addChild(trBtn);

    // 优化提示词按钮
    const optBtn = this.mkText('优化', w - 12 - iconSize / 2, iconY, 11, C.gray9);
    optBtn.anchor.set(0.5);
    container.addChild(optBtn);
  }

  // ===== 生成节点内容 =====
  drawGenContent(container, w, h) {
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
    const label = this.mkText('预览节点（拖入图像）', w / 2, h / 2, 12, C.gray9);
    container.addChild(label);
  }

  // ===== 节点类型标签（节点左上角外侧）=====
  drawNodeLabel(container, type) {
    const labels = {
      text: '文本',
      generation: '生成',
      image: '图像',
      text2img: '文生图',
      img2img: '图生图',
      preview: '预览',
    };
    const label = this.mkText(labels[type] || type, 4, -8, 12, C.gray9);
    label.anchor.set(0, 1);
    container.addChild(label);
  }

  // ===== 连接点（匹配 Figma 设计）=====
  drawConnectionPoints(container, w, h, type) {
    // 左侧连接点（输入）— 所有类型除了 text 都有输入
    if (type !== 'text') {
      const inp = new PIXI.Graphics();
      // 白色填充，深色边框，16x16 圆形，稍微突出节点左侧
      inp.position.set(-8, h / 2);
      inp.circle(0, 0, 8);
      inp.setFillStyle({ color: C.white, alpha: 1 });
      inp.fill();
      inp.setStrokeStyle({ width: 1, color: C.portBorder, alpha: 1 });
      inp.stroke();
      inp.eventMode = 'static';
      inp.cursor = 'crosshair';
      inp._isConnectionPoint = 'input';
      container.addChild(inp);
      container.inPoint = inp;
    }

    // 右侧连接点（输出）— 所有类型都有输出
    const out = new PIXI.Graphics();
    out.position.set(w + 8, h / 2);
    out.circle(0, 0, 8);
    out.setFillStyle({ color: C.white, alpha: 1 });
    out.fill();
    out.setStrokeStyle({ width: 1, color: C.portBorder, alpha: 1 });
    out.stroke();
    out.eventMode = 'static';
    out.cursor = 'crosshair';
    out._isConnectionPoint = 'output';
    container.addChild(out);
    container.outPoint = out;
  }

  // ===== 工具：创建文本 =====
  mkText(text, x, y, size, color, weight) {
    const t = new PIXI.Text({
      text,
      style: {
        fontFamily: 'PingFang SC, sans-serif',
        fontSize: size,
        fill: color,
        fontWeight: weight || '400',
        wordWrap: true,
        wordWrapWidth: 260,
      }
    });
    t.anchor.set(0.5);
    t.position.set(x, y);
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

  setSelected(id, on) {
    const node = this.nodes.get(id);
    if (!node || !node.bgGraphics) return;
    const cfg = NODE_CONFIG[node.type];
    this.drawBackground(node.bgGraphics, cfg.w, cfg.h, on);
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

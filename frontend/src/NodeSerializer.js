import { NODE_W, NODE_H, PREVIEW_COLUMNS, GROUP_DEFAULT_COLUMNS, COLLECTION_COLORS, isGenerationNode, isContainerNode, NODE_CONFIG, TEXT_DEFAULTS, GENERATION_DEFAULTS, storedNodeType, memberIdsOf } from './constants.js';

export function cloneSerializable(value) {
  return JSON.parse(JSON.stringify(value));
}

// 节点数据来自项目 JSON（可被篡改），任何要插入 HTML 属性/CSS 长度的数值字段都必须先数值化，
// 否则形如 `116px" onmouseover="...` 的字符串会闭合属性并注入事件处理器（属性型 XSS）。
export function numericAttr(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

// 后端契约：backend/models/schemas.py:101 —— data.promptHeight 是 float 且 ge=0 / le=100000。
// 非数字或越界都会让 PUT /api/project 直接 422；而保存失败在 UI 上只表现为保存点「未保存」
// 加每 5s 空转重试（saveProject 的 catch 不区分状态码），等同于静默丢数据。
// 因此「加载」与「拖拽」两条写入路径都必须把值夹进这个闭区间。下界沿用拖拽手柄原有的 80。
export const PROMPT_HEIGHT_MIN = 80;
export const PROMPT_HEIGHT_MAX = 100000;

export function clampPromptHeight(value, fallback) {
  return Math.min(Math.max(numericAttr(value, fallback), PROMPT_HEIGHT_MIN), PROMPT_HEIGHT_MAX);
}

export class NodeSerializer {
  constructor(nodeManager) {
    this.nm = nodeManager;
  }

  serializeNodes() {
    return Array.from(this.nm.nodes.values()).map((node) => {
      const data = cloneSerializable(node.data);
      return {
        id: node.id,
        type: node.type,
        x: node.x,
        y: node.y,
        w: node.w,
        h: node.h,
        minW: node.minW,
        minH: node.minH,
        data,
      };
    });
  }

  restoreNodes(savedNodes = []) {
    this.nm.canvasImages?.reset();
    Array.from(this.nm.textGenerationTimers.values()).forEach((timer) => clearTimeout(timer));
    this.nm.textGenerationTimers.clear();
    Array.from(this.nm.textGenerationControllers.values()).forEach((controller) => controller.abort());
    this.nm.textGenerationControllers.clear();
    if (this.nm.generationController) {
      Array.from(this.nm.generationController.timers.keys()).forEach((id) => this.nm.generationController.clearGenerationTimer(id));
    }
    this.nm.deselectAll(false);
    this.nm.layer?.replaceChildren();
    this.nm.nodes.clear();
    this.nm.nextId = 1;

    savedNodes.forEach((saved) => {
      const id = Number(saved?.id);
      if (!Number.isFinite(id)) return;
      const type = storedNodeType(saved.type);
      const cfg = NODE_CONFIG[type] || { w: 168, h: 44 };
      const isGeneration = isGenerationNode({ type });
      const data = {
        text: '',
        prompt: '',
        promptHeight: isGeneration ? 120 : 116,
        image: null,
        status: 'idle',
        ...(isGeneration ? GENERATION_DEFAULTS : TEXT_DEFAULTS),
        ...(type === 'preview' ? { columns: PREVIEW_COLUMNS, images: [] } : {}),
        ...(type === 'group' ? { columns: GROUP_DEFAULT_COLUMNS, layoutMode: 'auto' } : {}),
        ...cloneSerializable(saved.data || {}),
      };
      // 归一化必须放在展开 saved.data 之后：展开在最后，会用 project.json 里的字符串覆盖
      // 上面的数字默认值（否则 updatePromptResize 的 `startHeight + dy/scale` 会退化成字符串拼接）。
      data.promptHeight = clampPromptHeight(data.promptHeight, isGeneration ? 120 : 116);
      if (isContainerNode({ type })) data.memberIds = memberIdsOf(data);
      if (type === 'collection' && !COLLECTION_COLORS.includes(data.color)) data.color = 'blue';
      if (type === 'group' && data.layoutMode !== 'free') data.layoutMode = 'auto';
      const savedW = Number(saved.w) || cfg.w;
      const savedH = Number(saved.h) || cfg.h;
      const node = {
        id,
        type,
        x: (Number(saved.x) || 0) + (type === 'junction' ? (savedW - cfg.w) / 2 : 0),
        y: (Number(saved.y) || 0) + (type === 'junction' ? (savedH - cfg.h) / 2 : 0),
        w: type === 'junction' ? cfg.w : savedW,
        h: type === 'junction' ? cfg.h : savedH,
        minW: type === 'junction' ? cfg.w : isGeneration ? NODE_W : Number(saved.minW) || (type === 'preview' ? 300 : cfg.w),
        minH: type === 'junction' ? cfg.h : isGeneration ? NODE_H : Number(saved.minH) || cfg.h,
        data,
        container: null,
      };
      if (isGeneration) this.nm.ensureGenerationData(node);
      this.nm.reconcileNodePlatform(node);
      node.container = this.nm.createNodeElement(node);
      this.nm.nodes.set(id, node);
      this.nm.layer?.appendChild(node.container);
      this.nm.nextId = Math.max(this.nm.nextId, id + 1);
      if (type === 'text') this.nm.lastTextSettings = this.nm.recentPlatformSettings(data, 'text');
      if (isGeneration) this.nm.lastGenerationSettings = {
        ...this.nm.getGenerationSettings(data),
        ...this.nm.recentPlatformSettings(data, 'image'),
      };
    });

    this.nm.sanitizeContainerMembers();
    this.nm.applyContainerVisibility();
    this.nm.canvasImages?.rebind();
    this.nm.requestMinimapRender();
  }
}

// EventRouter - 事件绑定分组管理
// 从 main.js bindEvents 抽取，按职责分组

export class EventRouter {
  constructor(state, callbacks) {
    this.state = state;
    this.callbacks = callbacks;
    this.projectNameClickTime = 0;
    this.minimapDragging = false;
    this.junctionSweep = null;
    this.suppressGestureContextMenu = false;
    this.bound = false;
    this.abortController = null;
    this.signal = null;
  }

  bind() {
    if (this.bound) return; // 幂等：重复调用不再注册监听器与 Observer
    this.bound = true;
    // 所有 DOM 监听器共用同一个 signal，unbind 时一次性移除
    this.abortController = new AbortController();
    this.signal = this.abortController.signal;
    this.bindCanvasInteraction();
    this.bindKeyboardShortcuts();
    this.bindUIControls();
    this.bindToolbar();
    this.bindMinimap();
  }

  // 统一的监听器注册入口：自动挂载 signal，unbind 后随之失效
  on(target, type, handler, options) {
    if (!target) return;
    const init = typeof options === 'object' && options !== null ? { ...options } : { capture: options === true };
    init.signal = this.signal;
    target.addEventListener(type, handler, init);
  }

  unbind() {
    if (this.junctionSweep) this.state.endHistoryBatch?.();
    this.junctionSweep = null;
    this.callbacks.clearJunctionTrail?.();
    this.abortController?.abort();
    this.abortController = null;
    this.signal = null;
    this.imgObserver?.disconnect();
    this.resizeObserver?.disconnect();
    this.imgObserver = null;
    this.resizeObserver = null;
    this.minimapDragging = false;
    this.bound = false; // 监听器已全部移除，可安全地再次 bind
  }

  isExpandedCollectionBackground(target, { allowHeader = false } = {}) {
    const nodeEl = target?.closest?.('.canvas-node');
    if (!nodeEl) return false;
    if (nodeEl.classList.contains('canvas-node-collection') && !nodeEl.classList.contains('is-collapsed')) {
      const blocked = allowHeader
        ? '.canvas-collection-toggle, .canvas-container-title-input, .canvas-node-resize-handle, .canvas-node-port'
        : '.canvas-collection-content, .canvas-collection-toggle, .canvas-container-title-input, .canvas-node-resize-handle, .canvas-node-port';
      return !target.closest(blocked);
    }
    if (nodeEl.classList.contains('canvas-node-group')) {
      const blocked = allowHeader
        ? '.preview-columns-control, .canvas-container-title-input, .canvas-node-resize-handle, .canvas-node-port'
        : '.preview-node-header, .preview-columns-control, .canvas-container-title-input, .canvas-node-resize-handle, .canvas-node-port';
      return !target.closest(blocked);
    }
    return false;
  }

  tryStartRightDragGesture(e) {
    if (e.button !== 2 || this.state.isPanning) return false;
    const onCanvas = e.target === this.state.app?.canvas
      || Boolean(e.target?.closest?.('#canvas-container canvas, .connection-disconnect-btn'));
    if (!onCanvas && !this.isExpandedCollectionBackground(e.target, { allowHeader: true })) return false;
    const point = this.callbacks.getCanvasPointFromEvent(e);
    if (e.shiftKey) {
      if (!this.state.nodeManager.getNodeAt(point.wx, point.wy, { ignoreExpandedCollections: true })) {
        this.junctionSweep = { pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, last: { x: point.wx, y: point.wy }, trail: [{ x: point.wx, y: point.wy }], excluded: new Set(), moved: false };
        this.suppressGestureContextMenu = false;
        this.state.beginHistoryBatch?.();
        return true;
      }
      return false;
    }
    if (e.ctrlKey && !e.shiftKey && this.callbacks.startKnifeCut(e)) {
      this.suppressGestureContextMenu = false;
      return true;
    }
    return false;
  }

  beginBackgroundDrag(e, moveEvent = null) {
    if (e.shiftKey || this.state.interactionMode === 'select') {
      this.callbacks.beginBoxSelect(e);
      if (moveEvent) this.callbacks.updateBoxSelect(moveEvent);
    } else {
      this.callbacks.beginPan(e, true);
      if (moveEvent) this.callbacks.handleDocumentPointerMove(moveEvent);
    }
  }

  // ===== 画布交互事件 =====
  bindCanvasInteraction() {
    const canvas = this.state.app.canvas;

    // 滚轮缩放
    this.on(document, 'wheel', this.callbacks.handleCanvasWheel, { passive: false, capture: true });

    // 全局指针事件（捕获阶段）
    this.on(document, 'pointerdown', (e) => {
      if (this.state.settingsPanel?.isOpen) return;
      if (e.button === 2) this.suppressGestureContextMenu = false;
      this.callbacks.unlockAudio();
      this.callbacks.handleDocumentPointerDown(e);
      this.tryStartRightDragGesture(e);
    }, { capture: true });
    this.on(document, 'pointermove', (e) => {
      if (this.state.settingsPanel?.isOpen) return;
      if (this.state.isKnifeCutting) {
        const wasMoved = this.state.knifeMoved;
        this.callbacks.continueKnifeCut(e);
        if (!this.state.isKnifeCutting && (wasMoved || this.state.knifeMoved)) {
          this.suppressGestureContextMenu = true;
        }
      }
      this.continueJunctionSweep(e);
      this.callbacks.handleDocumentPointerMove(e);
    }, { capture: true });
    const finishDocumentPointer = (e) => {
      if (this.state.settingsPanel?.isOpen) return;
      this.finishJunctionSweep(e);
      this.callbacks.handleDocumentPointerUp(e);
      if (this.state.isKnifeCutting && this.state.knifeMoved) this.suppressGestureContextMenu = true;
      if (this.callbacks.endKnifeCut(e)) return;
      if (this.callbacks.finishBoxSelect(e)) return;
    };
    this.on(document, 'pointerup', finishDocumentPointer, { capture: true });
    this.on(document, 'pointercancel', finishDocumentPointer, { capture: true });
    this.on(document, 'contextmenu', (e) => {
      if ((this.suppressGestureContextMenu || this.junctionSweep?.moved || (this.state.isKnifeCutting && this.state.knifeMoved)) && this.callbacks.isCanvasPointerTarget(e.target)) {
        e.preventDefault();
        e.stopPropagation();
        this.suppressGestureContextMenu = false;
      }
    }, { capture: true });
    this.on(canvas, 'pointerupoutside', (e) => {
      if (this.callbacks.endKnifeCut(e)) return;
      if (this.callbacks.finishBoxSelect(e)) return;
      if (this.state.nodeManager?.dragging) {
        this.state.nodeManager.endDrag();
        this.callbacks.scheduleMinimapRender();
      }
      this.callbacks.finishPan(e);
    });

    // 阻止图片拖拽保存
    this.on(document, 'dragstart', (e) => {
      if (e.target.closest?.('.agent-results')) return;
      if (e.target.tagName === 'IMG') {
        e.preventDefault();
        return false;
      }
    }, true);

    // MutationObserver：禁用新添加图片的拖拽
    this.imgObserver = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (node.nodeType !== 1) continue;
          if (node.tagName === 'IMG' && !node.closest?.('.agent-results')) {
            node.draggable = false;
          }
          node.querySelectorAll?.('img:not(.agent-results img)').forEach((img) => img.draggable = false);
        }
      }
    });
    this.imgObserver.observe(document.body, { childList: true, subtree: true });
    document.querySelectorAll('img').forEach((img) => {
      if (!img.closest('.agent-results')) img.draggable = false;
    });

    // 画布 pointerdown：平移/框选/切割/连线
    this.on(canvas, 'pointerdown', (e) => {
      if (e.button === 2 && (e.shiftKey || e.ctrlKey)) return;
      if (this.state.isPanning) return;
      if (e.button === 1) {
        this.callbacks.beginPan(e);
        return;
      }
      if (e.button === 0 && this.state.isSpacePanning) {
        this.callbacks.beginPan(e);
        return;
      }
      if (e.button !== 0) return;

      const point = this.callbacks.getCanvasPointFromEvent(e);
      const clickedNode = this.state.nodeManager.getNodeAt(point.wx, point.wy);
      if (clickedNode) return;
      if (this.state.connectionManager?.selectConnectionAt(point.wx, point.wy)) {
        e.preventDefault();
        this.state.nodeManager?.finishTextEditing();
        this.state.nodeManager?.deselectAll();
        return;
      }

      this.beginBackgroundDrag(e);
    });

    // 画布 pointermove：切割/框选/平移/节点拖拽
    this.on(canvas, 'pointermove', (e) => {
      if (this.state.isKnifeCutting) {
        return;
      }

      if (this.state.isBoxSelecting) {
        this.callbacks.updateBoxSelect(e);
        return;
      }

      if (this.state.isPanning && this.state.dragStartPos && !this.state.isSpacePanning) {
        const dx = e.clientX - this.state.dragStartPos.x;
        const dy = e.clientY - this.state.dragStartPos.y;
        if (Math.abs(dx) > 2 || Math.abs(dy) > 2) this.state.didPan = true;
        this.state.position.x = this.state.dragStartCanvasPos.x + dx;
        this.state.position.y = this.state.dragStartCanvasPos.y + dy;
        this.callbacks.updateTransform();
      }

      if (this.state.nodeManager?.dragging) {
        const rect = canvas.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        const wx = (sx - this.state.position.x) / this.state.scale;
        const wy = (sy - this.state.position.y) / this.state.scale;
        this.state.nodeManager.updateDrag(wx, wy);
        this.callbacks.updateMinimapViewport();
      }
    });

    // 画布 pointerup：结束切割/框选/拖拽/平移
    this.on(canvas, 'pointerup', (e) => {
      if (this.callbacks.endKnifeCut(e)) return;
      if (this.callbacks.finishBoxSelect(e)) return;

      if (this.state.nodeManager?.dragging) {
        this.state.nodeManager.endDrag();
        this.callbacks.scheduleMinimapRender();
      }

      const { wasPanning, didPan } = this.callbacks.finishPan(e);
      if (wasPanning && !didPan && e.button === 0 && !e.shiftKey) return;
    });


    // 右键菜单
    this.on(canvas, 'contextmenu', (e) => {
      e.preventDefault();
      if (this.suppressGestureContextMenu || this.junctionSweep?.moved || (this.state.isKnifeCutting && this.state.knifeMoved)) {
        this.suppressGestureContextMenu = false;
        return;
      }
      const point = this.callbacks.getCanvasPointFromEvent(e);
      const clickedNode = this.state.nodeManager.getNodeAt(point.wx, point.wy);
      if (clickedNode) return;
      this.callbacks.showContextMenu(e.clientX, e.clientY);
    });

    // 双击空白创建节点或断开连线
    this.on(canvas, 'dblclick', (e) => {
      const point = this.callbacks.getCanvasPointFromEvent(e);
      const clickedNode = this.state.nodeManager.getNodeAt(point.wx, point.wy);
      if (clickedNode) return;
      if (this.state.connectionManager?.removeConnectionAt(point.wx, point.wy)) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      this.callbacks.showContextMenu(e.clientX, e.clientY);
    });

    // 展开的收纳背景内双击连线也可直接断开
    this.on(document, 'dblclick', (e) => {
      if (!this.isExpandedCollectionBackground(e.target)) return;
      const point = this.callbacks.getCanvasPointFromEvent(e);
      if (this.state.nodeManager.getNodeAt(point.wx, point.wy, { ignoreExpandedCollections: true })) return;
      if (this.state.connectionManager?.removeConnectionAt(point.wx, point.wy)) {
        e.preventDefault();
        e.stopPropagation();
      }
    });

    // 拖拽导入图片
    this.on(document, 'dragover', (e) => {
      const types = [...(e.dataTransfer?.types || [])];
      if (!types.includes('Files') && !this.state.agentPanel?.draggingImage) return;
      e.preventDefault();
      if (this.callbacks.isCanvasPointerTarget(e.target) && e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    });

    this.on(document, 'drop', async (e) => {
      const agentImage = this.state.agentPanel?.draggingImage;
      if (![...(e.dataTransfer?.types || [])].includes('Files') && !agentImage) return;
      e.preventDefault();
      if (this.state.cleaningUnusedGenerationLogs || this.state.settingsPanel?.isOpen) return;
      const rect = canvas.getBoundingClientRect();
      const blocked = e.target.closest?.('#project-controls, #toolbar, #map-controls, #context-menu, #agent-panel');
      if (blocked || e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) return;
      const point = this.callbacks.getCanvasPointFromEvent(e);
      if (agentImage?.url) {
        this.state.agentPanel.draggingImage = null;
        await this.state.nodeManager.createPreviewDerivedNode(agentImage, agentImage.meta ? 'split' : 'send', {
          naturalWidth: Number(agentImage.width) || 0,
          naturalHeight: Number(agentImage.height) || 0,
          position: { x: point.wx, y: point.wy },
          focus: false,
        });
        return;
      }
      const files = this.callbacks.imageFilesFromTransfer(e.dataTransfer);
      if (!files.length) return;
      await this.callbacks.importImageFiles(files, point.wx, point.wy);
    });

    // ResizeObserver
    const container = document.getElementById('canvas-container');
    this.resizeObserver = new ResizeObserver(() => this.callbacks.resizeCanvas());
    this.resizeObserver.observe(container);
    this.on(window, 'resize', this.callbacks.resizeCanvas);
  }

  continueJunctionSweep(event) {
    const sweep = this.junctionSweep;
    if (!sweep || sweep.pointerId !== event.pointerId) return;
    if (!event.shiftKey || !(event.buttons & 2)) {
      this.finishJunctionSweep(event);
      return;
    }
    if (!sweep.moved && Math.hypot(event.clientX - sweep.startX, event.clientY - sweep.startY) < 3) return;
    sweep.moved = true;
    const point = this.callbacks.getCanvasPointFromEvent(event);
    const next = { x: point.wx, y: point.wy };
    const manager = this.state.connectionManager;
    for (const hit of manager?.findConnectionsCrossing(sweep.last, next, sweep.excluded) || []) {
      sweep.excluded.add(hit.connection);
      const id = manager.splitConnection(hit.connection, hit.point.x, hit.point.y);
      if (id) {
        for (const edge of manager.connections) {
          if (edge.fromNodeId === id || edge.toNodeId === id) sweep.excluded.add(edge);
        }
      }
    }
    sweep.last = next;
    sweep.trail.push(next);
    if (sweep.trail.length > 120) sweep.trail.shift();
    this.callbacks.renderJunctionTrail?.(sweep.trail);
  }

  finishJunctionSweep(event) {
    const sweep = this.junctionSweep;
    if (!sweep || sweep.pointerId !== event.pointerId) return;
    this.junctionSweep = null;
    this.callbacks.clearJunctionTrail?.();
    if (sweep.moved) this.suppressGestureContextMenu = true;
    this.state.endHistoryBatch?.();
  }

  // ===== 键盘快捷键 =====
  bindKeyboardShortcuts() {
    const canvasShortcutsBlocked = () => this.state.settingsPanel?.isOpen || this.state.cleaningUnusedGenerationLogs
      || document.querySelector('.layer-split-editor[open]')
      || this.state.nodeManager?.generationFullscreen || this.state.agentPanel?.isFullscreen;

    // Ctrl+\ 切换 UI
    this.on(document, 'keydown', (e) => {
      if (canvasShortcutsBlocked()) return;
      if (e.ctrlKey && !e.altKey && !e.shiftKey && e.code === 'Backslash') {
        e.preventDefault();
        this.callbacks.toggleCanvasUi();
      }
    });

    // 主快捷键：撤销/重做/全选/删除/空格/模式切换
    this.on(document, 'keydown', (e) => {
      if (canvasShortcutsBlocked() || this.state.isKnifeCutting) return;
      if (this.callbacks.isTextEditingTarget(e.target) || this.callbacks.isTextEditingTarget(document.activeElement)) return;

      const modifier = (e.ctrlKey || e.metaKey) && !e.altKey;

      // Ctrl+Z/Shift+Ctrl+Z 撤销重做
      if (modifier && e.key.toLowerCase() === 'z') {
        const changed = e.shiftKey ? this.callbacks.redoCanvas() : this.callbacks.undoCanvas();
        if (changed) e.preventDefault();
        return;
      }

      // Ctrl+Y 重做
      if (modifier && e.key.toLowerCase() === 'y') {
        if (this.callbacks.redoCanvas()) e.preventDefault();
        return;
      }

      // Ctrl+A 全选
      if (modifier && e.key.toLowerCase() === 'a') {
        if (this.state.nodeManager?.selectAllNodes()) {
          e.preventDefault();
          this.callbacks.scheduleMinimapRender();
        }
        return;
      }

      // Ctrl+G 群组，Alt+G 收纳
      if (e.code === 'KeyG' && !e.shiftKey && !e.metaKey
        && ((e.ctrlKey && !e.altKey) || (e.altKey && !e.ctrlKey))) {
        e.preventDefault();
        if (e.repeat || e.isComposing) return;
        const created = e.ctrlKey
          ? this.state.nodeManager?.createGroupFromSelection()
          : this.state.nodeManager?.createCollectionFromSelection();
        if (created) this.callbacks.scheduleMinimapRender();
        return;
      }

      // Space 空格平移
      if (e.code === 'Space') {
        // [7.6 / WCAG 2.1.1 A] 焦点在「可按 Space 激活」的控件上时，Space 属于激活语义，
        // 不能被画布平移抢走 preventDefault —— 否则键盘用户无法用空格激活任何按钮/链接。
        // （上方 isTextEditingTarget 只覆盖 INPUT/TEXTAREA/SELECT/contentEditable，不含 button。）
        const active = document.activeElement;
        if (active?.closest?.('button, a[href], summary, [role="button"], [role="link"], [role="menuitem"]')) return;
        e.preventDefault();
        this.state.isSpacePanning = true;
        this.state.app.canvas.style.cursor = 'grab';
        return;
      }

      // H/V 是**单键**模式切换，必须排除带修饰键的组合：否则每次 Ctrl+V 粘贴都会顺带
      // 翻转一次交互模式（用户只会觉得「模式自己变了」），Alt+H 呼起菜单时同理会多触发一次。
      if ((e.key === 'h' || e.key === 'H') && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (this.state.interactionMode !== 'pan') this.callbacks.toggleInteractionMode();
        return;
      }

      // V 选择模式
      if ((e.key === 'v' || e.key === 'V') && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (this.state.interactionMode !== 'select') this.callbacks.toggleInteractionMode();
        return;
      }

      // Delete/Backspace/X 删除
      const xDelete = this.callbacks.readSetting('xDelete') && (e.key === 'x' || e.key === 'X') && !e.ctrlKey && !e.metaKey;
      if (e.key !== 'Delete' && e.key !== 'Backspace' && !xDelete) return;
      if (this.state.connectionManager?.deleteSelectedConnection()) {
        e.preventDefault();
        return;
      }
      if (this.state.nodeManager?.deleteSelectedNode()) {
        e.preventDefault();
        this.callbacks.scheduleMinimapRender();
      }
    });

    // Space keyup
    this.on(document, 'keyup', (e) => {
      if (e.code === 'Space') {
        this.state.isSpacePanning = false;
        if (!this.state.isPanning) this.state.app.canvas.style.cursor = 'grab';
      }
    });

    // Alt+AWSDQHV 对齐/分布
    this.on(document, 'keydown', (e) => {
      if (canvasShortcutsBlocked()) return;
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.repeat) return;
      if (this.callbacks.isTextEditingTarget(e.target) || this.callbacks.isTextEditingTarget(document.activeElement)) return;
      const action = {
        KeyA: 'left',
        KeyD: 'right',
        KeyW: 'top',
        KeyS: 'bottom',
        KeyH: 'center-x',
        KeyV: 'center-y',
        KeyQ: 'arrange',
      }[e.code];
      if (!action) return;
      e.preventDefault();
      if (this.state.nodeManager?.applyLayoutAction(action)) this.callbacks.scheduleMinimapRender();
    });

    // F 聚焦
    this.on(document, 'keydown', (e) => {
      if (canvasShortcutsBlocked()) return;
      if (e.key === 'Escape') {
        this.state.connectionManager?.cancelDrawConnection();
        this.callbacks.closeContextMenu();
        this.callbacks.closeColorPanel();
        return;
      }
      if (this.callbacks.isTextEditingTarget(e.target)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        this.callbacks.focusSelection();
      }
    });
  }

  // ===== UI 控件事件 =====
  bindUIControls() {
    // Logo 点击切换 UI
    this.on(document, 'click', async (e) => {
      const logo = e.target.closest?.('.logo-icon');
      if (logo) {
        e.preventDefault();
        e.stopPropagation();
        this.callbacks.toggleCanvasUi();
        return;
      }

      // 项目名称输入框
      if (e.target.closest?.('.project-name-input')) return;

      // 返回按钮
      const backButton = e.target.closest?.('.project-back-btn');
      if (backButton) {
        e.preventDefault();
        e.stopPropagation();
        this.callbacks.openProjectHome();
        return;
      }

      // 项目名称双击编辑
      const nameDisplay = e.target.closest?.('.project-name-display');
      if (nameDisplay && !nameDisplay.parentElement.querySelector('.project-name-input')) {
        const now = Date.now();
        if (now - this.projectNameClickTime < 400) {
          e.preventDefault();
          e.stopPropagation();
          this.callbacks.startEditProjectName();
          this.projectNameClickTime = 0;
        } else {
          this.projectNameClickTime = now;
        }
        return;
      }
    });

    // 模板按钮
    this.on(document, 'click', (e) => {
      const templateButton = e.target.closest?.('.canvas-text-template, [data-action="open-prompt-library"]');
      if (!templateButton || templateButton.disabled) return;
      e.preventDefault();
      e.stopPropagation();
      const owner = templateButton.closest('[data-generation-node-id], .canvas-node');
      const nodeId = Number(owner?.dataset.generationNodeId ?? owner?.dataset.nodeId);
      const node = this.state.nodeManager?.nodes.get(nodeId);
      if (node) {
        this.state.promptTemplateLibrary?.open({
          target: { nodeId },
          trigger: templateButton,
          isCurrent: () => this.state.nodeManager?.nodes.get(nodeId) === node,
        });
      }
    });

    // 复制粘贴
    this.on(document, 'copy', (event) => {
      if (this.state.settingsPanel?.isOpen || this.state.agentPanel?.isFullscreen) return;
      if (this.callbacks.isTextEditingTarget(event.target) || this.callbacks.isTextEditingTarget(document.activeElement) || window.getSelection?.().toString()) return;
      if (!event.clipboardData || !this.state.nodeManager?.copySelectedNodes()) return;
      const serialized = this.state.nodeManager.serializeCopiedNodes();
      event.clipboardData.setData('text/plain', `${this.callbacks.NODE_CLIPBOARD_TEXT}\n${serialized}`);
      // text/plain 始终携带完整数据；浏览器可能拒绝或剥离自定义 MIME。
      try {
        event.clipboardData.setData(this.callbacks.NODE_CLIPBOARD_TYPE, serialized);
      } catch {
        // 保留 text/plain 兼容路径。
      }
      event.preventDefault();
    });

    this.on(document, 'paste', async (event) => {
      if (this.state.settingsPanel?.isOpen || this.state.cleaningUnusedGenerationLogs || this.state.agentPanel?.isFullscreen) return;
      if (this.callbacks.isTextEditingTarget(event.target) || this.callbacks.isTextEditingTarget(document.activeElement) || window.getSelection?.().toString()) return;
      const transfer = event.clipboardData;
      const hasFiles = [...(transfer?.files || [])].length > 0 || [...(transfer?.items || [])].some((item) => item.kind === 'file');
      const custom = transfer?.getData(this.callbacks.NODE_CLIPBOARD_TYPE) || '';
      const text = (transfer?.getData('text/plain') || '').replace(/\r\n/g, '\n');
      const prefix = `${this.callbacks.NODE_CLIPBOARD_TEXT}\n`;
      const serialized = custom && custom !== '1' ? custom : text.startsWith(prefix) ? text.slice(prefix.length) : undefined;
      const legacy = serialized === undefined && (custom === '1' || text === this.callbacks.NODE_CLIPBOARD_TEXT)
        && (!custom || custom === '1') && (!text || text === this.callbacks.NODE_CLIPBOARD_TEXT);
      const containsNodes = serialized !== undefined || legacy;
      const files = this.callbacks.imageFilesFromTransfer(transfer);
      const rect = this.state.app.canvas.getBoundingClientRect();
      const point = this.state.lastPointerWorld || {
        x: (rect.width / 2 - this.state.position.x) / this.state.scale,
        y: (rect.height / 2 - this.state.position.y) / this.state.scale,
      };
      if (files.length) {
        event.preventDefault();
        await this.callbacks.importImageFiles(files, point.x, point.y);
      } else if (!hasFiles && containsNodes && this.state.nodeManager?.pasteCopiedNodes(point.x, point.y, serialized)) {
        event.preventDefault();
        this.callbacks.scheduleMinimapRender();
      }
    });

    // 上下文菜单
    this.on(document, 'click', (e) => {
      if (this.callbacks.consumeContextMenuCloseSuppression()) return;
      const menu = document.getElementById('context-menu');
      if (!menu || !menu.contains(e.target)) this.callbacks.closeContextMenu();
    });

    document.querySelectorAll('.menu-item').forEach((item) => {
      this.on(item, 'click', () => {
        const type = item.dataset.nodeType;
        const menu = document.getElementById('context-menu');
        const pending = this.callbacks.getPendingConnectionCreate();
        const x = pending?.canvasX ?? (parseInt(menu.dataset.x) || 0);
        const y = pending?.canvasY ?? (parseInt(menu.dataset.y) || 0);
        this.state.beginHistoryBatch?.();
        try {
          const createdId = this.callbacks.createNodeAt(type, x, y);
          if (createdId != null) {
            if (pending) {
              if (pending.fromNodeId != null) this.state.connectionManager?.createConnection(pending.fromNodeId, createdId, false);
              else if (pending.toNodeId != null) this.state.connectionManager?.createConnection(createdId, pending.toNodeId, false);
              const sourceId = pending.fromNodeId ?? pending.toNodeId;
              if (sourceId != null) this.state.nodeManager?.inheritCollectionMembership(sourceId, [createdId]);
            } else {
              this.state.nodeManager?.adoptNodesAtExpandedCollection([createdId]);
            }
          }
          this.state.nodeManager?.scheduleHistory();
        } finally {
          this.state.endHistoryBatch?.();
        }
        this.callbacks.closeContextMenu();
      });
    });

    // 主题切换
    this.on(document.querySelector('[data-action="toggle-theme"]'), 'click', (event) => {
      Promise.resolve(this.callbacks.toggleTheme?.(event)).catch((error) => {
        console.error('主题切换失败', error);
      });
    });

    // 生成日志按钮
    this.on(document.querySelector('[data-action="open-generation-log"]'), 'click', (event) => {
      this.state.generationLog?.open(event.currentTarget);
    });

    // 设置按钮
    this.on(document.querySelector('[data-action="open-settings"]'), 'click', (event) => {
      this.state.settingsPanel?.open(event.currentTarget);
    });

    // 颜色面板
    this.bindColorPanel();
  }

  bindColorPanel() {
    // 打开/关闭颜色面板
    this.on(document.querySelector('[data-action="open-color-panel"]'), 'click', (e) => {
      e.stopPropagation();
      this.callbacks.toggleColorPanel();
    });

    this.on(document.querySelector('#color-panel .color-panel-close'), 'click', this.callbacks.closeColorPanel);

    this.on(document.getElementById('color-panel'), 'click', (e) => {
      e.stopPropagation();
    });

    // 颜色预览区
    const preview = document.getElementById('color-preview');
    const hueBar = document.getElementById('color-hue');

    const pickPreviewColor = (e, commit = false) => {
      if (!preview) return;
      const rect = preview.getBoundingClientRect();
      const s = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const v = 1 - Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
      const hsv = this.callbacks.getCurrentHsv();
      this.callbacks.setCanvasBgFromHsv({ h: hsv.h, s, v }, { skipRecent: !commit });
    };

    const pickHueColor = (e, commit = false) => {
      if (!hueBar) return;
      const rect = hueBar.getBoundingClientRect();
      const h = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)) * 360;
      const hsv = this.callbacks.getCurrentHsv();
      this.callbacks.setCanvasBgFromHsv({ h, s: hsv.s, v: hsv.v }, { skipRecent: !commit });
    };

    this.on(preview, 'pointerdown', (e) => {
      e.preventDefault();
      preview.setPointerCapture(e.pointerId);
      pickPreviewColor(e, false);
    });

    this.on(preview, 'pointermove', (e) => {
      if (!preview.hasPointerCapture(e.pointerId)) return;
      pickPreviewColor(e, false);
    });

    this.on(preview, 'pointerup', (e) => {
      if (preview.hasPointerCapture(e.pointerId)) preview.releasePointerCapture(e.pointerId);
      pickPreviewColor(e, true);
    });

    // [7.6 / WCAG 2.1.1 A] 2D 取色区的键盘操作。
    // 此前该区域是 role="button" 且 Enter/Space 无反应 —— 键盘用户能聚焦、听到「按钮」、
    // 却按不动。现在改为 role="slider"（见 canvas.html）并在此补方向键：
    //   ←/→ 调饱和度，↑/↓ 调明度，Shift 步长 ×10（1% → 10%）。
    // 每次按键都 commit（写历史/最近色），与指针拖拽结束时的行为一致。
    this.on(preview, 'keydown', (e) => {
      const step = (e.shiftKey ? 10 : 1) / 100;
      const hsv = this.callbacks.getCurrentHsv();
      let { s, v } = hsv;
      switch (e.key) {
        case 'ArrowLeft': s -= step; break;
        case 'ArrowRight': s += step; break;
        case 'ArrowUp': v += step; break;
        case 'ArrowDown': v -= step; break;
        default: return;
      }
      e.preventDefault();
      s = Math.max(0, Math.min(1, s));
      v = Math.max(0, Math.min(1, v));
      this.callbacks.setCanvasBgFromHsv({ h: hsv.h, s, v }, { skipRecent: false });
    });

    this.on(hueBar, 'pointerdown', (e) => {
      e.preventDefault();
      hueBar.setPointerCapture(e.pointerId);
      pickHueColor(e, false);
    });

    this.on(hueBar, 'pointermove', (e) => {
      if (!hueBar.hasPointerCapture(e.pointerId)) return;
      pickHueColor(e, false);
    });

    this.on(hueBar, 'pointerup', (e) => {
      if (hueBar.hasPointerCapture(e.pointerId)) hueBar.releasePointerCapture(e.pointerId);
      pickHueColor(e, true);
    });

    // 颜色输入框
    this.on(document.getElementById('color-input'), 'input', (e) => {
      this.callbacks.setCanvasBgColor(e.target.value, { skipRecent: true });
    });

    this.on(document.getElementById('color-input'), 'blur', (e) => {
      this.callbacks.setCanvasBgColor(e.target.value);
    });

    this.on(document.getElementById('color-input'), 'keydown', (e) => {
      if (e.key === 'Enter') {
        this.callbacks.setCanvasBgColor(e.target.value);
        e.target.blur();
      }
    });

    // 重置按钮
    this.on(document.querySelector('#color-panel .color-input-reset'), 'click', this.callbacks.resetCanvasBgColor);

    // 预设色块
    this.on(document.getElementById('color-presets'), 'click', (e) => {
      e.stopPropagation();
      const swatch = e.target.closest('.color-swatch');
      if (!swatch) return;
      this.callbacks.setCanvasBgColor(swatch.dataset.color);
    });

    // 最近使用色块
    this.on(document.getElementById('color-recent-list'), 'click', (e) => {
      e.stopPropagation();
      const swatch = e.target.closest('.color-swatch');
      if (!swatch) return;
      this.callbacks.setCanvasBgColor(swatch.dataset.color, { skipRecent: true });
    });

    // 点击外部关闭面板
    this.on(document, 'click', (e) => {
      const panel = document.getElementById('color-panel');
      if (!panel || !panel.classList.contains('open')) return;
      if (panel.contains(e.target)) return;
      if (e.target.closest('[data-action="open-color-panel"]')) return;
      this.callbacks.closeColorPanel();
    });
  }

  // ===== 工具栏 =====
  bindToolbar() {
    const layoutToolbar = document.getElementById('layout-toolbar');
    this.on(layoutToolbar, 'pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    this.on(layoutToolbar, 'click', (e) => {
      const button = e.target.closest('[data-layout-action]');
      if (!button) return;
      e.preventDefault();
      e.stopPropagation();
      if (this.state.nodeManager?.applyLayoutAction(button.dataset.layoutAction)) {
        this.callbacks.scheduleMinimapRender();
      }
    });
  }

  // ===== 小地图交互 =====
  bindMinimap() {
    // 地图控件按钮
    this.on(document.querySelector('[data-action="toggle-map"]'), 'click', this.callbacks.toggleMinimap);
    this.on(document.querySelector('[data-action="toggle-grid"]'), 'click', this.callbacks.toggleGrid);
    this.on(document.querySelector('[data-action="toggle-snap"]'), 'click', this.callbacks.toggleSnap);
    this.on(document.querySelector('[data-action="toggle-mode"]'), 'click', this.callbacks.toggleInteractionMode);
    this.on(document.getElementById('zoom-display'), 'click', this.callbacks.resetViewTo100);
    this.callbacks.updateMapButtons();

    // 小地图点击/拖动
    const minimapContent = document.getElementById('minimap-content');
    if (!minimapContent) return;

    minimapContent.style.cursor = 'crosshair';

    // 视口平移的公共核心：只吃坐标，不碰事件对象 —— 这样 RAF 回调可以复用，
    // 又不必持有已派发完毕的事件（也就不会误以为还能 preventDefault）。
    const moveViewportToMinimapPoint = (mx, my) => {
      const canvasPos = this.callbacks.minimapToCanvas(mx, my);
      if (!canvasPos) return;
      this.callbacks.centerViewportOnWorldPoint(canvasPos);
      this.callbacks.scheduleMinimapRender();
    };

    const handleMinimapPointer = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const rect = minimapContent.getBoundingClientRect();
      moveViewportToMinimapPoint(e.clientX - rect.left, e.clientY - rect.top);
    };

    this.on(minimapContent, 'mousedown', (e) => {
      this.minimapDragging = true;
      handleMinimapPointer(e);
    });

    // [L7] mousemove 用 RAF 节流：小地图拖动每帧最多处理一次坐标转换 + 视口平移，
    // 避免高频 mousemove（144Hz 显示器 + 快速拖动可达 >100 次/秒）打满主线程。
    //
    // 采用 **trailing 模式**（存最新坐标、回调里取最新值），而不是「帧内只处理首个事件」：
    // 后者会让拖动停止时视口停在一帧前的旧位置（末位丢失），且 mousedown→首帧之间的
    // 最后一次移动会被丢弃。存的是坐标快照而非事件对象，也避免长时间持有 DOM 事件引用。
    let minimapMoveScheduled = false;
    let pendingMinimapPoint = null;
    this.on(minimapContent, 'mousemove', (e) => {
      if (!this.minimapDragging) return;
      pendingMinimapPoint = { clientX: e.clientX, clientY: e.clientY };
      if (minimapMoveScheduled) return;
      minimapMoveScheduled = true;
      requestAnimationFrame(() => {
        minimapMoveScheduled = false;
        const point = pendingMinimapPoint;
        pendingMinimapPoint = null;
        if (!point) return;
        // 在回调里读 rect：每帧一次布局读取，而不是每次 mousemove 都读
        const rect = minimapContent.getBoundingClientRect();
        moveViewportToMinimapPoint(point.clientX - rect.left, point.clientY - rect.top);
      });
    });

    this.on(minimapContent, 'mouseup', () => {
      this.minimapDragging = false;
    });

    this.on(minimapContent, 'mouseleave', () => {
      this.minimapDragging = false;
    });
  }
}

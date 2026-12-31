// NodeEventHandler - 节点事件绑定


import { NODE_W, NODE_H, PREVIEW_COLUMNS, LAYER_SPLIT_TYPE, isGenerationNode, isPreviewNode } from './constants.js';
import { escapeHtml } from './utils.js';
import { playToss } from './click-sfx.js';

import { htmlToMarkdown, readMarkdownSource as textEditorValue } from './MarkdownEditor.js';

export class NodeEventHandler {
  constructor(nodeManager, state) {
    this.nm = nodeManager;
    this.state = state;
    this.bindings = new WeakMap();
    this.lastContainerTitlePointerDown = null;
  }

  bindEvents(container, id, contentRoot = container) {
    this.bindings.get(container)?.abort();
    const controller = new AbortController();
    this.bindings.set(container, controller);
    // document 上的拖拽/排序监听不加 signal，刷新不能拆掉进行中的手势。
    this.attachNodeEvents(container, id, controller.signal, contentRoot);
  }

  canSelectExpandedCollectionBackground(node, event) {
    if (!node || node.type !== 'collection' || node.data?.collapsed || event.shiftKey) return false;
    // 已选中状态下可直接拖内部空白移动
    if (this.nm.isSelected(node.id)) return true;
    // 空收纳可直接点选拖动
    if (!(Array.isArray(node.data?.memberIds) && node.data.memberIds.length > 0)) return true;
    const scale = Number(this.state?.scale) || 1;
    const point = this.nm.clientToWorld(event.clientX, event.clientY);
    // 点击外边框线附近（6px 屏幕像素内）可直接点选
    const edge = 6 / scale;
    if (point.x - node.x <= edge || node.x + node.w - point.x <= edge
      || point.y - node.y <= edge || node.y + node.h - point.y <= edge) {
      return true;
    }
    // 缩小看全局时：缩放 <= 0.6，且整个收纳完整落在当前视口内、屏幕占比不大，可直接点背景选中
    if (scale <= 0.6) {
      const canvasRect = this.state.app?.canvas?.getBoundingClientRect?.();
      if (canvasRect && canvasRect.width > 0 && canvasRect.height > 0) {
        const posX = Number(this.state?.position?.x) || 0;
        const posY = Number(this.state?.position?.y) || 0;
        const sx1 = node.x * scale + posX;
        const sy1 = node.y * scale + posY;
        const sx2 = (node.x + node.w) * scale + posX;
        const sy2 = (node.y + node.h) * scale + posY;
        const inViewport = sx1 >= 0 && sy1 >= 0 && sx2 <= canvasRect.width && sy2 <= canvasRect.height;
        const smallEnough = (sx2 - sx1) <= canvasRect.width * 0.5 && (sy2 - sy1) <= canvasRect.height * 0.5;
        if (inViewport && smallEnough) return true;
      }
    }
    return false;
  }

  attachNodeEvents(container, id, signal, contentRoot = container) {
    container.addEventListener('contextmenu', (event) => {
      const node = this.nm.getNode(id);
      const data = node && isGenerationNode(node) ? this.nm.ensureGenerationData(node) : null;
      const tile = event.target.closest('.generation-result-tile.generation-tile-success[data-result-index]');
      if (!data || !tile || !container.contains(tile) || data.results?.filter((result) => result?.status === 'success' && result.url).length < 2) return;
      event.preventDefault();
      event.stopPropagation();
      this.nm.showGenerationResultMenu(event.clientX, event.clientY, id, Number(tile.dataset.resultIndex));
    }, { capture: true, signal });
    const resizeHandle = container.querySelector('.canvas-node-resize-handle');
    const textEditor = contentRoot.querySelector('.canvas-text-editor');
    const paramsPanel = contentRoot.querySelector('.text-node-params-panel');
    const promptEditor = contentRoot.querySelector('.text-node-prompt-editor');
    const promptBox = contentRoot.querySelector('.text-node-prompt-box');
    const promptResize = contentRoot.querySelector('.text-node-prompt-resize');
    const generationPanel = contentRoot.querySelector('.generation-node-params-panel');
    const generationPromptEditor = contentRoot.querySelector('.generation-prompt-editor');
    const generationPromptBox = contentRoot.querySelector('.generation-prompt-box');
    const generationPromptResize = contentRoot.querySelector('.generation-prompt-resize');
    const inputPort = container.querySelector('.canvas-node-port-in');
    const outputPort = container.querySelector('.canvas-node-port-out');
    const idleShell = container.querySelector('.generation-idle-shell');
    const idleFileInput = container.querySelector('.generation-idle-file-input');
    const textFullscreenControls = 'button, a, input, textarea, select, label, [role="button"], [role="textbox"], [contenteditable="true"], .canvas-node-port-in, .canvas-node-port-out, .canvas-node-resize-handle, .canvas-text-toolbar, .text-node-params-panel';

    [textEditor, promptEditor, generationPromptEditor].forEach((editor) => {
      editor?.addEventListener('input', (event) => {
        if (event.inputType !== 'historyUndo') return;
        // 原生撤销会恢复模板替换前的全选，等编辑事务结束后收起选区。
        queueMicrotask(() => {
          const selection = window.getSelection();
          if (document.activeElement === editor && selection && !selection.isCollapsed
            && editor.contains(selection.anchorNode) && editor.contains(selection.focusNode)) {
            selection.collapseToEnd();
          }
        });
      }, { signal });
    });

    inputPort?.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const node = this.nm.getNode(id);
      if (!node || (!isGenerationNode(node) && node.type !== 'text' && node.type !== 'junction' && node.type !== LAYER_SPLIT_TYPE)) return;
      e.preventDefault();
      e.stopPropagation();
      this.state.connectionManager?.startDrawConnection(id, 'input');
    }, { signal });

    outputPort?.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      this.state.connectionManager?.startDrawConnection(id);
    }, { signal });

    inputPort?.addEventListener('pointerup', (e) => {
      const connectionManager = this.state.connectionManager;
      if (connectionManager?.drawingConnection?.fromNodeId == null) return;
      e.preventDefault();
      e.stopPropagation();
      connectionManager.finishDrawConnection(id);
    }, { signal });

    outputPort?.addEventListener('pointerup', (e) => {
      const connectionManager = this.state.connectionManager;
      if (connectionManager?.drawingConnection?.toNodeId == null) return;
      e.preventDefault();
      e.stopPropagation();
      connectionManager.finishDrawConnection(id);
    }, { signal });

    // Capture before ProseMirror/canvas handlers; keep the existing text selection intact.
    const markdownEditor = textEditor || generationPromptEditor;
    ['pointerdown', 'mousedown', 'dblclick'].forEach(type => {
      markdownEditor?.addEventListener(type, event => {
        if (!event.target.closest('.markdown-code-header')) return;
        event.preventDefault();
        event.stopPropagation();
      }, { capture: true, signal });
    });
    const copyingBlocks = new WeakSet();
    const copyFeedbackTimers = new WeakMap();
    markdownEditor?.addEventListener('click', async event => {
      if (!event.target.closest('.markdown-code-header')) return;
      event.preventDefault();
      event.stopPropagation();
      const button = event.target.closest('.markdown-code-copy');
      if (!button || copyingBlocks.has(button)) return;
      const code = button.closest('.markdown-code-block')?.querySelector('pre > code');
      if (!code) return;
      copyingBlocks.add(button);
      clearTimeout(copyFeedbackTimers.get(button));
      try {
        await navigator.clipboard.writeText(code.textContent);
        button.textContent = '已复制';
      } catch {
        button.textContent = '复制失败';
      } finally {
        copyingBlocks.delete(button);
        copyFeedbackTimers.set(button, setTimeout(() => {
          if (!signal.aborted && button.isConnected) button.textContent = '复制';
        }, 2000));
      }
    }, { capture: true, signal });

    textEditor?.addEventListener('copy', (event) => {
      const selection = window.getSelection();
      if (!selection?.rangeCount) return;
      const range = selection.getRangeAt(0);
      if (!textEditor.contains(range.commonAncestorContainer)) return;
      // ProseMirror owns rich copy/cut, including schema HTML and native deletion/undo.
      const richEditor = textEditor.querySelector('.ProseMirror');
      if (richEditor?.contains(range.commonAncestorContainer)) return;
      const copy = document.createElement('div');
      copy.append(range.cloneContents());
      event.preventDefault();
      const markdown = textEditor.dataset.markdownSource === 'true'
        ? selection.toString() : htmlToMarkdown(copy.innerHTML);
      event.clipboardData?.setData('text/plain', markdown);
    }, { signal });

    textEditor?.addEventListener('dblclick', (e) => {
      if (e.button !== 0 || e.shiftKey || this.state.isSpacePanning || this.nm.isCanvasHidden(id)
        || this.nm.generationFullscreen?.node.id === id || e.target.closest(textFullscreenControls)) return;
      e.preventDefault();
      e.stopPropagation();
      this.nm.toggleGenerationFullscreen(id);
    }, { signal });
    container.addEventListener('dblclick', (e) => {
      if (e.button !== 0 || e.shiftKey || this.state.isSpacePanning || this.nm.isCanvasHidden(id)) return;
      const node = this.nm.getNode(id);
      if (node?.type === LAYER_SPLIT_TYPE && !e.target.closest('button')) {
        e.preventDefault();
        e.stopPropagation();
        void this.nm.layerSplit.openExisting(id);
        return;
      }
      if (node?.type !== 'text' || this.nm.generationFullscreen?.node.id === id
        || e.target.closest(textFullscreenControls)) return;
      e.preventDefault();
      e.stopPropagation();
      this.nm.toggleGenerationFullscreen(id);
    }, { signal });
    textEditor?.addEventListener('blur', () => {
      if (this.nm.generationFullscreen?.node.id !== id) this.nm.finishTextEditing();
    }, { signal });
    textEditor?.addEventListener('paste', (event) => {
      if (textEditor.dataset.markdownSource !== 'true' || textEditor.contentEditable !== 'true') return;
      event.preventDefault();
      event.stopPropagation();
      const text = event.clipboardData?.getData('text/plain') || '';
      if (!text) return;
      document.execCommand('insertText', false, text);
      const node = this.nm.getNode(id);
      if (node) {
        node.data.text = textEditorValue(textEditor);
        this.nm.syncOptimizationButton(node);
      }
      textEditor.classList.toggle('is-empty', !textEditor.textContent.trim());
      this.nm.scheduleHistory(400);
    }, { signal });

    idleFileInput?.addEventListener('click', (e) => e.stopPropagation(), { signal });
    idleFileInput?.addEventListener('change', async (e) => {
      const [file] = e.target.files || [];
      e.target.value = '';
      if (file) await this.nm.setGenerationNodeImageFromFile(id, file);
    }, { signal });

    container.querySelector('.generation-idle-image-remove')?.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const node = this.nm.getNode(id);
      if (!node) return;
      const data = this.nm.ensureGenerationData(node);
      data.image = null;
      data.idleImageRatio = null;
      data.idleImageWidth = null;
      data.idleImageHeight = null;
      node.w = NODE_W;
      node.h = NODE_H;
      this.nm.refreshGenerationNode(node);
      this.nm.scheduleHistory();
    }, { signal });

    container.querySelectorAll('.generation-result-delete').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.nm.removeGenerationResult(id, Number(button.dataset.resultIndex));
      }, { signal });
    });


    container.querySelectorAll('.preview-columns-button').forEach((button) => {
      button.addEventListener('pointerdown', (event) => {
        if (event.button !== 0) return;
        event.stopPropagation();
        if (!this.nm.isSelected(id)) this.nm.selectNode(id, event.shiftKey);
      }, { signal });
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const node = this.nm.getNode(id);
        if (!isPreviewNode(node)) return;
        const current = Math.max(1, Number(node.data.columns) || PREVIEW_COLUMNS);
        this.nm.setPreviewColumns(id, current + (button.dataset.previewColumns === 'increment' ? 1 : -1));
      }, { signal });
    });

    container.querySelectorAll('.preview-image-delete').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.nm.removePreviewImage(id, Number(button.dataset.imageIndex));
      }, { signal });
    });

    container.querySelectorAll('.preview-image-retry').forEach((button) => {
      button.addEventListener('pointerdown', (event) => event.stopPropagation(), { signal });
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        void this.nm.layerSplit.retryPreviewImage(id, button.dataset.imageId);
      }, { signal });
    });

    const previewGrid = container.querySelector('.preview-image-grid');
    container.querySelectorAll('.preview-image-tile').forEach((tile) => {
      tile.addEventListener('pointerdown', (event) => {
        if (event.button !== 0 || event.target.closest('.preview-image-delete, .preview-image-retry')) return;
        event.stopPropagation();
        this.nm.selectNode(id, event.shiftKey);
      }, { signal });
      tile.addEventListener('click', (event) => {
        if (event.detail > 1 || event.target.closest('.preview-image-delete, .preview-image-retry')) return;
        event.stopPropagation();
        this.nm.clearPreviewClickTimer();
        const imageId = tile.dataset.imageId;
        this.nm.setPreviewClickTimer(setTimeout(() => this.nm.openPreviewImage(id, imageId, false, tile), 250));
      }, { signal });
      tile.addEventListener('dblclick', (event) => {
        if (event.target.closest('.preview-image-delete, .preview-image-retry')) return;
        event.preventDefault();
        event.stopPropagation();
        this.nm.clearPreviewClickTimer();
        this.nm.openPreviewImage(id, tile.dataset.imageId, true, tile);
      }, { signal });
      tile.addEventListener('contextmenu', (event) => {
        const node = this.nm.getNode(id);
        const results = node ? this.nm.ensureGenerationData(node).results : [];
        if (!tile.classList.contains('generation-tile-success') || results.filter((result) => result?.status === 'success' && result.url).length < 2) return;
        event.preventDefault();
        event.stopPropagation();
        this.nm.showGenerationResultMenu(event.clientX, event.clientY, id, Number(tile.dataset.resultIndex));
      }, { signal });
      tile.addEventListener('dragstart', (event) => {
        event.stopPropagation();
        this.nm.clearPreviewClickTimer();
        tile.classList.add('is-dragging');
        if (event.dataTransfer) {
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('text/plain', tile.dataset.imageId || '');
        }
      }, { signal });
      tile.addEventListener('dragend', (event) => {
        event.stopPropagation();
        if (tile.dataset.dropAccepted === 'true') this.nm.commitPreviewImageOrder(id, previewGrid);
        delete tile.dataset.dropAccepted;
        previewGrid?.querySelectorAll('.is-drop-before, .is-drop-after').forEach((item) => item.classList.remove('is-drop-before', 'is-drop-after'));
        const node = this.nm.getNode(id);
        if (node) this.nm.refreshNode(node);
      }, { signal });
    });
    previewGrid?.addEventListener('dragover', (event) => {
      const draggingTile = previewGrid.querySelector('.preview-image-tile.is-dragging');
      if (!draggingTile) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      previewGrid.querySelectorAll('.is-drop-before, .is-drop-after').forEach((item) => item.classList.remove('is-drop-before', 'is-drop-after'));
      const targetTile = event.target.closest('.preview-image-tile:not(.is-dragging)');
      if (!targetTile) {
        const last = [...previewGrid.querySelectorAll('.preview-image-tile:not(.is-dragging)')].at(-1);
        if (last) last.classList.add('is-drop-after');
        previewGrid.appendChild(draggingTile);
        return;
      }
      const targetRect = targetTile.getBoundingClientRect();
      const beforeTarget = event.clientX < targetRect.left + targetRect.width / 2;
      targetTile.classList.add(beforeTarget ? 'is-drop-before' : 'is-drop-after');
      previewGrid.insertBefore(draggingTile, beforeTarget ? targetTile : targetTile.nextSibling);
    }, { signal });
    previewGrid?.addEventListener('drop', (event) => {
      const draggingTile = previewGrid.querySelector('.preview-image-tile.is-dragging');
      if (!draggingTile) return;
      event.preventDefault();
      event.stopPropagation();
      draggingTile.dataset.dropAccepted = 'true';
    }, { signal });

    // Managed images own display failures and metadata; an empty/derived src is not a business error.
    container.querySelectorAll('.preview-image-media img:not([data-canvas-original])').forEach((image) => {
      const tile = image.closest('.preview-image-tile');
      const updateLoadState = (failed) => {
        const node = this.nm.getNode(id);
        const previewImage = node?.data.images?.find((item) => String(item.id) === image.dataset.imageId);
        if (previewImage) previewImage.loadError = failed;
        tile?.classList.toggle('is-error', failed);
      };
      image.addEventListener('load', () => updateLoadState(false), { once: true, signal });
      image.addEventListener('error', () => updateLoadState(true), { once: true, signal });
      if (image.complete) updateLoadState(!image.naturalWidth);
    });

    container.querySelectorAll('.generation-tile-success img:not([data-canvas-original])').forEach((image) => {
      const updateResolution = () => {
        if (!image.naturalWidth || !image.naturalHeight) return;
        const index = Number(image.dataset.resultIndex);
        const node = this.nm.getNode(id);
        const result = node && this.nm.ensureGenerationData(node).results[index];
        if (result) {
          result.width = image.naturalWidth;
          result.height = image.naturalHeight;
        }
        const label = image.closest('.generation-tile-success')?.querySelector('.generation-result-resolution');
        if (label) label.textContent = `${image.naturalWidth} × ${image.naturalHeight}`;
      };
      if (image.complete) updateResolution();
      else image.addEventListener('load', updateResolution, { once: true, signal });
    });

    textEditor?.addEventListener('keydown', (event) => {
      if (textEditor.dataset.markdownSource !== 'true') return;
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== 'b') return;
      const selection = window.getSelection();
      const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
      if (!range || range.collapsed || !textEditor.contains(range.commonAncestorContainer)) return;
      event.preventDefault();
      event.stopPropagation();
      const text = range.toString();
      if (!text || text.includes('\n')) return;
      const replacement = text.startsWith('{{') && text.endsWith('}}')
        ? text.slice(2, -2) : `{{${text}}}`;
      document.execCommand('insertText', false, replacement);
      const node = this.nm.getNode(id);
      if (node) {
        node.data.text = textEditorValue(textEditor);
        this.nm.syncOptimizationButton(node);
      }
      this.nm.scheduleHistory(400);
    }, { signal });

    textEditor?.addEventListener('input', () => {
      if (textEditor.dataset.markdownSource !== 'true') return;
      const node = this.nm.getNode(id);
      if (node) {
        node.data.text = textEditorValue(textEditor);
        this.nm.syncOptimizationButton(node);
      }
      textEditor.classList.toggle('is-empty', !textEditor.textContent.trim());
      this.nm.scheduleHistory(400);
    }, { signal });

    promptEditor?.addEventListener('input', () => {
      const node = this.nm.getNode(id);
      if (node) {
        node.data.prompt = promptEditor.innerText || promptEditor.textContent;
        this.nm.syncOptimizationButton(node);
      }
      promptEditor.classList.toggle('is-empty', !promptEditor.textContent.trim());
      this.nm.scheduleHistory(400);
    }, { signal });

    promptEditor?.addEventListener('paste', (event) => {
      if (promptEditor.contentEditable !== 'true') return;
      event.preventDefault();
      event.stopPropagation();
      const text = event.clipboardData?.getData('text/plain') || '';
      if (!text) return;
      if (!document.execCommand('insertText', false, text)) {
        const selection = window.getSelection();
        if (!selection?.rangeCount) return;
        const range = selection.getRangeAt(0);
        range.deleteContents();
        const textNode = document.createTextNode(text);
        range.insertNode(textNode);
        range.setStartAfter(textNode);
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
      }
      const node = this.nm.getNode(id);
      if (node) {
        node.data.prompt = promptEditor.innerText || promptEditor.textContent;
        this.nm.syncOptimizationButton(node);
      }
      promptEditor.classList.toggle('is-empty', !promptEditor.textContent.trim());
      this.nm.scheduleHistory(400);
    }, { signal });

    const saveGenerationPrompt = () => {
      const node = this.nm.getNode(id);
      if (!node || this.nm.hasConnectedTextInput(node)) return;
      const source = generationPromptEditor.dataset.markdownSource === 'true';
      const value = source ? textEditorValue(generationPromptEditor) : (generationPromptEditor.innerText || generationPromptEditor.textContent);
      const prompt = source ? (generationPromptEditor.markdownSourceSnapshots?.get(value) ?? value) : value;
      this.nm.onGenerationPromptInput(node, prompt);
      generationPromptEditor.classList.toggle('is-empty', !prompt.trim());
    };
    generationPromptEditor?.addEventListener('paste', (event) => {
      if (generationPromptEditor.contentEditable !== 'true') return;
      event.preventDefault();
      event.stopPropagation();
      const text = event.clipboardData?.getData('text/plain') || '';
      if (!text) return;
      if (!document.execCommand('insertText', false, text)) {
        const selection = window.getSelection();
        if (!selection?.rangeCount) return;
        const range = selection.getRangeAt(0);
        range.deleteContents();
        const textNode = document.createTextNode(text);
        range.insertNode(textNode);
        range.setStartAfter(textNode);
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
      }
      saveGenerationPrompt();
    }, { signal });
    generationPromptEditor?.addEventListener('drop', (event) => {
      event.preventDefault();
      event.stopPropagation();
    }, { signal });

    generationPromptEditor?.addEventListener('input', () => {
      if (generationPromptEditor.contentEditable === 'true') saveGenerationPrompt();
    }, { signal });

    paramsPanel?.addEventListener('pointerdown', (e) => e.stopPropagation(), { signal });
    paramsPanel?.addEventListener('click', (event) => {
      const button = event.target.closest('.generation-input-remove');
      if (!button) return;
      event.preventDefault();
      event.stopPropagation();
      this.nm.removeGenerationInput(id, button.dataset.inputKey);
      this.disconnectGenerationInput(button, id);
    }, { signal });
    generationPanel?.querySelector('.generation-panel-expand')?.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.nm.toggleGenerationFullscreen(id);
    }, { signal });
    generationPanel?.addEventListener('pointerdown', (e) => e.stopPropagation(), { signal });
    generationPanel?.addEventListener('click', (event) => {
      const button = event.target.closest('.generation-input-remove');
      if (!button) return;
      event.preventDefault();
      event.stopPropagation();
      this.nm.removeGenerationInput(id, button.dataset.inputKey);
      this.disconnectGenerationInput(button, id);
    }, { signal });

    const bindInputSorting = (panel) => {
      if (this.nm.getNode(id)?.data.layerOutput) return;
      const list = panel?.querySelector('.generation-input-list');
      if (!list) return;
      const clearDropIndicator = () => list.querySelectorAll('.generation-input-item').forEach((item) => {
        item.classList.remove('is-drop-before', 'is-drop-after');
        item.style.transform = '';
      });
      list.addEventListener('pointerover', (event) => {
        const item = event.target.closest('.generation-input-item[data-input-kind="text"]');
        if (item && !item.contains(event.relatedTarget)) this.nm.showInputTextPreview(item);
      }, { signal });
      list.addEventListener('pointerout', (event) => {
        const item = event.target.closest('.generation-input-item[data-input-kind="text"]');
        if (item && !item.contains(event.relatedTarget)) this.nm.hideInputTextPreview();
      }, { signal });
      list.addEventListener('pointerdown', (event) => {
          const item = event.target.closest('.generation-input-item');
          this.nm.hideInputTextPreview();
          if (!item || event.button !== 0 || event.target.closest('.generation-input-remove')) return;
          event.preventDefault();
          event.stopPropagation();
          const startX = event.clientX;
          const startY = event.clientY;
          const startScrollLeft = list.scrollLeft;
          const pointerId = event.pointerId;
          let sorting = false;
          let dragX = 0;
          let dropBefore;
          const move = (moveEvent) => {
            if (moveEvent.pointerId !== pointerId) return;
            if (!sorting && Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < 4) return;
            moveEvent.preventDefault();
            moveEvent.stopPropagation();
            if (!sorting) {
              sorting = true;
              item.classList.add('is-dragging');
              list.classList.add('is-sorting');
            }
            const listRect = list.getBoundingClientRect();
            if (moveEvent.clientX < listRect.left + 24) list.scrollLeft -= 8;
            else if (moveEvent.clientX > listRect.right - 24) list.scrollLeft += 8;
            const kind = item.dataset.inputKind;
            const siblings = [...list.querySelectorAll(`.generation-input-item[data-input-kind="${kind}"]`)];
            const sourceIndex = siblings.indexOf(item);
            const scale = item.getBoundingClientRect().width / item.offsetWidth;
            const baseLeft = item.getBoundingClientRect().left - (item.offsetLeft + dragX) * scale;
            const before = siblings.findIndex((sibling) => moveEvent.clientX < baseLeft + (sibling.offsetLeft + sibling.offsetWidth / 2) * scale);
            const insertion = before < 0 ? siblings.length : before;
            const destination = insertion - Number(sourceIndex < insertion);
            const gap = siblings.length > 1 ? siblings[1].offsetLeft - siblings[0].offsetLeft - siblings[0].offsetWidth : 0;
            const shift = item.offsetWidth + gap;
            clearDropIndicator();
            dragX = (moveEvent.clientX - startX) / scale + list.scrollLeft - startScrollLeft;
            item.style.transform = `translateX(${dragX}px)`;
            siblings.forEach((sibling, index) => {
              if (sibling === item) return;
              sibling.style.transform = index > sourceIndex && index <= destination ? `translateX(-${shift}px)`
                : index >= destination && index < sourceIndex ? `translateX(${shift}px)` : '';
            });
            if (destination !== sourceIndex) {
              (siblings[insertion] || siblings.at(-1)).classList.add(insertion < siblings.length ? 'is-drop-before' : 'is-drop-after');
            }
            const remaining = siblings.filter((sibling) => sibling !== item);
            dropBefore = remaining[destination] || (kind === 'text'
              ? list.querySelector('.generation-input-item[data-input-kind="image"]') : null);
          };
          const finish = (finishEvent) => {
            // 只响应发起拖拽的那个指针：其他指针（触屏双指/触控板混用）先抬起时
            // 不能移除监听器、不能清场，否则进行中的拖拽会被静默中止并残留 is-sorting 样式。
            if (finishEvent.pointerId !== pointerId) return;
            document.removeEventListener('pointermove', move, true);
            document.removeEventListener('pointerup', finish, true);
            document.removeEventListener('pointercancel', finish, true);
            if (!sorting) return;
            const rect = list.getBoundingClientRect();
            const droppedInside = finishEvent.type === 'pointerup'
              && finishEvent.clientX >= rect.left && finishEvent.clientX <= rect.right
              && finishEvent.clientY >= rect.top && finishEvent.clientY <= rect.bottom;
            if (droppedInside && dropBefore !== undefined) {
              list.insertBefore(item, dropBefore);
              // [§5.2] 若拖拽过程中触发了 refreshNode（如用户在拖拽时点击其他按钮导致节点重建），
              // 闭包捕获的 `list` 已脱离文档。必须重新查询当前节点容器内的 list（含 item）。
              const node = this.nm.getNode(id);
              const currentList = this.nm.getGenerationPanelRoot(node)?.querySelector('.generation-input-list');
              if (currentList) {
                this.nm.commitGenerationInputOrder(id, currentList);
              }
            }
            clearDropIndicator();
            list.classList.remove('is-sorting');
            const node = this.nm.getNode(id);
            if (node) this.nm.refreshNode(node);
          };
          document.addEventListener('pointermove', move, true);
          document.addEventListener('pointerup', finish, true);
          document.addEventListener('pointercancel', finish, true);
      }, { signal });
    };
    bindInputSorting(paramsPanel);
    bindInputSorting(generationPanel);

    promptResize?.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const node = this.nm.getNode(id);
      if (!node || !promptBox) return;
      this.nm.startPromptResize(id, promptBox, e.clientY);
      promptResize.setPointerCapture?.(e.pointerId);
      const move = (ev) => {
        this.nm.updatePromptResize(ev.clientY);
      };
      const done = (ev) => {
        this.nm.endPromptResize();
        promptResize.removeEventListener('pointermove', move);
        promptResize.removeEventListener('pointerup', done);
        promptResize.removeEventListener('pointercancel', done);
        if (promptResize.hasPointerCapture?.(ev.pointerId)) promptResize.releasePointerCapture(ev.pointerId);
      };
      promptResize.addEventListener('pointermove', move);
      promptResize.addEventListener('pointerup', done);
      promptResize.addEventListener('pointercancel', done);
    }, { signal });

    generationPromptResize?.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const node = this.nm.getNode(id);
      if (!node || !generationPromptBox) return;
      this.nm.startPromptResize(id, generationPromptBox, e.clientY);
      generationPromptResize.setPointerCapture?.(e.pointerId);
      const move = (event) => this.nm.updatePromptResize(event.clientY);
      const done = (event) => {
        this.nm.endPromptResize();
        generationPromptResize.removeEventListener('pointermove', move);
        generationPromptResize.removeEventListener('pointerup', done);
        generationPromptResize.removeEventListener('pointercancel', done);
        if (generationPromptResize.hasPointerCapture?.(event.pointerId)) generationPromptResize.releasePointerCapture(event.pointerId);
      };
      generationPromptResize.addEventListener('pointermove', move);
      generationPromptResize.addEventListener('pointerup', done);
      generationPromptResize.addEventListener('pointercancel', done);
    }, { signal });

    contentRoot.querySelector('.canvas-text-llm-toggle')?.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.nm.toggleTextParams(id);
    }, { signal });

    container.querySelectorAll('.generation-error-copy').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.nm.copyGenerationError(button.dataset.errorText, button);
      }, { signal });
    });

    contentRoot.querySelectorAll('.text-node-param-btn').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.nm.toggleTextMenu(id, button.dataset.textMenu);
      }, { signal });
    });

    contentRoot.querySelectorAll('.text-node-param-option').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.nm.setTextOption(id, button.dataset.textKey, button.dataset.textValue);
      }, { signal });
    });

    contentRoot.querySelectorAll('[data-translation-action]').forEach((button) => {
      button.addEventListener('mouseenter', () => {
        const node = this.nm.getNode(id);
        if (node) this.nm.syncOptimizationButton(node, true);
      }, { signal });
      button.addEventListener('mouseleave', () => {
        const node = this.nm.getNode(id);
        if (node) this.nm.syncOptimizationButton(node, false);
      }, { signal });
    });

    contentRoot.querySelector('.text-node-run-btn')?.addEventListener('mouseenter', (event) => {
      const button = event.currentTarget;
      if (!button.classList.contains('is-loading') || !button.hasAttribute('data-stop-ready') || !this.nm.hasTextGeneration(id)) return;
      button.classList.add('is-stop');
      button.innerHTML = `<span>${this.nm.inlineIcon('stop')}</span>`;
      button.setAttribute('aria-label', '停止');
    }, { signal });

    contentRoot.querySelector('.text-node-run-btn')?.addEventListener('mouseleave', (event) => {
      const button = event.currentTarget;
      if (!button.classList.contains('is-loading') || !button.classList.contains('is-stop')) return;
      button.classList.remove('is-stop');
      button.innerHTML = '<span class="text-node-loading-icon" aria-hidden="true"></span>';
      button.setAttribute('aria-label', '取消');
    }, { signal });

    contentRoot.querySelector('.text-node-run-btn')?.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (this.nm.hasTextGeneration(id)) this.nm.clearTextGeneration(id);
      else {
        playToss();
        this.nm.runTextGeneration(id);
      }
    }, { signal });

    contentRoot.querySelectorAll('.generation-run-btn').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        playToss();
        if (this.nm.generationFullscreen?.node.id === id) this.nm.closeGenerationFullscreen(false);
        this.nm.runGeneration(id);
      }, { signal });
    });

    contentRoot.querySelectorAll('.generation-param-trigger').forEach((button) => {
      button.addEventListener('pointerdown', (event) => event.stopPropagation(), { signal });
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.nm.toggleGenerationMenu(id, button.dataset.menu);
      }, { signal });
    });

    contentRoot.querySelectorAll('.generation-param-option, .generation-param-toggle').forEach((button) => {
      button.addEventListener('pointerdown', (event) => event.stopPropagation(), { signal });
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.nm.setGenerationOption(id, button.dataset.key, button.dataset.value);
      }, { signal });
    });

    contentRoot.querySelectorAll('.generation-param-input').forEach((input) => {
      input.addEventListener('keydown', (event) => {
        if (event.key !== 'Tab') return;
        const menu = input.closest('.generation-param-menu');
        const inputs = [...(menu?.querySelectorAll('.generation-param-input') || [])];
        const index = inputs.indexOf(input);
        const nextKey = inputs[index + (event.shiftKey ? -1 : 1)]?.dataset.key;
        if (!nextKey) return;
        event.preventDefault();
        event.stopPropagation();
        // 失焦会触发 change 并刷新菜单，之后再查找目标输入框。
        input.blur();
        const nextInput = this.nm.getGenerationPanelRoot(this.nm.getNode(id))?.querySelector(`.generation-param-input[data-key="${nextKey}"]`);
        nextInput?.focus();
        if (nextInput?.closest('.generation-custom-ratio')) nextInput.select();
      }, { signal });
      input.addEventListener('change', (event) => {
        event.stopPropagation();
        this.nm.setGenerationOption(id, input.dataset.key, input.value);
      }, { signal });
    });

    contentRoot.querySelector('.generation-fit-image')?.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.nm.fitGenerationRatioToFirstImage(id);
    }, { signal });

    resizeHandle?.addEventListener('dblclick', (e) => {
      if (this.nm.getSelectedIds().size >= 2) return;
      e.preventDefault();
      e.stopPropagation();
      const node = this.nm.getNode(id);
      if (node?.type === 'collection' || (node?.type === 'group' && node.data?.layoutMode === 'free')) this.nm.fitCollectionSize(id);
      else if (node) this.nm.fitPreviewSize(node);
    }, { signal });

    resizeHandle?.addEventListener('pointerdown', (e) => {
      if (this.state.isSpacePanning || this.nm.getSelectedIds().size >= 2) return;
      if (this.nm.resizing || this.nm.multiSelectionResizing || this.nm.isDragging()) return;
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();

      if (!this.nm.isSelected(id) || this.nm.getSelectedIds().size !== 1) {
        this.nm.selectNode(id);
      }

      const node = this.nm.getNode(id);
      if (!node) return;
      const point = this.nm.clientToWorld(e.clientX, e.clientY);
      const pointerId = e.pointerId;
      const onResizeMove = (moveEvent) => {
        const current = this.nm.resizing;
        if (!current || current.id !== id) return;
        if (current.pointerId != null && moveEvent.pointerId !== current.pointerId) return;
        const movePoint = this.nm.clientToWorld(moveEvent.clientX, moveEvent.clientY);
        this.nm.updateResize(movePoint.x, movePoint.y);
      };
      const cleanup = () => {
        document.removeEventListener('pointermove', onResizeMove, true);
        document.removeEventListener('pointerup', onResizeEnd, true);
        document.removeEventListener('pointercancel', onResizeEnd, true);
        resizeHandle.removeEventListener('lostpointercapture', onResizeEnd);
        this.nm.getNode(id)?.container?.classList.remove('resizing');
        if (pointerId != null && resizeHandle.hasPointerCapture?.(pointerId)) {
          resizeHandle.releasePointerCapture(pointerId);
        }
      };
      const onResizeEnd = (endEvent) => {
        const current = this.nm.resizing;
        if (current && current.pointerId != null && endEvent?.pointerId != null && endEvent.pointerId !== current.pointerId) return;
        if (current?.id === id) this.nm.endResize();
        else cleanup();
        this.nm.updateFloatingToolbar();
      };
      this.nm.startResize(id, node.w, node.h, point.x, point.y, pointerId, cleanup);
      node.container.classList.add('resizing');
      resizeHandle.setPointerCapture?.(pointerId);
      document.addEventListener('pointermove', onResizeMove, true);
      document.addEventListener('pointerup', onResizeEnd, true);
      document.addEventListener('pointercancel', onResizeEnd, true);
      resizeHandle.addEventListener('lostpointercapture', onResizeEnd);
      this.nm.hideFloatingToolbar();
    }, { signal });

    container.querySelector('.canvas-collection-toggle')?.addEventListener('pointerdown', (event) => event.stopPropagation(), { signal });
    container.querySelector('.canvas-collection-toggle')?.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.nm.toggleCollection(id);
    }, { signal });
    let pendingConnectionClick = null;
    container.addEventListener('pointerdown', (e) => {
      if (this.state.isSpacePanning) return;
      if (e.button !== 0) return;
      if (this.nm.isCanvasHidden(id)) return;
      pendingConnectionClick = null;
      if (e.target.closest('.generation-error-copy, .generation-error-text, .canvas-text-template, .canvas-text-llm-toggle, .text-node-params-panel, .generation-node-params-panel, .generation-run-btn, .generation-idle-image-remove, .generation-result-delete, .preview-columns-button, .preview-image-delete, .preview-image-tile')) {
        e.stopPropagation();
        return;
      }
      if (e.target.closest('.canvas-container-title-input')) {
        e.stopPropagation();
        return;
      }
      const titleHeader = e.target.closest('.canvas-collection-content, .canvas-group-content .preview-node-header');
      if (titleHeader && !e.target.closest('.canvas-collection-toggle, .preview-columns-control')) {
        const previous = this.lastContainerTitlePointerDown;
        const now = performance.now();
        const isDoubleClick = previous?.id === id && now - previous.time <= 360
          && Math.hypot(e.clientX - previous.x, e.clientY - previous.y) <= 6;
        this.lastContainerTitlePointerDown = isDoubleClick ? null : { id, time: now, x: e.clientX, y: e.clientY };
        if (isDoubleClick) {
          e.preventDefault();
          e.stopPropagation();
          this.nm.startContainerRename(id);
          return;
        }
      } else {
        this.lastContainerTitlePointerDown = null;
      }
      const generationResultTile = e.target.closest('.generation-result-tile.generation-tile-success[data-result-index]');
      if (generationResultTile) {
        const resultIndex = Number(generationResultTile.dataset.resultIndex);
        const node = this.nm.getNode(id);
        if (node?.data?.results?.length > 1) {
          const selected = node.data.selectedResultIndex === resultIndex;
          node.data.selectedResultIndex = selected ? -1 : resultIndex;
          container.querySelectorAll('.generation-result-tile.is-selected').forEach((tile) => tile.classList.remove('is-selected'));
          generationResultTile.classList.toggle('is-selected', !selected);
          this.nm.scheduleHistory();
        }
        const now = performance.now();
        const previous = this.nm.lastGenerationResultPointerDown;
        const isDoubleClick = previous.id === id && previous.index === resultIndex && now - previous.time <= 360;
        this.nm.lastGenerationResultPointerDown = { id, index: resultIndex, time: now };
        if (isDoubleClick) {
          this.nm.lastGenerationResultPointerDown = { id: null, index: -1, time: 0 };
          e.preventDefault();
          e.stopPropagation();
          this.nm.openGenerationResult(id, resultIndex, generationResultTile);
          return;
        }
      }
      const isTextEditorTarget = Boolean(e.target.closest('.canvas-text-editor'));
      if (!e.shiftKey && this.nm.getNode(id)?.type === 'text'
        && this.nm.generationFullscreen?.node.id !== id && !e.target.closest(textFullscreenControls)) {
        const now = performance.now();
        const previous = this.nm.lastTextPointerDown;
        const isDoubleClick = previous.id === id && now - previous.time <= 360
          && Math.hypot(e.clientX - previous.x, e.clientY - previous.y) <= 6;
        this.nm.lastTextPointerDown = { id, time: now, x: e.clientX, y: e.clientY };
        if (isDoubleClick) {
          this.nm.lastTextPointerDown = { id: null, time: 0 };
          e.preventDefault();
          e.stopPropagation();
          this.nm.toggleGenerationFullscreen(id);
          return;
        }
      }
      const isIdleShellTarget = Boolean(e.target.closest('.generation-idle-shell'));
      if (isIdleShellTarget && !e.target.closest('.generation-idle-image-remove')) {
        const now = performance.now();
        const isDoubleClick = this.nm.lastTextPointerDown.id === id && now - this.nm.lastTextPointerDown.time <= 360;
        this.nm.lastTextPointerDown = { id, time: now };
        if (isDoubleClick) {
          e.preventDefault();
          e.stopPropagation();
          const idleNode = this.nm.getNode(id);
          const idleData = idleNode ? this.nm.ensureGenerationData(idleNode) : null;
          if (idleData?.image) {
            const url = idleData.image;
            const resolveTrigger = () => {
              const current = this.nm.getNode(id);
              return current === idleNode && current.data.image === url && current.container?.querySelector('.generation-idle-shell')
                ? current.container : null;
            };
            this.state.imageLightbox?.open({
              nodeId: id,
              imageId: 'idle',
              images: [{
                id: 'idle',
                url,
                width: Number(idleData.idleImageWidth) || 1,
                height: Number(idleData.idleImageHeight) || 1,
                elapsed: 0,
                meta: idleData.idleMeta || null,
              }],
              compare: false,
              trigger: e.currentTarget,
              resolveTrigger,
              returnFocusFallback: resolveTrigger,
            });
          } else {
            setTimeout(() => idleFileInput?.click(), 0);
          }
          return;
        }
      }
      if (container.classList.contains('text-editing') && isTextEditorTarget) {
        e.stopPropagation();
        return;
      }
      const currentNode = this.nm.getNode(id);
      const isCollection = currentNode?.type === 'collection';
      const isExpandedCollectionBg = isCollection && !currentNode.data?.collapsed
        && !e.target.closest('.canvas-collection-content, .canvas-node-resize-handle, .canvas-collection-toggle, .canvas-container-title-input, .canvas-node-port');
      const canSelectCollectionBg = isExpandedCollectionBg && this.canSelectExpandedCollectionBackground(currentNode, e);
      const isGroupBg = currentNode?.type === 'group'
        && !e.target.closest('.preview-node-header, .preview-columns-control, .canvas-container-title-input, .canvas-node-resize-handle, .canvas-node-port');
      if (((isExpandedCollectionBg && !canSelectCollectionBg) || isGroupBg) && !e.shiftKey && !e.altKey) {
        const point = this.nm.clientToWorld(e.clientX, e.clientY);
        if (this.state.connectionManager?.findConnectionAt(point.x, point.y)) {
          e.preventDefault();
          e.stopPropagation();
          pendingConnectionClick = {
            pointerId: e.pointerId,
            clientX: e.clientX,
            clientY: e.clientY,
            worldX: point.x,
            worldY: point.y,
            collectionPointerDown: isExpandedCollectionBg ? e : null,
          };
          container.setPointerCapture?.(e.pointerId);
          document.addEventListener('pointermove', onDragMove, true);
          document.addEventListener('pointerup', onDragEnd, true);
          document.addEventListener('pointercancel', onDragEnd, true);
          return;
        }
      }
      // 展开收纳背景默认穿透为画布框选/平移；已选中、空收纳、点边框或缩小看全局时可直接选中拖动。
      if (isExpandedCollectionBg && !canSelectCollectionBg) {
        e.stopPropagation();
        this.state.router.beginBackgroundDrag(e);
        return;
      }
      if (isCollection && !titleHeader && !canSelectCollectionBg) return;
      e.target.closest('.generation-tile-success, .generation-idle-preview')?.classList.add('is-drag-source');
      e.preventDefault();
      e.stopPropagation();
      this.state.connectionManager?.clearSelection();

      if (e.shiftKey) {
        this.nm.toggleNodeSelection(id);
      } else if (!this.nm.isSelected(id)) {
        this.nm.selectNode(id);
      }

      let dragId = id;
      if (e.altKey) dragId = this.nm.duplicateSelectedNodes().get(id) || id;
      const node = this.nm.getNode(dragId);
      const point = this.nm.clientToWorld(e.clientX, e.clientY);
      this.nm.startDrag(dragId, node.x, node.y, point.x, point.y, e.shiftKey);
      node.container.classList.add('dragging');
      container.setPointerCapture?.(e.pointerId);
      document.addEventListener('pointermove', onDragMove, true);
      document.addEventListener('pointerup', onDragEnd, true);
      document.addEventListener('pointercancel', onDragEnd, true);
    }, { signal });

    // 拖拽期间 refreshNode 会就地重绘同一元素。move/up 仍挂 document，
    // 结束时按 id 现查容器，避免内容被换掉后监听落在旧子节点上。
    const onDragMove = (event) => {
      if (pendingConnectionClick) {
        if (event.pointerId !== pendingConnectionClick.pointerId) return;
        if (Math.hypot(event.clientX - pendingConnectionClick.clientX, event.clientY - pendingConnectionClick.clientY) < 5) return;
        const pending = pendingConnectionClick;
        pendingConnectionClick = null;
        if (pending.collectionPointerDown) {
          document.removeEventListener('pointermove', onDragMove, true);
          document.removeEventListener('pointerup', onDragEnd, true);
          document.removeEventListener('pointercancel', onDragEnd, true);
          if (container.hasPointerCapture?.(event.pointerId)) container.releasePointerCapture(event.pointerId);
          this.state.router.beginBackgroundDrag(pending.collectionPointerDown, event);
          return;
        }
        const dragNode = this.nm.getNode(id);
        if (!dragNode) {
          document.removeEventListener('pointermove', onDragMove, true);
          document.removeEventListener('pointerup', onDragEnd, true);
          document.removeEventListener('pointercancel', onDragEnd, true);
          return;
        }
        this.state.connectionManager?.clearSelection();
        if (!this.nm.isSelected(id)) this.nm.selectNode(id);
        this.nm.startDrag(id, dragNode.x, dragNode.y, pending.worldX, pending.worldY, false);
        dragNode.container?.classList.add('dragging');
      }
      if (!this.nm.isDragging()) return;
      const previous = this.lastContainerTitlePointerDown;
      if (previous?.id === id && Math.hypot(event.clientX - previous.x, event.clientY - previous.y) > 6) {
        this.lastContainerTitlePointerDown = null;
      }
      const point = this.nm.clientToWorld(event.clientX, event.clientY);
      this.nm.updateDrag(point.x, point.y);
      const node = this.nm.getNode(this.nm.getDragging().id);
      if (node?.type === 'junction') {
        const target = this.state.connectionManager?.findSnapTarget(node.x + node.w / 2, node.y + node.h / 2, node.id);
        this.state.connectionManager?.setSnapConnection(target?.connection || null);
      }
    };

    const onDragEnd = (event) => {
      if (pendingConnectionClick) {
        if (event.pointerId !== pendingConnectionClick.pointerId) return;
        document.removeEventListener('pointermove', onDragMove, true);
        document.removeEventListener('pointerup', onDragEnd, true);
        document.removeEventListener('pointercancel', onDragEnd, true);
        const pending = pendingConnectionClick;
        pendingConnectionClick = null;
        if (container.hasPointerCapture?.(event.pointerId)) container.releasePointerCapture(event.pointerId);
        if (event.type === 'pointerup' && this.state.connectionManager?.selectConnectionAt(pending.worldX, pending.worldY)) {
          this.nm.finishTextEditing();
          this.nm.deselectAll();
        }
        return;
      }
      document.removeEventListener('pointermove', onDragMove, true);
      document.removeEventListener('pointerup', onDragEnd, true);
      document.removeEventListener('pointercancel', onDragEnd, true);
      if (!this.nm.isDragging()) {
        this.state.connectionManager?.setSnapConnection(null);
        return;
      }
      const drag = this.nm.getDragging();
      const dragId = drag.id;
      const dragContainer = drag.container;
      const node = this.nm.getNode(dragId);
      this.state.connectionManager?.setSnapConnection(null);
      if (node?.type === 'junction' && event.type === 'pointerup') {
        const target = this.state.connectionManager?.findSnapTarget(node.x + node.w / 2, node.y + node.h / 2, dragId);
        if (target) this.state.connectionManager.splitConnection(target.connection, target.point.x, target.point.y, dragId);
      }
      this.nm.endDrag({ cancelled: event.type === 'pointercancel' });
      dragContainer?.classList.remove('dragging');
      this.nm.getNode(dragId)?.container?.classList.remove('dragging');
      document.querySelectorAll('.is-drag-source').forEach((element) => element.classList.remove('is-drag-source'));
      if (container.hasPointerCapture?.(event.pointerId)) container.releasePointerCapture(event.pointerId);
    };

    container.addEventListener('pointerenter', () => container.classList.add('hover'), { signal });
    container.addEventListener('pointerleave', () => container.classList.remove('hover'), { signal });
  }

  disconnectGenerationInput(button, nodeId) {
    if (String(button.dataset.inputKey).startsWith('local:')) return;
    const originId = Number(button.dataset.originId || button.dataset.sourceId);
    if (Number.isInteger(originId)) this.state.connectionManager?.removeConnection(originId, nodeId);
  }

}

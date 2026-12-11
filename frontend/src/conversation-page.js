import { createElement, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { Search } from './Search';
import { icons } from './icons.js';
import { renderAgentExecution } from './AgentExecution.js';
import { mountCreationComposer } from './creation-composer.js';
import { createConversationStore, normalizeConversationAttachments } from './conversation-store.js';
import { createImageLightboxLoader } from './image-lightbox-loader.js';
import { createPromptTemplateLibraryLoader } from './prompt-template-library-loader.js';
import { mergePrompt } from './promptTemplateState.js';
import { normalizeRatio } from './generationRatioResolver.js';
import { readSetting } from './settingsStore.js';
import { thumbnailUrl } from './CanvasImageManager.js';
import { mountEyeTracker } from './mount-eye-tracker.js';
import { mountConversationBackground } from './conversation-background.js';
import { scopedImageAsset } from './utils.js';
import { generationDisplayNames } from './PlatformResolver.js';
import progressLoading from './assets/navigation/progress-loading.svg';
import progressDownSvg from './assets/navigation/progress-down.svg?raw';

const progressDown = progressDownSvg.replaceAll('fill="#000714" fill-opacity="0.623529"', 'fill="currentColor"');

const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const icon = (name) => String(icons[({ add: 'template-add', image: 'template-image', edit: 'template-edit', refresh: 'generate', delete: 'template-delete' })[name] || name] || '').replace(/(fill|stroke)="var\([^"]+\)"/g, '$1="currentColor"');
const button = (action, label, name, extra = '') => `<button type="button" data-action="${action}" ${extra} title="${escape(label)}" aria-label="${escape(label)}">${icon(name)}<span>${escape(label)}</span></button>`;
const safeImage = (url) => typeof url === 'string' && /^\/api\/(?:conversations\/[a-f0-9]{32}\/assets\/|projects\/[a-f0-9]{32}\/assets\/|assets\/|templates\/assets\/)/.test(url) ? url : '';
const thumbnail = (url, edge = 512) => thumbnailUrl(safeImage(url), edge) || '';
const HISTORY_BATCH = 12;
const SCROLL_CHANGE_DISTANCE = 400;
const timestamp = (value) => {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return 0;
  const number = Number(value);
  if (Number.isFinite(number)) {
    if (number <= 0) return 0;
    const ms = number < 1e12 ? number * 1000 : number;
    return ms <= 8.64e15 ? ms : 0;
  }
  return Math.max(0, Date.parse(value) || 0);
};
const messageAttachments = (attachments = [], inline = false) => attachments.length ? `<${inline ? 'span' : 'div'} class="conversation-message-attachments${inline ? ' is-inline' : ''}">${attachments.map((attachment) => {
  const urls = (attachment.imageUrls || [attachment.url]).map(safeImage).filter(Boolean);
  const name = (attachment.name || attachment.label || '参考图').replace(/\.(?:png|jpe?g|webp|gif|avif|bmp|svg|tiff?|heic|heif)$/i, '');
  return `<span class="conversation-message-attachment" title="${escape(name)}">${urls[0] ? `<img loading="lazy" src="${escape(thumbnail(urls[0], 256))}" alt=""><img class="conversation-attachment-preview" data-preview-src="${escape(thumbnail(urls[0]))}" alt="${escape(name)}">` : icon('image')}<span>${escape(name)}${urls.length > 1 ? ` · ${urls.length}张` : ''}</span></span>`;
}).join('')}</${inline ? 'span' : 'div'}>` : '';
let sharedLightbox;
let sharedTemplates;
let templateHost;
let lightboxHost;
let lightboxPlatforms;
let lightboxError;

function lightbox() {
  return sharedLightbox ||= createImageLightboxLoader({ icons, getPlatforms: () => lightboxPlatforms?.() || [], allowedActions: ['rerun', 'img2img'], onAction: (action, payload) => lightboxHost?.(action, payload) ?? false }, (cause) => {
    console.error('图片预览加载失败', cause);
    lightboxError?.(new Error('图片预览加载失败，请稍后重试'));
  });
}
function templates() {
  return sharedTemplates ||= createPromptTemplateLibraryLoader({
    icons,
    onLoadError: (message) => templateHost?.report(new Error(message)),
    onApplyPrompt: ({ content, mode }) => templateHost?.apply(content, mode) ?? false,
    onPersistState: async (payload) => {
      const response = await fetch('/api/prompt-templates', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      if (!response.ok) throw new Error('模板保存失败');
    },
    onPersistImage: async (file, name) => {
      const body = new FormData(); body.append('file', file); body.append('name', name || file.name);
      const response = await fetch('/api/templates/assets', { method: 'POST', body });
      if (!response.ok) throw new Error('模板图片上传失败');
      return (await response.json()).url;
    },
  });
}

export function mountConversationPage(container, { conversationId, asset, reference, clearConversationTarget } = {}) {
  const root = document.createElement('section');
  root.className = 'conversation-page';
  root.innerHTML = `<aside class="conversation-sidebar" aria-label="对话列表">
    <header><h1>对话</h1>${button('collapse', '收起对话列表', 'agent-sidebar')}</header>
    ${button('new', '新对话', 'add', 'class="conversation-new"')}
    <div class="conversation-list" aria-live="polite"></div>
  </aside><section class="conversation-main">
    <header class="conversation-header"><div class="conversation-title-bar">${button('expand', '展开对话列表', 'agent-sidebar', 'class="conversation-expand"')}<span class="conversation-title">新对话</span></div>
    <div class="conversation-search"></div></header>
    <div class="conversation-notice" role="alert" hidden><span class="conversation-notice-text"></span>${button('close-notice', '关闭提示', 'template-close', 'class="conversation-notice-close"')}</div>
    <div class="conversation-workspace">
      <canvas class="conversation-background" aria-hidden="true"></canvas>
      <div class="conversation-scroll" tabindex="0" aria-label="对话内容"><div class="conversation-records"></div></div>
      <div class="conversation-welcome"><div class="conversation-eye-tracker greeting-eye-tracker"><div class="app-greeting-eyes" aria-hidden="true"><i></i><i></i></div></div><h2>你好，今天想要创作什么？</h2></div>
      <div class="conversation-bottom"><div class="conversation-progress-tools"><button type="button" class="conversation-progress" data-action="bottom" hidden></button></div><div class="conversation-composer"></div></div>
      <button type="button" class="conversation-background-toggle" aria-label="暂停背景动画" title="暂停背景动画" hidden><svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M4 3h3v10H4zM9 3h3v10H9z"/></svg></button>
    </div><div class="conversation-dialog" hidden></div>
  </section>`;
  container.append(root);
  const controller = new AbortController();
  const { signal } = controller;
  const unmountEyeTracker = mountEyeTracker(root.querySelector('.conversation-eye-tracker'), '.conversation-workspace');
  const showBackground = mountConversationBackground(root.querySelector('.conversation-background'), root.querySelector('.conversation-background-toggle'), signal);
  const list = root.querySelector('.conversation-list');
  const scroll = root.querySelector('.conversation-scroll');
  const records = root.querySelector('.conversation-records');
  records.addEventListener('error', ({ target: image }) => {
    if (!image.matches('.conversation-image > button > img')) return;
    const tile = image.closest('.conversation-image');
    const ratio = Number(image.getAttribute('width')) / Number(image.getAttribute('height'));
    tile.style.setProperty('--placeholder-ratio', Number.isFinite(ratio) && ratio > 0 ? ratio : 1);
    tile.classList.add('is-load-failed');
    const notice = document.createElement('span');
    notice.setAttribute('role', 'status');
    notice.textContent = '图片加载失败';
    tile.replaceChildren(notice);
  }, { capture: true, signal });
  let referencePreview;
  function closeReferencePreview() { referencePreview?.remove(); referencePreview = null; }
  records.addEventListener('pointerover', (event) => {
    const attachment = event.target.closest('.conversation-message-attachment');
    if (!attachment || attachment.contains(event.relatedTarget)) return;
    closeReferencePreview();
    const source = attachment.querySelector('.conversation-attachment-preview');
    if (!source) return;
    const bounds = attachment.getBoundingClientRect();
    const above = bounds.top > window.innerHeight - bounds.bottom;
    referencePreview = source.cloneNode();
    referencePreview.className = 'conversation-reference-tooltip';
    referencePreview.src = source.dataset.previewSrc;
    referencePreview.style.left = `${Math.max(12, Math.min(bounds.left, window.innerWidth - 252))}px`;
    referencePreview.style[above ? 'bottom' : 'top'] = `${above ? window.innerHeight - bounds.top + 8 : bounds.bottom + 8}px`;
    referencePreview.style.maxHeight = `${Math.max(0, Math.min(320, (above ? bounds.top : window.innerHeight - bounds.bottom) - 20))}px`;
    document.body.append(referencePreview);
  }, { signal });
  records.addEventListener('pointerout', (event) => {
    const attachment = event.target.closest('.conversation-message-attachment');
    if (attachment && !attachment.contains(event.relatedTarget)) closeReferencePreview();
  }, { signal });
  scroll.addEventListener('scroll', closeReferencePreview, { signal, passive: true });
  window.addEventListener('resize', closeReferencePreview, { signal });
  function layoutPrompts() {
    for (const prompt of records.querySelectorAll('.conversation-prompt')) {
      prompt.classList.remove('is-truncated');
      prompt.style.setProperty('--prompt-params-width', `${prompt.querySelector('small').getBoundingClientRect().width}px`);
      prompt.classList.toggle('is-truncated', prompt.getBoundingClientRect().height > 41);
    }
  }
  let bottomPinned = true;
  let revealFrame;
  function alignBottom() {
    scroll.scrollTop = scroll.scrollHeight;
    previousScrollTop = scroll.scrollTop;
  }
  const bottomObserver = new ResizeObserver(() => {
    if (active && bottomPinned && !loadingEarlier) alignBottom();
  });
  bottomObserver.observe(scroll);
  bottomObserver.observe(records);
  const expandedMessages = new Set();
  const expandedSteps = new Map();
  function layoutMessages() {
    for (const message of records.querySelectorAll('.conversation-message.is-user[data-message]')) {
      const content = message.querySelector('.conversation-message-content');
      const toggle = message.querySelector('[data-action="toggle-message"]');
      const expanded = expandedMessages.has(message.dataset.message);
      content.classList.toggle('is-expanded', expanded);
      toggle.hidden = content.scrollHeight <= 120;
      toggle.textContent = expanded ? '收起' : '展开';
      toggle.setAttribute('aria-expanded', String(expanded));
    }
  }
  let promptWidth = 0;
  const promptObserver = new ResizeObserver(([entry]) => {
    if (Math.abs(entry.contentRect.width - promptWidth) < 0.5) return;
    promptWidth = entry.contentRect.width;
    layoutPrompts();
    layoutMessages();
  });
  promptObserver.observe(records);
  const notice = root.querySelector('.conversation-notice');
  const noticeText = notice.querySelector('.conversation-notice-text');
  let noticeTimer;
  let startupError = '';
  let startupDismissed = false;
  const search = createRef();
  const searchRoot = createRoot(root.querySelector('.conversation-search'));
  let searchQuery = '';
  const dialog = root.querySelector('.conversation-dialog');
  let active = true;
  let conversation;
  let entries = [];
  let jobs = [];
  let busy = false;
  let agentBusy = false;
  let searchVersion = 0;
  let draftTimer;
  let draftConversationId;
  let restoringDraft = false;
  let selectedVersion = 0;
  let flushingSelection = false;
  const selectionStorageKey = 'zhenhui:chat:active-conversation';
  let rememberedConversation;
  try { rememberedConversation = sessionStorage.getItem(selectionStorageKey); } catch {}
  function rememberConversation(id) {
    rememberedConversation = id;
    try { sessionStorage.setItem(selectionStorageKey, id); } catch {}
  }
  let rendered = '';
  let historyKey = '';
  let visibleCount = HISTORY_BATCH;
  let hasEarlier = false;
  let loadingEarlier = false;
  let previousScrollTop = 0;
  let composerExpanded = false;
  let expandedScrollDistance = 0;
  let uploading = false;
  let submitting = false;
  let creating = false;
  let composer;
  let actionMenu;
  let menuTrigger;
  let renderedList = '';
  let editingTitle;
  const progressTasks = new Map();
  const questionDrafts = new Map();
  const progress = root.querySelector('.conversation-progress');
  const pendingFiles = new Map();
  function clearPendingFiles(attachments = []) {
    const kept = new Set(attachments.map((item) => item.id));
    for (const [id, item] of pendingFiles) {
      if (kept.has(id)) continue;
      URL.revokeObjectURL(item.url);
      pendingFiles.delete(id);
    }
  }

  function closeMenu(restoreFocus = false) {
    actionMenu?.remove(); actionMenu = null;
    menuTrigger?.setAttribute('aria-expanded', 'false');
    if (restoreFocus && menuTrigger?.isConnected) menuTrigger.focus();
    menuTrigger = null;
  }
  function openMenu(trigger, item) {
    closeMenu();
    const rect = trigger.getBoundingClientRect();
    menuTrigger = trigger; trigger.setAttribute('aria-expanded', 'true');
    actionMenu = document.createElement('div');
    actionMenu.className = 'workspace-action-menu conversation-action-menu';
    actionMenu.setAttribute('role', 'menu');
    actionMenu.style.left = `${Math.max(8, rect.right - 152)}px`;
    actionMenu.style.top = `${Math.max(8, Math.min(innerHeight - 124, rect.bottom + 4))}px`;
    actionMenu.innerHTML = [['pin', item.pinned ? '取消置顶' : '置顶', 'pin'], ['rename-conversation', '重命名', 'template-edit'], ['delete-conversation', '删除', 'template-delete']].map(([action, label, symbol]) => button(action, label, symbol, `data-id="${escape(item.id)}" role="menuitem"`)).join('');
    root.append(actionMenu); actionMenu.querySelector('button').focus();
  }

  function showDeletePopover(rect, trigger, callback, {
    title = '删除对话', description = '对话将移入回收目录，可选择是否同时回收素材资源。', chooseAssets = true,
  } = {}) {
    closeMenu();
    const popover = document.createElement('section');
    popover.className = 'project-delete-popover conversation-delete-popover';
    popover.setAttribute('role', 'alertdialog');
    popover.setAttribute('aria-label', title);
    popover.style.left = `${Math.max(8, Math.min(innerWidth - 296, rect.right - 280))}px`;
    popover.style.top = `${Math.max(8, Math.min(innerHeight - (chooseAssets ? 230 : 150), rect.top - 32))}px`;
    const assetOptions = chooseAssets ? '<label><input type="radio" name="conversation-delete-assets" value="false" checked> 仅删除对话，保留素材资源</label><label><input type="radio" name="conversation-delete-assets" value="true"> 同时删除素材资源</label>' : '';
    popover.innerHTML = `<h3>${escape(title)}</h3><p>${escape(description)}</p>${assetOptions}<div><button type="button" class="danger">删除</button><button type="button" class="cancel">取消</button></div>`;
    actionMenu = popover; menuTrigger = trigger;
    trigger?.setAttribute('aria-expanded', 'true');
    root.append(popover);
    const remove = popover.querySelector('.danger');
    popover.querySelector('.cancel').onclick = () => closeMenu(true);
    remove.onclick = guard(async () => {
      remove.disabled = true;
      try {
        await callback(popover.querySelector('[name="conversation-delete-assets"]:checked')?.value === 'true');
        if (actionMenu === popover) closeMenu(true);
      } finally { remove.disabled = false; }
    });
    (popover.querySelector('input:checked') || popover.querySelector('.cancel')).focus();
  }

  function hideNotice(manual = false) {
    clearTimeout(noticeTimer);
    noticeTimer = undefined;
    if (manual && startupError && noticeText.textContent === startupError) startupDismissed = true;
    if (!manual && startupError && !startupDismissed) {
      noticeText.textContent = startupError;
      notice.hidden = false;
      return;
    }
    notice.hidden = true;
    noticeText.textContent = '';
  }
  function showNotice(message, autoHide = true) {
    clearTimeout(noticeTimer);
    noticeTimer = undefined;
    noticeText.textContent = message;
    notice.hidden = false;
    if (autoHide) noticeTimer = setTimeout(hideNotice, 5000);
  }
  function error(error) {
    if (!active || error?.name === 'AbortError') return;
    showNotice(error?.message || String(error));
  }
  function guard(fn) { return (...args) => { try { return Promise.resolve(fn(...args)).catch(error); } catch (cause) { error(cause); } }; }
  function bottom() {
    composerExpanded = false;
    expandedScrollDistance = 0;
    bottomPinned = true;
    setReading(false);
    alignBottom();
    acknowledgeProgress();
    renderProgress();
  }
  const isJobRunning = (job) => !['success', 'error', 'cancelled', 'interrupted', 'unconfirmed'].includes(job.status)
    && job.clientStatus !== 'unconfirmed'
    && !job.clientError;
  function trackProgress() {
    const activeIds = new Set(jobs.map((job) => job.jobId));
    const dismissed = new Set(conversation?.dismissedJobIds || []);
    for (const id of [...progressTasks.keys()]) {
      if (!activeIds.has(id) || dismissed.has(id)) progressTasks.delete(id);
    }
    for (const job of jobs) {
      if (isJobRunning(job) || progressTasks.has(job.jobId)) progressTasks.set(job.jobId, job);
    }
  }
  function acknowledgeProgress() {
    const viewport = scroll.getBoundingClientRect();
    for (const [id, job] of progressTasks) {
      if (isJobRunning(job)) continue;
      const result = [...records.querySelectorAll('[data-record],.conversation-message.is-assistant[data-job]')].find((element) => element.dataset.record === `job-${id}` || element.dataset.job === id);
      if (!result) continue;
      const bounds = result.getBoundingClientRect();
      if (bounds.bottom > viewport.top && bounds.top < viewport.bottom) progressTasks.delete(id);
    }
  }
  function renderProgress() {
    const tracked = [...progressTasks.values()];
    const imageTasks = tracked.filter((job) => job.kind === 'image');
    const tasks = imageTasks.length ? imageTasks : tracked;
    let total = 0;
    let completed = 0;
    let thumbnail = '';
    let running = false;
    let unconfirmed = false;
    for (const job of tasks) {
      const record = conversation?.generationLogs?.find((item) => item.jobId === job.jobId || item.id === `job-${job.jobId}`);
      const images = record?.outputs || job.images || [];
      const count = Math.max(1, Number(job.expectedCount || record?.request?.count || conversation?.draft?.clientTasks?.[job.jobId]?.options?.count) || images.length || 1);
      total += count;
      completed += job.kind === 'image' ? images.filter((image) => safeImage(image.url)).length : Number(job.status === 'success');
      thumbnail ||= images.map((image) => thumbnailUrl(safeImage(image.url), 256)).find(Boolean) || '';
      running ||= isJobRunning(job);
      unconfirmed ||= job.status === 'unconfirmed' || job.clientStatus === 'unconfirmed';
    }
    const state = running ? 'generating' : tracked.length ? (unconfirmed ? 'unconfirmed' : 'complete') : 'bottom';
    progress.hidden = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight <= SCROLL_CHANGE_DISTANCE;
    progress.dataset.state = state;
    const media = state === 'generating' ? `<span class="conversation-progress-media"><img src="${progressLoading}" alt=""><span class="conversation-progress-spinner"></span></span>` : state === 'complete' && thumbnail ? `<span class="conversation-progress-media"><img src="${escape(thumbnail)}" alt="首张生成图片"></span>` : '';
    const status = state === 'bottom' ? '' : `<span class="conversation-progress-status"><span>${completed}/${total}</span>${state === 'generating' ? '<span>生成中...</span>' : state === 'unconfirmed' ? '<span>状态未确认</span>' : ''}</span>`;
    progress.innerHTML = `${media}<span class="conversation-progress-pill">${status}<span class="conversation-progress-link">回到底部${progressDown}</span></span>`;
    progress.setAttribute('aria-label', `${state === 'bottom' ? '' : `${completed}/${total}${state === 'generating' ? '生成中，' : state === 'unconfirmed' ? '状态未确认，' : '已完成，'}`}回到底部`);
  }
  function renderList() {
    if (editingTitle?.isConnected) return;
    entries.sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || (a.pinned ? (b.pinnedAt || 0) - (a.pinnedAt || 0) : 0) || String(a.createdAt).localeCompare(String(b.createdAt)) || a.id.localeCompare(b.id));
    const markup = entries.map((item) => `<div class="conversation-list-row${item.id === conversation?.id ? ' is-selected' : ''}"><button type="button" data-action="select" data-id="${escape(item.id)}" class="conversation-list-item" ${item.id === conversation?.id ? 'aria-current="true"' : ''}>${icon('chat-history')}<span title="${escape(item.title || '未命名对话')}">${escape(item.title || '未命名对话')}</span>${item.pinned ? `<span class="conversation-pinned" title="已置顶">${icon('pin')}</span>` : ''}</button>${button('conversation-menu', '更多', 'more', `class="conversation-more" data-id="${escape(item.id)}" aria-haspopup="menu" aria-expanded="false"`)}</div>`).join('') || '<p class="conversation-list-empty">暂无对话</p>';
    if (markup === renderedList) return;
    closeMenu(); renderedList = markup; list.innerHTML = markup;
  }
  async function renameConversation(item) {
    if (!item || editingTitle?.isConnected) return;
    let target = [...list.querySelectorAll('[data-action="select"]')].find((element) => element.dataset.id === item.id);
    if (!target) {
      search.current?.clear();
      await refreshList();
      if (!active) return;
      target = [...list.querySelectorAll('[data-action="select"]')].find((element) => element.dataset.id === item.id);
    }
    if (!target) return;
    const editor = document.createElement('div');
    editor.className = 'conversation-list-item';
    editor.innerHTML = `${icon('chat-history')}<input class="project-home-workspace-name" aria-label="对话名称" maxlength="200" value="${escape(item.title || '未命名对话')}">`;
    target.replaceWith(editor);
    const input = editor.querySelector('input');
    editingTitle = input;
    const finish = () => {
      editingTitle = null; renderedList = ''; renderList();
      list.querySelector(`[data-action="select"][data-id="${CSS.escape(item.id)}"]`)?.focus();
    };
    const save = guard(async () => {
      if (editingTitle !== input || input.disabled) return;
      const title = input.value.trim() || item.title;
      if (title === item.title) { finish(); return; }
      input.disabled = true;
      try {
        const updated = await store.update(item.id, { title });
        if (!active) return;
        const entry = entries.find((entry) => entry.id === item.id);
        if (entry) Object.assign(entry, { title: updated.title, updatedAt: updated.updatedAt });
        finish();
        await refreshList();
      } catch (cause) {
        if (active) { input.disabled = false; input.focus(); }
        throw cause;
      }
    });
    input.addEventListener('blur', save, { signal });
    input.addEventListener('keydown', (event) => {
      if (event.isComposing) return;
      if (event.key === 'Enter') { event.preventDefault(); void save(); }
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(); }
    }, { signal });
    input.focus(); input.select();
  }
  async function refreshList() {
    const version = ++searchVersion;
    const items = await store.list();
    if (!active || version !== searchVersion) return;
    entries = items;
    renderList();
  }
  function editableDraft(value = {}) {
    const fields = ['prompt', 'mode', 'platformId', 'model', 'count', 'resolution', 'ratio', 'quality', 'background',
      'fitImage', 'customRatioWidth', 'customRatioHeight', 'customWidth', 'customHeight', 'customSize', 'alignTo16',
      'textPlatformId', 'textModel', 'fallbackTextModels', 'imagePlatformId', 'imageModel', 'imageCandidates',
      'ratioAuto', 'autoModel', 'skillId'];
    const draft = Object.fromEntries(fields.filter((key) => value[key] !== undefined).map((key) => [key, value[key]]));
    for (const key of ['imageSpec', 'agentSpec']) {
      if (value[key]) draft[key] = { resolution: value[key].resolution, ratio: value[key].ratio };
    }
    return draft;
  }
  function draftValue(data) {
    return { ...editableDraft(data?.draft), mode: data?.mode || 'image', attachments: normalizeConversationAttachments(data?.attachments || []) };
  }
  function persistedDraft(value) {
    const attachments = normalizeConversationAttachments(value.attachments.filter((item) => !pendingFiles.has(item.id)));
    return { draft: { ...editableDraft(value), attachments }, mode: value.mode, attachments };
  }
  function editDraft(value) {
    clearPendingFiles(value.attachments);
    clearTimeout(draftTimer);
    if (!conversation || conversation.id !== draftConversationId || submitting) return;
    const id = conversation.id;
    draftTimer = setTimeout(() => { if (active && conversation?.id === id) void store.save(persistedDraft(value)).catch(error); }, 450);
  }
  async function flushDraft() {
    clearTimeout(draftTimer);
    if (conversation && conversation.id === draftConversationId) {
      const value = composer.getValue();
      await store.save(persistedDraft(value));
    }
  }
  async function flushBeforeSelection() {
    sharedLightbox?.cancelPending();
    sharedTemplates?.close({ restoreFocus: false });
    const version = ++selectedVersion;
    flushingSelection = true;
    try { await flushDraft(); }
    finally { if (version === selectedVersion) flushingSelection = false; }
    return version;
  }
  async function select(id) {
    const version = await flushBeforeSelection();
    if (!active || version !== selectedVersion) return;
    clearPendingFiles();
    cancelAnimationFrame(revealFrame);
    root.classList.add('is-switching');
    bottomPinned = true;
    try {
      await store.open(id);
      if (!active || version !== selectedVersion) return;
      rememberConversation(id);
      hideNotice();
      bottom();
    } finally {
      if (active && version === selectedVersion) {
        revealFrame = requestAnimationFrame(() => {
          if (!active || version !== selectedVersion) return;
          bottom();
          root.classList.remove('is-switching');
        });
      }
    }
  }
  async function newConversation() {
    const version = await flushBeforeSelection();
    if (!active || version !== selectedVersion) return;
    cancelAnimationFrame(revealFrame);
    root.classList.remove('is-switching');
    clearPendingFiles();
    store.reset();
    rememberConversation('new');
    if (!active) return;
    composer.setValue(draftValue(), { reset: true });
    hideNotice();
    bottom();
    composer.focus();
  }
  async function ensureConversation(prompt) {
    if (!conversation) {
      creating = true;
      try { await store.create(prompt); rememberConversation('new'); }
      finally { creating = false; }
      if (active) await refreshList();
    }
  }
  function generationRecords() {
    const logs = (conversation?.generationLogs || []).map((record) => ({ ...record }));
    for (const job of jobs.filter((job) => job.kind === 'image')) {
      const position = logs.findIndex((record) => record.jobId === job.jobId || record.id === `job-${job.jobId}`);
      const previous = position >= 0 ? logs[position] : {};
      if (position < 0 && ['success', 'error', 'cancelled', 'interrupted'].includes(job.status) && !job.clientError) continue;
      const taskMeta = conversation?.draft?.clientTasks?.[job.jobId]
        || conversation?.messages?.find((message) => message.jobId === job.jobId)?.clientTask;
      const request = job.request || previous.request || taskMeta?.request || {};
      const record = { ...previous, id: previous.id || `job-${job.jobId}`, jobId: job.jobId,
        createdAt: previous.createdAt || job.startedAt || taskMeta?.startedAt, prompt: previous.prompt ?? request.prompt ?? '',
        platform: previous.platform || request.platformId, model: previous.model || request.model,
        request, refs: previous.refs || request.referenceImages || [],
        outputs: job.images?.length > (previous.outputs?.length || 0) ? job.images : previous.outputs || [],
        status: ['success', 'error', 'cancelled', 'interrupted'].includes(previous.status) ? previous.status : job.status || previous.status,
        error: job.error || previous.error,
        failed: job.failed || previous.failed || [],
      };
      if (position >= 0) logs[position] = record;
      else logs.push(record);
    }
    const imageParents = new Map();
    for (const parent of [...(conversation?.messages || []), ...jobs.filter((job) => job.kind === 'agent')]) {
      for (const step of parent.execution?.toolHistory || parent.toolHistory || []) {
        if (step.tool !== 'generate_images') continue;
        for (const image of step.result?.images || []) if (image.url) imageParents.set(image.url, parent.jobId);
      }
    }
    return logs.map((record) => {
      const metadata = conversation?.draft?.clientTasks?.[record.jobId]
        || conversation?.messages?.find((message) => message.jobId === record.jobId)?.clientTask;
      const attachments = [...(metadata?.options?.attachments || []),
        ...(conversation?.messages || []).flatMap((message) => message.attachments || []),
        ...(conversation?.attachments || [])];
      return { ...record, displayNames: generationDisplayNames(composer?.getPlatforms() || [], record), selection: metadata?.options, refs: (record.refs || []).map((ref, index) => {
        const url = typeof ref === 'string' ? ref : ref.url || ref.imageUrls?.[0];
        const attachment = attachments.find((item) => (item.imageUrls || [item.url]).includes(url));
        return { ...(attachment || {}), ...(typeof ref === 'object' ? ref : {}), id: (typeof ref === 'object' && ref.id) || attachment?.id || url, url,
          imageUrls: url ? [url] : [], name: (typeof ref === 'object' && (ref.name || ref.label)) || attachment?.name || attachment?.label || `参考图 ${index + 1}` };
      }), parentJobId: record.parentJobId || metadata?.parentJobId
        || jobs.find((job) => job.jobId === record.jobId)?.parentJobId
        || (record.outputs || []).map((image) => imageParents.get(image.url)).find(Boolean) };
    });
  }
  function imageRecords() {
    return generationRecords().flatMap((record) => (record.outputs || []).map((image, position) => ({ ...image, id: image.id || `${record.id}-${image.index ?? position}`, recordId: record.id, url: safeImage(image.url), meta: { ...record, refs: (record.refs || []).map((ref) => typeof ref === 'string' ? { url: ref } : ref) } })).filter((image) => image.url).sort((a, b) => (a.index ?? 0) - (b.index ?? 0)));
  }
  function addReference(image) {
    const value = composer.getValue();
    const attachments = normalizeConversationAttachments([...value.attachments, { id: image.id, name: image.name || '参考图片', url: image.url }]);
    if (attachments.length > 32) throw new Error('最多添加 32 张参考图');
    if (attachments.length === value.attachments.length) return false;
    composer.setValue({ attachments });
    editDraft(composer.getValue());
    return true;
  }
  function preview(imageId, trigger, attachments = false) {
    const recordId = attachments ? null : trigger.closest('[data-record]')?.dataset.record;
    const images = attachments ? composer.getValue().attachments.map((image) => ({ ...image, url: pendingFiles.get(image.id)?.url || safeImage(image.url) })).filter((image) => image.url) : imageRecords().filter((image) => String(image.recordId) === recordId);
    if (!images.length) return;
    lightboxHost = async (action, { image }) => {
      if (!active) return false;
      if (action === 'img2img') {
        try { addReference(image); }
        catch (cause) { error(cause); return false; }
      } else if (action === 'rerun') {
        if (submitting || uploading) { error(new Error('请等待当前提交或上传完成')); return false; }
        const generation = records.querySelector(`[data-record="${CSS.escape(String(image.recordId))}"]`);
        generation?.querySelector('[data-action="retry"]')?.click();
      } else return false;
      return true;
    };
    lightboxPlatforms = composer.getPlatforms;
    lightboxError = error;
    const conversationId = conversation?.id;
    const version = selectedVersion;
    const isCurrent = () => active && version === selectedVersion && conversation?.id === conversationId
      && !flushingSelection && !restoringDraft && !root.classList.contains('is-switching');
    const resolveTrigger = () => {
      if (attachments) return composer.getValue().attachments.some((image) => image.id === imageId) ? trigger : null;
      const record = records.querySelector(`[data-record="${CSS.escape(recordId || '')}"]`);
      return record?.querySelector(`[data-action="preview"][data-id="${CSS.escape(String(imageId))}"]`);
    };
    const returnFocusFallback = () => active && conversation?.id === conversationId
      ? resolveTrigger() || (attachments ? root.querySelector('.creation-composer__prompt') : scroll)
      : null;
    lightbox().open({ imageId, images, trigger, resolveTrigger, returnFocusFallback }, isCurrent);
  }
  function openTemplates(trigger) {
    const version = selectedVersion;
    const conversationId = conversation?.id;
    const isCurrent = () => active && version === selectedVersion && conversation?.id === conversationId
      && !flushingSelection && !restoringDraft && !root.classList.contains('is-switching');
    if (!isCurrent()) return;
    templateHost = {
      report: error,
      apply(content, mode) {
        if (!isCurrent()) return false;
        const value = composer.getValue();
        composer.setValue({ prompt: mergePrompt(value.prompt, content, mode) });
        editDraft(composer.getValue());
        return true;
      },
    };
    return templates().open({ target: { nodeId: 'conversation' }, trigger, isCurrent });
  }
  const store = createConversationStore({
    onChange(state) {
      if (!active) return;
      const previousId = conversation?.id;
      conversation = state.conversation || state.current;
      jobs = state.jobs || [];
      busy = Boolean(state.busy);
      agentBusy = Boolean(state.agentBusy);
      updateComposerBusy();
      if (conversation?.id !== previousId) { progressTasks.clear(); questionDrafts.clear(); expandedMessages.clear(); expandedSteps.clear(); rendered = ''; }
      // Opening may emit several revisions before task recovery finishes.
      if (state.selecting) {
        restoringDraft = true;
        draftConversationId = undefined;
      } else if (restoringDraft || conversation?.id !== draftConversationId) {
        restoringDraft = false;
        draftConversationId = conversation?.id;
        if (!creating) composer?.setValue(draftValue(conversation), { reset: true });
      }
      trackProgress();
      render();
    },
    onError: error,
    onQuestion: () => render(),
    onBackgroundTitle: () => { void refreshList().catch(() => {}); },
  });
  function updateComposerBusy() {
    composer?.setBusy(agentBusy, { submitting: submitting || uploading });
  }
  composer = mountCreationComposer(root.querySelector('.conversation-composer'), {
    onConfig() { render(); sharedLightbox?.refreshGenerationNames(); },
    onChange: editDraft,
    onSubmit: guard(async (value, options = {}) => {
      if (options.cancel) { if (value.mode === 'agent') await store.cancel(); return; }
      if (submitting || uploading || value.mode === 'agent' && agentBusy) return;
      if (!value.prompt?.trim()) throw new Error('请输入创作内容');
      const platformId = value.mode === 'agent' ? value.textPlatformId || value.platformId : value.platformId;
      const model = value.mode === 'agent' ? value.textModel || value.model : value.model;
      if (!platformId || !model) throw new Error('请先选择平台和模型');
      submitting = true;
      updateComposerBusy();
      try {
        await ensureConversation(value.prompt);
        for (const attachment of value.attachments) {
          const pending = pendingFiles.get(attachment.id);
          if (!pending) continue;
          const [uploaded] = await store.upload([pending.file]);
          value.attachments = value.attachments.map((item) => item.id === attachment.id ? uploaded : item);
          const latest = composer.getValue();
          composer.setValue({ attachments: latest.attachments.map((item) => item.id === attachment.id ? uploaded : item) });
          URL.revokeObjectURL(pending.url);
          pendingFiles.delete(attachment.id);
        }
        await flushDraft();
        await store.submit(value);
        if (!active) return;
        rememberConversation(store.current.id);
        clearConversationTarget?.();
        // Do not erase text typed while the request was in flight.
        if (composer.getValue().prompt === value.prompt) {
          composer.setValue({ prompt: '', attachments: [], ...(value.mode === 'agent' && composer.getValue().skillId === value.skillId ? { skillId: '' } : {}) });
          await store.save(persistedDraft(composer.getValue()));
        }
        await refreshList(); bottom();
      } finally { submitting = false; if (active) updateComposerBusy(); }
    }),
    onFiles: guard(async (files) => {
      if (uploading || submitting) return;
      if (!conversation) {
        const attachments = files.map((file) => {
          const id = crypto.randomUUID();
          const url = URL.createObjectURL(file);
          pendingFiles.set(id, { file, url });
          return { id, name: file.name, url };
        });
        const latest = composer.getValue();
        composer.setValue({ attachments: [...latest.attachments, ...attachments].slice(0, 32) });
        clearPendingFiles(composer.getValue().attachments);
        return;
      }
      uploading = true;
      updateComposerBusy();
      try {
        const id = conversation.id;
        const attachments = await store.upload(files);
        if (!active || id !== conversation?.id) return;
        const latest = composer.getValue();
        composer.setValue({ attachments: [...latest.attachments, ...attachments].slice(0, 32) });
        await flushDraft();
      } finally { uploading = false; if (active) updateComposerBusy(); }
    }),
    onPreview: (image, trigger) => preview(typeof image === 'string' ? image : image.id, trigger, true),
    onTemplates: guard(openTemplates),
  });

  function generationTimeBadge(image, record, generating) {
    const elapsed = image?.elapsed ?? (record.runMs != null ? record.runMs / 1000 : null);
    const startedAt = generating ? timestamp(record.createdAt) : 0;
    if (!startedAt && (elapsed == null || !Number.isFinite(Number(elapsed)))) return '';
    return `<span class="generation-time-badge ${generating ? 'is-generating' : 'is-complete'}" data-generation-start="${startedAt}" data-generation-elapsed="${Math.max(0, Number(elapsed) || 0)}"></span>`;
  }
  function updateGenerationTimes() {
    const show = readSetting('showGenerationTime');
    for (const badge of records.querySelectorAll('.generation-time-badge')) {
      const startedAt = Number(badge.dataset.generationStart);
      const total = Math.max(0, Math.round(startedAt ? (Date.now() - startedAt) / 1000 : Number(badge.dataset.generationElapsed)));
      const minutes = Math.floor(total / 60);
      badge.textContent = minutes ? `${minutes}m ${total % 60}s` : `${total}s`;
      badge.hidden = !startedAt && !show;
    }
  }

  function groupedBlocks(blocks) {
    const sorted = [...blocks].sort((a, b) => a.time - b.time);
    const children = new Map();
    const parents = new Set(sorted.filter(({ kind, record }) => kind === 'message' && record.role === 'assistant').map(({ record }) => record.jobId).filter(Boolean));
    for (const block of sorted) {
      if (block.kind !== 'image' || !parents.has(block.record.parentJobId)) continue;
      const group = children.get(block.record.parentJobId) || [];
      group.push(block);
      children.set(block.record.parentJobId, group);
    }
    return sorted.filter((block) => block.kind !== 'image' || !children.has(block.record.parentJobId)).map((block) => {
      const group = block.kind === 'message' && block.record.role === 'assistant' ? children.get(block.record.jobId) || [] : [];
      if (block.kind === 'message' && block.record.role === 'assistant') children.delete(block.record.jobId);
      return [block, ...group.map((child) => ({ ...child, time: block.time }))];
    });
  }
  function imageFooterError(record, slots, generating) {
    if (!record.error) return '';
    const visible = !generating && slots.some((image, index) => !image
      && ((record.failed || []).find((failure) => Number(failure.index) === index)?.reason || record.error) === record.error);
    return visible ? '' : record.error;
  }
  function render() {
    const title = root.querySelector('.conversation-title');
    title.textContent = conversation?.title || '新对话';
    title.title = title.textContent;
    if (conversation && !conversation.pending) {
      const entry = { id: conversation.id, title: conversation.title, pinned: Boolean(conversation.pinned), pinnedAt: conversation.pinnedAt || 0, createdAt: conversation.createdAt, updatedAt: conversation.updatedAt };
      const position = entries.findIndex((item) => item.id === entry.id);
      if (position >= 0) entries[position] = entry;
      else entries.unshift(entry);
    }
    renderList();
    const query = searchQuery.trim().replace(/\s+/g, ' ');
    const logs = generationRecords();
    const messages = (conversation?.messages || []).map((message) => ({ ...message }));
    for (const job of jobs.filter((item) => item.kind === 'agent')) {
      if (messages.some((message) => message.role === 'assistant' && message.jobId === job.jobId)) continue;
      messages.push({ id: `job-${job.jobId}-assistant`, jobId: job.jobId, role: 'assistant',
        createdAt: (Math.max(timestamp(job.startedAt), ...messages.filter((message) => message.role === 'user' && message.jobId === job.jobId).map((message) => timestamp(message.createdAt))) || Date.now()) + 1,
        content: job.result?.reply || '', status: job.status });
    }
    for (const message of messages.filter((item) => item.role === 'assistant' && item.jobId)) {
      const user = messages.find((item) => item.role === 'user' && item.jobId === message.jobId);
      const startedAt = user ? timestamp(user.createdAt) : timestamp(jobs.find((job) => job.jobId === message.jobId)?.startedAt);
      if (startedAt) message.createdAt = startedAt + 1;
    }
    const hasContent = logs.length || messages.length || jobs.length;
    root.classList.toggle('has-content', Boolean(hasContent));
    showBackground(!hasContent);
    const nextHistoryKey = `${conversation?.id || ''}:${query}`;
    const startAtBottom = nextHistoryKey !== historyKey;
    if (startAtBottom) { historyKey = nextHistoryKey; visibleCount = HISTORY_BATCH; }
    const signature = JSON.stringify([logs, messages, jobs, query, visibleCount]);
    renderProgress();
    if (signature === rendered) return;
    rendered = signature;
    closeReferencePreview();
    const stick = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 100;
    const executionPrefix = `${conversation?.id}:`;
    for (const detail of records.querySelectorAll('[data-execution-key]')) {
      if (detail.dataset.executionKey.startsWith(executionPrefix)) expandedSteps.set(detail.dataset.executionKey, detail.open);
    }
    const focused = document.activeElement;
    const focusedStep = records.contains(focused) && focused.matches('summary') ? focused.parentElement.dataset.executionKey : null;
    let restoreStepFocus;
    const groups = groupedBlocks([
      ...logs.map((record) => ({ kind: 'image', record, time: timestamp(record.createdAt) })),
      ...messages.filter((record) => record.clientTask?.kind !== 'image').map((record) => ({ kind: 'message', record, time: timestamp(record.createdAt) })),
    ]);
    const matchingGroups = query ? groups.filter((group) => group.some(({ kind, record }) => matchesSearch(record, query, kind))) : groups;
    hasEarlier = matchingGroups.length > visibleCount;
    let date = '';
    records.innerHTML = matchingGroups.slice(-visibleCount).flatMap((group) => group.map((block) => ({ ...block, groupId: group[0].record.id }))).map(({ kind, record, time, groupId }) => {
      const day = time > 0 ? new Date(time).toLocaleDateString('zh-CN') : 'unknown';
      const today = new Date().toLocaleDateString('zh-CN');
      const heading = day !== date ? (time > 0 ? `<h2 class="conversation-date">${day === today ? '今天' : escape(new Date(time).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' }))}</h2>` : '<h2 class="conversation-date">时间未知</h2>') : '';
      date = day;
      if (kind === 'message') return `${heading}<article class="conversation-message is-${record.role === 'user' ? 'user' : 'assistant'}" data-message="${escape(record.id)}" data-group="${escape(groupId)}" data-job="${escape(record.jobId || '')}"><div class="conversation-message-content">${escape(record.content)}</div>${messageAttachments(record.attachments)}${record.error ? `<p class="conversation-error">${escape(record.error)}</p>` : ''}${record.status ? `<small>${escape(statusLabel(record.status))}</small>` : ''}${record.role === 'user' ? `<div class="conversation-message-actions"><button type="button" data-action="toggle-message" hidden>展开</button>${button('copy-message', '复制', 'template-copy')}</div>` : ''}</article>`;
      const outputs = (record.outputs || []).filter((image) => safeImage(image.url));
      const request = record.request || {};
      const selection = record.selection;
      const ratio = request.width && request.height ? normalizeRatio(request.width, request.height) : null;
      const ratioLabel = selection?.ratio === '自定义' ? `${selection.customRatioWidth}:${selection.customRatioHeight}`
        : selection?.ratio || (ratio ? `${ratio.width}:${ratio.height}` : '自动');
      const specLabel = selection?.customSize ? `自定义 · ${selection.customWidth}×${selection.customHeight}`
        : selection?.resolution ? `${selection.resolution} · ${ratioLabel}`
          : [request.width && request.height ? `${request.width}×${request.height}` : '', ratioLabel].filter(Boolean).join(' · ');
      const placeholderParts = selection?.customSize ? [selection.customWidth, selection.customHeight]
        : selection?.ratio === '自定义' ? [selection.customRatioWidth, selection.customRatioHeight]
          : selection?.ratio && selection.ratio !== '自动' ? selection.ratio.split(':') : [request.width, request.height];
      const placeholderRatio = placeholderParts.every((side) => Number.isFinite(Number(side)) && Number(side) > 0)
        ? Number(placeholderParts[0]) / Number(placeholderParts[1]) : 3 / 4;
      const generating = !['success', 'error', 'cancelled', 'interrupted', 'unconfirmed'].includes(record.status || (outputs.length ? 'success' : 'generating'));
      const count = Math.min(4, Math.max(1, Number(request.count || record.count) || 1, ...(record.outputs || []).map((image, position) => Number(image.index ?? position) + 1), ...(record.failed || []).map((failure) => Number(failure.index) + 1)));
      const indexedOutputs = (record.outputs || []).map((image, position) => ({ ...image, index: image.index ?? position })).filter((image) => safeImage(image.url));
      const slots = Array.from({ length: count }, (_, index) => indexedOutputs.find((image) => image.index === index));
      const loader = `<span class="generation-loader-boxes" aria-hidden="true">${Array.from({ length: 4 }, () => '<span class="generation-loader-box"><span></span><span></span><span></span><span></span></span>').join('')}</span>`;
      const footerError = imageFooterError(record, slots, generating);
      return `${heading}<article class="conversation-generation" data-group="${escape(groupId)}" data-record="${escape(record.id)}">${record.parentJobId ? '' : `<div class="conversation-prompt"><span class="conversation-prompt-preview" tabindex="0"><span class="conversation-prompt-text">${messageAttachments(record.refs, true)}${escape((record.prompt || '').replace(/[\r\n]+/g, ' '))}</span><span class="conversation-prompt-full">${messageAttachments(record.refs, true)}${escape((record.prompt || '').replace(/[\r\n]+/g, ' '))} ${button('use-prompt', '使用提示词', 'edit', 'class="conversation-use-prompt"')}</span></span><small>${escape([record.displayNames.platform, record.displayNames.model, specLabel].filter(Boolean).join(' 丨 '))}</small></div>`}
        <div class="conversation-images">${slots.map((image, index) => !image ? `<div class="conversation-image conversation-image-generating${generating ? '' : ' is-failed'}" style="--placeholder-ratio:${placeholderRatio}" role="status" aria-label="第 ${index + 1} 张图片${generating ? '生成中' : record.status === 'unconfirmed' ? '任务状态未确认' : '未生成'}">${generationTimeBadge(null, record, generating)}${generating ? loader : icon('image')}<span class="conversation-image-status">${generating ? '图片生成中' : escape((record.failed || []).find((failure) => Number(failure.index) === index)?.reason || record.error || (record.status === 'cancelled' ? '已停止' : record.status === 'unconfirmed' ? '任务状态未确认' : '未生成图片'))}</span></div>` : `<div class="conversation-image"><button type="button" data-action="preview" data-id="${escape(image.id || `${record.id}-${index}`)}" aria-label="预览生成图片"><img loading="lazy" src="${escape(thumbnail(image.url) || safeImage(image.url))}" alt="" width="${Number(image.width) || 512}" height="${Number(image.height) || 512}"></button>${generationTimeBadge(image, record, false)}<div class="conversation-image-tools">${button('download', '下载', 'preview-download', `data-id="${escape(image.id || `${record.id}-${index}`)}"`)}${button('reference', '用作参考', 'image', `data-id="${escape(image.id || `${record.id}-${index}`)}"`)}</div></div>`).join('')}</div>
        ${footerError ? `<p class="conversation-error">${escape(footerError)}</p>` : ''}<div class="conversation-generation-actions">${button('edit', '重新编辑', 'edit')}${outputs.length ? button('retry', '再次生成', 'template-replace') : ''}${generating ? '' : button('delete', '删除本批次', 'delete')}</div></article>`;
    }).join('');
    for (const message of messages.filter((item) => item.role === 'assistant')) {
      const liveJob = jobs.find((job) => job.kind === 'agent' && job.jobId === message.jobId);
      const execution = liveJob && !['success', 'error', 'cancelled', 'interrupted'].includes(liveJob.status) ? liveJob : message.execution || liveJob;
      if (!execution) continue;
      const article = [...records.querySelectorAll('.conversation-message.is-assistant')].find((item) => item.dataset.job === message.jobId);
      if (!article) continue;
      const steps = renderAgentExecution({ ...execution, jobId: message.jobId }, (id) => composer?.platformName(id) || id || '未知平台', {
        onAnswer: guard((answer) => store.answer(answer)), onCancel: guard(() => store.cancel()),
        questionDrafts, onQuestionDraftChange: (key, value) => questionDrafts.set(key, value),
      });
      if (!steps.childElementCount) continue;
      const details = steps.matches('details') ? [steps, ...steps.querySelectorAll('details')] : [...steps.querySelectorAll('details')];
      details.forEach((detail, index) => {
        const key = `${executionPrefix}${message.id}:${detail.dataset.stepKey || index}`;
        detail.dataset.executionKey = key;
        if (expandedSteps.has(key)) detail.open = expandedSteps.get(key);
        if (key === focusedStep) restoreStepFocus = detail.querySelector('summary');
      });
      const questionContents = [
        ...(execution.questions || []).map((question) => question.content),
        ...(execution.events || []).filter((event) => event.type === 'user_answer').map((event) => event.content),
        ...(execution.result?.operations?.some((operation) => operation.tool === 'ask_user') ? [execution.result.reply] : []),
      ];
      if (message.content && questionContents.includes(message.content)) article.querySelector('.conversation-message-content').hidden = true;
      article.prepend(steps);
    }
    for (const job of jobs) {
      if (['success', 'error', 'cancelled', 'interrupted'].includes(job.status) && !job.clientError) continue;
      const block = document.createElement('section');
      block.className = 'conversation-job';
      const record = logs.find((item) => item.jobId === job.jobId);
      block.textContent = job.clientError && job.clientError !== record?.error ? job.clientError : '';
      if (job.clientError) {
        block.classList.add('conversation-error');
        const reconcile = document.createElement('button');
        reconcile.type = 'button'; reconcile.textContent = '核对任务状态';
        reconcile.onclick = guard(async () => { reconcile.disabled = true; try { await store.reconcile(); } finally { if (active) reconcile.disabled = false; } });
        block.append(reconcile);
      }
      if (block.textContent || block.children.length) records.append(block);
    }
    if (query) filterSearchResults(query);
    if (hasEarlier) {
      const earlier = document.createElement('button');
      earlier.type = 'button'; earlier.className = 'conversation-load-earlier';
      earlier.dataset.action = 'load-earlier'; earlier.textContent = '加载更早记录';
      records.prepend(earlier);
    }
    updateGenerationTimes();
    layoutPrompts();
    layoutMessages();
    if (restoreStepFocus?.isConnected) restoreStepFocus.focus({ preventScroll: true });
    if (!loadingEarlier && (startAtBottom || stick)) bottom();
    else { acknowledgeProgress(); renderProgress(); }
  }
  function matchesSearch(record, query, kind) {
    const text = [record.content, record.error, ...(record.attachments || []).map((item) => item.name || item.label)];
    if (kind === 'image' && !record.parentJobId) text.push(record.prompt, record.platform, record.model, record.displayNames?.platform, record.displayNames?.model,
      record.selection?.resolution, record.selection?.ratio, ...(record.refs || []).map((item) => item.name || item.label));
    const job = jobs.find((item) => item.kind === 'agent' && item.jobId === record.jobId);
    const execution = job && !['success', 'error', 'cancelled', 'interrupted'].includes(job.status) ? job : record.execution || job;
    if (execution) text.push(renderAgentExecution(execution, (id) => composer?.platformName(id) || id).textContent);
    return text.join(' ').replace(/\s+/g, ' ').toLocaleLowerCase().includes(query.toLocaleLowerCase());
  }
  function loadEarlier() {
    if (!active || !hasEarlier || loadingEarlier) return;
    loadingEarlier = true;
    const height = scroll.scrollHeight;
    const top = scroll.scrollTop;
    try {
      visibleCount += HISTORY_BATCH;
      render();
      scroll.scrollTo({ top: top + scroll.scrollHeight - height, behavior: 'instant' });
      previousScrollTop = scroll.scrollTop;
    } finally { loadingEarlier = false; }
  }
  function filterSearchResults(query) {
    const excluded = 'button:not(.agent-question-options > button), input, textarea, select, svg, .conversation-prompt-full, .generation-time-badge, .conversation-image-status, .conversation-message-content[hidden]';
    const expression = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+'), 'giu');
    let matches = 0;
    let heading;
    const headings = new Map();
    for (const block of [...records.children]) {
      if (block.matches('.conversation-date')) { heading = block; headings.set(heading, false); continue; }
      const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
      const nodes = [];
      let node;
      while ((node = walker.nextNode())) {
        if (node.parentElement.closest(excluded)) continue;
        expression.lastIndex = 0;
        if (expression.test(node.data)) nodes.push(node);
      }
      if (!nodes.length && !block.dataset.group) { block.remove(); continue; }
      matches += 1;
      if (heading) headings.set(heading, true);
      const fullPrompt = block.querySelector('.conversation-prompt-full');
      if (fullPrompt) {
        const fullWalker = document.createTreeWalker(fullPrompt, NodeFilter.SHOW_TEXT);
        while ((node = fullWalker.nextNode())) if (!node.parentElement.closest('button')) nodes.push(node);
      }
      for (const text of nodes) {
        expression.lastIndex = 0;
        const fragment = document.createDocumentFragment();
        let start = 0;
        for (const match of text.data.matchAll(expression)) {
          fragment.append(document.createTextNode(text.data.slice(start, match.index)));
          const mark = document.createElement('mark');
          mark.className = 'conversation-search-match';
          mark.textContent = match[0];
          fragment.append(mark);
          start = match.index + match[0].length;
        }
        fragment.append(document.createTextNode(text.data.slice(start)));
        text.replaceWith(fragment);
      }
    }
    for (const [date, visible] of headings) if (!visible) date.remove();
    if (!matches) {
      const empty = document.createElement('p');
      empty.className = 'conversation-empty-results';
      empty.textContent = '没有匹配内容';
      records.append(empty);
    }
    const notice = document.createElement('p');
    notice.className = 'conversation-search-notice';
    notice.setAttribute('role', 'status');
    notice.append('当前已开启筛选，部分内容可能被隐藏 ');
    const clear = document.createElement('button');
    clear.type = 'button'; clear.dataset.action = 'clear-search'; clear.textContent = '清空';
    notice.append(clear);
    records.append(notice);
  }
  function statusLabel(status) {
    return ({ generating: '正在生成…', running: '正在思考…', queued: '等待中…', waiting_client: '正在处理任务…', waiting_user: '等待补充信息', unconfirmed: '任务状态未确认', success: '已完成任务', error: '任务失败', cancelled: '已停止', interrupted: '任务已中断' })[status] || status || '';
  }
  function confirm(title, callback, initial) {
    const trigger = document.activeElement;
    const background = [root.querySelector('.conversation-sidebar'), root.querySelector('.conversation-header'), root.querySelector('.conversation-workspace')];
    background.forEach((element) => { element.inert = true; });
    dialog.hidden = false;
    dialog.innerHTML = `<form class="conversation-dialog-card" role="dialog" aria-modal="true" aria-label="${escape(title)}"><label>${escape(title)}${initial !== undefined ? `<input name="title" maxlength="200" required value="${escape(initial)}">` : ''}</label><div><button type="button" data-close>取消</button><button type="submit">确认</button></div></form>`;
    const close = () => { dialog.hidden = true; dialog.replaceChildren(); background.forEach((element) => { element.inert = false; }); if (trigger?.isConnected) trigger.focus(); };
    dialog.onkeydown = (event) => {
      if (event.key === 'Escape') { event.preventDefault(); close(); }
      if (event.key !== 'Tab') return;
      const controls = [...dialog.querySelectorAll('input,button')];
      const edge = controls[event.shiftKey ? 0 : controls.length - 1];
      if (document.activeElement === edge) { event.preventDefault(); controls[event.shiftKey ? controls.length - 1 : 0].focus(); }
    };
    dialog.querySelector('[data-close]').onclick = close;
    dialog.querySelector('form').onsubmit = guard(async (event) => { event.preventDefault(); const value = dialog.querySelector('input')?.value.trim(); await callback(value); close(); });
    dialog.querySelector('input,button').focus();
  }
  root.addEventListener('click', guard(async (event) => {
    const target = event.target.closest('[data-action]');
    if (!target) return;
    const action = target.dataset.action;
    const id = target.dataset.id;
    const record = generationRecords().find((item) => item.id === target.closest('[data-record]')?.dataset.record);
    if (action === 'toggle-message' || action === 'copy-message') {
      const message = target.closest('[data-message]');
      const messageId = message?.dataset.message;
      if (action === 'toggle-message') {
        if (expandedMessages.has(messageId)) expandedMessages.delete(messageId);
        else expandedMessages.add(messageId);
        layoutMessages();
      } else {
        const content = conversation?.messages?.find((item) => String(item.id) === messageId)?.content;
        if (content == null) return;
        await navigator.clipboard.writeText(content);
        if (active && target.isConnected) target.querySelector('span').textContent = '已复制';
      }
      return;
    }
    if (action === 'close-notice') { hideNotice(true); return; }
    if (action === 'load-earlier') { loadEarlier(); return; }
    if (action === 'clear-search') {
      event.preventDefault(); search.current?.clear(true); return;
    }
    if (action === 'use-prompt' && record) {
      composer.setValue({ prompt: record.prompt || '' });
      editDraft(composer.getValue());
      composer.focus();
      return;
    }
    if (action === 'conversation-menu') {
      const item = entries.find((entry) => entry.id === id);
      if (item) openMenu(target, item);
      return;
    }
    if (['pin', 'rename-conversation', 'delete-conversation'].includes(action)) {
      const item = entries.find((entry) => entry.id === id);
      const rect = target.getBoundingClientRect();
      const trigger = menuTrigger;
      closeMenu(true);
      if (!item) return;
      if (action === 'pin') { await store.update(id, { pinned: !item.pinned }); await refreshList(); }
      if (action === 'rename-conversation') await renameConversation(item);
      if (action === 'delete-conversation') {
        if (id === conversation?.id && (busy || submitting || uploading)) throw new Error('请先停止当前任务并等待上传完成后删除对话');
        showDeletePopover(rect, trigger, async (deleteAssets) => {
          await flushDraft();
          await store.remove(id, { deleteAssets });
          if (!active) return;
          await refreshList();
          if (!conversation && entries.length) await select(entries[0].id);
        });
      }
      return;
    }
    if (action === 'collapse' || action === 'expand') {
      const collapsed = action === 'collapse';
      closeMenu();
      root.classList.toggle('is-collapsed', collapsed);
      root.querySelector('.conversation-sidebar').inert = collapsed;
      root.querySelector(`[data-action="${collapsed ? 'expand' : 'collapse'}"]`).focus({ preventScroll: true });
    }
    if (action === 'bottom') { bottom(); composer.focus(); }
    if (action === 'select' && !submitting && !uploading) {
      await select(id);
      if (active && conversation?.id === id) clearConversationTarget?.();
    }
    if (action === 'new' && !submitting && !uploading) {
      await newConversation();
      if (active && !conversation) clearConversationTarget?.();
    }
    if (action === 'preview') preview(id, target);
    if (action === 'download') {
      const image = imageRecords().find((item) => String(item.id) === id);
      if (!image) return;
      const response = await fetch(image.url, { signal });
      if (!response.ok) throw new Error('下载图片失败');
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a'); link.href = url; link.download = `甄绘-${Date.now()}.png`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    if (action === 'reference') {
      const image = imageRecords().find((item) => String(item.id) === id);
      if (image && addReference({ ...image, name: '生成图片' })) composer.focus();
    }
    if ((action === 'edit' || action === 'retry') && record) {
      const request = record.request || {};
      const refs = normalizeConversationAttachments((record.refs || []).map((ref, i) => typeof ref === 'string' ? { url: ref, name: `参考图${i + 1}` } : ref));
      const value = { ...composer.getValue(), ...(record.selection || {}), prompt: record.prompt || '', mode: 'image', platformId: request.platformId || record.platformId || record.platform, model: request.model || record.model, count: request.count || record.count || 1, quality: request.quality || 'auto', background: request.background || 'opaque', fitImage: false, customSize: record.selection?.customSize || false, attachments: refs };
      if (action === 'retry') {
        if (submitting || uploading) throw new Error('请等待当前提交或上传完成');
        submitting = true; updateComposerBusy();
        try { await store.submit({ ...value, width: request.width, height: request.height, size: request.size }); bottom(); }
        finally { submitting = false; if (active) updateComposerBusy(); }
      } else {
        if (!record.selection?.resolution && request.width && request.height) {
          value.ratio = '自定义'; value.customSize = true;
          value.customWidth = request.width; value.customHeight = request.height;
          const ratio = normalizeRatio(request.width, request.height);
          value.customRatioWidth = ratio.width; value.customRatioHeight = ratio.height;
          value.resolution = Math.max(request.width, request.height) > 2300 ? '4K' : Math.max(request.width, request.height) > 1600 ? '2K' : '1K';
        }
        composer.setValue(value); editDraft(composer.getValue()); composer.focus(); bottom();
      }
    }
    if (action === 'delete' && record) {
      if (['generating', 'waiting_client', 'waiting_user'].includes(record.status)) throw new Error('请等待本批次任务结束后删除记录');
      const conversationId = conversation.id;
      const recordId = record.id;
      const jobId = record.jobId;
      showDeletePopover(target.getBoundingClientRect(), target, async () => {
        if (conversation?.id !== conversationId) return;
        try {
          await store.deleteGeneration(recordId, jobId);
        } catch (cause) {
          if (jobId && jobs.some((job) => job.jobId === jobId && isJobRunning(job))) closeMenu(true);
          throw cause;
        }
      }, { title: '删除本批次', description: '确认删除本批次的生成记录和全部图片？', chooseAssets: false });
    }
  }), { signal });
  document.addEventListener('pointerdown', (event) => {
    if (actionMenu && !actionMenu.contains(event.target) && !menuTrigger?.contains(event.target)) closeMenu();
  }, { signal });
  root.addEventListener('keydown', (event) => {
    if (!actionMenu) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeMenu(true); }
    if (actionMenu?.classList.contains('conversation-delete-popover')) return;
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      const buttons = [...actionMenu.querySelectorAll('button')];
      const index = buttons.indexOf(document.activeElement);
      buttons[event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length].focus();
    }
    if (event.key === 'Tab') closeMenu();
  }, { signal });
  window.addEventListener('resize', () => closeMenu(), { signal });
  list.addEventListener('scroll', () => closeMenu(), { signal, passive: true });
  searchRoot.render(createElement(Search, { ref: search, onQueryChange(value) { searchQuery = value; render(); } }));
  let resizeTimer;
  function setReading(reading) {
    if (root.classList.contains('is-reading') === reading) return;
    clearTimeout(resizeTimer);
    root.classList.add('is-resizing');
    root.classList.toggle('is-reading', reading);
    resizeTimer = setTimeout(() => root.classList.remove('is-resizing'), 260);
  }
  function expandComposer() {
    if (!root.classList.contains('is-reading')) return;
    composerExpanded = true;
    expandedScrollDistance = 0;
    previousScrollTop = scroll.scrollTop;
    setReading(false);
  }
  root.querySelector('.conversation-composer').addEventListener('click', (event) => {
    if (!root.classList.contains('is-reading') || event.target.closest('button')) return;
    expandComposer();
    composer.focus();
  }, { signal });
  root.querySelector('.conversation-composer').addEventListener('focusin', expandComposer, { signal });
  const releaseBottom = () => { bottomPinned = false; };
  scroll.addEventListener('wheel', releaseBottom, { signal, passive: true });
  scroll.addEventListener('touchstart', releaseBottom, { signal, passive: true });
  scroll.addEventListener('pointerdown', releaseBottom, { signal, passive: true });
  scroll.addEventListener('pointerup', () => {
    if (scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight <= 2) bottomPinned = true;
  }, { signal, passive: true });
  root.addEventListener('keydown', (event) => {
    if (event.key === 'Tab') releaseBottom();
  }, { signal });
  scroll.addEventListener('focusin', (event) => {
    releaseBottom();
    const bounds = scroll.getBoundingClientRect();
    const target = event.target.getBoundingClientRect();
    if (target.top < bounds.top || target.bottom > bounds.bottom) event.target.scrollIntoView({ block: 'nearest' });
  }, { signal });
  scroll.addEventListener('keydown', (event) => {
    if (['Tab', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) releaseBottom();
  }, { signal });
  scroll.addEventListener('scroll', () => {
    const delta = scroll.scrollTop - previousScrollTop;
    const movingUp = delta < 0;
    previousScrollTop = scroll.scrollTop;
    if (composerExpanded && !loadingEarlier) expandedScrollDistance += Math.abs(delta);
    if (bottomPinned) { alignBottom(); return; }
    if (movingUp && scroll.scrollTop <= 160 && !loadingEarlier) loadEarlier();
    const distance = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight;
    // 收起时视口变高会自行上移滚动位置，不把这当作用户滑到底部。
    const clampedByResize = root.classList.contains('is-resizing') && delta <= 0;
    if (distance <= 2 && !clampedByResize) {
      bottomPinned = true;
      composerExpanded = false;
      expandedScrollDistance = 0;
      setReading(false);
    } else if (composerExpanded) {
      if (expandedScrollDistance >= 200) {
        composerExpanded = false;
        setReading(true);
      }
    } else if (distance > SCROLL_CHANGE_DISTANCE) {
      setReading(true);
    }
    acknowledgeProgress(); renderProgress();
  }, { signal, passive: true });
  renderProgress();
  const initialSelectionVersion = selectedVersion;
  let startupRetryTimer;
  let startupRetryDelay = 1000;
  const loadInitialConversations = async () => {
    if (!active || selectedVersion !== initialSelectionVersion) return;
    try {
      await refreshList();
    } catch (cause) {
      if (!active || selectedVersion !== initialSelectionVersion || cause.name === 'AbortError') return;
      if (cause.status && cause.status < 500 && ![408, 429].includes(cause.status)) { error(cause); return; }
      startupError = `${cause.message}，正在等待后端就绪，稍后自动重试…`;
      if (!noticeTimer && !startupDismissed) showNotice(startupError, false);
      startupRetryTimer = setTimeout(() => { void loadInitialConversations().catch(error); }, startupRetryDelay);
      startupRetryDelay = Math.min(startupRetryDelay * 2, 10000);
      return;
    }
    if (!active || selectedVersion !== initialSelectionVersion) return;
    const resolvedStartup = startupError;
    startupError = '';
    startupDismissed = false;
    if (resolvedStartup && noticeText.textContent === resolvedStartup) hideNotice();
    if (conversationId === 'new') {
      await newConversation();
      if (active && !conversation && selectedVersion === initialSelectionVersion + 1 && reference instanceof File) {
        await composer.addFiles([reference]);
      }
      return;
    }
    if (conversationId) {
      await select(conversationId);
      if (!active || selectedVersion !== initialSelectionVersion + 1 || conversation?.id !== conversationId) return;
      if (reference) {
        if (reference instanceof File) {
          await composer.addFiles([reference]);
        } else {
          const url = scopedImageAsset(reference.url, 'conversations', conversationId);
          if (!url) throw new Error('参考图不属于当前对话');
          if (addReference({ ...reference, url })) await flushDraft();
        }
        if (active && conversation?.id === conversationId) composer.focus();
      } else {
        const url = scopedImageAsset(asset, 'conversations', conversationId);
        if (!url) return;
        const image = imageRecords().find((item) => item.url === url) || { id: url, url };
        lightboxHost = (action, { image }) => {
          if (!active || conversation?.id !== conversationId || action !== 'img2img') return false;
          addReference(image);
          return true;
        };
        lightboxPlatforms = composer.getPlatforms;
        lightboxError = error;
        void lightbox().open({
          imageId: image.id, images: [image], allowedActions: ['img2img'], returnFocusFallback: () => scroll,
        }, () => active && conversation?.id === conversationId && selectedVersion === initialSelectionVersion + 1);
      }
      return;
    }
    if (!entries.length || rememberedConversation === 'new') return;
    const entry = entries.find((item) => item.id === rememberedConversation) || entries[0];
    await select(entry.id);
  };
  void loadInitialConversations().catch(error);
  window.addEventListener('general-setting-changed', (event) => {
    if (event.detail?.name === 'showGenerationTime') updateGenerationTimes();
  }, { signal });
  // 只更新运行中角标，设置切换由事件即时刷新。
  const generationTimeTimer = setInterval(() => {
    if (records.querySelector('.generation-time-badge.is-generating')) updateGenerationTimes();
  }, 500);

  return () => {
    clearInterval(generationTimeTimer);
    clearTimeout(draftTimer);
    clearTimeout(noticeTimer);
    clearTimeout(startupRetryTimer);
    clearTimeout(resizeTimer);
    cancelAnimationFrame(revealFrame);
    bottomObserver.disconnect();
    promptObserver.disconnect();
    closeReferencePreview();
    const draft = conversation && conversation.id === draftConversationId ? persistedDraft(composer.getValue()) : undefined;
    active = false; closeMenu(); controller.abort();
    void store.dispose(draft).catch((cause) => console.error('离开对话页时草稿保存失败', cause));
    composer.destroy();
    searchRoot.unmount();
    unmountEyeTracker();
    clearPendingFiles();
    sharedLightbox?.close(); sharedTemplates?.close({ restoreFocus: false }); templateHost = null; lightboxHost = null; lightboxPlatforms = null; lightboxError = null;
    root.remove();
  };
}

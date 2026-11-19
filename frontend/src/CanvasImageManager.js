// Display resources stay outside node.data; only trusted source dimensions leave this manager.
const EDGES = [256, 512, 1024, 2048];
const BUDGET = 128 * 1024 * 1024;
const REVALIDATE_MS = 30000;
const aborted = () => new DOMException('Aborted image', 'AbortError');
const escapeAttribute = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function canvasImageAttributes(url, key, width = 0, height = 0) {
  return `data-canvas-original="${escapeAttribute(url)}" data-canvas-key="${escapeAttribute(key)}" data-original-width="${Number(width) || 0}" data-original-height="${Number(height) || 0}"`;
}

export function chooseImageEdge(width, height, boxWidth, boxHeight, fit = 'cover', dpr = 1) {
  if (!(width > 0 && height > 0)) return 256;
  const ratio = (fit === 'contain' ? Math.min : Math.max)(boxWidth / width, boxHeight / height);
  const long = Math.max(width, height);
  const demand = long * Math.min(1, ratio * Math.max(1, dpr));
  return EDGES.find((edge) => edge >= demand && edge < long) || 0;
}

export function thumbnailUrl(url, edge, origin = globalThis.location?.origin) {
  try {
    const parsed = new URL(url, origin);
    if (parsed.origin !== origin || !/^\/api\/(?:(?:projects|conversations)\/[^/]+\/)?assets\/[^/]+\/[^/]+$/.test(parsed.pathname)) return null;
    return `${parsed.pathname}/thumbnail?edge=${edge}`;
  } catch { return null; }
}

export function imageResponseMetadata(headers) {
  return {
    width: Math.max(0, Number(headers.get('X-Image-Width')) || 0),
    height: Math.max(0, Number(headers.get('X-Image-Height')) || 0),
    version: headers.get('X-Image-Version') || '',
    original: headers.get('X-Thumbnail-Original') === '1',
  };
}

export class CanvasImageManager {
  // onMetadata binds a stable business object once and returns its guarded dimension sink.
  constructor(root, { viewport = root?.closest?.('#canvas-container'), onMetadata } = {}) {
    this.root = root;
    this.viewport = viewport;
    this.onMetadata = onMetadata;
    this.records = new Map();
    this.metadata = new Map();
    this.resources = new Set();
    this.tasks = new Map();
    this.activeUrls = new Map();
    this.failures = new Map();
    this.unsupported = new Map();
    this.queue = [];
    this.loading = 0;
    this.originals = 0;
    this.decoding = 0;
    this.decodeQueue = [];
    this.reservedBytes = 0;
    this.epoch = 0;
    this.lastScan = 0;
    this.dirtyBindings = true;
    this.destroyed = false;
    this.onResize = () => this.schedule();
    root?.addEventListener?.('scroll', this.onResize, true);
    if (viewport !== root) viewport?.addEventListener?.('scroll', this.onResize, true);
    if (globalThis.ResizeObserver) this.resizeObserver = new ResizeObserver(this.onResize);
    this.clipContainers = new Set();
    if (root && globalThis.MutationObserver) {
      this.observer = new MutationObserver((mutations) => {
        const relevant = mutations.some((mutation) => {
          if (mutation.type === 'childList') return [...mutation.addedNodes, ...mutation.removedNodes].some((node) => node.nodeType === 1 && !node.hasAttribute?.('data-canvas-image-error'));
          if (mutation.attributeName === 'data-canvas-original') return true;
          return mutation.target.tagName !== 'IMG' && (mutation.attributeName !== 'class'
            || mutation.target === root || mutation.target.matches?.('.canvas-node, .preview-image-grid, .generation-input-list'));
        });
        if (!relevant) return;
        if (mutations.some((mutation) => mutation.type === 'childList' || mutation.attributeName === 'data-canvas-original')) this.dirtyBindings = true;
        this.schedule();
      });
      this.observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'data-canvas-original'] });
      globalThis.addEventListener?.('resize', this.onResize);
      this.watchDpr();
      this.schedule();
    }
  }

  watchDpr() {
    this.dprQuery?.removeEventListener('change', this.onDpr);
    this.dprQuery = globalThis.matchMedia?.(`(resolution: ${globalThis.devicePixelRatio || 1}dppx)`);
    this.onDpr = () => { this.watchDpr(); this.schedule(); };
    this.dprQuery?.addEventListener('change', this.onDpr, { once: true });
  }

  schedule(delay = 0) {
    if (this.destroyed || !this.root) return;
    const wait = Math.max(delay, 50 - (Date.now() - this.lastScan), 0);
    const due = Date.now() + wait;
    if (this.timer && this.timerDue <= due) return;
    clearTimeout(this.timer);
    this.timerDue = due;
    this.timer = setTimeout(() => { this.timer = null; this.scan(); }, wait);
  }

  rebind(root = this.root, notify = true) {
    if (!root) return;
    const oldByIdentity = new Map([...this.records.values()].map((record) => [record.identity, record]));
    for (const image of root.querySelectorAll('img[data-canvas-original]')) {
      const existing = this.records.get(image);
      if (existing?.url === image.dataset.canvasOriginal) continue;
      if (existing) this.removeRecord(existing);
      const url = image.dataset.canvasOriginal;
      const owner = image.closest('[data-node-id]')?.dataset.nodeId || '';
      const identity = `${owner}|${image.dataset.canvasKey}|${url}`;
      const record = { image, url, identity, epoch: this.epoch, current: null, desired: null, targetSince: 0, firstChange: 0, outsideSince: 0, inBuffer: false, visible: false, pendingTask: null };
      this.records.set(image, record);
      if (!this.metadata.has(url)) this.metadata.set(url, { width: Number(image.dataset.originalWidth) || 0, height: Number(image.dataset.originalHeight) || 0, version: '', generation: 0 });
      const old = oldByIdentity.get(identity);
      if (old?.current) this.apply(record, old.current);
    }
    for (const [image, record] of this.records) {
      if (!image.isConnected && !root.contains(image)) this.removeRecord(record);
    }
    if (notify) { this.dirtyBindings = true; this.schedule(); }
  }

  detach(record) {
    const task = record.pendingTask;
    record.pendingTask = null;
    if (!task) return;
    task.consumers.delete(record);
    if (task.managed && !task.consumers.size) {
      task.controller.abort();
      if (this.tasks.get(task.key) === task) this.tasks.delete(task.key);
      if (!task.started) {
        this.queue = this.queue.filter((queued) => queued !== task);
        task.reject(aborted());
      }
    }
  }

  removeRecord(record) {
    this.detach(record);
    this.release(record);
    record.errorLabel?.remove();
    this.records.delete(record.image);
    record.desired = null;
  }

  unbind(root) {
    for (const record of this.records.values()) if (root?.contains(record.image)) this.removeRecord(record);
    this.collect();
    this.pump();
  }

  isCurrent(record, edge) {
    return !this.destroyed && record.epoch === this.epoch && this.records.get(record.image) === record
      && record.image.isConnected && record.image.dataset.canvasOriginal === record.url
      && record.desired === edge && record.inBuffer;
  }

  scan() {
    if (this.destroyed || !this.root) return;
    this.lastScan = Date.now();
    if (this.dirtyBindings) { this.dirtyBindings = false; this.rebind(this.root, false); }
    const now = Date.now();
    const rects = new Map(), styles = new Map(), clips = new Set();
    const rectOf = (el) => { if (!rects.has(el)) rects.set(el, el.getBoundingClientRect()); return rects.get(el); };
    const styleOf = (el) => { if (!styles.has(el)) styles.set(el, globalThis.getComputedStyle(el)); return styles.get(el); };
    const viewport = this.viewport ? rectOf(this.viewport) : { left: 0, top: 0, right: globalThis.innerWidth, bottom: globalThis.innerHeight };
    const bounds = { left: Math.max(0, viewport.left), top: Math.max(0, viewport.top), right: Math.min(globalThis.innerWidth ?? viewport.right, viewport.right), bottom: Math.min(globalThis.innerHeight ?? viewport.bottom, viewport.bottom) };
    const dpr = globalThis.devicePixelRatio || 1;
    const measurements = [...this.records.values()].map((record) => {
      const image = record.image, rect = rectOf(image), style = styleOf(image);
      let shown = image.isConnected && image.dataset.canvasOriginal === record.url && rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && !image.closest('[hidden]');
      // Buffer may cross canvas bounds, never a clipping ancestor's scrollport.
      const clip = { left: -Infinity, top: -Infinity, right: Infinity, bottom: Infinity };
      for (let parent = image.parentElement; parent; parent = parent.parentElement) {
        const s = styleOf(parent);
        if (s.display === 'none' || s.visibility === 'hidden') shown = false;
        const x = /^(hidden|clip|scroll|auto)$/.test(s.overflowX), y = /^(hidden|clip|scroll|auto)$/.test(s.overflowY);
        if (!x && !y) continue;
        clips.add(parent);
        const r = rectOf(parent);
        const sx = parent.offsetWidth ? r.width / parent.offsetWidth : 1, sy = parent.offsetHeight ? r.height / parent.offsetHeight : 1;
        const left = r.left + (parent.clientLeft || 0) * sx, top = r.top + (parent.clientTop || 0) * sy;
        const right = parent.clientWidth != null ? left + parent.clientWidth * sx : r.right;
        const bottom = parent.clientHeight != null ? top + parent.clientHeight * sy : r.bottom;
        if (x) { clip.left = Math.max(clip.left, left); clip.right = Math.min(clip.right, right); }
        if (y) { clip.top = Math.max(clip.top, top); clip.bottom = Math.min(clip.bottom, bottom); }
      }
      const intersects = (padding) => {
        const left = Math.max(bounds.left - padding, clip.left), right = Math.min(bounds.right + padding, clip.right);
        const top = Math.max(bounds.top - padding, clip.top), bottom = Math.min(bounds.bottom + padding, clip.bottom);
        return shown && right > left && bottom > top && rect.right > left && rect.left < right && rect.bottom > top && rect.top < bottom;
      };
      const meta = this.metadata.get(record.url) || {};
      let edge = chooseImageEdge(meta.width, meta.height, rect.width, rect.height, style.objectFit, dpr);
      const visible = intersects(0), inBuffer = intersects(256);
      if (!visible) edge = edge === 0 ? 256 : Math.min(512, edge);
      if (!thumbnailUrl(record.url, 256) || this.unsupported.has(record.url)) edge = 0;
      return { record, edge, visible, inBuffer, meta, rect, fit: style.objectFit };
    });
    if (this.viewport) clips.add(this.viewport);
    for (const el of this.clipContainers) if (!clips.has(el)) this.resizeObserver?.unobserve(el);
    for (const el of clips) if (!this.clipContainers.has(el)) this.resizeObserver?.observe(el);
    this.clipContainers = clips;
    let wake = Infinity;
    for (const measurement of measurements) {
      const { record, visible, inBuffer, meta, rect, fit } = measurement;
      let { edge } = measurement;
      record.visible = visible;
      record.inBuffer = inBuffer;
      record.reportMetadata ||= this.onMetadata?.(record.image, record.url);
      if (meta.trusted) record.reportMetadata?.(meta.width, meta.height);
      if (!inBuffer || (!visible && edge === 0)) {
        this.detach(record);
        record.desired = null;
        record.firstChange = 0;
        record.outsideSince ||= now;
        if (now - record.outsideSince >= 3000) this.release(record);
        else if (record.current) wake = Math.min(wake, 3000 - (now - record.outsideSince));
        continue;
      }
      record.outsideSince = 0;
      if (record.targetEdge !== edge) { record.targetEdge = edge; record.targetSince = now; record.firstChange ||= now; }
      const current = record.current;
      const sameGeneration = current && current.generation === (meta.generation || 0);
      if (sameGeneration && current.edge !== edge && !(edge === 0 && this.unsupported.has(record.url))) {
        const long = Math.max(meta.width || 0, meta.height || 0);
        const demand = long * Math.min(1, (fit === 'contain' ? Math.min : Math.max)(rect.width / meta.width, rect.height / meta.height) * dpr);
        const capacity = current.original || current.edge === 0 ? long : current.edge;
        const upgrading = (edge === 0 ? long : edge) > capacity;
        const lower = EDGES.filter((e) => e < capacity).at(-1) || 0;
        const retained = upgrading ? demand <= capacity * 1.1 : demand >= lower * 0.8;
        const wait = upgrading ? Math.min(120 - (now - record.targetSince), 400 - (now - record.firstChange)) : 500 - (now - record.targetSince);
        if (retained || wait > 0) {
          if (!retained) wake = Math.min(wake, wait);
          edge = current.edge;
        }
      }
      if (record.desired !== edge) { this.detach(record); record.desired = edge; }
      const deadline = current?.validatedAt + REVALIDATE_MS;
      if (current?.edge === edge && sameGeneration && deadline > now) {
        if (record.targetEdge === edge) record.firstChange = 0;
        wake = Math.min(wake, deadline - now);
        continue;
      }
      if (record.pendingTask) { record.pendingTask.priority = Math.min(record.pendingTask.priority, !visible ? 2 : current ? 1 : 0); continue; }
      const failed = this.failures.get(`${record.url}|${edge}`);
      if (failed?.until > now) { this.setError(record, true); wake = Math.min(wake, failed.until - now); continue; }
      const promise = this.requestResource(record.url, edge, !visible ? 2 : current ? 1 : 0, record);
      const task = record.pendingTask;
      promise.then((resource) => {
        if (record.pendingTask === task && this.isCurrent(record, edge) && resource.generation === this.metadata.get(record.url)?.generation) {
          this.apply(record, resource);
          record.firstChange = 0;
        }
      }).catch((error) => {
        if (error.name !== 'AbortError' && record.pendingTask === task && this.isCurrent(record, edge)) this.setError(record, true);
      }).finally(() => {
        if (record.pendingTask === task) record.pendingTask = null;
        this.collect();
        this.schedule();
      });
    }
    this.collect();
    this.pump();
    if (Number.isFinite(wake)) this.schedule(Math.max(50, wake));
  }

  resident(url, edge) {
    const generation = this.metadata.get(url)?.generation || 0;
    return [...this.resources].filter((resource) => resource.url === url && resource.edge === edge && resource.generation === generation)
      .sort((a, b) => b.validatedAt - a.validatedAt)[0];
  }

  requestResource(url, edge, priority, record = null) {
    const key = `${url}|${edge}`;
    let task = this.tasks.get(key);
    if (!task || task.controller.signal.aborted) {
      task = { key, url, edge, priority, epoch: this.epoch, controller: new AbortController(), consumers: new Set(), managed: Boolean(record), reservedBytes: 0 };
      task.promise = new Promise((resolve, reject) => { task.resolve = resolve; task.reject = reject; });
      this.tasks.set(key, task);
      this.queue.push(task);
    }
    task.priority = Math.min(task.priority, priority);
    if (!record) task.managed = false;
    if (record) { task.consumers.add(record); record.pendingTask = task; }
    queueMicrotask(() => this.pump());
    return task.promise;
  }

  taskCurrent(task) {
    return !this.destroyed && task.epoch === this.epoch && !task.controller.signal.aborted
      && this.tasks.get(task.key) === task && this.activeUrls.get(task.url) === task;
  }

  estimateBytes(task) {
    const meta = task.meta || this.metadata.get(task.url) || {};
    const edge = task.original ? 0 : task.edge;
    if (!(meta.width && meta.height)) return edge ? edge * edge * 4 : 16 * 1024 * 1024;
    const ratio = edge ? Math.min(1, edge / Math.max(meta.width, meta.height)) : 1;
    return Math.ceil(meta.width * ratio) * Math.ceil(meta.height * ratio) * 4;
  }

  pump() {
    this.queue.sort((a, b) => a.priority - b.priority);
    for (let i = 0; i < this.queue.length && this.loading < 4;) {
      const task = this.queue[i];
      for (const record of task.consumers) if (!this.isCurrent(record, task.edge) || record.pendingTask !== task) task.consumers.delete(record);
      if (task.epoch !== this.epoch || task.controller.signal.aborted || (task.managed && !task.consumers.size) || (task.edge && this.unsupported.has(task.url))) {
        this.queue.splice(i, 1);
        if (this.tasks.get(task.key) === task) this.tasks.delete(task.key);
        task.controller.abort();
        task.reject(aborted());
        continue;
      }
      if (this.activeUrls.has(task.url) || (task.edge === 0 && this.originals >= 1)) { i++; continue; }
      const visible = !task.managed || [...task.consumers].some((record) => record.visible);
      if (task.onlyVisible && !visible) { i++; continue; }
      const estimate = task.budgetEstimate || this.estimateBytes(task);
      if (!visible && this.offscreenBytes() + this.reservedBytes + estimate > BUDGET) {
        this.collect(estimate);
        if (this.offscreenBytes() + this.reservedBytes + estimate > BUDGET) { i++; continue; }
      }
      this.queue.splice(i, 1);
      this.loading++;
      if (task.edge === 0) this.originals++;
      task.started = true;
      task.budgetBlocked = false;
      task.reusedFresh = false;
      task.reservedBytes = estimate;
      this.reservedBytes += estimate;
      this.activeUrls.set(task.url, task);
      // Read latest metadata only after obtaining this URL's serial slot.
      task.meta = { ...(this.metadata.get(task.url) || { generation: 0 }) };
      task.validation = this.resident(task.url, task.edge);
      if (task.validation) task.validation.pins = (task.validation.pins || 0) + 1;
      this.loadResource(task).then((resource) => {
        if (!this.taskCurrent(task)) {
          if (!this.resources.has(resource) && resource.owned) URL.revokeObjectURL(resource.src);
          throw aborted();
        }
        const previous = this.metadata.get(task.url) || { generation: 0 };
        const meta = task.meta;
        // Digests are equality tokens, not ordered versions. Without a validator,
        // replacing a resident tier starts a local generation; another missing tier does not.
        const changed = resource !== task.validation && (task.edge
          ? meta.version !== previous.version || (!meta.version && Boolean(task.validation))
          : meta.originalEtag !== previous.originalEtag || (!meta.originalEtag && Boolean(task.validation)));
        meta.generation = (previous.generation || 0) + (changed ? 1 : 0);
        if (!task.edge && previous.originalEtag && meta.originalEtag && meta.originalEtag !== previous.originalEtag) {
          this.unsupported.delete(task.url);
          for (const edge of EDGES) this.failures.delete(`${task.url}|${edge}`);
          meta.version = '';
        }
        this.metadata.set(task.url, meta);
        if (!this.resources.has(resource)) {
          Object.assign(resource, { url: task.url, created: Date.now(), refs: new Set(), lastUsed: Date.now(), generation: meta.generation });
          this.resources.add(resource);
        }
        if (!task.reusedFresh) resource.validatedAt = Date.now();
        this.failures.delete(`${task.url}|${task.edge}`);
        task.resolve(resource);
      }).catch((error) => {
        if (error.name === 'CanvasImageBudgetWait' && this.taskCurrent(task)) {
          task.budgetBlocked = true;
          task.started = false;
          this.queue.push(task);
          return;
        }
        if (task.epoch === this.epoch && ((!task.controller.signal.aborted && error.name !== 'AbortError') || task.timedOut)) {
          const attempts = (this.failures.get(task.key)?.attempts || 0) + 1;
          this.failures.set(task.key, { attempts, until: Date.now() + Math.max(error.retryAfter || 0, Math.min(60000, 1000 * 2 ** Math.min(attempts, 6))) });
          if (task.edge && [413, 415].includes(error.status)) this.unsupported.set(task.url, true);
        }
        task.reject(task.timedOut ? new Error('Canvas image request timed out') : task.controller.signal.aborted ? aborted() : error);
      }).finally(() => {
        this.loading--;
        if (task.edge === 0) this.originals--;
        this.reservedBytes -= task.reservedBytes;
        task.reservedBytes = 0;
        if (task.validation) task.validation.pins--;
        if (this.activeUrls.get(task.url) === task) this.activeUrls.delete(task.url);
        if (!task.budgetBlocked && this.tasks.get(task.key) === task) this.tasks.delete(task.key);
        this.collect();
        this.pump();
        this.schedule();
      });
    }
  }

  async withDecode(callback, signal) {
    if (signal?.aborted) throw aborted();
    if (this.decoding >= 2 || this.decodeQueue.length) {
      await new Promise((resolve, reject) => {
        const waiter = { resolve, reject, signal };
        waiter.abort = () => {
          const index = this.decodeQueue.indexOf(waiter);
          if (index >= 0) { this.decodeQueue.splice(index, 1); reject(aborted()); }
        };
        signal?.addEventListener('abort', waiter.abort, { once: true });
        this.decodeQueue.push(waiter);
      });
    } else this.decoding++;
    try {
      if (signal?.aborted) throw aborted();
      return await callback();
    } finally {
      // Transfer occupied permit directly; newcomers cannot steal the wake-up window.
      const next = this.decodeQueue.shift();
      if (next) { next.signal?.removeEventListener('abort', next.abort); next.resolve(); }
      else this.decoding--;
    }
  }

  async loadResource(task) {
    if (task.validation && Date.now() - task.validation.validatedAt < REVALIDATE_MS) {
      task.reusedFresh = true;
      return task.validation;
    }
    const endpoint = task.edge ? thumbnailUrl(task.url, task.edge) : null;
    const local = thumbnailUrl(task.url, 256);
    let src = task.url, owned = false;
    const meta = task.meta || (task.meta = { ...(this.metadata.get(task.url) || {}) });
    const signal = task.controller.signal;
    const timeout = setTimeout(() => { task.timedOut = true; task.controller.abort(); }, 30000);
    try {
      if (endpoint || local) {
        const resident = task.validation && this.resources.has(task.validation) ? task.validation : null;
        for (let attempt = 0; attempt < 2; attempt++) {
          const headers = {};
          if (attempt === 0 && resident?.etag) headers['If-None-Match'] = resident.etag;
          const response = await fetch(endpoint || task.url, { cache: 'no-store', headers, signal });
          if (signal.aborted) { await response.body?.cancel(); throw aborted(); }
          if (response.status === 304) {
            if (attempt === 0 && resident && this.resources.has(resident)) return resident;
            if (attempt === 0) continue;
            throw new Error('Canvas image 304 without resident resource');
          }
          if (!response.ok) {
            await response.body?.cancel();
            const error = new Error(`Canvas image HTTP ${response.status}`);
            error.status = response.status;
            const retry = response.headers.get('Retry-After');
            error.retryAfter = /^\d+$/.test(retry || '') ? Number(retry) * 1000 : Math.max(0, Date.parse(retry) - Date.now()) || 0;
            throw error;
          }
          const etag = response.headers.get('ETag') || '';
          // Original FileResponse may ignore If-None-Match. Cancel equal 200 bodies too.
          if (resident?.etag && etag === resident.etag) { await response.body?.cancel(); return resident; }
          const received = imageResponseMetadata(response.headers);
          if (task.edge) {
            meta.trusted = Boolean(received.width && received.height);
            if (meta.trusted) { meta.width = received.width; meta.height = received.height; }
            meta.version = received.version;
          } else meta.originalEtag = etag;
          task.etag = etag;
          task.original = !task.edge || received.original;
          src = URL.createObjectURL(await response.blob());
          owned = true;
          break;
        }
      }
      return await this.withDecode(async () => {
        // Headers may reveal passthrough originals or a changed aspect ratio before src.
        if (task.started) {
          const estimate = this.estimateBytes(task);
          task.budgetEstimate = estimate;
          this.reservedBytes += estimate - task.reservedBytes;
          task.reservedBytes = estimate;
          this.collect();
          if (task.managed && ![...task.consumers].some((record) => record.visible)
            && ((task.original && !(meta.width && meta.height)) || this.offscreenBytes() + this.reservedBytes > BUDGET)) {
            task.onlyVisible = task.original && !(meta.width && meta.height);
            const error = new Error('Canvas image waiting for display budget');
            error.name = 'CanvasImageBudgetWait';
            throw error;
          }
        }
        // 使用原生元素创建，避免图片采集扩展改写 window.Image 后干扰加载取消。
        const candidate = document.createElement('img');
        candidate.decoding = 'async';
        let rejectLoad, finished = false;
        const abort = () => { candidate.removeAttribute('src'); rejectLoad?.(aborted()); };
        signal.addEventListener('abort', abort, { once: true });
        try {
          if (signal.aborted) throw aborted();
          await new Promise((resolve, reject) => {
            rejectLoad = reject;
            candidate.onload = resolve;
            candidate.onerror = () => reject(new Error('Canvas image load failed'));
            candidate.src = src;
          });
          // Keep cancellation/timeout effective even if decode() never settles.
          await Promise.race([candidate.decode(), new Promise((resolve, reject) => { rejectLoad = reject; if (signal.aborted) reject(aborted()); })]);
          if (signal.aborted) throw aborted();
          if (!task.edge || (task.original && !meta.trusted)) {
            meta.width = candidate.naturalWidth;
            meta.height = candidate.naturalHeight;
            meta.trusted = true;
          }
          finished = true;
          return { src, owned, edge: task.edge, width: meta.width || 0, height: meta.height || 0, trusted: Boolean(meta.trusted), version: meta.version || '', etag: task.etag || '', original: task.original || !task.edge, bytes: candidate.naturalWidth * candidate.naturalHeight * 4 };
        } finally {
          signal.removeEventListener('abort', abort);
          candidate.onload = candidate.onerror = null;
          if (!finished) candidate.removeAttribute('src');
        }
      }, signal);
    } catch (error) {
      if (owned) URL.revokeObjectURL(src);
      throw signal.aborted ? aborted() : error;
    } finally { clearTimeout(timeout); }
  }

  setError(record, failed) {
    if (!failed) { record.errorLabel?.remove(); record.errorLabel = null; return; }
    if (!record.image.parentElement || record.errorLabel) return;
    const label = document.createElement('span');
    label.setAttribute('data-canvas-image-error', '');
    label.textContent = record.current ? '更新失败' : '加载失败';
    label.setAttribute('aria-label', record.current ? '图片更新失败，保留已有预览，将自动重试' : '图片加载失败，将自动重试');
    label.style.cssText = 'position:absolute;left:2px;bottom:2px;max-width:calc(100% - 4px);z-index:2;pointer-events:none;background:#542c2c;color:#fff;font-size:11px;line-height:1.4;padding:2px 4px;border-radius:3px;';
    record.image.parentElement.appendChild(label);
    record.errorLabel = label;
  }

  apply(record, resource) {
    if (resource.generation !== (this.metadata.get(record.url)?.generation || 0)) return;
    this.setError(record, false);
    const meta = this.metadata.get(record.url);
    if (meta?.trusted) {
      record.reportMetadata ||= this.onMetadata?.(record.image, record.url);
      record.reportMetadata?.(meta.width, meta.height);
    }
    if (record.current === resource) return;
    resource.refs.add(record);
    const previous = record.current;
    record.current = resource;
    resource.lastUsed = Date.now();
    record.image.src = resource.src;
    record.image.dataset.originalWidth = String(resource.width);
    record.image.dataset.originalHeight = String(resource.height);
    record.image.dataset.imageVersion = resource.version;
    record.image.dataset.canvasEdge = String(resource.edge);
    const label = record.image.closest('.generation-tile-success')?.querySelector('.generation-result-resolution');
    if (label && resource.width && resource.height) label.textContent = `${resource.width} × ${resource.height}`;
    if (previous) { previous.refs.delete(record); previous.lastUsed = Date.now(); }
  }

  release(record) {
    if (!record.current) return;
    record.current.refs.delete(record);
    record.current.lastUsed = Date.now();
    record.current = null;
    record.image.removeAttribute('src');
    delete record.image.dataset.canvasEdge;
  }

  offscreenBytes() {
    return [...this.resources].filter((resource) => ![...resource.refs].some((record) => record.visible)).reduce((sum, resource) => sum + resource.bytes, 0);
  }

  collect(requiredBytes = 0) {
    const now = Date.now();
    let bytes = this.offscreenBytes() + this.reservedBytes + requiredBytes;
    for (const resource of [...this.resources].sort((a, b) => a.lastUsed - b.lastUsed)) {
      if (resource.pins || [...resource.refs].some((record) => record.visible)) continue;
      if (resource.refs.size && bytes <= BUDGET) continue;
      if (!resource.refs.size && bytes <= BUDGET && now - resource.lastUsed < 3000) { this.schedule(3000 - (now - resource.lastUsed)); continue; }
      for (const record of [...resource.refs]) this.release(record);
      bytes -= resource.bytes;
      if (resource.owned) URL.revokeObjectURL(resource.src);
      this.resources.delete(resource);
    }
    const active = new Set([...this.records.values()].map((record) => record.url));
    for (const url of this.metadata.keys()) if (!active.has(url) && ![...this.tasks.values()].some((task) => task.url === url)) this.metadata.delete(url);
    for (const url of this.unsupported.keys()) if (!active.has(url) && !this.activeUrls.has(url)) this.unsupported.delete(url);
    for (const key of this.failures.keys()) if (![...active].some((url) => key.startsWith(`${url}|`))) this.failures.delete(key);
  }

  reset() {
    this.epoch++;
    clearTimeout(this.timer);
    this.timer = null;
    for (const task of this.tasks.values()) task.controller.abort();
    for (const task of this.queue) task.reject(aborted());
    this.queue = [];
    this.tasks.clear();
    for (const record of this.records.values()) { this.release(record); record.errorLabel?.remove(); }
    this.records.clear();
    for (const resource of this.resources) if (resource.owned) URL.revokeObjectURL(resource.src);
    this.resources.clear();
    this.metadata.clear();
    this.failures.clear();
    this.unsupported.clear();
    this.dirtyBindings = true;
  }

  destroy() {
    this.destroyed = true;
    this.reset();
    this.observer?.disconnect();
    this.resizeObserver?.disconnect();
    this.clipContainers.clear();
    this.root?.removeEventListener?.('scroll', this.onResize, true);
    if (this.viewport !== this.root) this.viewport?.removeEventListener?.('scroll', this.onResize, true);
    this.dprQuery?.removeEventListener('change', this.onDpr);
    globalThis.removeEventListener?.('resize', this.onResize);
  }
}

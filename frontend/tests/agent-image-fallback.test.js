import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AgentPanel,
  IMAGE_TIMEOUT_PARAMS,
  normalizeAt,
  planImageCandidates,
  buildActivityEntries,
} from '../src/AgentPanel.js';

globalThis.window ||= {};

// 极简 DOM 替身：只提供 renderMessages 用到的成员（与 agent-execution.test.js 同款）。
function element(tag) {
  return {
    tag,
    children: [],
    dataset: {},
    className: '',
    get classList() {
      return { add: (...tokens) => { this.className = [...new Set([...this.className.split(/\s+/).filter(Boolean), ...tokens])].join(' '); } };
    },
    style: {},
    attributes: {},
    setAttribute(name, value) { this.attributes[name] = String(value); },
    set innerHTML(html) {
      this.children = [];
      const stack = [this];
      for (const token of html.match(/<[^>]+>|[^<]+/g) || []) {
        if (token.startsWith('</')) { stack.pop(); continue; }
        if (!token.startsWith('<')) { stack.at(-1).textContent = token; continue; }
        const tag = token.match(/^<([\w-]+)/)?.[1];
        if (!tag) continue;
        const child = element(tag);
        child.className = token.match(/\bclass=["']([^"']*)["']/)?.[1] || '';
        stack.at(-1).appendChild(child);
        if (!token.endsWith('/>') && !['img', 'input', 'br'].includes(tag)) stack.push(child);
      }
    },
    querySelector(selector) {
      for (const child of this.children) {
        if (selector.startsWith('.') ? child.className.split(/\s+/).includes(selector.slice(1)) : child.tag === selector) return child;
        const found = child.querySelector(selector);
        if (found) return found;
      }
      return null;
    },
    get childElementCount() { return this.children.length; },
    append(...items) { this.children.push(...items); },
    appendChild(item) { this.children.push(item); return item; },
    replaceChildren(...items) { this.children = items; },
    querySelectorAll(selector) {
      assert.equal(selector, ':scope > .agent-execution-step');
      return this.children.filter((child) => String(child.className || '').split(' ').includes('agent-execution-step'));
    },
  };
}

// 在 DOM 替身树里按 className 递归查找（renderMessages 的产物是嵌套结构）。
function findByClass(node, className) {
  if (String(node?.className || '') === className) return node;
  for (const child of node?.children || []) {
    const found = findByClass(child, className);
    if (found) return found;
  }
  return null;
}

/**
 * 最小 AgentPanel 夹具：只补齐 generateImages / pollBackgroundGeneration 用到的那几个成员。
 * 轮询本体（pollBackgroundGeneration）保持真实实现，不替换成空函数。
 * 三层超时通过实例级 this.imageTimeouts 注入毫秒级阈值；
 * HTTP 通过实例级 this.fetchImpl 注入假实现（不污染 globalThis.fetch）。
 */
function fixture({ platforms = [{ platformId: 'p1', model: 'm1' }], count = 1, timeouts = null } = {}) {
  const panel = Object.create(AgentPanel.prototype);
  const message = {
    id: 'm', role: 'assistant', content: '', status: 'executing',
    images: [], results: [], refs: {}, baselines: {}, operations: [], activity: [],
  };
  const session = { id: 's', messages: [message] };
  const calls = { fetched: [], cancelled: [], renders: 0, slotDeadlines: [] };
  panel.state = {
    projectId: 'p',
    activeAgentSessionId: 's',
    agentSessions: [session],
    nodeManager: { serializeNodes: () => [] },
    saveProject: async () => true,
  };
  panel.busySessions = new Set();
  panel.resumingMessages = new Set();
  panel.controllers = new Map();
  panel.jobControllers = new Map();
  panel.activeGenerationIds = new Map();
  panel.backgroundJobs = new Map();
  // 实例级可注入的超时阈值（毫秒级），默认走模块常量。
  panel.imageTimeouts = timeouts || {
    fetchMs: 500, stallMs: 5000, totalMs: 5000, maxPlatforms: 3, enabled: true,
  };
  panel.settings = {
    imagePlatformId: platforms[0]?.platformId || '',
    imageModel: platforms[0]?.model || '',
    autoModel: true,
    ratioAuto: true,
    resolution: '1K',
    ratio: '自动',
  };
  panel.render = () => { calls.renders += 1; };
  panel.persist = () => {};
  panel.session = () => session;
  panel.platformName = (platformId) => platformId || '未知平台';
  panel.orderedModels = () => platforms.map((item) => ({ ...item }));
  panel.activeAttachments = () => [];
  panel.generationParams = async () => ({
    count, customWidth: 1024, customHeight: 1024, quality: '自动', autoSize: false,
  });
  panel.generationSnapshot = () => ({});
  // 退避等待缩短到 5ms：只压缩等待，不替换轮询逻辑。
  panel.waitForNextPoll = async () => { await new Promise((resolve) => setTimeout(resolve, 5)); };
  // 白盒探针：记录每个 slot 收到的 batchDeadlineAt（用于断言「整批共享同一截止时刻」）。
  const originalRunSlot = panel.runImageSlot.bind(panel);
  panel.runImageSlot = (slot, context) => {
    calls.slotDeadlines.push(Number(context?.batchDeadlineAt) || 0);
    return originalRunSlot(slot, context);
  };
  return { panel, message, session, calls };
}

/**
 * 注入 HTTP 假实现：按平台返回不同响应。
 * 行为：hang（挂死，遵循 signal）/ generating / error / success。
 * DELETE（取消后端任务）会被记录并正常返回。
 */
function installFetch(panel, behaviors) {
  const seen = [];
  panel.fetchImpl = async (url, init = {}) => {
    const method = init.method || "GET";
    const jobId = String(url).split('/').pop();
    if (method === "DELETE") {
      seen.push({ jobId, method });
      panel.__calls?.cancelled?.push(url);
      return { ok: true, status: 200, json: async () => ({}) };
    }
    const body = init.body ? JSON.parse(init.body) : null;
    const platformId = body?.platformId || seen.find((item) => item.jobId === jobId)?.platformId;
    seen.push({ jobId, platformId, method });
    const behavior = behaviors[platformId] || behaviors.default || { kind: 'error' };
    if (behavior.kind === 'hang') {
      // 真实 fetch 会在 signal abort 时 reject —— 这里必须同样尊重 signal，
      // 否则测的就不是「超时后 reject」而是「永远不 settle」。
      return new Promise((_, reject) => {
        const signal = init.signal;
        if (!signal) return;
        if (signal.aborted) { reject(signal.reason); return; }
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    }
    if (behavior.kind === 'generating') {
      return { ok: true, status: 200, json: async () => ({ status: 'generating' }) };
    }
    if (behavior.kind === 'safe-error') {
      // 后端确认上游调用前拒绝，才授权切换；HTTP/网络异常仍不安全。
      return { ok: true, status: 200, json: async () => ({ status: 'error', retrySafe: true, error: behavior.detail || '上游失败' }) };
    }
    if (behavior.kind === 'error') {
      return {
        ok: false,
        status: behavior.status || 500,
        json: async () => ({ detail: behavior.detail || '上游失败' }),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        status: 'success',
        images: [{ url: '/out.png', width: 1024, height: 1024, elapsed: 1200 }],
      }),
    };
  };
  return seen;
}

test('恒返回 generating 的轮询在停滞超时后 reject，并带 IMAGE_GENERATION_FAILED 标记', async () => {
  const { panel, calls } = fixture({
    timeouts: { fetchMs: 1000, stallMs: 120, totalMs: 5000, maxPlatforms: 3, enabled: true },
  });
  const seen = installFetch(panel, { default: { kind: 'generating' } });
  const job = { jobId: 'job-1', created: false, request: { projectId: 'p', platformId: 'p1', model: 'm1' } };
  const error = await panel.pollBackgroundGeneration(job, new AbortController()).then(
    () => null,
    (err) => err,
  );
  assert.ok(error, '停滞后必须 reject');
  assert.equal(error.code, 'IMAGE_GENERATION_FAILED');
  assert.equal(error.imageJobId, 'job-1');
  assert.match(error.reason, /停滞/);
  assert.ok(Number.isFinite(error.elapsedMs));
  assert.ok(seen.length >= 1);
  assert.equal(calls.cancelled.length, 0);
});

test('单次 fetch 挂死时在超时后 reject（不再无限等待）', async () => {
  const { panel } = fixture({
    timeouts: { fetchMs: 80, stallMs: 5000, totalMs: 5000, maxPlatforms: 3, enabled: true },
  });
  installFetch(panel, { default: { kind: 'hang' } });
  // Node 的 AbortSignal.timeout 定时器是 unref 的：不占住事件循环的话，
  // 事件循环会先排空，定时器根本没机会触发（浏览器里页面常驻，不存在这个问题）。
  const keepAlive = setInterval(() => {}, 5);
  try {
    const job = { jobId: 'job-2', created: false, request: { platformId: 'p1', model: 'm1' } };
    const error = await panel.pollBackgroundGeneration(job, new AbortController()).then(
      () => null,
      (err) => err,
    );
    assert.ok(error, '挂死的 fetch 必须在超时后 reject');
    assert.equal(error.code, 'IMAGE_GENERATION_FAILED');
    assert.match(error.reason, /超时/);
  } finally {
    clearInterval(keepAlive);
  }
});

test('首选平台失败后自动切换到下一个平台并成功出图', async () => {
  const { panel, message, calls } = fixture({
    platforms: [{ platformId: 'p1', model: 'm1' }, { platformId: 'p2', model: 'm2' }],
    timeouts: { fetchMs: 500, stallMs: 5000, totalMs: 5000, maxPlatforms: 3, enabled: true },
  });
  panel.__calls = calls;
  const seen = installFetch(panel, {
    p1: { kind: 'safe-error', detail: '平台不可用' },
    p2: { kind: 'success' },
  });
  const result = await panel.generateImages({ prompt: '一只猫' }, { id: 's', messages: [] });
  assert.equal(result.images.length, 1);
  assert.equal(message.images.length, 1);
  assert.equal(result.failed.length, 0);
  // 明确失败的终态任务直接清理登记，无需 DELETE。
  assert.equal(calls.cancelled.length, 0);
  const p1JobId = seen.find((item) => item.method === 'POST' && item.platformId === 'p1')?.jobId;
  const p2JobId = seen.find((item) => item.method === 'POST' && item.platformId === 'p2')?.jobId;
  assert.ok(p1JobId && p2JobId, '必须记录到两个候选各自的 jobId');
  assert.notEqual(p1JobId, p2JobId, '新候选必须使用新 jobId');
  assert.equal(message.backgroundJobs.length, 0);
  assert.equal(panel.backgroundJobs.get('s').size, 0);
  // 切换过程必须留下可观测事件：失败 → 切换 → 成功。
  const types = message.activity.map((event) => event.type);
  assert.deepEqual(types, ['image_model_attempt', 'image_model_failed', 'image_model_switch', 'image_model_selected']);
  // 事件不能带 jobId（否则会被 pollAgentJob 的整段替换冲掉）。
  for (const event of message.activity) assert.equal(event.jobId, undefined);
  // 尝试过的平台顺序：先 p1 再 p2，且每个候选都是新 jobId。
  const platforms = seen.filter((item) => item.method === 'POST').map((item) => item.platformId);
  assert.deepEqual(platforms, ['p1', 'p2']);
  assert.equal(new Set(seen.map((item) => item.jobId)).size, 2);
});

test('切换到第二及第三平台时，执行状态与生成卡片使用当前候选，历史保留旧→新', async () => {
  const oldDocument = globalThis.document;
  globalThis.document = { createElement: element };
  try {
    const candidates = [
      { platformId: 'p1', model: 'm1' },
      { platformId: 'p2', model: 'm2' },
      { platformId: 'p3', model: 'm3' },
    ];
    const { panel, message } = fixture({ platforms: candidates });
    panel.messagesEl = element('div');
    const seen = installFetch(panel, {
      p1: { kind: 'safe-error', detail: '首选失败' },
      p2: { kind: 'safe-error', detail: '第二平台失败' },
      p3: { kind: 'success' },
    });
    const baseFetch = panel.fetchImpl;
    const observed = [];
    // POST 发出时，真实 runImageSlot 已更新占位和活动事件；无需计时等待。
    panel.fetchImpl = async (url, init = {}) => {
      if (init.method === 'POST') {
        const { platformId, model } = JSON.parse(init.body);
        const candidate = { platformId, model };
        const index = candidates.findIndex(item => item.platformId === platformId);
        assert.deepEqual(message.generatingImages[0].model, candidate);
        assert.match(panel.messageStatus(message), new RegExp(`正在用 ${platformId}/${model} 生图（第 1 张）`));
        for (const other of candidates.filter(item => item.platformId !== platformId)) {
          assert.ok(!panel.messageStatus(message).includes(`${other.platformId}/${other.model}`));
        }
        panel.renderMessages();
        const card = findByClass(panel.messagesEl, 'agent-result-generating');
        assert.ok(card);
        assert.equal(card.querySelector('.agent-result-generating-label').textContent, `生成中 · ${platformId} / ${model}`);
        assert.equal(card.title, `生成中 · ${platformId} / ${model}`);
        const status = findByClass(panel.messagesEl, 'agent-message-status');
        assert.equal(status.querySelector('span').textContent, panel.messageStatus(message));
        const event = message.activity.at(-1);
        assert.equal(event.type, index === 0 ? 'image_model_attempt' : 'image_model_switch');
        if (index > 0) {
          assert.equal(event.platformId, candidates[index - 1].platformId);
          assert.equal(event.model, candidates[index - 1].model);
          assert.deepEqual(event.switchTo, candidate);
          const history = panel.renderImageEvent(event).children[0].textContent;
          assert.ok(history.includes(`${candidates[index - 1].platformId} / ${candidates[index - 1].model}`));
          assert.ok(history.includes(`${platformId} / ${model}`));
        }
        observed.push(platformId);
      }
      return baseFetch(url, init);
    };
    const result = await panel.generateImages({ prompt: '一只猫' }, { id: 's', messages: [] });
    assert.equal(result.images.length, 1);
    assert.deepEqual(observed, ['p1', 'p2', 'p3']);
    assert.deepEqual(seen.filter(item => item.method === 'POST').map(item => item.platformId), observed);
    assert.deepEqual(message.activity.filter(event => event.type === 'image_model_switch').map(event => ({
      from: { platformId: event.platformId, model: event.model }, to: event.switchTo,
    })), [
      { from: candidates[0], to: candidates[1] },
      { from: candidates[1], to: candidates[2] },
    ]);
  } finally {
    globalThis.document = oldDocument;
  }
});

for (const terminal of ['success', 'error']) {
  test(`并行生图：图1切换 B 后${terminal === 'success' ? '成功' : '失败'}，状态回到仍在 A 生成的图2，全部结束后清除提示`, async () => {
    const deferred = () => {
      let resolve;
      const promise = new Promise(done => { resolve = done; });
      return { promise, resolve };
    };
    const aReady = deferred(), bReady = deferred();
    const releaseA = deferred(), releaseB = deferred(), firstDone = deferred();
    const { panel, message } = fixture({
      platforms: [{ platformId: 'A', model: 'a' }, { platformId: 'B', model: 'b' }],
      count: 2,
      timeouts: { fetchMs: 5000, stallMs: 5000, totalMs: 10000, maxPlatforms: 3, enabled: true },
    });
    const baseRunSlot = panel.runImageSlot;
    panel.runImageSlot = async (slot, context) => {
      try { return await baseRunSlot(slot, context); }
      finally { if (slot.index === 0) firstDone.resolve(); }
    };
    installFetch(panel, { A: { kind: 'success' }, B: { kind: terminal === 'error' ? 'safe-error' : terminal, detail: 'B 失败' } });
    const baseFetch = panel.fetchImpl;
    let aPosts = 0;
    panel.fetchImpl = async (url, init = {}) => {
      if (init.method === 'POST') {
        const { platformId } = JSON.parse(init.body);
        if (platformId === 'A' && ++aPosts === 1) {
          return { ok: true, status: 200, json: async () => ({ status: 'error', retrySafe: true, error: '图1 A 失败' }) };
        }
        if (platformId === 'A') {
          aReady.resolve();
          await releaseA.promise;
        } else {
          bReady.resolve();
          await releaseB.promise;
        }
      }
      return baseFetch(url, init);
    };
    const running = panel.generateImages({ prompt: '两张图' }, { id: 's', messages: [] });
    try {
      await Promise.all([aReady.promise, bReady.promise]);
      const switchEvent = message.activity.find(event => event.type === 'image_model_switch');
      const secondAttempt = message.activity.find(event => event.type === 'image_model_attempt' && event.index === 1);
      assert.ok(switchEvent && secondAttempt);
      assert.deepEqual(switchEvent.switchTo, { platformId: 'B', model: 'b' });
      assert.notEqual(switchEvent.imageJobId, secondAttempt.imageJobId);
      assert.match(panel.messageStatus(message), /正在用 B\/b 生图（第 1 张）/);
      releaseB.resolve();
      await firstDone.promise;
      const finished = message.activity.find(event =>
        event.type === (terminal === 'success' ? 'image_model_selected' : 'image_model_failed')
        && event.imageJobId === switchEvent.imageJobId);
      assert.ok(finished, 'B 的终态事件必须匹配切换任务 imageJobId');
      assert.equal(message.generatingImages.filter(image => image.status === 'generating').length, 1);
      assert.deepEqual(message.generatingImages.find(image => image.status === 'generating').model, { platformId: 'A', model: 'a' });
      assert.match(panel.messageStatus(message), /正在用 A\/a 生图（第 2 张）/);
      assert.doesNotMatch(panel.messageStatus(message), /B\/b|第 1 张/);
      releaseA.resolve();
      const result = await running;
      assert.equal(result.images.length, terminal === 'success' ? 2 : 1);
      assert.equal(result.failed.length, terminal === 'success' ? 0 : 1);
      assert.ok(message.activity.some(event => event.type === 'image_model_selected' && event.imageJobId === secondAttempt.imageJobId));
      // 保持执行态：即便后续还有其他操作，已结束图片也不应留下生图提示。
      assert.equal(message.status, 'executing');
      assert.match(panel.messageStatus(message), /正在执行/);
      assert.doesNotMatch(panel.messageStatus(message), /正在用|生图|A\/a|B\/b/);
    } finally {
      releaseA.resolve();
      releaseB.resolve();
      await running.catch(() => {});
    }
  });
}

test('自动重试关闭时只尝试首选模型，不切换平台', async () => {
  const { panel } = fixture({
    platforms: [{ platformId: 'p1', model: 'm1' }, { platformId: 'p2', model: 'm2' }],
    timeouts: { fetchMs: 500, stallMs: 5000, totalMs: 5000, maxPlatforms: 3, enabled: true },
  });
  const seen = installFetch(panel, {
    p1: { kind: 'safe-error', detail: '平台不可用' },
    p2: { kind: 'success' },
  });
  panel.settings.autoModel = false;
  panel.orderedModels = () => [{ platformId: 'p1', model: 'm1' }];
  const error = await panel.generateImages({ prompt: '一只猫' }, { id: 's', messages: [] }).then(
    () => null,
    (err) => err,
  );
  assert.ok(error, '首选失败必须报错');
  assert.deepEqual(seen.filter((item) => item.method === 'POST').map((item) => item.platformId), ['p1']);
  assert.match(error.message, /p1/);
});

test('一次生图最多尝试 3 个平台，全部失败才停止并列出每个平台与原因', async () => {
  const { panel, message } = fixture({
    platforms: [
      { platformId: 'p1', model: 'm1' },
      { platformId: 'p2', model: 'm2' },
      { platformId: 'p3', model: 'm3' },
      { platformId: 'p4', model: 'm4' },
      { platformId: 'p5', model: 'm5' },
    ],
    timeouts: { fetchMs: 500, stallMs: 5000, totalMs: 5000, maxPlatforms: 3, enabled: true },
  });
  const seen = installFetch(panel, { default: { kind: 'safe-error', detail: '上游失败' } });
  const error = await panel.generateImages({ prompt: '一只猫' }, { id: 's', messages: [] }).then(
    () => null,
    (err) => err,
  );
  assert.ok(error, '全部失败必须报错');
  assert.equal(seen.filter((item) => item.method === 'POST').length, 3, '最多尝试 3 个平台');
  assert.deepEqual(seen.filter((item) => item.method === 'POST').map((item) => item.platformId), ['p1', 'p2', 'p3']);
  assert.match(error.message, /已尝试 3 个平台/);
  assert.match(error.message, /p1 \/ m1/);
  assert.match(error.message, /p2 \/ m2/);
  assert.match(error.message, /p3 \/ m3/);
  assert.match(error.message, /上游失败/);
  // 失败的图片占位必须立刻变成失败态，并保留平台/模型/原因。
  const placeholder = message.generatingImages?.[0];
  assert.equal(placeholder?.status, 'failed');
  assert.equal(placeholder?.platformId, 'p3');
  assert.deepEqual(placeholder?.model, { platformId: 'p3', model: 'm3' });
  assert.match(placeholder?.error || '', /上游失败/);
  assert.equal(placeholder?.attempts?.length, 3);
});

test('maxPlatforms 可注入：上限改成 2 时只尝试两个平台', async () => {
  const { panel } = fixture({
    platforms: [
      { platformId: 'p1', model: 'm1' },
      { platformId: 'p2', model: 'm2' },
      { platformId: 'p3', model: 'm3' },
    ],
    timeouts: { fetchMs: 500, stallMs: 5000, totalMs: 5000, maxPlatforms: 2, enabled: true },
  });
  const seen = installFetch(panel, { default: { kind: 'safe-error', detail: '上游失败' } });
  await panel.generateImages({ prompt: '一只猫' }, { id: 's', messages: [] }).catch(() => null);
  assert.equal(seen.filter((item) => item.method === 'POST').length, 2);
});

test('批量生图每张图状态独立：成功的立即出图，失败的立即写 failed', async () => {
  const { panel, message } = fixture({
    platforms: [{ platformId: 'p1', model: 'm1' }],
    count: 2,
    timeouts: { fetchMs: 500, stallMs: 5000, totalMs: 5000, maxPlatforms: 3, enabled: true },
  });
  installFetch(panel, { default: { kind: 'success' } });
  let releaseFailure, showSuccess;
  const failureGate = new Promise(resolve => { releaseFailure = resolve; });
  const successShown = new Promise(resolve => { showSuccess = resolve; });
  panel.render = () => { if (message.images.length) showSuccess(); };
  // 让第 2 张图失败：按 POST 次数判定（slot 顺序固定，slot 0 先发 POST）。
  const baseFetch = panel.fetchImpl;
  let posts = 0;
  panel.fetchImpl = async (url, init = {}) => {
    if (init.method === 'POST' && ++posts === 2) {
      await failureGate;
      return { ok: false, status: 500, json: async () => ({ detail: '第二张失败' }) };
    }
    return baseFetch(url, init);
  };
  const running = panel.generateImages({ prompt: '一只猫' }, { id: 's', messages: [] });
  try {
    await successShown;
    assert.equal(message.images.length, 1, '第二张未结算前，第一张立即显示');
    assert.equal(message.generatingImages.length, 1);
    assert.equal(message.generatingImages[0].status, 'generating');
  } finally { releaseFailure(); }
  const result = await running;
  assert.equal(result.images.length, 1);
  assert.equal(result.failed.length, 1);
  assert.equal(result.failed[0].index, 1);
  assert.equal(message.images.length, 1);
  const failed = message.generatingImages?.find((item) => item.status === 'failed');
  assert.ok(failed, '失败张必须留在 generatingImages 里以 failed 状态展示');
  assert.match(failed.error, /第二张失败/);
  assert.equal(message.generatingImages.filter((item) => item.status === 'generating').length, 0);
  assert.equal(posts, 2, '外层截获的第二个 POST 也必须计入');
});

test('用户停止抛 AbortError：不切换平台、不记失败', async () => {
  const { panel, message } = fixture({
    platforms: [{ platformId: 'p1', model: 'm1' }, { platformId: 'p2', model: 'm2' }],
    timeouts: { fetchMs: 500, stallMs: 5000, totalMs: 5000, maxPlatforms: 3, enabled: true },
  });
  const seen = installFetch(panel, { default: { kind: 'generating' } });
  const controller = new AbortController();
  panel.controllers.set('s', controller);
  const running = panel.generateImages({ prompt: '一只猫' }, { id: 's', messages: [] });
  await new Promise((resolve) => setTimeout(resolve, 30));
  controller.abort();
  const error = await running.then(() => null, (err) => err);
  assert.ok(error, '停止后必须 reject');
  assert.equal(error.name, 'AbortError');
  assert.deepEqual(
    [...new Set(seen.filter((item) => item.method === 'POST').map((item) => item.platformId))],
    ['p1'],
    '停止后不得再切换到下一个平台',
  );
  assert.equal((message.generatingImages || []).filter((item) => item.status === 'failed').length, 0);
});

test('候选按 platformId 去重，同一平台的多个模型只算一个平台', async () => {
  const { panel } = fixture({
    platforms: [
      { platformId: 'p1', model: 'm1' },
      { platformId: 'p1', model: 'm2' },
      { platformId: 'p2', model: 'm3' },
    ],
  });
  const candidates = panel.imageCandidates();
  assert.deepEqual(candidates, [
    { platformId: 'p1', model: 'm1' },
    { platformId: 'p2', model: 'm3' },
  ]);
});

test('modelOverride 作为首选插队首位，并受 maxPlatforms 封顶', async () => {
  const { panel } = fixture({
    platforms: [
      { platformId: 'p1', model: 'm1' },
      { platformId: 'p2', model: 'm2' },
      { platformId: 'p3', model: 'm3' },
      { platformId: 'p4', model: 'm4' },
    ],
  });
  const candidates = panel.imageCandidates({ platformId: 'p3', model: 'm3x' });
  assert.equal(candidates.length, 3);
  assert.deepEqual(candidates[0], { platformId: 'p3', model: 'm3x' });
  assert.deepEqual(candidates.map((item) => item.platformId), ['p3', 'p1', 'p2']);
});

test('normalizeAt：秒→毫秒、毫秒原样、非法值降级为 0 且不抛错', () => {
  assert.equal(normalizeAt(1700000002), 1700000002000);
  assert.equal(normalizeAt(1700000001500), 1700000001500);
  assert.equal(normalizeAt(1e11), 1e11, '恰好 1e11 视为毫秒');
  assert.equal(normalizeAt(1e11 - 1), (1e11 - 1) * 1000, '小于 1e11 视为秒');
  for (const invalid of [undefined, null, NaN, 'abc', {}, [], 0, -5]) {
    assert.equal(normalizeAt(invalid), 0, `非法值 ${String(invalid)} 必须降级为 0`);
  }
});

test('planImageCandidates：纯函数，按 platformId 去重并封顶', () => {
  const models = [
    { platformId: 'p1', model: 'm1' },
    { platformId: 'p1', model: 'm1b' },
    { platformId: 'p2', model: 'm2' },
    { platformId: 'p3', model: 'm3' },
    { platformId: 'p4', model: 'm4' },
  ];
  assert.deepEqual(planImageCandidates(models, 3), [
    { platformId: 'p1', model: 'm1' },
    { platformId: 'p2', model: 'm2' },
    { platformId: 'p3', model: 'm3' },
  ]);
  assert.deepEqual(planImageCandidates(models, 2), [
    { platformId: 'p1', model: 'm1' },
    { platformId: 'p2', model: 'm2' },
  ]);
  assert.deepEqual(planImageCandidates([{ platformId: '', model: 'x' }, null, { model: 'y' }], 3), []);
  assert.deepEqual(planImageCandidates(undefined, 3), []);
});

test('buildActivityEntries：纯函数，四类来源归一并按归一化时间正序排序', () => {
  const activity = [
    { type: 'model_attempt', jobId: 'job', at: 1700000002 },
    { type: 'image_model_attempt', kind: 'image', platformId: 'p1', model: 'm1', at: 1700000001500 },
    { type: 'skill_loaded', name: 'skill', skillId: 's1', at: 1700000002500 },
    { type: 'model_selected', jobId: 'job', at: 1700000003 },
    { type: 'operation', operationId: 'op-1', at: 1700000002200 },
  ];
  const toolStep = { dataset: { sortAt: '1700000002200' } };
  const entries = buildActivityEntries(activity, [toolStep], { fallbackSortAt: 0 });
  assert.deepEqual(entries.map((entry) => entry.kind), ['image', 'model', 'tool', 'skill', 'model']);
  assert.deepEqual(entries.map((entry) => entry.sortAt), [
    1700000001500, 1700000002000, 1700000002200, 1700000002500, 1700000003000,
  ]);
  // 未知类型不进入条目（例如本地 operation 活动）。
  assert.equal(entries.filter((entry) => entry.event?.type === 'operation').length, 0);
  // 同值保持原顺序（稳定排序）。
  const same = buildActivityEntries([
    { type: 'model_attempt', at: 1700000002 },
    { type: 'model_selected', at: 1700000002 },
  ], []);
  assert.deepEqual(same.map((entry) => entry.type), ['model_attempt', 'model_selected']);
});

test('buildActivityEntries：非工具步（询问卡片）走独立通道参与混排，且不混入工具步统计', () => {
  const activity = [{ type: 'model_attempt', jobId: 'job', at: 1700000002 }];
  const toolStep = { dataset: { sortAt: '1700000002200' } };
  const questionStep = { dataset: { sortAt: '1700000002300' } };
  const entries = buildActivityEntries(activity, [toolStep], {
    fallbackSortAt: 0,
    nonToolSteps: [questionStep],
  });
  // 询问卡片与工具步同轴混排，kind 相互独立。
  assert.deepEqual(entries.map((entry) => entry.kind), ['model', 'tool', 'question']);
  assert.deepEqual(entries.map((entry) => entry.sortAt), [
    1700000002000, 1700000002200, 1700000002300,
  ]);
  // 工具步条目数量不受询问卡片影响（统计口径由调用方按通道区分）。
  assert.equal(entries.filter((entry) => entry.kind === 'tool').length, 1);
  // 旧调用方式（不传 nonToolSteps）保持可用且结果不变。
  const legacy = buildActivityEntries(activity, [toolStep], { fallbackSortAt: 0 });
  assert.deepEqual(legacy.map((entry) => entry.kind), ['model', 'tool']);
  // nonToolSteps 缺省时不得报错，也不得凭空多出条目。
  assert.equal(buildActivityEntries(activity, [toolStep]).length, 2);
});

test('模型请求记录不聚合：文本/生图/技能/工具逐条独立，并按时间正序混排', async () => {
  const old = globalThis.document;
  globalThis.document = { createElement: element };
  try {
    const { panel, message } = fixture();
    panel.messagesEl = element('div');
    message.status = 'complete';
    message.operations = [{ operationId: 'op-1', tool: 'create_node', args: {} }];
    message.results = [{ operationId: 'op-1', tool: 'create_node', success: true, elapsedMs: 10 }];
    message.activity = [
      // 后端事件用「秒」（epoch 秒），前端本地事件用「毫秒」（epoch 毫秒）——混排必须按归一化后的时间排序。
      { type: 'model_attempt', jobId: 'job', at: 1700000002 },
      { type: 'image_model_attempt', kind: 'image', platformId: 'p1', model: 'm1', at: 1700000001500 },
      { type: 'operation', operationId: 'op-1', at: 1700000002200 },
      { type: 'skill_loaded', name: 'skill', skillId: 's1', version: '1', at: 1700000002500 },
      { type: 'model_selected', jobId: 'job', at: 1700000003, elapsedMs: 1000 },
    ];
    panel.renderMessages();
    const item = panel.messagesEl.children[0];
    const records = findByClass(item, 'agent-execution-records');
    assert.ok(records, '必须存在执行记录容器');
    const summaries = records.children.map((child) => child.children[0].textContent);
    // 每条一个独立条目：文本模型 2 条 + 生图 1 条 + 技能 1 条 + 工具步骤 1 条 = 5 条。
    assert.equal(records.children.length, 5);
    // 不再存在「模型请求记录」聚合容器。
    assert.ok(!summaries.some((text) => text.includes('模型请求记录')));
    // 顺序按归一化后的时间：1700000001500 → 1700000002000 → 1700000002200 → 1700000002500 → 1700000003000。
    assert.match(summaries[0], /正在使用 p1 \/ m1 生成图片/);
    assert.match(summaries[1], /正在调用模型/);
    assert.match(summaries[2], /创建节点/);
    assert.match(summaries[3], /技能加载完成/);
    assert.match(summaries[4], /模型响应成功/);
  } finally {
    globalThis.document = old;
  }
});

test('生图事件带 kind=image 且不带 jobId，文本模型统计不受污染', async () => {
  const { panel, message } = fixture();
  panel.pushImageActivity(message, 'image_model_attempt', {
    platformId: 'p1', model: 'm1', imageJobId: 'job-x', index: 0, attempt: 1,
  });
  assert.equal(message.activity.length, 1);
  const event = message.activity[0];
  assert.equal(event.kind, 'image');
  assert.equal(event.jobId, undefined);
  assert.equal(event.imageJobId, 'job-x');
  // 文本模型的请求次数统计只看 model_attempt，生图事件不参与。
  assert.equal(message.activity.filter((item) => item.type === 'model_attempt').length, 0);
});

test('活动事件条数有上界，且不裁剪带 jobId 的服务端事件', () => {
  const { panel, message } = fixture();
  message.activity = [{ type: 'model_attempt', jobId: 'job', at: 1 }];
  for (let index = 0; index < 400; index += 1) {
    panel.pushImageActivity(message, 'image_model_attempt', {
      platformId: 'p1', model: 'm1', index, attempt: 1,
    });
  }
  assert.ok(message.activity.length <= 200, `活动事件必须收敛到上界，实际 ${message.activity.length}`);
  assert.equal(message.activity.filter((item) => item.jobId).length, 1, '服务端事件不能被裁掉');
});

test('超时参数默认值取模块常量，实例覆盖优先且每次调用都重新读取', () => {
  const { panel } = fixture();
  delete panel.imageTimeouts;
  const defaults = panel.resolveImageTimeouts();
  assert.equal(defaults.fetchMs, IMAGE_TIMEOUT_PARAMS.fetchMs);
  assert.equal(defaults.stallMs, IMAGE_TIMEOUT_PARAMS.stallMs);
  assert.equal(defaults.totalMs, IMAGE_TIMEOUT_PARAMS.totalMs);
  assert.equal(defaults.maxPlatforms, IMAGE_TIMEOUT_PARAMS.maxPlatforms);
  assert.equal(defaults.enabled, IMAGE_TIMEOUT_PARAMS.enabled);
  panel.imageTimeouts = { fetchMs: 50, stallMs: 200, totalMs: 1000, maxPlatforms: 2, enabled: true };
  const injected = panel.resolveImageTimeouts();
  assert.equal(injected.fetchMs, 50);
  assert.equal(injected.stallMs, 200);
  assert.equal(injected.totalMs, 1000);
  assert.equal(injected.maxPlatforms, 2);
  // 覆盖是运行期的：改一次立即生效，不在模块加载时固化。
  panel.imageTimeouts = { fetchMs: 77 };
  assert.equal(panel.resolveImageTimeouts().fetchMs, 77);
  assert.equal(panel.resolveImageTimeouts().stallMs, IMAGE_TIMEOUT_PARAMS.stallMs);
});

// ═══════════════ D1：整批共享 4min 总上限 ═══════════════
test('D1 批量 count=4 全部挂起时，整批在 totalMs 内终止（不是 4×totalMs）', async () => {
  const { panel, calls } = fixture({
    platforms: [{ platformId: 'p1', model: 'm1' }],
    count: 4,
    timeouts: { fetchMs: 60000, stallMs: 60000, totalMs: 200, maxPlatforms: 3, enabled: true },
  });
  // **错峰启动**：让第 2 个 slot 延迟 150ms 才开始（模拟「某些 slot 起步较晚」的真实情形）。
  // 两种实现在这里才会显出差别：
  //   整批共享 → slot1 用的是**批次起始**的截止时刻(≈200ms)，整批 elapsed ≈205ms；
  //   每张各算 → slot1 的截止 = 自身启动(150ms)+200 = 350ms，整批 elapsed ≈355ms（用例会红）。
  // 注意：必须延迟 slot 的**启动**（runImageSlot 调用），延迟 fetch 是无效的 ——
  // 两种实现的 deadlineAt 都是在 runImageSlot 入口算的。
  const baseRunSlot = panel.runImageSlot;
  let dispatch = 0;
  panel.runImageSlot = (slot, context) => {
    dispatch += 1;
    if (dispatch === 2) {
      return new Promise((resolve) => setTimeout(() => resolve(baseRunSlot(slot, context)), 150));
    }
    return baseRunSlot(slot, context);
  };
  panel.fetchImpl = async (url, init = {}) => {
    if (init.method === 'DELETE') return { ok: true, status: 200, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ status: 'generating' }) };
  };
  const started = Date.now();
  const error = await panel.generateImages({ prompt: '一只猫' }, { id: 's', messages: [] }).then(
    () => null,
    (err) => err,
  );
  const elapsed = Date.now() - started;
  assert.ok(error, '整批必须以失败结束');
  assert.ok(elapsed < 300, `整批必须在 totalMs 内结束，实际 ${elapsed}ms（每张各算会是 ≈350ms）`);
  assert.match(error.message, /整次生图超时/, '终止原因必须可辨识为「整次生图超时」');
  // 白盒：4 个 slot 收到的必须是**同一个**截止时刻。
  assert.equal(calls.slotDeadlines.length, 4, '应当记录到 4 个 slot 的截止时刻');
  assert.ok(calls.slotDeadlines.every((value) => value > 0), '每个 slot 都必须拿到有效的截止时刻');
  assert.equal(new Set(calls.slotDeadlines).size, 1, '所有 slot 必须共享同一个 batchDeadlineAt');
});

// ═══════════════ D3：裁剪必须保住「生图失败」证据 ═══════════════
test('D3 活动事件超界时，生图失败事件仍然保留', () => {
  const { panel, message } = fixture();
  message.activity = [{ type: 'model_attempt', jobId: 'job', at: 1 }];
  for (let index = 0; index < 400; index += 1) {
    panel.pushImageActivity(message, 'image_model_attempt', {
      platformId: 'p1', model: 'm1', index, attempt: 1,
    });
    if (index < 40) {
      panel.pushImageActivity(message, 'image_model_failed', {
        platformId: 'p1', model: 'm1', index, attempt: 1, reason: `失败${index}`,
      });
    }
  }
  const failures = message.activity.filter((item) => item.type === 'image_model_failed');
  const attempts = message.activity.filter((item) => item.type === 'image_model_attempt');
  // 失败证据永不裁剪：全部保留，且仍带失败原因。
  assert.equal(failures.length, 40, '生图失败事件不得被裁掉');
  assert.ok(
    failures.some((item) => String(item.reason || '').includes('失败')),
    '保留下来的失败事件必须仍带失败原因',
  );
  // 非失败类事件按 切换 > 尝试 > 成功 的优先级被裁掉，尝试类先被裁。
  assert.ok(attempts.length < 400, `尝试类事件必须被裁剪，实际剩 ${attempts.length}`);
  // 服务端事件（带 jobId）只在「其余都裁不动」时才作为最后手段被裁 —— 这里应当保住。
  assert.equal(message.activity.filter((item) => item.jobId).length, 1, '服务端事件不能被裁掉');
});

// ═══════════════ D4：应急回滚开关与总上限优先级 ═══════════════
test('D4① enabled=false 时不超时、不切换、无 DELETE，轮询持续', async () => {
  const { panel, calls } = fixture({
    platforms: [{ platformId: 'p1', model: 'm1' }, { platformId: 'p2', model: 'm2' }],
    timeouts: { fetchMs: 50, stallMs: 50, totalMs: 50, maxPlatforms: 3, enabled: false },
  });
  panel.__calls = calls;
  const seen = installFetch(panel, { default: { kind: 'generating' } });
  const controller = new AbortController();
  panel.controllers.set('s', controller);
  let settled = false;
  const running = panel.generateImages({ prompt: '一只猫' }, { id: 's', messages: [] });
  running.then(() => { settled = true; }, () => { settled = true; });
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(settled, false, '关闭超时开关后轮询必须持续，不能自行失败');
  assert.ok(seen.length >= 2, '轮询必须继续请求');
  assert.equal(calls.cancelled.length, 0, '不得发出 DELETE（没有失败就没有切换）');
  assert.equal(seen.filter((item) => item.method === 'POST').length, 1, '不得切换到第二个平台');
  controller.abort();
  const error = await running.then(() => null, (err) => err);
  assert.equal(error.name, 'AbortError');
});

test('D4② totalMs 到期时报「整次生图超时」而不是「停滞」', async () => {
  const { panel } = fixture({
    platforms: [{ platformId: 'p1', model: 'm1' }],
    timeouts: { fetchMs: 60000, stallMs: 60000, totalMs: 200, maxPlatforms: 3, enabled: true },
  });
  installFetch(panel, { default: { kind: 'generating' } });
  const error = await panel.generateImages({ prompt: '一只猫' }, { id: 's', messages: [] }).then(
    () => null,
    (err) => err,
  );
  assert.ok(error, '总上限到期必须失败');
  assert.match(error.message, /整次生图超时/);
  assert.doesNotMatch(error.message, /停滞/);
});

// ═══════════════ D5：停滞以「最后一次有进展」为基准 ═══════════════
test('D5 停滞判定以最后一次有进展为基准，而非首次轮询', async () => {
  const { panel } = fixture({
    timeouts: { fetchMs: 60000, stallMs: 150, totalMs: 60000, maxPlatforms: 3, enabled: true },
  });
  let calls = 0;
  panel.fetchImpl = async () => {
    calls += 1;
    if (calls === 2) {
      // 第二次请求延迟 200ms 才返回「有进展」。
      // 若停滞从首次轮询起算（150ms），就会在这次进展到达之前误判停滞。
      await new Promise((resolve) => setTimeout(resolve, 200));
      return {
        ok: true,
        status: 200,
        json: async () => ({ status: 'generating', images: [{ url: '/progress.png' }] }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ status: 'generating' }) };
  };
  const error = await panel.pollBackgroundGeneration(
    { jobId: 'j', created: false, request: { projectId: 'p' } },
    new AbortController(),
  ).then(() => null, (err) => err);
  assert.ok(error, '无后续进展时必须停滞失败');
  assert.match(error.reason, /停滞/);
  assert.ok(
    error.elapsedMs >= 300,
    `停滞必须从最后一次有进展（约 205ms）起算 150ms，实际 elapsedMs=${error.elapsedMs}`,
  );
});

// ═══════════════ D6：未知结果不得切换，迟到结果不得写入 ═══════════════
test('D6 超时保留原任务且不切换，迟到成功结果不得写入', async () => {
  const { panel, message } = fixture({
    platforms: [{ platformId: 'p1', model: 'm1' }, { platformId: 'p2', model: 'm2' }],
    timeouts: { fetchMs: 80, stallMs: 5000, totalMs: 5000, maxPlatforms: 3, enabled: true },
  });
  let releaseLate;
  const late = new Promise((resolve) => { releaseLate = resolve; });
  let posts = 0;
  const jobIds = [];
  panel.fetchImpl = async (url, init = {}) => {
    if (init.method === 'DELETE') return { ok: true, status: 200, json: async () => ({}) };
    if (init.method === 'POST') {
      posts += 1;
      jobIds.push(String(url).split('/').pop());
      if (posts === 1) {
        // p1 的响应无视 abort，直到本地超时结束后才送达。
        await late;
        return {
          ok: true,
          status: 200,
          json: async () => ({ status: 'success', images: [{ url: '/late.png', width: 1, height: 1 }] }),
        };
      }
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ status: 'success', images: [{ url: '/ok.png', width: 1, height: 1 }] }),
    };
  };
  await assert.rejects(panel.generateImages({ prompt: '一只猫' }, { id: 's', messages: [] }), /请求超时/);
  assert.equal(posts, 1, '超时不能授权第二次 POST');
  assert.equal(message.images.length, 0);
  assert.equal(message.backgroundJobs[0].jobId, jobIds[0]);
  const placeholder = structuredClone(message.generatingImages[0]);
  // 原任务的迟到结果到达：不得写图、不得覆盖占位、不得多出「已完成」事件。
  releaseLate();
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(message.images.length, 0, '迟到结果不得写入 message.images');
  assert.deepEqual(message.generatingImages[0], placeholder);
  assert.ok(!message.images.some((image) => image.url === '/late.png'), '迟到结果不得出现在画廊');
  assert.equal(message.activity.filter((item) => item.type === 'image_model_selected').length, 0, '迟到结果不得登记成功');
  assert.ok(!message.activity.some((item) => String(item.reason || '').includes('late.png')), '迟到结果不得产生文案');
  // 结果未知，必须保留同一 job，后续只能 GET 核对。
  assert.deepEqual(message.backgroundJobs.map(job => job.jobId), jobIds);
  assert.deepEqual([...panel.backgroundJobs.get('s')].map(job => job.jobId), jobIds);
});

// ═══════════════ D8：批量逐张即时结算 ═══════════════
test('D8 批量逐张即时：slot1 已失败时 slot0 仍在进行中', async () => {
  const { panel, message } = fixture({
    platforms: [{ platformId: 'p1', model: 'm1' }],
    count: 2,
    timeouts: { fetchMs: 60000, stallMs: 60000, totalMs: 60000, maxPlatforms: 3, enabled: true },
  });
  let releaseSlow;
  const slow = new Promise((resolve) => { releaseSlow = resolve; });
  let posts = 0;
  panel.fetchImpl = async (url, init = {}) => {
    if (init.method === 'DELETE') return { ok: true, status: 200, json: async () => ({}) };
    if (init.method === 'POST') {
      posts += 1;
      if (posts === 1) {
        // slot0 慢：由测试控制完成时机。
        await slow;
        return {
          ok: true,
          status: 200,
          json: async () => ({ status: 'success', images: [{ url: '/slow.png', width: 1, height: 1 }] }),
        };
      }
    }
    // slot1 立即失败。
    return { ok: false, status: 500, json: async () => ({ detail: '第二张失败' }) };
  };
  const running = panel.generateImages({ prompt: '一只猫' }, { id: 's', messages: [] });
  await new Promise((resolve) => setTimeout(resolve, 40));
  // 此刻 slot0 还没结束，但 slot1 必须已经结算为 failed（逐张即时，而非整批统一结算）。
  const states = (message.generatingImages || []).map((item) => item.status);
  assert.equal(states.length, 2, '两个占位都必须在场');
  assert.equal(states[0], 'generating', 'slot0 仍在进行中');
  assert.equal(states[1], 'failed', 'slot1 必须已经即时结算为 failed');
  assert.match(
    message.generatingImages[1].error || '',
    /第二张失败/,
    '失败占位必须带失败原因',
  );
  assert.equal(message.images.length, 0, '此时还不该有成功图片');
  releaseSlow();
  await running;
  assert.equal(message.images.length, 1);
  assert.equal(message.images[0].url, '/slow.png');
});

// ═══════════════ D12：DELETE 告警；未知生成结果不切换 ═══════════════
// 【本用例不可并行】它会临时替换全局 console.warn 来捕获告警。
// node:test 同一文件内的用例默认串行执行，当前无风险；
// 但若将来把这个文件改成并行运行（或把该逻辑抽到共享 helper），必须改为按用例隔离注入，
// 否则并行用例会互相污染告警捕获。
test('D12 DELETE 500/网络异常只告警不 reject、404 静默；未知生成结果不 fallback', async () => {
  for (const mode of ['http-500', 'throw', 'http-404']) {
    const { panel, message } = fixture({
      platforms: [{ platformId: 'p1', model: 'm1' }, { platformId: 'p2', model: 'm2' }],
      timeouts: { fetchMs: 500, stallMs: 5000, totalMs: 5000, maxPlatforms: 3, enabled: true },
    });
    const warnings = [];
    const originalWarn = console.warn;
    console.warn = (...args) => { warnings.push(args.map((item) => String(item)).join(' ')); };
    let posts = 0;
    try {
      panel.fetchImpl = async (url, init = {}) => {
        if (init.method === 'DELETE') {
          // 取消后端任务失败：要么返回 5xx，要么请求本身抛异常。
          if (mode === 'http-500') return { ok: false, status: 500, json: async () => ({}) };
          if (mode === 'throw') throw new Error('DELETE 网络失败');
          return { ok: false, status: 404 };
        }
        if (init.method === 'POST') {
          posts += 1;
          if (posts === 1) return { ok: false, status: 500, json: async () => ({ detail: '平台不可用' }) };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ status: 'success', images: [{ url: '/ok.png', width: 1, height: 1 }] }),
        };
      };
      const url = '/api/generate/image/jobs/original';
      await assert.doesNotReject(panel.cancelJobRequest(url, '图片任务'));
      assert.equal(warnings.length, mode === 'http-404' ? 0 : 1);
      if (mode !== 'http-404') assert.match(warnings[0], /取消失败|取消请求失败/);
      await assert.rejects(panel.generateImages({ prompt: '一只猫' }, { id: 's', messages: [] }), /平台不可用/);
      assert.equal(posts, 1, `${mode}: 生成结果未知不能授权第二个平台`);
      assert.equal(message.images.length, 0);
      assert.equal(message.backgroundJobs.length, 1, '不明确的生成结果仍保留原任务');
      assert.ok(!message.activity.some(event => event.type === 'image_model_switch'));
    } finally {
      console.warn = originalWarn;
    }
  }
});

// ═══════════════ N2：活动事件的绝对硬上限 ═══════════════
test('N2 活动事件有绝对硬上限：远超上限时强制裁掉最老的失败事件', () => {
  const { panel, message } = fixture();
  // 直接灌入远超硬上限的失败事件再裁一次（避免上千次 push 带来的 O(n²) 开销；
  // 被测的是裁剪逻辑本身，不是 push 路径）。
  message.activity = Array.from({ length: 1300 }, (_, index) => ({
    type: 'image_model_failed', kind: 'image', platformId: 'p1', model: 'm1',
    reason: `失败${index}`, at: 1700000000 + index,
  }));
  panel.trimActivity(message);
  assert.ok(message.activity.length <= 1000, `必须收敛到绝对硬上限，实际 ${message.activity.length}`);
  // 保留的应是最新的失败事件（最老的被强制裁掉）。
  assert.equal(message.activity.at(-1).reason, '失败1299');
  assert.equal(message.activity.filter((item) => item.type === 'image_model_failed').length, 1000);
});

// ═══════════════ VF-01：超时 → 保留原任务 → GET 恢复 ═══════════════
test('VF-01 fetch 超时仅一次 POST，恢复仅 GET 同一 job 并出图', async () => {
  const { panel, message } = fixture({
    platforms: [{ platformId: 'p1', model: 'm1' }, { platformId: 'p2', model: 'm2' }],
    timeouts: { fetchMs: 60, stallMs: 5000, totalMs: 5000, maxPlatforms: 3, enabled: true },
  });
  const requests = [];
  panel.fetchImpl = async (url, init = {}) => {
    requests.push({ url, method: init.method });
    if (init.method === 'POST') return new Promise(() => {});
    assert.equal(init.method, 'GET', '恢复不得 POST/DELETE');
    return { ok: true, status: 200, json: async () => ({ status: 'success', images: [{ url: '/ok.png', width: 1, height: 1 }] }) };
  };
  await assert.rejects(panel.generateImages({ prompt: '一只猫' }, { id: 's', messages: [] }), /请求超时/);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].method, 'POST');
  assert.equal(message.images.length, 0);
  assert.equal(message.backgroundJobs.length, 1);
  const saved = JSON.parse(JSON.stringify(message.backgroundJobs[0]));
  assert.equal(requests[0].url, `/api/generate/image/jobs/${saved.jobId}`);
  assert.deepEqual([...panel.backgroundJobs.get('s')].map(job => job.jobId), [saved.jobId]);
  assert.deepEqual(message.activity.map(event => event.type), ['image_model_attempt']);
  // 模拟刷新后的持久化数据，走真实恢复入口而非手动重新创建任务。
  message.backgroundJobs = [saved];
  panel.state.nodeManager.nodes = new Map();
  panel.startExecutionClock = panel.stopExecutionClock = () => {};
  let finishRecovery;
  const recovered = new Promise(resolve => { finishRecovery = resolve; });
  panel.render = () => {
    if (message.status !== 'executing' && !panel.resumingMessages.has(message.id)) finishRecovery();
  };
  panel.resumeTasks();
  await recovered;
  assert.equal(message.status, 'complete');
  assert.equal(message.images.length, 1);
  assert.equal(message.images[0].url, '/ok.png');
  assert.deepEqual(requests, [
    { url: `/api/generate/image/jobs/${saved.jobId}`, method: 'POST' },
    { url: `/api/generate/image/jobs/${saved.jobId}`, method: 'GET' },
  ]);
});

// ═══════════════ VF-09：非安全错误禁止切换 ═══════════════
test('VF-09 HTTP/空结果/网络/JSON 错误不 fallback，未知任务保留', async () => {
  const cases = [
    { label: 'HTTP 502', kind: 'error', status: 502, detail: 'Bad Gateway' },
    { label: 'HTTP 429', kind: 'error', status: 429, detail: 'Too Many Requests' },
    { label: 'HTTP 401', kind: 'error', status: 401, detail: 'Unauthorized' },
    { label: '空结果(200 + images:[])', kind: 'empty' },
    { label: 'fetch 直接 reject', kind: 'reject' },
    { label: 'JSON 解析失败', kind: 'bad-json' },
    { label: 'error 未授权', kind: 'terminal-error' },
    { label: 'error retrySafe=false', kind: 'terminal-error', retrySafe: false },
    { label: 'error retrySafe 字符串', kind: 'terminal-error', retrySafe: 'true' },
  ];
  for (const item of cases) {
    const { panel, message } = fixture({
      platforms: [{ platformId: 'p1', model: 'm1' }, { platformId: 'p2', model: 'm2' }],
      timeouts: { fetchMs: 500, stallMs: 5000, totalMs: 5000, maxPlatforms: 3, enabled: true },
    });
    let posts = 0;
    panel.fetchImpl = async (url, init = {}) => {
      if (init.method === 'DELETE') return { ok: true, status: 200, json: async () => ({}) };
      if (init.method === 'POST') {
        posts += 1;
        if (posts === 1) {
          if (item.kind === 'reject') throw new Error('网络异常');
          if (item.kind === 'bad-json') {
            return { ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token'); } };
          }
          if (item.kind === 'terminal-error') {
            return { ok: true, status: 200, json: async () => ({ status: 'error', retrySafe: item.retrySafe, error: '上游结果不安全' }) };
          }
          if (item.kind === 'empty') {
            return { ok: true, status: 200, json: async () => ({ status: 'success', images: [] }) };
          }
          return { ok: false, status: item.status, json: async () => ({ detail: item.detail }) };
        }
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ status: 'success', images: [{ url: '/ok.png', width: 1, height: 1 }] }),
      };
    };
    await assert.rejects(panel.generateImages({ prompt: '一只猫' }, { id: 's', messages: [] }), /图片生成失败/);
    assert.equal(posts, 1, `${item.label}: 不得切换到下一个平台`);
    assert.equal(message.images.length, 0, `${item.label}: 不得写入图片`);
    assert.equal(message.generatingImages[0].status, 'failed');
    assert.deepEqual(message.activity.map(event => event.type), ['image_model_attempt']);
    const unknown = true; // No case carries explicit failure evidence; even empty success needs original-ID verification.
    assert.equal(message.backgroundJobs.length, unknown ? 1 : 0, `${item.label}: 未知任务保留，已知空 success 清理`);
    assert.equal(panel.backgroundJobs.get('s').size, unknown ? 1 : 0);
  }
});

// ═══════════════ VF-33：工具次数统计不被虚增 ═══════════════
test('VF-33 工具次数统计只算真实工具步数，不被模型/技能/生图条目虚增', () => {
  const old = globalThis.document;
  globalThis.document = { createElement: element };
  try {
    const { panel, message } = fixture();
    panel.messagesEl = element('div');
    message.status = 'complete';
    message.operations = [
      { operationId: 'op-1', tool: 'create_node', args: {} },
      { operationId: 'op-2', tool: 'update_node', args: {} },
    ];
    message.results = [
      { operationId: 'op-1', tool: 'create_node', success: true, elapsedMs: 10 },
      { operationId: 'op-2', tool: 'update_node', success: true, elapsedMs: 10 },
    ];
    // 混入模型 / 技能 / 生图条目：都不该被算成「工具调用」。
    message.activity = [
      { type: 'model_attempt', jobId: 'job', at: 1700000002 },
      { type: 'model_selected', jobId: 'job', at: 1700000003, elapsedMs: 1000 },
      { type: 'image_model_attempt', kind: 'image', platformId: 'p1', model: 'm1', at: 1700000001500 },
      { type: 'image_model_selected', kind: 'image', platformId: 'p1', model: 'm1', at: 1700000001600 },
      { type: 'skill_loaded', name: 'skill', skillId: 's1', at: 1700000002500 },
    ];
    panel.renderMessages();
    const item = panel.messagesEl.children[0];
    const history = findByClass(item, 'agent-execution-history');
    assert.ok(history, '完成态必须折叠成 agent-execution-history');
    const summary = history.children[0].textContent;
    assert.match(summary, /2 次工具调用/, `工具次数必须是真实工具步数，实际 summary=${summary}`);
    assert.match(summary, /1 次模型请求/, '模型请求次数只统计 model_attempt');
    assert.doesNotMatch(summary, /[3-9] 次工具调用/, `工具次数不得被其它条目虚增，实际 summary=${summary}`);
  } finally {
    globalThis.document = old;
  }
});

// ═══════════════ VF-32：「已完成」判定 ═══════════════
test('VF-32 results 有失败项 或 存在 open 的失败工具步时都不折叠', () => {
  const old = globalThis.document;
  globalThis.document = { createElement: element };
  try {
    // (a) results 里有一项 success=false → 不得折叠成「已完成」。
    const failed = fixture();
    failed.panel.messagesEl = element('div');
    failed.message.status = 'complete';
    failed.message.operations = [{ operationId: 'op-1', tool: 'create_node', args: {} }];
    failed.message.results = [{ operationId: 'op-1', tool: 'create_node', success: false, elapsedMs: 10 }];
    failed.panel.renderMessages();
    const failedItem = failed.panel.messagesEl.children[0];
    assert.equal(
      findByClass(failedItem, 'agent-execution-history'),
      null,
      '有失败结果时不得折叠成「已完成」',
    );
    assert.ok(findByClass(failedItem, 'agent-execution-records'), '必须仍有执行记录容器');

    // (b) 工具步存在 open（未确认/失败）项 → 同样不得折叠。
    const open = fixture();
    open.panel.messagesEl = element('div');
    open.message.status = 'complete';
    open.message.operations = [{ operationId: 'op-1', tool: 'create_node', args: {} }];
    open.message.results = [];   // 结果缺失 → 该步「结果未确认」→ step.open = true
    open.panel.renderMessages();
    const openItem = open.panel.messagesEl.children[0];
    assert.equal(
      findByClass(openItem, 'agent-execution-history'),
      null,
      '存在 open 的失败工具步时不得误判为已完成',
    );
    assert.ok(findByClass(openItem, 'agent-execution-records'), '必须仍有执行记录容器');
  } finally {
    globalThis.document = old;
  }
});

// ═══════════════ N3：用户 abort 优先于超时判定 ═══════════════
test('N3 用户 abort 与超时同刻发生：判定为「已停止」，不切换平台', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const posted = Promise.withResolvers();
  const { panel, calls } = fixture({
    platforms: [{ platformId: 'p1', model: 'm1' }, { platformId: 'p2', model: 'm2' }],
    timeouts: { fetchMs: 60, stallMs: 5000, totalMs: 5000, maxPlatforms: 3, enabled: true },
  });
  panel.__calls = calls;
  const controller = new AbortController();
  panel.controllers.set('s', controller);
  let posts = 0;
  panel.fetchImpl = async (url, init = {}) => {
    if (init.method === 'DELETE') {
      calls.cancelled.push(url);
      return { ok: true, status: 200, json: async () => ({}) };
    }
    if (init.method === 'POST') {
      posts += 1;
      posted.resolve();
      // 挂死且不理会 abort signal —— 只能靠硬超时竞速淘汰。
      return new Promise(() => {});
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ status: 'success', images: [{ url: '/ok.png', width: 1, height: 1 }] }),
    };
  };
  const running = panel.generateImages({ prompt: '一只猫' }, { id: 's', messages: [] });
  // 在超时（60ms）之前一点点 abort：竞速最终由超时赢下，
  // 但用户已停止 → 必须判定为 AbortError，而不是「可切换的超时失败」。
  await posted.promise;
  t.mock.timers.tick(50);
  controller.abort();
  t.mock.timers.tick(10);
  const error = await running.then(() => null, (err) => err);
  assert.ok(error, '必须以错误结束');
  assert.equal(error.name, 'AbortError', '用户已停止时必须抛 AbortError，而不是超时错误');
  assert.equal(posts, 1, '用户停止后不得再切换到下一个平台');
  // 关键判据：用户已停止时不得把这次超时当成「可切换的失败」——
  // 既不能发 DELETE 取消旧 job，也不能写一条 image_model_failed 事件。
  assert.equal(calls.cancelled.length, 0, '用户停止后不得发出取消旧 job 的 DELETE');
  assert.equal(
    panel.state.agentSessions[0].messages[0].activity.filter((item) => item.type === 'image_model_failed').length,
    0,
    '用户停止后不得写入 image_model_failed 事件',
  );
});

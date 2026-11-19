import test from 'node:test';
import assert from 'node:assert/strict';
import { AgentPanel, normalizeAt } from '../src/AgentPanel.js';

globalThis.window ||= {};

/**
 * 轻量 DOM（思路同 agent-skills.test.js / agent-execution.test.js）：
 * 只提供被测渲染路径真正用到的成员，不替换任何被测逻辑。
 */
class Element {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parentElement = null;
    this.dataset = {};
    this.attributes = {};
    this.listeners = {};
    this.style = {};
    this.value = '';
    this.className = '';
    this.content = '';
    this.html = '';
    this.hidden = false;
    this.open = false;
    this.disabled = false;
    this.checked = false;
    this.scrollTop = 0;
    this.scrollHeight = 0;
  }
  get classList() {
    return {
      contains: (name) => String(this.className || '').split(' ').includes(name),
      // renderModelEvent adds its classification without replacing step classes.
      add: (...names) => {
        this.className = [...new Set([...String(this.className || '').split(/\s+/).filter(Boolean), ...names])].join(' ');
      },
      remove() {},
      toggle() {},
    };
  }
  get childElementCount() { return this.children.length; }
  get firstChild() { return this.children[0] || null; }
  get textContent() {
    return (this.content || '') + this.children.map((child) => child.textContent).join('');
  }
  set textContent(value) { this.content = String(value); this.children = []; }
  set innerHTML(html) {
    this.html = String(html);
    this.children = [];
    this.content = '';
    const stack = [this];
    for (const token of this.html.match(/<[^>]+>|[^<]+/g) || []) {
      if (token.startsWith('</')) { if (stack.length > 1) stack.pop(); continue; }
      if (!token.startsWith('<')) { stack.at(-1).content = (stack.at(-1).content || '') + token; continue; }
      const tag = token.match(/^<([\w-]+)/)?.[1];
      if (!tag) continue;
      const node = new Element(tag);
      for (const match of token.matchAll(/([\w-]+)="([^"]*)"/g)) node.setAttribute(match[1], match[2]);
      stack.at(-1).appendChild(node);
      if (!['input', 'img', 'br'].includes(tag) && !token.endsWith('/>')) stack.push(node);
    }
  }
  get innerHTML() { return this.html; }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
    if (name === 'class') this.className = value;
    if (name === 'hidden') this.hidden = true;
    if (name.startsWith('data-')) {
      this.dataset[name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = value;
    }
  }
  getAttribute(name) { return this.attributes[name]; }
  matches(selector) {
    return String(selector).split(',').some((raw) => {
      const part = raw.trim();
      if (!part) return false;
      // 拆成「标签名 + 若干条件」：支持 tag / .class / [attr] / [attr="value"] 的组合。
      const tokens = part.match(/^[a-zA-Z][\w-]*|\.[\w-]+|\[[^\]]+\]/g) || [];
      if (!tokens.length) return false;
      return tokens.every((token) => {
        if (token === '*') return true;
        if (token.startsWith('.')) return this.classList.contains(token.slice(1));
        if (token.startsWith('[')) {
          const parsed = token.slice(1, -1).match(/^([\w-]+)(?:=["']?([^"']*)["']?)?$/);
          if (!parsed) return false;
          const key = parsed[1].replace(/^data-/, '').replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
          const value = parsed[1].startsWith('data-') ? this.dataset[key] : this.getAttribute(parsed[1]);
          return parsed[2] === undefined ? value !== undefined : value === parsed[2];
        }
        return this.tagName === token.toUpperCase();
      });
    });
  }
  closest(selector) { return this.matches(selector) ? this : this.parentElement?.closest(selector) || null; }
  contains(node) { return node === this || this.children.some((child) => child.contains(node)); }
  append(...items) { for (const item of items) { item.parentElement = this; this.children.push(item); } }
  appendChild(item) { this.append(item); return item; }
  replaceChildren(...items) { this.children = []; this.content = ''; this.append(...items); }
  insertBefore(item, reference) {
    const index = reference ? this.children.indexOf(reference) : -1;
    if (index < 0) this.appendChild(item);
    else { item.parentElement = this; this.children.splice(index, 0, item); }
    return item;
  }
  addEventListener(type, handler) { (this.listeners[type] ||= []).push(handler); }
  removeEventListener(type, handler) {
    this.listeners[type] = (this.listeners[type] || []).filter((item) => item !== handler);
  }
  emit(type, init = {}) {
    const event = { target: this, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...init };
    for (let node = this; node; node = node.parentElement) {
      for (const handler of node.listeners[type] || []) handler(event);
    }
    return event;
  }
  click() { return this.emit('click'); }
  querySelectorAll(selector) {
    const direct = selector.startsWith(':scope > ');
    const target = direct ? selector.slice(':scope > '.length) : selector;
    const nodes = direct
      ? this.children
      : this.children.flatMap((child) => [child, ...child.querySelectorAll('*')]);
    return target === '*' ? nodes : nodes.filter((node) => node.matches(target));
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  focus() {}
}

const documentFixture = {
  createElement: (tag) => new Element(tag),
  getElementById: () => null,
  querySelector: () => null,
  body: new Element('body'),
};

/** 递归收集满足条件的节点（含自身）。 */
function collect(node, predicate, found = []) {
  if (!node) return found;
  if (predicate(node)) found.push(node);
  for (const child of node.children || []) collect(child, predicate, found);
  return found;
}

/** 按 className 精确匹配查找（className 可能是 "agent-question is-answered" 这类多值）。 */
function findByClass(root, className) {
  return collect(root, (node) => String(node.className || '').split(' ').includes(className));
}

function findByClassName(root, className) {
  return collect(root, (node) => String(node.className || '') === className);
}

/** 最小 AgentPanel 夹具：只补齐 renderMessages / renderExecutionSteps 用到的成员。 */
function fixture() {
  const panel = Object.create(AgentPanel.prototype);
  const message = {
    id: 'm', role: 'assistant', content: '', status: 'waiting_user',
    images: [], results: [], refs: {}, baselines: {}, operations: [], activity: [],
  };
  const session = { id: 's', messages: [message] };
  panel.state = {
    projectId: 'p',
    activeAgentSessionId: 's',
    agentSessions: [session],
    nodeManager: { serializeNodes: () => [], nodes: new Map(), inlineIcon: () => '' },
    saveProject: async () => true,
  };
  panel.busySessions = new Set();
  panel.resumingMessages = new Set();
  panel.controllers = new Map();
  panel.apiSettings = { platforms: [] };
  panel.root = new Element('div');
  panel.messagesEl = new Element('div');
  panel.root.appendChild(panel.messagesEl);
  panel.render = () => {};
  panel.persist = () => {};
  panel.session = () => session;
  panel.platformName = (platformId) => platformId || '未知平台';
  // 与 bind() 一致的点击委托：根节点监听 click 再交给 handleClick 分发。
  panel.root.addEventListener('click', (event) => panel.handleClick(event));
  return { panel, message, session };
}

/** 渲染并返回消息条目根节点。 */
function renderMessage(panel) {
  panel.renderMessages();
  return panel.messagesEl.children[0];
}

/** 构造一条「等待用户回答」的消息：带 question 快照与 executionTimeline 里的 question 记录。 */
function waitingUserMessage(message, overrides = {}) {
  const question = { question: '你喜欢哪种风格？', options: ['写实', '插画'], allowFreeform: true };
  Object.assign(message, {
    status: 'waiting_user',
    content: '我准备做一张海报。',
    question,
    activeQuestionId: 'q-1',
    operations: [{ operationId: 'op-ask', tool: 'ask_user', args: { question: question.question, options: question.options, allowFreeform: true } }],
    results: [{ operationId: 'op-ask', tool: 'ask_user', success: true, elapsedMs: 12 }],
    activity: [{ type: 'operation', operationId: 'op-ask', tool: 'ask_user', label: '已完成 · 等待用户回答', at: 1700000003000 }],
    executionTimeline: [
      { type: 'operation', operationId: 'op-ask', operationIndex: 0 },
      {
        type: 'question', id: 'q-1', operationId: 'op-ask',
        content: '我准备做一张海报。',
        question,
        fullQuestion: { question: question.question, options: question.options, allowFreeform: true },
      },
    ],
  }, overrides);
  return message;
}

// ═══════════════ 回归：询问卡片必须重新进入统一渲染流 ═══════════════
test('回归：waiting_user 消息渲染出询问卡片（className 含 agent-question 且含问题文本）', () => {
  const oldDocument = globalThis.document;
  globalThis.document = documentFixture;
  try {
    const { panel, message } = fixture();
    waitingUserMessage(message);
    const item = renderMessage(panel);

    const cards = findByClass(item, 'agent-question');
    assert.equal(cards.length, 1, '询问卡片必须出现在 DOM 中（回归前被统一渲染器丢弃）');
    assert.match(cards[0].textContent, /你喜欢哪种风格？/, '询问卡片必须包含问题文本');
    assert.match(cards[0].textContent, /写实/, '询问卡片必须包含选项文本');
  } finally {
    globalThis.document = oldDocument;
  }
});

test('回归：询问卡片处于 active 状态（渲染出可交互选项按钮与自由输入框，而非「历史问题」）', () => {
  const oldDocument = globalThis.document;
  globalThis.document = documentFixture;
  try {
    const { panel, message } = fixture();
    waitingUserMessage(message);
    const item = renderMessage(panel);

    const card = findByClass(item, 'agent-question')[0];
    assert.ok(card, '询问卡片必须存在');

    // active 分支产物：可点击的选项按钮（data-agent-action 契约不得改动）。
    const optionButtons = card.querySelectorAll('button[data-agent-action="answer-question"]');
    assert.equal(optionButtons.length, 2, '两个选项都必须渲染成可点击按钮');
    assert.equal(optionButtons[0].dataset.answer, '写实');
    assert.equal(optionButtons[0].dataset.messageId, 'm');
    assert.ok(!card.textContent.includes('历史问题'), 'active 询问卡片不得显示「历史问题」标签');

    // active 分支产物：自由回答输入框 + 提交按钮。
    const form = card.querySelector('.agent-question-form');
    assert.ok(form, 'allowFreeform 时必须渲染自由输入表单');
    assert.ok(form.querySelector('input'), '表单内必须有输入框');
    assert.ok(form.querySelector('button'), '表单内必须有提交按钮');
  } finally {
    globalThis.document = oldDocument;
  }
});

test('回归：选项按钮点击走 answerAgentQuestion（data-agent-action 契约保持不变）', () => {
  const oldDocument = globalThis.document;
  globalThis.document = documentFixture;
  try {
    const { panel, message } = fixture();
    waitingUserMessage(message);
    const answered = [];
    panel.answerAgentQuestion = async (target, answer) => { answered.push([target.id, answer]); };
    const item = renderMessage(panel);

    const button = findByClass(item, 'agent-question')[0]
      .querySelectorAll('button[data-agent-action="answer-question"]')[0];
    assert.ok(button, '必须有可点击的选项按钮');
    assert.equal(button.dataset.agentAction, 'answer-question');

    // 模拟点击冒泡到面板根节点（handleClick 通过 data-agent-action 分发）。
    button.click();
    assert.deepEqual(answered, [['m', '写实']], '点击选项必须把答案交给 answerAgentQuestion');
  } finally {
    globalThis.document = oldDocument;
  }
});

test('回归：「N 次工具调用」只数真实工具步，询问卡片不虚增统计', () => {
  const oldDocument = globalThis.document;
  globalThis.document = documentFixture;
  try {
    // (a) 完成态：真实工具步 2 个 + 询问卡片 1 个 → 统计必须是 2。
    const done = fixture();
    const question = { question: '你喜欢哪种风格？', options: ['写实'], allowFreeform: true };
    Object.assign(done.message, {
      status: 'complete',
      content: '已完成。',
      question,
      activeQuestionId: 'q-1',
      operations: [
        { operationId: 'op-1', tool: 'create_node', args: {} },
        { operationId: 'op-2', tool: 'update_node', args: {} },
      ],
      results: [
        { operationId: 'op-1', tool: 'create_node', success: true, elapsedMs: 10 },
        { operationId: 'op-2', tool: 'update_node', success: true, elapsedMs: 10 },
      ],
      activity: [{ type: 'model_attempt', jobId: 'job', at: 1700000002000 }],
      executionTimeline: [
        { type: 'operation', operationId: 'op-1', operationIndex: 0 },
        { type: 'operation', operationId: 'op-2', operationIndex: 1 },
        { type: 'question', id: 'q-1', operationId: 'op-2', content: '已完成。', question, answerStatus: 'answered', answer: '写实', fullQuestion: question },
      ],
    });
    const doneItem = renderMessage(done.panel);
    const history = findByClassName(doneItem, 'agent-execution-history')[0];
    assert.ok(history, '完成态必须折叠成 agent-execution-history');
    const summary = history.children[0].textContent;
    assert.match(summary, /2 次工具调用/, `工具次数必须是真实工具步数，实际 summary=${summary}`);
    assert.doesNotMatch(summary, /[3-9] 次工具调用/, `询问卡片不得虚增工具次数，实际 summary=${summary}`);
    // 询问卡片仍要渲染（只是不计入工具次数）。
    assert.equal(findByClass(doneItem, 'agent-question').length, 1, '完成态也必须保留询问卡片');

    // (b) 等待态：真实工具步 1 个（ask_user）+ 询问卡片 1 个 → 真实工具步仍是 1 个。
    const waiting = fixture();
    waitingUserMessage(waiting.message);
    const waitingItem = renderMessage(waiting.panel);
    const steps = findByClass(waitingItem, 'agent-execution-step');
    assert.equal(steps.length, 1, 'waiting_user 场景的真实工具步只有 ask_user 一个');
    assert.equal(findByClass(waitingItem, 'agent-question').length, 1, '询问卡片不计入工具步');
  } finally {
    globalThis.document = oldDocument;
  }
});

test('回归：旧回答摘要（legacy_answer）不再被丢弃', () => {
  const oldDocument = globalThis.document;
  globalThis.document = documentFixture;
  try {
    const { panel, message } = fixture();
    Object.assign(message, {
      status: 'complete',
      content: '已完成。',
      results: [],
      operations: [],
      activity: [],
      executionTimeline: [{ type: 'legacy_answer', answer: '蓝色' }],
    });
    const item = renderMessage(panel);

    const summaries = findByClass(item, 'agent-answer-summary');
    assert.equal(summaries.length, 1, '旧回答摘要节点必须出现在 DOM 中');
    assert.match(summaries[0].textContent, /旧回答/, '旧回答摘要必须保留「旧回答」文案');
    assert.match(summaries[0].textContent, /蓝色/, '旧回答摘要必须保留回答内容');
  } finally {
    globalThis.document = oldDocument;
  }
});

test('回归：询问卡片与工具步 / 模型事件按归一化时间混排，顺序不乱', () => {
  const oldDocument = globalThis.document;
  globalThis.document = documentFixture;
  try {
    const { panel, message } = fixture();
    const question = { question: '你喜欢哪种风格？', options: ['写实'], allowFreeform: true };
    Object.assign(message, {
      status: 'waiting_user',
      content: '我准备做一张海报。',
      question,
      activeQuestionId: 'q-1',
      operations: [
        { operationId: 'op-1', tool: 'create_node', args: {} },
        { operationId: 'op-ask', tool: 'ask_user', args: { question: question.question } },
      ],
      results: [
        { operationId: 'op-1', tool: 'create_node', success: true, elapsedMs: 10 },
        { operationId: 'op-ask', tool: 'ask_user', success: true, elapsedMs: 12 },
      ],
      activity: [
        // 模型事件用「秒」，工具 / 询问用「毫秒」——必须先经 normalizeAt 归一再排序。
        { type: 'model_attempt', jobId: 'job', at: 1700000002 },
        { type: 'operation', operationId: 'op-1', tool: 'create_node', label: '已完成', at: 1700000001000 },
        { type: 'operation', operationId: 'op-ask', tool: 'ask_user', label: '已完成', at: 1700000003000 },
      ],
      executionTimeline: [
        { type: 'operation', operationId: 'op-1', operationIndex: 0 },
        { type: 'operation', operationId: 'op-ask', operationIndex: 1 },
        { type: 'question', id: 'q-1', operationId: 'op-ask', content: '我准备做一张海报。', question, fullQuestion: question },
      ],
    });
    const item = renderMessage(panel);

    const records = findByClassName(item, 'agent-execution-records')[0];
    assert.ok(records, '必须有执行记录容器');

    // 期望顺序（归一化后）：
    //   1700000001000 工具步 op-1 → 1700000002000 模型事件 → 1700000003000 工具步 op-ask → 1700000003000 询问卡片
    const order = records.children.map((child) => {
      const classes = String(child.className || '').split(' ');
      if (classes.includes('agent-question')) return 'question';
      if (classes.includes('agent-model-event')) return 'model';
      return 'tool';
    });
    assert.deepEqual(order, ['tool', 'model', 'tool', 'question'], '混排顺序必须按归一化时间正序');

    // 排序键本身也必须经过 normalizeAt 归一（模型事件是秒）。
    const modelEntry = records.children[1];
    assert.ok(modelEntry.textContent.includes('正在调用模型'), '第二个条目必须是模型事件');

    // 询问卡片与它的 ask_user 工具步同刻，且排在工具步之后。
    const toolStep = records.children[2];
    assert.match(toolStep.textContent, /等待用户回答/, '第三个条目必须是 ask_user 工具步');
    assert.ok(
      normalizeAt(1700000003000) === 1700000003000,
      '排序键归一口径：毫秒原样保留',
    );
  } finally {
    globalThis.document = oldDocument;
  }
});

test('回归：刷新后（消息从项目持久化恢复）询问卡片仍可渲染并可作答', () => {
  const oldDocument = globalThis.document;
  globalThis.document = documentFixture;
  try {
    // 模拟「刷新前」的状态：询问卡片已被持久化进 executionTimeline 与 message.question。
    const { panel, message, session } = fixture();
    waitingUserMessage(message);

    // 模拟持久化 → 恢复：整条消息（含 question / executionTimeline / activeQuestionId / agentRequest）往返 JSON。
    const persisted = JSON.parse(JSON.stringify({
      ...session.messages[0],
      agentRequest: { protocolVersion: 3, projectId: 'p', message: '做一张海报' },
    }));

    const restored = fixture();
    restored.panel.state.agentSessions[0].messages = [persisted];
    restored.panel.session = () => restored.panel.state.agentSessions[0];
    restored.panel.answerAgentQuestion = async (target, answer) => {
      restored.answered = [target.id, answer];
    };

    // 恢复流程（resumeTasks）不得把 waiting_user 降级为 error。
    restored.panel.resumeTasks();
    assert.equal(persisted.status, 'waiting_user', '刷新恢复后状态必须仍是 waiting_user');

    const item = renderMessage(restored.panel);
    const cards = findByClass(item, 'agent-question');
    assert.equal(cards.length, 1, '刷新后询问卡片必须重新渲染出来');
    assert.match(cards[0].textContent, /你喜欢哪种风格？/);

    // 刷新后仍然可以作答：active 分支的可交互控件必须还在。
    const buttons = cards[0].querySelectorAll('button[data-agent-action="answer-question"]');
    assert.equal(buttons.length, 2, '刷新后选项按钮必须仍可点击');
    buttons[0].click();
    assert.deepEqual(restored.answered, ['m', '写实'], '刷新后点击选项必须仍能提交回答');
  } finally {
    globalThis.document = oldDocument;
  }
});

test('回归：waiting_user 的询问卡片不被折叠进「已完成」折叠区（用户必须一眼看到）', () => {
  const oldDocument = globalThis.document;
  globalThis.document = documentFixture;
  try {
    const { panel, message } = fixture();
    waitingUserMessage(message);
    const item = renderMessage(panel);

    // waiting_user 不是 complete → 执行记录不折叠，询问卡片直接可见。
    assert.equal(findByClass(item, 'agent-execution-history').length, 0, '等待回答时不得折叠成「已完成」');
    const records = findByClassName(item, 'agent-execution-records')[0];
    assert.ok(records, '必须存在执行记录容器');
    const card = findByClass(records, 'agent-question')[0];
    assert.ok(card, '询问卡片必须直接挂在执行记录容器下');
    assert.ok(records.contains(card), '询问卡片不得被藏在折叠容器内');
  } finally {
    globalThis.document = oldDocument;
  }
});

test('回归：没有 executionTimeline 的旧记录也能渲染出可作答的询问卡片', () => {
  const oldDocument = globalThis.document;
  globalThis.document = documentFixture;
  try {
    const { panel, message } = fixture();
    const question = { question: '你喜欢哪种风格？', options: ['写实', '插画'], allowFreeform: true };
    Object.assign(message, {
      status: 'waiting_user',
      content: '我准备做一张海报。',
      question,
      // 旧记录没有 executionTimeline，走 renderExecutionSteps 的兜底分支。
      executionTimeline: undefined,
      operations: [{ operationId: 'op-ask', tool: 'ask_user', args: { question: question.question, options: question.options, allowFreeform: true } }],
      results: [{ operationId: 'op-ask', tool: 'ask_user', success: true, elapsedMs: 12 }],
      activity: [{ type: 'operation', operationId: 'op-ask', tool: 'ask_user', at: 1700000003000 }],
    });
    const item = renderMessage(panel);

    const cards = findByClass(item, 'agent-question');
    assert.equal(cards.length, 1, '旧记录也必须渲染出询问卡片');
    assert.match(cards[0].textContent, /你喜欢哪种风格？/);
    // 旧记录没有 activeQuestionId，但 active 判定允许无 id 的记录 → 仍可作答。
    const buttons = cards[0].querySelectorAll('button[data-agent-action="answer-question"]');
    assert.equal(buttons.length, 2, '旧记录的询问卡片也必须可作答');
    assert.ok(cards[0].querySelector('.agent-question-form'), '旧记录也必须渲染自由输入框');
  } finally {
    globalThis.document = oldDocument;
  }
});

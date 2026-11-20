import test from 'node:test';
import assert from 'node:assert/strict';
import { AgentPanel } from '../src/AgentPanel.js';

// Local lightweight DOM, following agent-execution.test.js; no browser/service needed.
class Element {
  constructor(tag) {
    this.tagName = tag; this.children = []; this.dataset = {}; this.attributes = {}; this.listeners = {}; this.value = '';
    this.style = { setProperty(name, value) { this[name] = String(value); } };
  }
  get classList() { return { contains: name => (this.className || '').split(' ').includes(name), add() {}, remove() {}, toggle() {} }; }
  get childElementCount() { return this.children.length; }
  get textContent() { return (this.content || '') + this.children.map(child => child.textContent).join(''); }
  set textContent(value) { this.content = String(value); this.children = []; }
  set innerHTML(html) {
    this.html = html; this.children = []; this.content = '';
    const stack = [this];
    for (const token of html.match(/<[^>]+>|[^<]+/g) || []) {
      if (token.startsWith('</')) { stack.pop(); continue; }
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
    if (name.startsWith('data-')) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = value;
  }
  matches(selector) {
    return selector.split(',').some(part => {
      part = part.trim();
      if (part.startsWith('.')) return this.classList.contains(part.slice(1));
      if (part.startsWith('[')) return this.getAttribute(part.slice(1, -1)) !== undefined;
      return this.tagName === part;
    });
  }
  closest(selector) { return this.matches(selector) ? this : this.parentElement?.closest(selector) || null; }
  contains(node) { return node === this || this.children.some(child => child.contains(node)); }
  getAttribute(name) { return this.attributes[name]; }
  remove() {
    if (!this.parentElement) return;
    const siblings = this.parentElement.children;
    siblings.splice(siblings.indexOf(this), 1);
    this.parentElement = null;
  }
  before(...items) {
    const parent = this.parentElement;
    if (!parent) return;
    for (const item of items) {
      item.remove();
      parent.children.splice(parent.children.indexOf(this), 0, item);
      item.parentElement = parent;
    }
  }
  append(...items) { for (const item of items) { item.remove(); item.parentElement = this; this.children.push(item); } }
  appendChild(item) { this.append(item); return item; }
  replaceChildren(...items) { for (const child of this.children) child.parentElement = null; this.children = []; this.content = ''; this.append(...items); }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  emit(type, init = {}) {
    const event = { target: this, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...init };
    for (let node = this; node; node = node.parentElement) for (const fn of node.listeners[type] || []) fn(event);
    return event;
  }
  click() { return this.emit('click'); }
  querySelectorAll(selector) {
    const direct = selector.startsWith(':scope > ');
    selector = selector.replace(':scope > ', '');
    const matches = node => node.matches(selector);
    const nodes = direct ? this.children : this.children.flatMap(child => [child, ...child.querySelectorAll('*')]);
    return selector === '*' ? nodes : nodes.filter(matches);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  focus() { documentFixture.activeElement = this; }
}
const documentFixture = { createElement: tag => new Element(tag), getElementById: () => null, querySelector: () => null, listeners: {}, addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }, body: new Element('body') };
function fixture() {
  const panel = Object.create(AgentPanel.prototype);
  const session = { id: 's', title: 'test', messages: [] };
  Object.assign(panel, {
    state: { projectId: 'p', activeAgentSessionId: 's', agentSessions: [session], nodeManager: { inlineIcon: () => '', nodes: new Map(), selectedIds: new Set(), serializeNodes: () => [] } },
    settings: { textPlatformId: 'platform', textModel: 'model' }, apiSettings: { platforms: [] }, panelWidth: 420,
    selectedSkillId: '', skills: [], skillsError: '', skillsMenuOpen: false, sessionMenuOpen: false, draftAttachments: [],
    busySessions: new Set(), controllers: new Map(), activeGenerationIds: new Map(), backgroundJobs: new Map(),
  });
  panel.createRoot(); panel.bind(); panel.root.hidden = false;
  panel.persist = panel.render = panel.renderAttachments = () => {};
  panel.modelOptions = () => [];
  panel.agentCanvasContext = () => ({});
  panel.commitDraftSession = () => session;
  return { panel, session };
}
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }
async function environment(run) {
  const oldDocument = globalThis.document, oldFetch = globalThis.fetch;
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  // bind() subscribes to host settings events; isolate listeners per test.
  globalThis.window = new EventTarget();
  globalThis.document = documentFixture;
  documentFixture.listeners = {}; documentFixture.activeElement = null;
  try { await run(); } finally {
    globalThis.document = oldDocument; globalThis.fetch = oldFetch;
    if (oldWindow) Object.defineProperty(globalThis, 'window', oldWindow);
    else delete globalThis.window;
  }
}
const response = skills => ({ ok: true, json: async () => ({ skills }) });
const skill = { id: 'poster', name: '<img src=x onerror=bad()> & 海报', description: '<script>bad()</script>' };
const descendants = node => [node, ...node.children.flatMap(descendants)];

function choose(panel, id) {
  if (!id) return panel.skillChip.querySelector('button').click();
  panel.skillList.querySelectorAll('button').find(button => button.dataset.skillId === id).click();
}
function search(panel, value) { panel.skillSearch.value = value; panel.skillSearch.emit('input'); }

test('footer skill button opens safe text choices and removable chip above textarea', () => environment(async () => {
  const { panel } = fixture();
  assert.equal(panel.root.querySelector('.agent-skill-select'), null);
  assert.equal(panel.skillChip.hidden, true);
  assert.equal(panel.root.querySelector('.agent-footer-left').children.at(-1), panel.skillButton);
  panel.skillButton.click();
  assert.equal(panel.skillPopover.hidden, false);
  assert.equal(panel.skillButton.getAttribute('aria-expanded'), 'true');
  assert.equal(document.activeElement, panel.skillSearch);
  globalThis.fetch = async () => response([skill]); await panel.loadSkills();
  const choice = panel.skillList.querySelector('button');
  assert.equal(choice.querySelector('.agent-skill-name').textContent, skill.name);
  assert.equal(choice.querySelector('.agent-skill-name').innerHTML, undefined);
  assert.equal(choice.querySelector('.agent-skill-summary').textContent, skill.description);
  choice.click();
  assert.equal(panel.selectedSkillId, 'poster');
  assert.equal(panel.skillChip.hidden, false);
  assert.equal(panel.skillChip.querySelector('.agent-skill-chip-name').textContent, skill.name);
  assert.equal(panel.skillChip.querySelector('.agent-skill-chip-name').getAttribute('title'), skill.name);
  assert.equal(panel.root.querySelector('.agent-compose-box').children[0], panel.skillChip);
  assert.equal(panel.skillPopover.hidden, true);
  assert.equal(document.activeElement, panel.skillButton);
  const remove = panel.skillChip.querySelector('button');
  assert.equal(remove.getAttribute('type'), 'button'); assert.ok(remove.getAttribute('aria-label'));
  remove.click(); assert.equal(panel.selectedSkillId, ''); assert.equal(panel.skillChip.hidden, true);
  assert.equal(panel.settings.skillId, undefined);
}));

test('search matches name and description case-insensitively, resets on reopen, reports loading and empty states', () => environment(async () => {
  const { panel } = fixture();
  panel.skills = [skill, { id: 'next', name: 'Next', description: 'Portrait DESIGN' }];
  panel.renderSkills(); panel.skillButton.click();
  search(panel, 'design'); assert.equal(panel.skillList.querySelectorAll('button').length, 1);
  assert.equal(panel.skillList.querySelector('button').dataset.skillId, 'next');
  search(panel, 'NEXT'); assert.equal(panel.skillList.querySelectorAll('button').length, 1);
  search(panel, 'missing'); assert.match(panel.skillStatus.textContent, /无匹配/);
  search(panel, ''); assert.equal(panel.skillList.querySelectorAll('button').length, 2);
  search(panel, 'missing'); panel.skillButton.click(); panel.skillButton.click();
  assert.equal(panel.skillSearch.value, ''); assert.equal(panel.skillList.querySelectorAll('button').length, 2);
  panel.skillsLoading = true; panel.renderSkills(); assert.match(panel.skillStatus.textContent, /刷新/);
  panel.skillsLoading = false; panel.skills = []; panel.renderSkills(); assert.match(panel.skillStatus.textContent, /暂无/);
}));

test('skill keyboard navigation preserves native activation and returns focus on Escape', () => environment(async () => {
  const { panel } = fixture();
  panel.skills = [skill, { id: 'next', name: 'Next', description: '' }]; panel.renderSkills(); panel.skillButton.click();
  const buttons = panel.skillList.querySelectorAll('button');
  assert.equal(buttons[0].getAttribute('aria-pressed'), 'false');
  assert.equal(panel.skillSearch.emit('keydown', { key: 'ArrowDown' }).defaultPrevented, true);
  assert.equal(document.activeElement, buttons[0]);
  buttons[0].emit('keydown', { key: 'ArrowDown' }); assert.equal(document.activeElement, buttons[1]);
  buttons[1].emit('keydown', { key: 'ArrowUp' }); assert.equal(document.activeElement, buttons[0]);
  for (const key of ['Tab', 'Enter', ' ']) assert.notEqual(buttons[0].emit('keydown', { key }).defaultPrevented, true);
  buttons[0].click(); panel.skillButton.click();
  assert.equal(panel.skillList.querySelector('button').getAttribute('aria-pressed'), 'true');
  panel.skillSearch.emit('keydown', { key: 'Escape' });
  assert.equal(panel.skillPopover.hidden, true); assert.equal(document.activeElement, panel.skillButton);
}));

test('skill menu is mutually exclusive and closes on inside/outside pointer and panel close', () => environment(async () => {
  const { panel } = fixture(); panel.renderSessions = () => {};
  for (const selector of ['.agent-ratio-button', '.agent-preferences-button', '.agent-conversation-trigger']) {
    panel.skillButton.click(); panel.root.querySelector(selector).click(); assert.equal(panel.skillPopover.hidden, true);
    panel.skillButton.click();
    assert.equal(panel.ratioMenuOpen, false); assert.equal(panel.modelMenuOpen, false); assert.equal(panel.sessionMenuOpen, false);
    panel.skillButton.click();
  }
  panel.skillButton.click(); panel.skillSearch.emit('pointerdown'); assert.equal(panel.skillPopover.hidden, false);
  panel.input.emit('pointerdown'); assert.equal(panel.skillPopover.hidden, true);
  panel.skillButton.click();
  for (const fn of documentFixture.listeners.pointerdown) fn({ target: new Element('div') });
  assert.equal(panel.skillPopover.hidden, true);
  panel.createSession = () => {}; panel.switchSession = () => {};
  panel.skillButton.click();
  // Click without pointerdown also covers keyboard-triggered session actions.
  const sessionAction = document.createElement('button');
  sessionAction.setAttribute('data-agent-action', 'new-session'); panel.root.appendChild(sessionAction); sessionAction.click();
  assert.equal(panel.skillsMenuOpen, false);
  panel.skillButton.click(); sessionAction.setAttribute('data-agent-action', 'switch-session');
  sessionAction.setAttribute('data-session-id', 'other'); sessionAction.click(); assert.equal(panel.skillsMenuOpen, false);
  panel.skillButton.click(); panel.close(); assert.equal(panel.skillsMenuOpen, false);
}));

test('refresh failure, missing selection and empty catalog never silently clear selected ID', () => environment(async () => {
  const { panel } = fixture(); panel.selectedSkillId = 'poster'; panel.skills = [skill];
  globalThis.fetch = async url => { assert.equal(url, '/api/agent/skills'); throw new Error('offline'); };
  await panel.loadSkills();
  assert.equal(panel.selectedSkillId, 'poster');
  assert.match(panel.skillStatus.textContent, /失败.*offline/);
  globalThis.fetch = async () => response([]);
  await panel.loadSkills();
  assert.match(panel.skillChip.textContent, /poster.*不可用/);
  assert.match(panel.skillStatus.textContent, /不可用/);
  choose(panel, '');
  assert.match(panel.skillStatus.textContent, /暂无/);
  panel.input.value = '普通对话'; let request;
  panel.runAgentLoop = async (_s, _m, value) => { request = value; };
  await panel.send(); assert.equal(request.skillId, '');
}));

test('HTTP and unreadable catalog errors remain visible, do not reset selection', () => environment(async () => {
  const { panel } = fixture(); panel.selectedSkillId = 'poster';
  for (const value of [
    { ok: false, status: 503 },
    { ok: true, json: async () => ({}) },
    { ok: true, json: async () => ({ skills: [{ id: 'broken' }] }) },
    { ok: true, json: async () => { throw new Error('unreadable'); } },
  ]) {
    globalThis.fetch = async () => value;
    await panel.loadSkills();
    assert.equal(panel.selectedSkillId, 'poster');
    assert.match(panel.skillStatus.textContent, /失败|不可读/);
  }
}));

test('catalog warnings are bounded safe text, including empty root warnings without absolute paths', () => environment(async () => {
  const { panel } = fixture();
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ skills: [], warnings: [
    { code: 'root_missing', message: '技能目录缺失' },
    { skillId: 'bad', code: 'unreadable', message: '<unsafe> D:\\private\\skills\\bad\\SKILL.md' },
    ...Array.from({ length: 20 }, () => ({ code: 'bad', message: 'x'.repeat(2000) })),
  ] }) });
  await panel.loadSkills();
  assert.match(panel.skillStatus.textContent, /技能目录缺失/);
  assert.match(panel.skillStatus.textContent, /bad · unreadable · <unsafe>/);
  assert.doesNotMatch(panel.skillStatus.textContent, /D:\\private/);
  assert.ok(panel.skillStatus.textContent.length < 2000);
  assert.equal(panel.skillStatus.innerHTML, undefined);
}));

test('overlapping directory refresh ignores stale success and stale failure', () => environment(async () => {
  const { panel } = fixture();
  for (const staleResponse of [response([skill]), { ok: false, status: 500 }]) {
    const first = deferred(); let calls = 0;
    globalThis.fetch = () => ++calls === 1 ? first.promise : Promise.resolve(response([]));
    const old = panel.loadSkills(); await panel.loadSkills(); first.resolve(staleResponse); await old;
    assert.deepEqual(panel.skills, []);
    assert.match(panel.skillStatus.textContent, /暂无/);
  }
}));

test('every open refreshes catalog; unawaited open failure is caught internally', () => environment(async () => {
  const { panel } = fixture(); let calls = 0;
  globalThis.fetch = async () => { calls++; throw new Error('offline'); };
  panel.open(); await new Promise(resolve => setImmediate(resolve));
  panel.open(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 2);
  assert.match(panel.skillStatus.textContent, /失败/);
}));

test('send freezes ID before async save; later selection and cancel affect only next sends', () => environment(async () => {
  const { panel, session } = fixture(); const save = deferred(); const requests = [];
  panel.state.saveProject = () => save.promise;
  panel.runAgentLoop = async (_s, message, request) => { requests.push(JSON.parse(JSON.stringify(request))); message.status = 'complete'; };
  panel.skills = [skill, { id: 'next', name: 'Next', description: 'Next skill' }];
  panel.renderSkills(); choose(panel, 'poster'); panel.input.value = 'first';
  // A synchronous render can also change draft UI; this round must already be frozen.
  panel.render = () => { if (panel.input.value === '') choose(panel, 'next'); };
  const sending = panel.send();
  assert.notEqual(panel.skillButton.disabled, true);
  choose(panel, 'next'); save.resolve(true); await sending;
  panel.render = () => {};
  assert.equal(requests[0].skillId, 'poster');
  assert.equal('skillSnapshot' in requests[0], false);
  assert.equal('skills' in requests[0], false);
  panel.input.value = 'second'; await panel.send(); assert.equal(requests[1].skillId, 'next');
  choose(panel, ''); panel.input.value = 'third'; await panel.send(); assert.equal(requests[2].skillId, '');
  assert.equal(session.messages.length, 6);
}));

test('send moves selected skill into user message, clears draft, and restores safe label without catalog', () => environment(async () => {
  const { panel, session } = fixture();
  panel.skills = [skill]; panel.renderSkills(); choose(panel, skill.id);
  panel.runAgentLoop = async (_session, message, request) => {
    assert.equal(request.skillId, skill.id);
    message.status = 'complete';
  };
  panel.input.value = '设计角色';
  await panel.send();
  assert.equal(panel.selectedSkillId, '');
  assert.equal(panel.skillChip.hidden, true);
  assert.equal(session.messages[0].skillId, skill.id);
  assert.equal(session.messages[0].skillName, skill.name);
  assert.equal(session.messages[0].content, '设计角色');
  session.messages = JSON.parse(JSON.stringify(session.messages));
  panel.skills = []; panel.renderMessages();
  const badge = panel.messagesEl.querySelector('.agent-message-skill');
  assert.equal(badge.querySelector('.agent-skill-chip-name').textContent, skill.name);
  assert.equal(badge.querySelector('.agent-skill-chip-name').innerHTML, undefined);
  assert.equal(badge.querySelector('button'), null);
  assert.equal(badge.querySelector('img'), null);
  assert.equal(panel.messagesEl.querySelector('.agent-message-content').textContent, `${skill.name}设计角色`);
  panel.settings.textModel = ''; panel.selectedSkillId = skill.id; panel.renderSkills();
  panel.input.value = '未发送'; panel.notice = () => {};
  await panel.send();
  assert.equal(panel.selectedSkillId, skill.id);
  assert.equal(panel.skillChip.hidden, false);
  assert.equal(session.messages.length, 2);
}));

test('continuation uses captured request ID, never current picker', () => environment(async () => {
  const { panel } = fixture(); panel.selectedSkillId = 'next';
  const message = { content: '', results: [] };
  panel.pollAgentJob = async current => current.agentRequest;
  const request = await panel.pollAgentContinuation(message, { skillId: 'poster', message: 'first' }, new AbortController(), 1, 0);
  assert.equal(request.skillId, 'poster');
}));

test('public skill events render safe name/version, success folded and failures expanded even after complete', () => environment(async () => {
  const { panel, session } = fixture();
  const message = { id: 'm', role: 'assistant', status: 'complete', agentJobId: 'j', agentRequest: { protocolVersion: 3 }, operations: [], results: [] };
  session.messages.push(message);
  const loaded = { type: 'skill_loaded', skillId: 'poster', name: skill.name, version: '<v1>' };
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ status: 'success', result: {}, events: [loaded] }) });
  await panel.pollAgentJob(message, new AbortController()); panel.renderMessages();
  let steps = descendants(panel.messagesEl).filter(node => node.classList.contains('agent-skill-event'));
  assert.equal(steps.length, 1); assert.equal(steps[0].open, false);
  assert.match(steps[0].textContent, /加载完成/);
  assert.ok(steps[0].textContent.includes(skill.name)); assert.ok(steps[0].textContent.includes('<v1>'));
  assert.equal(steps[0].children[0].innerHTML, undefined);
  const failed = { type: 'skill_failed', skillId: 'poster', code: 'skill_unreadable', reason: '<unreadable> D:\\private\\SKILL.md' };
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ status: 'error', error: 'failed', events: [loaded, failed] }) });
  await assert.rejects(panel.pollAgentJob(message, new AbortController()), /failed/);
  panel.renderMessages();
  steps = descendants(panel.messagesEl).filter(node => node.classList.contains('agent-skill-event'));
  assert.equal(steps.length, 2); assert.equal(steps[1].open, true);
  assert.match(steps[1].textContent, /加载失败.*poster/);
  assert.ok(steps[1].textContent.includes('<unreadable>'));
  assert.match(steps[1].textContent, /skill_unreadable/);
  assert.doesNotMatch(steps[1].textContent, /D:\\private/);
  assert.doesNotMatch(steps[0].textContent, /技能正文已加入本次请求/);
  assert.equal(descendants(panel.messagesEl).some(node => node.classList.contains('agent-execution-history')), false);
}));

test('skill read uses server page only, safe Chinese display, no canvas, authorization or receipt', () => environment(async () => {
  const { panel, session } = fixture();
  const message = { id: 'm', role: 'assistant', content: '', agentJobId: 'j',
    agentRequest: { protocolVersion: 3, skillId: 'poster' }, operations: [], results: [] };
  session.messages.push(message);
  panel.selectedSkillId = 'next';
  panel.revealMessage = async (current, value) => { current.content = value; };
  panel.execute = async () => assert.fail('Skill must not execute on canvas');
  globalThis.fetch = async () => assert.fail('Skill must not authorize, acknowledge or read locally');
  const operation = { tool: 'skill_read_file', args: { path: 'references/style.txt' }, operationId: 'j:1:1' };
  const result = { ok: true, tool: operation.tool, operationId: operation.operationId,
    result: { path: operation.args.path, offset: 0, limit: 4000, content: '<script>bad()</script>',
      nextOffset: 22, totalChars: 22, eof: true, version: 'sha256:abc' } };
  const payload = { reply: '资料已读', operations: [operation], toolResults: [result] };
  await panel.applyAgentPayload(session, message, payload, new AbortController().signal);
  await panel.applyAgentPayload(session, message, payload, new AbortController().signal);
  assert.equal(message.operations.length, 1);
  assert.equal(message.results.length, 1);
  assert.equal(message.results[0].success, true);
  assert.equal(message.results[0].changed, false);
  assert.deepEqual(message.executionTimeline.map(entry => entry.operationId), ['j:1:1']);
  assert.equal(message.agentRequest.skillId, 'poster');
  assert.equal(await panel.authorizeAgentOperation(message, operation), null);
  assert.equal(panel.requiresConfirmation(operation), false);
  const steps = panel.renderExecutionSteps(message);
  assert.match(steps.textContent, /读取技能资料 · 已完成/);
  assert.match(steps.children[0].children[0].textContent, /UTF8文本.*references\/style.txt.*字符 \[0, 22\).*sha256:abc/);
  assert.doesNotMatch(steps.textContent, /图片已看|脚本已执行/);
  const detail = steps.querySelector('pre');
  assert.ok(detail.textContent.includes('<script>bad()</script>'));
  assert.equal(detail.innerHTML, undefined);
  assert.equal(steps.querySelector('script'), null);
  // No client fallback, even if a legacy or malformed payload omits server results.
  await panel.applyAgentPayload(session, message, { reply: '不可读', operations: [operation] }, new AbortController().signal);
  assert.equal(message.results.length, 1);
  // Automatic intermediate server rounds remain visible even when final operations are empty.
  globalThis.fetch = async (_url, options) => {
    assert.equal(options.method, 'GET');
    return { ok: true, json: async () => ({ status: 'success', step: 2,
      result: { reply: 'done', operations: [] }, toolHistory: [{
        step: 1, index: 0, tool: 'skill_read_file', args: { path: 'scripts/tool.py' },
        ok: true, result: { content: 'print("inert text")' },
      }] }) };
  };
  await panel.pollAgentJob(message, new AbortController());
  await panel.pollAgentJob(message, new AbortController());
  assert.equal(message.results.length, 2);
  assert.equal(message.operations.at(-1).args.path, 'scripts/tool.py');
  assert.equal(message.results.at(-1).operationId, '1-read-0');
  assert.deepEqual(message.executionTimeline.map(entry => entry.operationId), ['j:1:1', '1-read-0']);
  assert.match(panel.renderExecutionSteps(message).textContent, /scripts\/tool.py/);
  // Restored results with a missing timeline entry are repaired without replaying the read.
  message.executionTimeline.pop();
  await panel.pollAgentJob(message, new AbortController());
  assert.equal(message.results.length, 2);
  assert.deepEqual(message.executionTimeline.map(entry => entry.operationId), ['j:1:1', '1-read-0']);
}));

test('request evidence requires real event, keeps skill chronology and actual model metadata', () => environment(async () => {
  const { panel, session } = fixture();
  const message = { role: 'assistant', status: 'complete', contextMeta: { skillId: 'fake' }, activity: [
    { type: 'skill_request', skillId: 'poster', name: '<poster>', version: 'v2', platformId: 'platform', model: 'actual-model', at: 3 },
    { type: 'skill_failed', skillId: 'poster', code: 'bad', reason: 'failed', at: 2 },
    { type: 'skill_loaded', skillId: 'poster', version: 'v1', at: 1 },
  ] };
  session.messages.push(message); panel.renderMessages();
  const steps = descendants(panel.messagesEl).filter(node => node.classList.contains('agent-skill-event'));
  assert.match(steps[0].textContent, /加载完成/);
  assert.match(steps[1].textContent, /加载失败/);
  assert.match(steps[2].textContent, /技能正文已加入本次请求/);
  assert.match(steps[2].textContent, /poster.*\n实际版本：v2\n模型：.*actual-model/);
  assert.equal(steps[2].open, false);
  assert.doesNotMatch(steps[2].textContent, /已发送成功|已遵循|fake/);
  message.activity = []; panel.renderMessages();
  assert.doesNotMatch(panel.messagesEl.textContent, /技能正文已加入本次请求/);
}));

test('composer only shows upload notice across task states, skill choices and restored sessions', () => environment(async () => {
  const { panel, session } = fixture();
  session.messages.push({ role: 'assistant', status: 'complete', agentRequest: { skillId: 'old' } });
  const active = { role: 'assistant', status: 'waiting_user', agentRequest: { skillId: 'poster' } };
  session.messages.push(active);
  for (const status of ['waiting_user', 'thinking', 'executing', 'pending', 'sync_pending', 'synced', 'responding', 'stopping', 'complete']) {
    active.status = status;
    for (const skillId of ['poster', '']) {
      active.agentRequest.skillId = skillId;
      panel.selectedSkillId = 'next';
      panel.uploadNotice = '上传失败'; panel.renderSkills(); panel.renderComposer();
      assert.equal(panel.composeNotice.textContent, '上传失败', `${status}, skill=${skillId}`);
      assert.equal(panel.composeNotice.hidden, false);
      choose(panel, '');
      assert.equal(panel.composeNotice.textContent, '上传失败');
      panel.uploadNotice = ''; panel.renderComposer();
      assert.equal(panel.composeNotice.textContent, '');
      assert.equal(panel.composeNotice.hidden, true);
    }
  }
  panel.state.agentSessions.push({ id: 'other', messages: [{ role: 'assistant', status: 'waiting_user', activity: [{ type: 'skill_loaded', skillId: 'restored' }] }] });
  panel.state.activeAgentSessionId = 'other';
  panel.uploadNotice = '上传失败'; panel.renderComposer();
  assert.equal(panel.composeNotice.textContent, '上传失败');
  assert.equal(panel.composeNotice.hidden, false);
  panel.uploadNotice = ''; panel.renderComposer();
  assert.equal(panel.composeNotice.textContent, '');
  assert.equal(panel.composeNotice.hidden, true);
}));

test('answer resumes same job and frozen skill after picker changes', () => environment(async () => {
  const { panel, session } = fixture();
  const message = { role: 'assistant', content: '', status: 'waiting_user', agentJobId: 'original-job',
    agentRequest: { protocolVersion: 3, skillId: 'poster', message: 'original' }, question: { question: 'Which?' } };
  session.messages.push(message); panel.selectedSkillId = 'next';
  let resumed = false;
  globalThis.fetch = async (url, options) => {
    assert.equal(url, '/api/agent/chat/jobs/original-job/answer');
    assert.equal(options.method, 'POST');
    assert.equal('skillId' in JSON.parse(options.body), false);
    return { ok: true };
  };
  panel.runAgentLoop = async (_session, current, request, _controller, create) => {
    resumed = true;
    assert.equal(create, false); assert.equal(current.agentJobId, 'original-job');
    assert.equal(request.skillId, 'poster');
    panel.renderComposeNotice();
    assert.equal(panel.composeNotice.textContent, '');
    assert.equal(panel.composeNotice.hidden, true);
    current.status = 'complete';
  };
  await panel.answerAgentQuestion(message, 'answer');
  assert.equal(resumed, true);
}));

test('failed skill read shows failure and requested text path without fabricated range or execution', () => environment(async () => {
  const { panel } = fixture();
  const message = { operations: [], results: [], executionTimeline: [{ type: 'legacy_answer', answer: '先前回答' }] };
  const result = { tool: 'skill_read_file', operationId: 'r', ok: false,
    operation: { args: { path: 'scripts/tool.py', offset: 20, limit: 50 } }, error: 'unreadable' };
  panel.receiveSkillReadResults(message, [result]);
  panel.receiveSkillReadResults(message, [result]);
  assert.equal(message.operations.length, 1);
  assert.equal(message.results.length, 1);
  assert.equal(message.executionTimeline.length, 2);
  assert.equal(message.executionTimeline[0].answer, '先前回答');
  assert.equal(message.executionTimeline[1].operationId, 'r');
  const steps = panel.renderExecutionSteps(message);
  const summary = steps.querySelector('details').children[0];
  assert.match(summary.textContent, /失败.*UTF8文本.*scripts\/tool.py/);
  assert.doesNotMatch(summary.textContent, /字符 \[|脚本已执行/);
  assert.match(steps.textContent, /unreadable/);
}));

test('no skill or unknown skill event creates no skill record or fake progress', () => environment(async () => {
  const { panel, session } = fixture();
  session.messages.push({ role: 'assistant', status: 'complete', activity: [{ type: 'skill_unknown', name: 'fake', version: 'fake' }] });
  panel.renderMessages();
  assert.equal(descendants(panel.messagesEl).some(node => node.classList.contains('agent-skill-event')), false);
  assert.equal(panel.messagesEl.textContent, '');
}));

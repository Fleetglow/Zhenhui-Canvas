import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// main.js 启动整个画布；在受控环境中执行原保存函数，不启动 DOM 或真实服务。
const source = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
const saveSource = source.slice(source.indexOf('async function saveProject('), source.indexOf('\nfunction clearProjectRetry(', source.indexOf('async function saveProject(')));
const conflictSource = source.slice(source.indexOf('function preserveConflictingProject('), source.indexOf('\n// 上次关闭时草稿'));
const syncSource = source.slice(source.indexOf('function canApplySyncedProject('), source.indexOf('\nfunction connectProjectSync('));

function fixture({ messages = [], status = 409, busy = false } = {}) {
  const calls = { load: 0, drafts: [], notices: [], retries: 0, requests: 0, cleared: 0 };
  const context = vm.createContext({
    projectReady: true, projectRetryAt: 0, projectSaveBusy: busy, projectSaveDirty: false,
    projectSaveFailures: 0, projectSaveNoticeShown: false, lastSavedProject: '', lastSavedDataHash: '',
    activeDraft: null, desktopCloseChecks: 0, window: {},
    PROJECT_SAVE_SPIN_LIMIT: 2, PROJECT_SAVE_TIMEOUT: 1000, PROJECT_CLEANUP_VERIFY_TIMEOUT: 1000, CLIENT_ID: 'test',
    state: { projectId: 'project', projectRevision: 1, agentSessions: [{ messages }] },
    serializeProject: () => ({ ok: true, serialized: '{"nodes":[{"id":9}]}' }),
    projectDataHash: () => 'local', setProjectSaveStatus: () => {},
    scheduleProjectRetry: () => { calls.retries++; }, scheduleProjectSave: () => {},
    clearProjectRetry: () => { calls.cleared++; }, clearSavedDraft: () => {},
    stashPendingProject: (value) => { calls.drafts.push(value); return true; },
    loadProject: async () => { calls.load++; },
    errorHandler: { show: (value) => calls.notices.push(value) },
    projectDraftStore: { shouldNoticeFailure: () => true },
    console: { error() {}, warn() {} }, AbortController, Blob,
    setTimeout(fn, ms) { if (ms === 50) { context.projectSaveBusy = false; fn(); } return 1; },
    clearTimeout() {},
    fetch: async () => { calls.requests++; return { status, ok: status === 200, json: async () => ({ revision: 2 }) }; },
  });
  vm.runInContext([saveSource, conflictSource, syncSource].join('\n'), context);
  return { context, calls, save: (force, options) => context.saveProject(force, options) };
}

test('Agent 保存遇到 revision 冲突，保留现场和草稿，不自动载入远端', async () => {
  const { context, calls, save } = fixture();
  assert.equal(await save(true, { preserveOnConflict: true }), false);
  assert.equal(calls.load, 0);
  assert.equal(context.projectRetryAt, Infinity);
  assert.equal(calls.drafts.length, 1);
  assert.match(calls.notices[0], /冲突/);
  assert.equal(await save(true, { preserveOnConflict: true }), false);
  assert.equal(calls.requests, 1, '冲突后不能自动覆盖远端或持续重试');
});

test('执行记录尚未确认时，自动保存也不能用远端覆盖本地', async () => {
  const { calls, save } = fixture({ messages: [{ executingOperation: { executionId: 'issued' } }] });
  assert.equal(await save(), false);
  assert.equal(calls.load, 0);
  assert.equal(calls.drafts.length, 1);
});

test('待回执结果在自动保存冲突时也保留，不重载远端', async () => {
  const { calls, save } = fixture({ messages: [{ pendingSync: [{ phase: 'receipt' }] }] });
  assert.equal(await save(), false);
  assert.equal(calls.load, 0);
  assert.equal(calls.drafts.length, 1);
});

test('非 Agent 普通保存保留原冲突重载行为', async () => {
  const { calls, save } = fixture();
  assert.equal(await save(true), false);
  assert.equal(calls.load, 1);
});

test('等待在途保存时，保留 Agent 防覆盖选项', async () => {
  const { calls, save } = fixture({ busy: true });
  assert.equal(await save(true, { preserveOnConflict: true }), false);
  assert.equal(calls.load, 0);
  assert.equal(calls.drafts.length, 1);
});

test('未确认 Agent 结果不被实时同步覆盖，即使快照已保存', () => {
  const { context } = fixture({ messages: [{ pendingSync: [{ phase: 'receipt' }] }] });
  context.lastSavedDataHash = 'local';
  let applied = 0;
  Object.assign(context, {
    applyProject: () => { applied++; }, resetCanvasHistory() {},
    projectSnapshot: () => ({}), playSuccessSound() {},
    URLSearchParams, location: { search: '' },
  });
  context.handleSyncedProjectMessage({ data: '{"revision":3}' });
  assert.equal(applied, 0);
  context.state.agentSessions[0].messages = [];
  context.handleSyncedProjectMessage({ data: '{"revision":3}' });
  assert.equal(applied, 1, '没有待确认回执时应正常应用实时同步');
});

test('桌面端同步远端内容后保留已保存的视图基线', () => {
  const { context } = fixture();
  context.window.zhenhuiDesktop = {};
  context.lastSavedDataHash = 'local';
  context.lastSavedProject = JSON.stringify({ revision: 1, viewport: { x: 0, y: 0, scale: 1 } });
  const currentViewport = { x: 12, y: 18, scale: 1.1 };
  Object.assign(context, {
    applyProject: (project) => { context.state.projectRevision = project.revision; },
    resetCanvasHistory() {},
    projectSnapshot: () => ({ revision: context.state.projectRevision, viewport: currentViewport }),
    URLSearchParams, location: { search: '' },
  });
  context.handleSyncedProjectMessage({ data: '{"revision":3}' });
  assert.deepEqual(JSON.parse(context.lastSavedProject), { revision: 3, viewport: { x: 0, y: 0, scale: 1 } });
  assert.deepEqual(context.projectSnapshot().viewport, currentViewport);
});

test('离开网页不为仅版本号或主题不同的已保存画布写草稿', () => {
  const { context, calls } = fixture();
  const handlers = {};
  const snapshot = { revision: 2, theme: 'dark', nodes: [{ id: 9 }] };
  const stringify = (project) => ({ ok: true, serialized: JSON.stringify(project) });
  Object.assign(context, {
    window: { addEventListener: (event, handler) => { handlers[event] = handler; } },
    projectSaveTimer: null,
    serializeProject: () => stringify(snapshot),
    lastSavedProject: JSON.stringify({ ...snapshot, revision: 1, theme: 'light' }),
  });
  context.saveProject = () => { calls.requests++; };
  vm.runInContext(source.slice(source.indexOf('function sameCanvasSnapshot('), source.indexOf('const IMAGE_EXT_MIME')), context);
  context.startProjectAutosave();
  handlers.pagehide();
  assert.deepEqual(calls.drafts, []);
  assert.equal(calls.requests, 0);
  snapshot.nodes.push({ id: 10 });
  handlers.pagehide();
  assert.equal(calls.drafts.length, 1);
  assert.equal(calls.requests, 1);
});

test('恢复草稿时清除已保存内容的旧版本副本而不进入冲突', async () => {
  const { context } = fixture();
  const saved = { revision: 2, theme: 'dark', nodes: [{ id: 9 }] };
  const draft = JSON.stringify({ ...saved, revision: 1, theme: 'light' });
  let cleared;
  Object.assign(context, {
    lastSavedProject: JSON.stringify(saved), readPendingProject: () => draft,
    projectDraftStore: { parseDraft: (serialized) => ({ ok: true, value: JSON.parse(serialized) }) },
    applyProject: () => assert.fail('已保存内容不应再次应用'),
    clearSavedDraft: (value) => { cleared = value; },
  });
  vm.runInContext(source.slice(source.indexOf('function sameCanvasSnapshot('), source.indexOf('async function prepareDesktopClose(')), context);
  vm.runInContext(source.slice(source.indexOf('async function recoverPendingDraft('), source.indexOf('async function fetchProject(')), context);
  await context.recoverPendingDraft();
  assert.equal(cleared, draft);
});

test('成功保存仍更新 revision 并返回 true', async () => {
  const { context, calls, save } = fixture({ status: 200 });
  assert.equal(await save(true, { preserveOnConflict: true }), true);
  assert.equal(context.state.projectRevision, 2);
  assert.equal(calls.load, 0);
});

test('清理响应丢失后核对服务器快照，确认成功并更新本地日志', async () => {
  const { context, save } = fixture();
  const log = { id: 'failed', status: 'failed' };
  const before = { revision: 1, nodes: [], generationLogs: [log] };
  context.state.generationLogs = [log];
  context.projectSnapshot = () => ({ ...before, generationLogs: context.state.generationLogs });
  context.projectDataHash = (project = context.projectSnapshot()) => JSON.stringify(project.generationLogs);
  context.removeGenerationRecords = (project) => { project.generationLogs.length = 0; };
  context.fetch = async () => { throw new DOMException('Aborted', 'AbortError'); };
  context.fetchProject = async () => ({ ...before, revision: 2, generationLogs: [] });
  context.AbortSignal = AbortSignal;
  const progress = [];
  const deletion = { urls: new Set(), onProgress: (...value) => progress.push(value) };
  assert.equal(await save(true, { deletion }), true);
  assert.deepEqual(progress, [[1], [1, true]]);
  assert.equal(context.state.projectRevision, 2);
  assert.deepEqual(context.state.generationLogs, []);
});

test('清理响应和核对请求都失败时保留日志并标记结果待确认', async () => {
  const { context, save } = fixture();
  const log = { id: 'failed', status: 'failed' };
  context.state.generationLogs = [log];
  context.projectSnapshot = () => ({ revision: 1, nodes: [], generationLogs: context.state.generationLogs });
  context.removeGenerationRecords = (project) => { project.generationLogs.length = 0; };
  context.fetch = context.fetchProject = async () => { throw new TypeError('Network unavailable'); };
  context.AbortSignal = AbortSignal;
  const deletion = { urls: new Set(), onProgress() {} };
  assert.equal(await save(true, { deletion }), false);
  assert.equal(deletion.unconfirmed, true);
  assert.deepEqual(context.state.generationLogs, [log]);
});

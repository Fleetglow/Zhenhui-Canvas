import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SSE_STABLE_AFTER } from '../src/sseReconnect.js';

// 设置存储的回归测试（第一批修复：R-04 写入对齐 / R-05 断线重连）。
// 断言全部基于实际行为，不检查源码文本。
// settingsStore 刻意不依赖 DOM，因此可在 node 环境下用全局桩（localStorage / fetch / EventSource）驱动。

const CONNECTIONS_KEY = 'zhenhui-copy-preserve-connections';
const WHEEL_ZOOM_KEY = 'zhenhui-wheel-zoom';

function createStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
  };
}

function createThrowingStorage() {
  return {
    getItem: () => { throw new Error('storage unavailable'); },
    setItem: () => { throw new Error('quota exceeded'); },
    removeItem: () => { throw new Error('storage unavailable'); },
  };
}

class FakeEventSource {
  static instances = [];

  constructor(url) {
    this.url = url;
    this.closed = false;
    FakeEventSource.instances.push(this);
  }

  close() {
    this.closed = true;
  }
}

let storage;
let fetchImpl;
let fetchCount;

async function loadStore() {
  vi.resetModules();
  return import('../src/settingsStore.js');
}

function latestSource() {
  return FakeEventSource.instances[FakeEventSource.instances.length - 1];
}

beforeEach(() => {
  storage = createStorage();
  fetchCount = 0;
  fetchImpl = () => Promise.resolve({ ok: true, status: 200 });
  FakeEventSource.instances = [];
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('fetch', (...args) => { fetchCount += 1; return fetchImpl(...args); });
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('writeSetting 写入与对齐', () => {
  it('成功时更新本地缓存并只发一次请求', async () => {
    const store = await loadStore();
    store.writeSetting('preserveConnections', true);
    await vi.waitFor(() => expect(fetchCount).toBe(1));
    expect(storage.getItem(CONNECTIONS_KEY)).toBe('1');
    expect(store.readSetting('preserveConnections')).toBe(true);
  });

  it('两次都失败时对齐回服务器已确认的值（内存与本地缓存一起）', async () => {
    vi.useFakeTimers();
    fetchImpl = () => Promise.resolve({ ok: false, status: 500 });
    const store = await loadStore();
    store.applyGeneralSettings({ preserveConnections: true, wheelZoom: true });
    const events = [];
    store.subscribeGeneralSettingsNotice((event) => events.push(event));
    const messages = [];
    store.setSettingsErrorHandler((message) => messages.push(message));

    store.writeSetting('preserveConnections', false);
    expect(store.readSetting('preserveConnections')).toBe(false);
    await vi.advanceTimersByTimeAsync(2000);

    expect(fetchCount).toBe(2);
    expect(store.readSetting('preserveConnections')).toBe(true);
    expect(storage.getItem(CONNECTIONS_KEY)).toBe('1');
    expect(events).toHaveLength(1);
    expect(events[0].reason).toBe('write-failed');
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('保存失败');
  });

  it('首次失败、重试成功时不对齐（修改确实生效）', async () => {
    vi.useFakeTimers();
    let attempt = 0;
    fetchImpl = () => {
      attempt += 1;
      return attempt === 1
        ? Promise.resolve({ ok: false, status: 503 })
        : Promise.resolve({ ok: true, status: 200 });
    };
    const store = await loadStore();
    store.applyGeneralSettings({ preserveConnections: true });
    const events = [];
    store.subscribeGeneralSettingsNotice((event) => events.push(event));

    store.writeSetting('preserveConnections', false);
    await vi.advanceTimersByTimeAsync(2000);

    expect(fetchCount).toBe(2);
    expect(store.readSetting('preserveConnections')).toBe(false);
    expect(events).toHaveLength(0);
  });

  it('成功后以新值作为服务器基线，后续失败回到该基线', async () => {
    vi.useFakeTimers();
    let mode = 'ok';
    fetchImpl = () => (mode === 'ok'
      ? Promise.resolve({ ok: true, status: 200 })
      : Promise.resolve({ ok: false, status: 500 }));
    const store = await loadStore();
    store.applyGeneralSettings({ preserveConnections: true, wheelZoom: true });

    store.writeSetting('preserveConnections', false);
    await vi.advanceTimersByTimeAsync(100);

    mode = 'fail';
    store.writeSetting('wheelZoom', false);
    await vi.advanceTimersByTimeAsync(2000);

    expect(store.readSetting('wheelZoom')).toBe(true);
    expect(store.readSetting('preserveConnections')).toBe(false);
  });

  it('并发写入串行化，且发送的是发送时刻的最新快照（不会用过期快照覆盖）', async () => {
    const bodies = [];
    let releaseFirst;
    const firstPending = new Promise((resolve) => { releaseFirst = resolve; });
    let call = 0;
    fetchImpl = (url, options) => {
      bodies.push(JSON.parse(options.body));
      call += 1;
      return call === 1 ? firstPending.then(() => ({ ok: true, status: 200 })) : Promise.resolve({ ok: true, status: 200 });
    };
    const store = await loadStore();
    store.applyGeneralSettings({});

    store.writeSetting('preserveConnections', true);
    store.writeSetting('wheelZoom', false);

    expect(bodies).toHaveLength(1);
    releaseFirst();
    await vi.waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1].preserveConnections).toBe(true);
    expect(bodies[1].wheelZoom).toBe(false);
  });

  it('未知设置名只进控制台，不占用用户提示通道', async () => {
    // 拼错设置名是开发期错误，用户既看不懂也处理不了；但也不能静默 no-op。
    const store = await loadStore();
    const messages = [];
    store.setSettingsErrorHandler((message) => messages.push(message));
    const notices = [];
    store.subscribeGeneralSettingsNotice((event) => notices.push(event));
    store.writeSetting('notARealSetting', true);
    expect(fetchCount).toBe(0);
    expect(messages).toHaveLength(0);
    expect(notices).toHaveLength(0);
    expect(console.error.mock.calls.some(([message]) => String(message).includes('未知设置项'))).toBe(true);
  });

  it('本地缓存写入失败时上报且不发请求', async () => {
    const store = await loadStore();
    vi.stubGlobal('localStorage', createThrowingStorage());
    const messages = [];
    store.setSettingsErrorHandler((message) => messages.push(message));
    store.writeSetting('preserveConnections', true);
    expect(fetchCount).toBe(0);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('本地设置缓存写入失败');
  });

  it('PUT 失败但没有服务器基线时，先补一次 GET 再对齐', async () => {
    // 启动时 GET 没成功（后端未就绪）→ 没有基线。此时若拿空对象对齐，等于什么都没恢复，
    // 却告诉用户「已恢复为服务器上的值」——正是本用例要钉死的假话。
    vi.useFakeTimers();
    fetchImpl = (url, options) => ((options?.method || 'GET') === 'PUT'
      ? Promise.resolve({ ok: false, status: 500 })
      : Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ initialized: true, settings: { preserveConnections: true, wheelZoom: false } }) }));
    const store = await loadStore();
    const notices = [];
    store.subscribeGeneralSettingsNotice((event) => notices.push(event));

    // 写一个与服务器相反的值：对齐后必须回到服务器那份，而不是留在本地新值
    store.writeSetting('preserveConnections', false);
    expect(storage.getItem(CONNECTIONS_KEY)).toBe('0');
    await vi.advanceTimersByTimeAsync(2000);

    // 两次 PUT + 一次 GET 兜底
    expect(fetchCount).toBe(3);
    expect(store.readSetting('preserveConnections')).toBe(true);
    expect(storage.getItem(CONNECTIONS_KEY)).toBe('1');
    expect(store.readSetting('wheelZoom')).toBe(false);
    expect(storage.getItem(WHEEL_ZOOM_KEY)).toBe('0');
    expect(notices.map((event) => event.reason)).toEqual(['write-failed']);
  });

  it('GET 也拿不到真值时，如实说无法确认而不是「已恢复」', async () => {
    vi.useFakeTimers();
    fetchImpl = () => Promise.resolve({ ok: false, status: 500 });
    const store = await loadStore();
    const messages = [];
    store.setSettingsErrorHandler((message) => messages.push(message));
    const notices = [];
    store.subscribeGeneralSettingsNotice((event) => notices.push(event));

    store.writeSetting('preserveConnections', false);
    await vi.advanceTimersByTimeAsync(2000);

    expect(notices.map((event) => event.reason)).toEqual(['baseline-unknown']);
    expect(messages[0]).toContain('无法从服务器确认');
    expect(messages[0]).not.toContain('已恢复为服务器上的值');
  });
});

describe('connectGeneralSettingsSync 断线重连', () => {
  it('重复调用复用同一连接', async () => {
    const store = await loadStore();
    const first = store.connectGeneralSettingsSync(() => {});
    const second = store.connectGeneralSettingsSync(() => {});
    expect(second).toBe(first);
    expect(FakeEventSource.instances).toHaveLength(1);
  });

  it('onerror 时关闭旧连接并按退避重建', async () => {
    vi.useFakeTimers();
    const store = await loadStore();
    const source = store.connectGeneralSettingsSync(() => {});
    expect(FakeEventSource.instances).toHaveLength(1);

    source.onerror();
    expect(source.closed).toBe(true);
    expect(FakeEventSource.instances).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1000);
    expect(FakeEventSource.instances).toHaveLength(2);
    expect(latestSource().closed).toBe(false);
  });

  it('onerror 达到阈值后上报可见提示', async () => {
    vi.useFakeTimers();
    const store = await loadStore();
    const messages = [];
    store.setSettingsErrorHandler((message) => messages.push(message));
    let source = store.connectGeneralSettingsSync(() => {});

    for (let attempt = 0; attempt < 3; attempt += 1) {
      source.onerror();
      await vi.advanceTimersByTimeAsync(30000);
      source = latestSource();
    }

    expect(messages.length).toBeGreaterThanOrEqual(1);
    expect(messages[0]).toContain('同步已断开');
  });

  it('断连告警同时进界面通知通道（首页没有 toast 也能看到）', async () => {
    // 只有画布页注入 setSettingsErrorHandler；若告警只走 toast 通道，
    // 首页就仍是 console-only —— 面板内联显示依赖这条通知通道。
    vi.useFakeTimers();
    const store = await loadStore();
    const notices = [];
    store.subscribeGeneralSettingsNotice((event) => notices.push(event));
    let source = store.connectGeneralSettingsSync(() => {});
    for (let attempt = 0; attempt < 3; attempt += 1) {
      source.onerror();
      await vi.advanceTimersByTimeAsync(30000);
      source = latestSource();
    }
    const disconnects = notices.filter((event) => event.reason === 'stream-reconnecting');
    expect(disconnects).toHaveLength(1);
    expect(disconnects[0].message).toContain('实时同步已断开');
  });

  it('连接稳定恢复后通知界面清除告警', async () => {
    vi.useFakeTimers();
    const store = await loadStore();
    const notices = [];
    store.subscribeGeneralSettingsNotice((event) => notices.push(event));
    const source = store.connectGeneralSettingsSync(() => {});
    source.onerror();
    await vi.advanceTimersByTimeAsync(1000);
    const next = latestSource();
    next.onopen();
    await vi.advanceTimersByTimeAsync(SSE_STABLE_AFTER);
    const online = notices.filter((event) => event.reason === 'stream-online');
    expect(online).toHaveLength(1);
    expect(online[0].message).toBe('');
  });

  it('反复闪断（连上即断）也能达到告警阈值', async () => {
    // 一 onopen 就清零的话，这种连接永远到不了阈值，用户永远收不到提示。
    vi.useFakeTimers();
    const store = await loadStore();
    const messages = [];
    store.setSettingsErrorHandler((message) => messages.push(message));
    let source = store.connectGeneralSettingsSync(() => {});

    for (let attempt = 0; attempt < 3; attempt += 1) {
      source.onerror();
      await vi.advanceTimersByTimeAsync(30000);
      source = latestSource();
      source.onopen();
    }

    expect(messages.some((message) => message.includes('同步已断开'))).toBe(true);
  });

  it('稳定连接超过阈值后失败计数归零', async () => {
    vi.useFakeTimers();
    const store = await loadStore();
    const messages = [];
    store.setSettingsErrorHandler((message) => messages.push(message));
    let source = store.connectGeneralSettingsSync(() => {});

    source.onerror();
    await vi.advanceTimersByTimeAsync(30000);
    source = latestSource();
    source.onerror();
    await vi.advanceTimersByTimeAsync(30000);
    source = latestSource();

    source.onopen();
    await vi.advanceTimersByTimeAsync(SSE_STABLE_AFTER);
    source.onerror();
    await vi.advanceTimersByTimeAsync(1000);

    expect(messages).toHaveLength(0);
  });
});

describe('readSetting 取值优先级', () => {
  it('后端同步值优先于本地缓存', async () => {
    const store = await loadStore();
    storage.setItem(CONNECTIONS_KEY, '1');
    store.applyGeneralSettings({ preserveConnections: false });
    expect(store.readSetting('preserveConnections')).toBe(false);
  });

  it('未同步时回落到本地缓存，键缺失时用默认值', async () => {
    const store = await loadStore();
    expect(store.readSetting('preserveConnections')).toBe(true);
    storage.setItem(CONNECTIONS_KEY, '0');
    expect(store.readSetting('preserveConnections')).toBe(false);
  });

  it('未知设置名返回 false', async () => {
    const store = await loadStore();
    expect(store.readSetting('notARealSetting')).toBe(false);
  });

  it('写入后 readSetting 立即反映新值', async () => {
    const store = await loadStore();
    store.applyGeneralSettings({ preserveConnections: true, wheelZoom: true });
    store.writeSetting('wheelZoom', false);
    expect(store.readSetting('wheelZoom')).toBe(false);
    expect(storage.getItem(WHEEL_ZOOM_KEY)).toBe('0');
  });
});

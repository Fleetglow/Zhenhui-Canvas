import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  SSE_NOTICE_AFTER,
  SSE_RETRY_INITIAL,
  SSE_RETRY_MAX,
  SSE_STABLE_AFTER,
  createSseReconnect,
} from '../src/sseReconnect.js';

// 设置流与项目流共用的断线重连语义（R-05）。两处曾经各写一份、清零时机不一致，
// 这个文件的断言就是「只剩一种实现」的那一份实现。

class FakeSource {
  static instances = [];

  constructor(url) {
    this.url = url;
    this.closed = false;
    FakeSource.instances.push(this);
  }

  close() {
    this.closed = true;
  }
}

function latest() {
  return FakeSource.instances[FakeSource.instances.length - 1];
}

function createHarness(options = {}) {
  FakeSource.instances = [];
  const statuses = [];
  const messages = [];
  const stream = createSseReconnect({
    url: 'http://test/stream',
    createSource: (url) => new FakeSource(url),
    onMessage: (event) => messages.push(event.data),
    onStatus: (status) => statuses.push(status),
    ...options,
  });
  return { stream, statuses, messages };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('连接所有权', () => {
  it('重复 connect 复用同一实例，只有一条连接', () => {
    const { stream } = createHarness();
    const first = stream.connect();
    expect(stream.connect()).toBe(first);
    expect(FakeSource.instances).toHaveLength(1);
  });

  it('在途排程被显式 connect 取消，不会叠出第二条连接', async () => {
    // 断线后排程了重连，这期间宿主又手动 connect：定时器必须作废，
    // 否则到点会再多出一条连接。
    const { stream } = createHarness();
    stream.connect();
    latest().onerror();
    expect(stream.retryDelay).toBe(SSE_RETRY_INITIAL * 2);

    const manual = stream.connect();
    expect(FakeSource.instances).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(SSE_RETRY_MAX);
    expect(FakeSource.instances).toHaveLength(2);
    expect(manual.closed).toBe(false);
  });

  it('旧实例迟到的 onerror 不会影响新连接', async () => {
    const { stream } = createHarness();
    const original = stream.connect();
    const staleHandler = original.onerror; // release() 会把 handler 置 null，先抓住它
    original.onerror();
    expect(original.onerror).toBe(null);
    await vi.advanceTimersByTimeAsync(SSE_RETRY_INITIAL);
    const replacement = latest();
    expect(replacement).not.toBe(original);

    staleHandler(); // 迟到的旧实例回调：必须被 source !== failedSource 守卫挡住
    expect(replacement.closed).toBe(false);
    expect(stream.connected).toBe(true);
  });

  it('close 之后不再自动重连', async () => {
    const { stream } = createHarness();
    stream.connect();
    latest().onerror();
    stream.close();
    const count = FakeSource.instances.length;
    await vi.advanceTimersByTimeAsync(SSE_RETRY_MAX * 2);
    expect(FakeSource.instances).toHaveLength(count);
    expect(stream.connected).toBe(false);
    expect(stream.connect()).toBe(null);
  });
});

describe('退避与告警', () => {
  it('按 1s 起步指数退避，封顶 30s', async () => {
    const { stream } = createHarness();
    stream.connect();
    const delays = [];
    for (let attempt = 0; attempt < 7; attempt += 1) {
      latest().onerror();
      delays.push(stream.retryDelay);
      await vi.advanceTimersByTimeAsync(SSE_RETRY_MAX);
    }
    expect(delays[0]).toBe(SSE_RETRY_INITIAL * 2);
    expect(delays[delays.length - 1]).toBe(SSE_RETRY_MAX);
    expect(FakeSource.instances.length).toBeGreaterThan(1);
  });

  it('只在达到阈值那一次标记 notice，之后不再重复打扰', async () => {
    const { stream, statuses } = createHarness();
    stream.connect();
    for (let attempt = 0; attempt < SSE_NOTICE_AFTER + 2; attempt += 1) {
      latest().onerror();
      await vi.advanceTimersByTimeAsync(SSE_RETRY_MAX);
    }
    const notices = statuses.filter((status) => status.notice);
    expect(notices).toHaveLength(1);
    expect(notices[0].message).toContain('重连');
  });

  it('反复闪断（连上即断）仍能累计到告警阈值', async () => {
    // 一 onopen 就清零的话，这种连接永远到不了阈值，用户永远收不到提示。
    const { stream, statuses } = createHarness();
    stream.connect();
    for (let attempt = 0; attempt < SSE_NOTICE_AFTER; attempt += 1) {
      latest().onerror();
      await vi.advanceTimersByTimeAsync(SSE_RETRY_MAX);
      latest().onopen();
      await vi.advanceTimersByTimeAsync(0); // 没撑过稳定窗口
    }
    expect(statuses.filter((status) => status.notice)).toHaveLength(1);
  });

  it('稳定够久才清零，并回报一次 online', async () => {
    const { stream, statuses } = createHarness();
    stream.connect();
    latest().onerror();
    await vi.advanceTimersByTimeAsync(SSE_RETRY_INITIAL);
    latest().onopen();
    expect(stream.failures).toBe(1); // 还没到稳定窗口，不清零

    await vi.advanceTimersByTimeAsync(SSE_STABLE_AFTER);
    expect(stream.failures).toBe(0);
    expect(stream.retryDelay).toBe(SSE_RETRY_INITIAL);
    expect(statuses.filter((status) => status.state === 'online')).toHaveLength(1);
  });

  it('连接一开始就稳定时不重复播报 online', async () => {
    const { stream, statuses } = createHarness();
    stream.connect();
    latest().onopen();
    await vi.advanceTimersByTimeAsync(SSE_STABLE_AFTER);
    expect(statuses.filter((status) => status.state === 'online')).toHaveLength(0);
  });
});

describe('消息与回调', () => {
  it('消息转交 onMessage，URL 支持函数形式以便按当前状态生成', async () => {
    const urls = [];
    const { stream, messages } = createHarness({ url: () => `http://test/stream?at=${urls.length}` });
    urls.push('a');
    stream.connect();
    expect(latest().url).toBe('http://test/stream?at=1');
    latest().onmessage({ data: 'payload' });
    expect(messages).toEqual(['payload']);
  });

  it('onOpen 钩子每次连上都会触发', () => {
    const opens = [];
    const { stream } = createHarness({ onOpen: () => opens.push(1) });
    stream.connect();
    latest().onopen();
    expect(opens).toHaveLength(1);
  });
});

import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  CORRUPT_DRAFT_SUFFIX,
  DRAFT_KEY_PREFIX,
  SAVE_NOTICE_AFTER,
  STASH_FAILURE_KEY,
  bumpRestoreAttempts,
  clearCorruptDraft,
  clearDraft,
  clearRestoreAttempts,
  corruptDraftKey,
  draftKey,
  markStashFailure,
  parseDraft,
  quarantineDraft,
  readDraft,
  readRestoreAttempts,
  restoreAttemptsKey,
  shouldNoticeFailure,
  takeStashFailure,
  writeDraft,
} from '../src/projectDraftStore.js';

// R-01 的回归保护。此前草稿状态机内联在 main.js 顶层、不可导入测试，
// 于是第一版修复漏掉了真正失败的 catch 分支却无人发现。这些断言针对纯逻辑。

function createStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
    size: () => map.size,
  };
}

function createThrowingStorage() {
  return {
    getItem: () => { throw new Error('storage unavailable'); },
    setItem: () => { throw new Error('quota exceeded'); },
    removeItem: () => { throw new Error('storage unavailable'); },
  };
}

let storage;
beforeEach(() => {
  storage = createStorage();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('键命名', () => {
  it('草稿键沿用旧前缀并按项目分键', () => {
    expect(draftKey('p1')).toBe(`${DRAFT_KEY_PREFIX}:p1`);
    expect(draftKey('p1')).not.toBe(draftKey('p2'));
    expect(draftKey('')).toBe(`${DRAFT_KEY_PREFIX}:`);
  });

  it('隔离键与恢复次数按项目分键', () => {
    expect(corruptDraftKey('p1')).toBe(`${draftKey('p1')}${CORRUPT_DRAFT_SUFFIX}`);
    expect(corruptDraftKey('p1')).not.toBe(corruptDraftKey('p2'));
    expect(bumpRestoreAttempts(storage, 'p1')).toBe(1);
    expect(readRestoreAttempts(storage, 'p2')).toBe(0);
  });
});

describe('草稿读写', () => {
  it('写入后可读回，清除后为空', () => {
    expect(writeDraft(storage, 'p1', '{"a":1}')).toBe(true);
    expect(readDraft(storage, 'p1')).toBe('{"a":1}');
    expect(clearDraft(storage, 'p1')).toBe(true);
    expect(readDraft(storage, 'p1')).toBe(null);
  });

  it('项目之间互不干扰', () => {
    writeDraft(storage, 'p1', 'one');
    writeDraft(storage, 'p2', 'two');
    clearDraft(storage, 'p1');
    expect(readDraft(storage, 'p1')).toBe(null);
    expect(readDraft(storage, 'p2')).toBe('two');
  });

  it('storage 抛异常时返回安全值而不是抛出', () => {
    const broken = createThrowingStorage();
    expect(writeDraft(broken, 'p1', 'x')).toBe(false);
    expect(readDraft(broken, 'p1')).toBe(null);
    expect(clearDraft(broken, 'p1')).toBe(false);
  });
});

describe('草稿缓存失败标记（全局单键）', () => {
  it('下一次启动无论打开哪个项目都能提示到', () => {
    // 标记描述的是「上次会话丢了东西」，与项目无关；按项目分键会让它在
    // 下次启动打开别的项目时成为永远命中不到的孤儿，提示等于没有。
    markStashFailure(storage, 1700000000000);
    expect(storage.getItem(STASH_FAILURE_KEY)).toBe('1700000000000');
    expect(takeStashFailure(storage)).toBe(1700000000000);
  });

  it('读取后即清除，避免每次启动都提示', () => {
    markStashFailure(storage, 1700000000000);
    takeStashFailure(storage);
    expect(takeStashFailure(storage)).toBe(null);
  });

  it('标记值不是合法时间戳时返回 null 也不留下脏键', () => {
    storage.setItem(STASH_FAILURE_KEY, 'not-a-time');
    expect(takeStashFailure(storage)).toBe(null);
    expect(storage.getItem(STASH_FAILURE_KEY)).toBe(null);
  });

  it('无标记时返回 null', () => {
    expect(takeStashFailure(storage)).toBe(null);
  });

  it('storage 抛异常时不抛出', () => {
    const broken = createThrowingStorage();
    expect(markStashFailure(broken, 1700000000000)).toBe(false);
    expect(takeStashFailure(broken)).toBe(null);
  });
});

describe('恢复失败次数与隔离', () => {
  it('次数递增、可清零', () => {
    expect(readRestoreAttempts(storage, 'p1')).toBe(0);
    expect(bumpRestoreAttempts(storage, 'p1')).toBe(1);
    expect(bumpRestoreAttempts(storage, 'p1')).toBe(2);
    clearRestoreAttempts(storage, 'p1');
    expect(readRestoreAttempts(storage, 'p1')).toBe(0);
  });

  it('隔离后数据仍在（转存隔离键）且原键被清除', () => {
    writeDraft(storage, 'p1', '{"broken":');
    expect(quarantineDraft(storage, 'p1')).toBe(true);
    expect(readDraft(storage, 'p1')).toBe(null);
    expect(storage.getItem(corruptDraftKey('p1'))).toBe('{"broken":');
  });

  it('隔离键可回收：本项目已安全写回服务器后不再占配额', () => {
    // 只写不删会让隔离副本长期堆积（跨项目、跨版本各一份），而 localStorage 配额
    // 紧张正是本模块要可见地处理的问题。
    writeDraft(storage, 'p1', '{"broken":');
    writeDraft(storage, 'p2', '{"p2broken":');
    quarantineDraft(storage, 'p1');
    quarantineDraft(storage, 'p2');
    expect(clearCorruptDraft(storage, 'p1')).toBe(true);
    expect(storage.getItem(corruptDraftKey('p1'))).toBe(null);
    expect(storage.getItem(corruptDraftKey('p2'))).toBe('{"p2broken":');
  });

  it('无隔离键时清理不报错', () => {
    expect(clearCorruptDraft(storage, 'p1')).toBe(true);
  });

  it('无草稿时隔离返回 false', () => {
    expect(quarantineDraft(storage, 'p1')).toBe(false);
  });

  it('隔离副本写入失败时不删原草稿（它可能是唯一副本）', () => {
    writeDraft(storage, 'p1', '{"broken":');
    const quotaFull = {
      getItem: (key) => storage.getItem(key),
      setItem: () => { throw new Error('quota exceeded'); },
      removeItem: (key) => storage.removeItem(key),
    };
    expect(quarantineDraft(quotaFull, 'p1')).toBe(false);
    expect(storage.getItem(draftKey('p1'))).toBe('{"broken":');
  });

  it('计数值被写坏时按 0 兜底并能继续累加', () => {
    // localStorage 是用户可编辑的边界：脏值不能让隔离逻辑抛错。
    storage.setItem(restoreAttemptsKey('p1'), 'abc');
    expect(readRestoreAttempts(storage, 'p1')).toBe(0);
    expect(bumpRestoreAttempts(storage, 'p1')).toBe(1);
  });
});

describe('parseDraft', () => {
  it('合法 JSON 返回 ok 与解析结果', () => {
    expect(parseDraft('{"a":1}')).toEqual({ ok: true, value: { a: 1 } });
  });

  it('半截 JSON 返回失败但不抛出（草稿由调用方保留）', () => {
    expect(parseDraft('{"a":').ok).toBe(false);
  });

  it('空值返回失败', () => {
    expect(parseDraft(null).ok).toBe(false);
  });
});

describe('失败提示阈值', () => {
  it('达到阈值才提示，阈值是有意义的正整数', () => {
    expect(shouldNoticeFailure(SAVE_NOTICE_AFTER - 1)).toBe(false);
    expect(shouldNoticeFailure(SAVE_NOTICE_AFTER)).toBe(true);
    expect(SAVE_NOTICE_AFTER).toBeGreaterThan(1);
  });
});

import { STORAGE_KEYS } from './storageKeys.js';
// 项目草稿（未保存快照）状态机 —— 无 DOM、无全局依赖，storage 由调用方注入，可单元测试。
//
// 为什么单独成模块：R-01 的核心逻辑（草稿读/解析/应用/清除、失败标记、重试退避）
// 此前内联在 main.js 顶层，无法导入测试。结果是第一版修复漏掉了真正失败的 catch 分支，
// 而「最关键的修复恰恰没有回归保护」，也就无法被证伪。
//
// 断言机制：tests/projectDraftStore.test.js、scripts/check-project-save.mjs

// 沿用旧实现（main.js 的 PENDING_PROJECT_SAVE_KEY）的键格式，避免已存在的草稿变成孤儿。
export const DRAFT_KEY_PREFIX = STORAGE_KEYS.draftPrefix;
// 「上次关闭时有改动没能缓存进本地」是**一次会话**的事实，与具体项目无关：如果按项目分键，
// 下次启动打开别的项目（尤其关了「加载最近画布」时）就永远命中不到，标记成为孤儿、
// 提示永远不出现。所以用全局单键。
export const STASH_FAILURE_KEY = STORAGE_KEYS.stashFailure;
export const RESTORE_ATTEMPTS_KEY_PREFIX = STORAGE_KEYS.restoreAttemptsPrefix;
// 隔离键后缀：恢复反复失败的草稿转存到这里，保留数据但停止静默重放。
export const CORRUPT_DRAFT_SUFFIX = '.corrupt';

// 连续保存失败达到该次数必须给可见提示（否则后端长时间不可用时会呈现「已保存」的假象）
export const SAVE_NOTICE_AFTER = 3;
// 草稿连续恢复失败达到该次数后转存为隔离键（跨会话累计，见 main.js 里唯一的清零时机）
export const RESTORE_ATTEMPT_LIMIT = 3;
// 注：保存失败的重试退避由 projectSaveRetry.js 负责（可测的排程器），此处不重复定义。

export function draftKey(projectId) {
  return `${DRAFT_KEY_PREFIX}:${projectId || ''}`;
}

export function restoreAttemptsKey(projectId) {
  return `${RESTORE_ATTEMPTS_KEY_PREFIX}:${projectId || ''}`;
}

export function corruptDraftKey(projectId) {
  return `${draftKey(projectId)}${CORRUPT_DRAFT_SUFFIX}`;
}

function readRaw(storage, key) {
  try {
    return storage.getItem(key);
  } catch (error) {
    console.warn('[projectDraft] 读取本地缓存失败：', error);
    return null;
  }
}

function writeRaw(storage, key, value) {
  try {
    storage.setItem(key, value);
    return true;
  } catch (error) {
    console.warn('[projectDraft] 写入本地缓存失败：', error);
    return false;
  }
}

function removeRaw(storage, key) {
  try {
    storage.removeItem(key);
    return true;
  } catch (error) {
    console.warn('[projectDraft] 清理本地缓存失败：', error);
    return false;
  }
}

/** 只读取、不删除。删除必须发生在「解析成功 → 应用成功 → 保存成功」之后。 */
export function readDraft(storage, projectId) {
  return readRaw(storage, draftKey(projectId));
}

export function writeDraft(storage, projectId, serialized) {
  return writeRaw(storage, draftKey(projectId), serialized);
}

export function clearDraft(storage, projectId) {
  return removeRaw(storage, draftKey(projectId));
}

/** 记录「关闭时草稿没能写进本地」。全局单键：下一次启动无论打开哪个项目都要提示到。 */
export function markStashFailure(storage, at = Date.now()) {
  return writeRaw(storage, STASH_FAILURE_KEY, String(at));
}

/** 读取并清除缓存失败标记；无标记返回 null。 */
export function takeStashFailure(storage) {
  const raw = readRaw(storage, STASH_FAILURE_KEY);
  if (raw == null) return null;
  removeRaw(storage, STASH_FAILURE_KEY);
  const at = Number(raw);
  return Number.isFinite(at) ? at : null;
}

export function readRestoreAttempts(storage, projectId) {
  const raw = readRaw(storage, restoreAttemptsKey(projectId));
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

export function bumpRestoreAttempts(storage, projectId) {
  const next = readRestoreAttempts(storage, projectId) + 1;
  writeRaw(storage, restoreAttemptsKey(projectId), String(next));
  return next;
}

export function clearRestoreAttempts(storage, projectId) {
  return removeRaw(storage, restoreAttemptsKey(projectId));
}

/**
 * 把草稿转存到隔离键并移除原键。
 * 用途：草稿反复恢复失败时保留数据但停止重放，避免每次启动都「静默失败一次」。
 */
export function quarantineDraft(storage, projectId) {
  const raw = readRaw(storage, draftKey(projectId));
  if (raw == null) return false;
  if (!writeRaw(storage, corruptDraftKey(projectId), raw)) return false;
  return clearDraft(storage, projectId);
}

/**
 * 清掉本项目的隔离草稿。
 * 隔离键此前只写不删：项目 id 会变、每次隔离都留一份，最终反过来挤占 localStorage 配额
 * ——而配额正是本模块要可见地处理的问题。调用时机：本项目已经有一条内容成功落到服务器，
 * 说明本地那份坏数据不再具有唯一副本价值。
 */
export function clearCorruptDraft(storage, projectId) {
  return removeRaw(storage, corruptDraftKey(projectId));
}

/** 解析草稿：失败不抛异常，交由调用方决定保留/隔离。 */
export function parseDraft(raw) {
  if (raw == null) return { ok: false, reason: 'empty' };
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false, reason: 'invalid-json' };
  }
}

export function shouldNoticeFailure(failures, threshold = SAVE_NOTICE_AFTER) {
  return failures >= threshold;
}

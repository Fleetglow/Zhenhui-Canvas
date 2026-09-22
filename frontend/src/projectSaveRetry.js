// 项目保存的重试排程器 —— 无 DOM、无全局依赖，定时器与时钟由调用方注入，可单元测试。
//
// 为什么单独成模块：R-01 的第一次修复只把排程加在「退避窗口内」的分支上，真正失败的
// catch 分支没有续链，而这段逻辑内联在 main.js 顶层、不可导入测试，于是「看起来修好了」
// 无法被证伪。把「什么时候排程、退避多久、撞上在途请求怎么办、什么时候停」抽出来之后，
// 这些行为都有回归保护。
//
// 「耗尽之后怎么办」是这个模块的核心取舍：预算用完**不能**变成「不再重试」，因为
// 未保存的数据还在内存里，断链就等于赌用户不会关页面。所以改成降频常驻重试
// （每 slowDelay 一次），既不再每次编辑都打后端，也保留自愈的可能。
//
// 断言机制：tests/projectSaveRetry.test.js、scripts/check-project-save.mjs

export const SAVE_RETRY_LIMIT = 6;
export const SAVE_RETRY_BASE_DELAY = 5000;
export const SAVE_RETRY_MAX_DELAY = 60000;
// 退避预算用完后，降频但不停：给一个固定间隔继续试，直到成功或用户自己重试。
// 必须**严格大于** maxDelay，否则「降频」名不副实，外部也看不出已经从爆发退避转入低频。
export const SAVE_RETRY_SLOW_DELAY = 120000;
// 撞上在途请求时的改判间隔：这一次没有真正尝试保存，所以不该消耗退避预算。
export const SAVE_RETRY_BUSY_DELAY = 1000;

export function createSaveRetryScheduler({
  run,
  isBusy = () => false,
  onSlowMode = () => {},
  limit = SAVE_RETRY_LIMIT,
  baseDelay = SAVE_RETRY_BASE_DELAY,
  maxDelay = SAVE_RETRY_MAX_DELAY,
  slowDelay = SAVE_RETRY_SLOW_DELAY,
  busyDelay = SAVE_RETRY_BUSY_DELAY,
  now = () => Date.now(),
  scheduleTimer = (fn, delay) => setTimeout(fn, delay),
  cancelTimer = (handle) => clearTimeout(handle),
}) {
  let handle = null;
  let attempt = 0;
  let nextAt = 0;
  let slow = false;
  let slowNotified = false;

  function arm(delay) {
    nextAt = now() + delay;
    handle = scheduleTimer(fire, delay);
  }

  function fire() {
    handle = null;
    // 正忙：只改判时刻，不递增 attempt —— 预算是给「真正失败的尝试」用的。
    if (isBusy()) {
      arm(busyDelay);
      return;
    }
    run();
  }

  /**
   * 排一次重试。返回 false 表示已有在途排程（不叠加定时器）。
   * 预算耗尽后进入低频模式，onSlowMode 只在第一次进入时回调一次。
   */
  function schedule() {
    if (handle !== null) return false;
    if (attempt >= limit) {
      slow = true;
      if (!slowNotified) {
        slowNotified = true;
        onSlowMode(attempt);
      }
      arm(slowDelay);
      return true;
    }
    attempt += 1;
    arm(Math.min(baseDelay * 2 ** (attempt - 1), maxDelay));
    return true;
  }

  return {
    schedule,
    /** 成功或进入终态时调用：清掉在途定时器，退避重新从第一次算起。 */
    reset() {
      if (handle !== null) {
        cancelTimer(handle);
        handle = null;
      }
      attempt = 0;
      nextAt = 0;
      slow = false;
      slowNotified = false;
    },
    get attempt() {
      return attempt;
    },
    get pending() {
      return handle !== null;
    },
    /** 退避预算已用完，正在按 slowDelay 低频重试。 */
    get slowMode() {
      return slow;
    },
    get nextAttemptAt() {
      return nextAt;
    },
  };
}

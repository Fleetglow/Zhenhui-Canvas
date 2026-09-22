// SSE 长连接的「连接所有权 + 断线重连」共享实现 —— 无 DOM、无全局依赖，可单元测试。
//
// 为什么必须共享：设置流与项目流此前各写一份退避重连，两处的**清零时机**已经漂移 ——
// 项目流一 onopen 就清零失败计数，设置流要稳定 10s 才清零。反复闪断（连上即断）时
// 前者永远到不了告警阈值，用户收不到任何提示，正是 R-05 的原始缺陷形态。
// 收敛到一处后，「什么时候算恢复」只有一种实现，两个宿主不可能再各修一半。
//
// 断言机制：tests/sseReconnect.test.js

export const SSE_RETRY_INITIAL = 1000;
export const SSE_RETRY_MAX = 30000;
export const SSE_NOTICE_AFTER = 3;
// 连上之后要稳定这么久才认为连接恢复正常。若一 onopen 就清零，闪断时计数永远归零。
export const SSE_STABLE_AFTER = 10000;

export function createSseReconnect({
  url,
  onMessage,
  onOpen,
  // 状态通道：每次排程重连都会回调一次（notice 在达到阈值那一次为 true），连接
  // 稳定后回调一次 online。宿主据此决定用哪条渠道告知用户 —— 有 toast 的页面弹
  // toast，没有 toast 的宿主（首页）由面板内联显示，不会再出现 console-only。
  onStatus,
  label = '实时同步',
  noticeAfter = SSE_NOTICE_AFTER,
  stableAfter = SSE_STABLE_AFTER,
  initialDelay = SSE_RETRY_INITIAL,
  maxDelay = SSE_RETRY_MAX,
  createSource = (target) => new EventSource(target),
  scheduleTimer = (fn, delay) => setTimeout(fn, delay),
  cancelTimer = (handle) => clearTimeout(handle),
}) {
  let source = null;
  let retryTimer = null;
  let stableTimer = null;
  let retryDelay = initialDelay;
  let failures = 0;
  let closedByCaller = false;

  function clearStableTimer() {
    if (stableTimer === null) return;
    cancelTimer(stableTimer);
    stableTimer = null;
  }

  function clearRetryTimer() {
    if (retryTimer === null) return;
    cancelTimer(retryTimer);
    retryTimer = null;
  }

  // 摘掉回调再关：重连后旧实例若还挂着 handler，它迟到的 onerror 会把新连接关掉。
  function release(target) {
    target.onopen = null;
    target.onmessage = null;
    target.onerror = null;
    target.close();
  }

  function markOnline() {
    retryDelay = initialDelay;
    if (failures === 0) return;
    failures = 0;
    onStatus?.({ state: 'online', message: `${label}已恢复` });
  }

  function handleFailure(failedSource) {
    if (source !== failedSource) return;
    // 连接没稳住就又断了：取消「稳定」计时，失败计数继续累积
    clearStableTimer();
    release(failedSource);
    source = null;
    failures += 1;
    if (retryTimer !== null) return;
    const delay = retryDelay;
    retryDelay = Math.min(retryDelay * 2, maxDelay);
    onStatus?.({
      state: 'reconnecting',
      message: `${label}已断开，${Math.round(delay / 1000)} 秒后重连`,
      delay,
      failures,
      notice: failures === noticeAfter,
    });
    retryTimer = scheduleTimer(() => {
      retryTimer = null;
      connect();
    }, delay);
  }

  function connect() {
    if (closedByCaller) return null;
    // 显式 connect 优先于在途排程：否则「手动重连 + 待触发的定时器」会叠出两条连接。
    clearRetryTimer();
    if (source) return source;
    const next = createSource(typeof url === 'function' ? url() : url);
    source = next;
    next.onopen = () => {
      onOpen?.();
      clearStableTimer();
      if (stableAfter <= 0) {
        markOnline();
        return;
      }
      stableTimer = scheduleTimer(() => {
        stableTimer = null;
        markOnline();
      }, stableAfter);
    };
    next.onmessage = (event) => onMessage?.(event);
    next.onerror = () => handleFailure(next);
    return next;
  }

  return {
    connect,
    close() {
      closedByCaller = true;
      clearRetryTimer();
      clearStableTimer();
      if (!source) return;
      const target = source;
      source = null;
      release(target);
    },
    get connected() {
      return source !== null;
    },
    get failures() {
      return failures;
    },
    get retryDelay() {
      return retryDelay;
    },
  };
}

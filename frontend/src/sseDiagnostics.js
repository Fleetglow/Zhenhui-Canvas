// SSE 断线原因的旁路诊断 —— 与 sseReconnect.js 一样保持无 DOM、无全局依赖。
//
// 为什么需要：EventSource 读不到 HTTP 状态码。后端订阅超限返回 429 时，前端只收到
// 一个 onerror，与断网走**完全相同**的路径 —— 提示「正在自动重试」并无限退避。
// 用户永远不知道真正该做的是「关掉几个标签页」，只会一直等一个注定失败的重连。
// 这里在达到告警阈值的那一次读一次 /api/health，触顶就把提示换成可操作版本；
// 读不到或读失败一律静默退回原提示（断网场景不该让人去关标签页）。
//
// 为什么两条流必须共用一份：此前只有项目流做了诊断、设置流没有，正是 sseReconnect.js
// 想要消灭的「两处各修一半」形态 —— 同一个故障在两个页面给出不同指引。

// 后端 SSE_MAX_SUBSCRIBERS 的前端镜像，**仅在 /api/health 没下发上限时兜底**。
// 后端调整阈值请改 backend/main.py 的 SSE_MAX_SUBSCRIBERS（会随 health 下发），
// 这里只是「健康检查不可达」路径下的降级值，不是第二份真相。
const FALLBACK_MAX_SUBSCRIBERS = 32;

// health.sse 里各条流对应的计数字段名。
const SUBSCRIBER_FIELD = {
  project: 'projectSubscribers',
  settings: 'generalSettingsSubscribers',
};

/**
 * 把「SSE 已断开」细化为可操作原因。
 *
 * @param {'project'|'settings'} kind 哪条流
 * @param {string} fallback 无法判定时的原文案（断网场景应原样沿用）
 * @returns {Promise<string>} 触顶时返回可操作文案，否则返回 fallback
 *
 * 已知局限：/api/health 只暴露**全局**订阅数，不按 clientId 细分。因此「同一页面
 * 开满单客户端上限（SSE_MAX_SUBSCRIBERS_PER_CLIENT）」导致的 429 这里识别不出来，
 * 仍会退回泛化提示。要覆盖它得让 health 支持按 clientId 查询，属 F-08 的后续项。
 */
export async function describeSseFailure(kind, fallback) {
  try {
    const response = await fetch('/api/health');
    if (!response.ok) return fallback;
    const health = await response.json();
    const sse = health?.sse ?? {};
    const limit = Number(sse.limits?.maxSubscribers ?? FALLBACK_MAX_SUBSCRIBERS);
    const current = Number(sse[SUBSCRIBER_FIELD[kind]] ?? 0);
    if (current >= limit) {
      return '实时连接数已达上限，请关闭其他标签页后刷新本页';
    }
  } catch {
    // 健康检查自己也失败 = 大概率是真断网，保持原提示
  }
  return fallback;
}

// Shared by canvas Agent and independent conversations.
export function agentContextLabel(meta, selected = {}) {
  const estimate = Number(meta.estimate?.inputTokens);
  const capacity = meta.capacity?.contextWindow;
  const known = meta.capacity?.source === 'configured' && Number.isFinite(capacity) && capacity > 0;
  const parts = [`上次请求上下文估算 ${Number.isFinite(estimate) ? estimate : '未知'} tokens（非精确计量）`,
    known ? `模型容量 ${capacity}${Number.isFinite(estimate) ? ` · 约 ${(estimate / capacity * 100).toFixed(1)}%` : ''}` : '模型容量未知'];
  if (meta.model) parts.push(`上次模型 ${meta.model.platformId || ''} / ${meta.model.model || '未知'}${meta.model.platformId !== selected.textPlatformId || meta.model.model !== selected.textModel ? '（与当前模型不同）' : ''}`);
  if (meta.scope) parts.push(`范围 ${{ attachments: '附加节点', selection: '当前选区', viewport: '当前视口', all: '整张画布' }[meta.scope.mode] || meta.scope.mode} · 允许 ${meta.scope.allowedNodeCount} / 纳入 ${meta.scope.includedNodeCount} · 遗漏 ${meta.scope.omittedNodeCount || 0} 节点`);
  if (meta.history?.omittedTurns) parts.push(`历史裁剪 ${meta.history.omittedTurns} 轮`);
  if (meta.history?.legacyIncomplete) parts.push('旧历史信息不完整');
  if (meta.estimate?.imageEstimateUncertain) parts.push('图片 token 估算不确定');
  for (const warning of meta.warnings || []) parts.push(warning.message || warning.code);
  return parts.join('；');
}

export const IMAGE_TIMEOUT_PARAMS = { fetchMs: 20000, stallMs: 60000, totalMs: 240000, maxPlatforms: 3, enabled: true };

export const planImageCandidates = (models, maxPlatforms = IMAGE_TIMEOUT_PARAMS.maxPlatforms) => {
  const list = [];
  for (const item of Array.isArray(models) ? models : []) {
    if (!item?.platformId || !item?.model || list.some((entry) => entry.platformId === item.platformId)) continue;
    list.push({ platformId: item.platformId, model: item.model });
  }
  const limit = Number(maxPlatforms);
  return list.slice(0, Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : IMAGE_TIMEOUT_PARAMS.maxPlatforms);
};

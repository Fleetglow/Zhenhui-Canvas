import { icons } from './icons.js';
import { renderAgentQuestion } from './AgentQuestion.js';

const labels = { plan_update: '更新计划', ask_user: '等待用户回答', skill_read_file: '读取技能资料', generate_images: '生成图片' };
const at = (value) => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number < 1e11 ? number * 1000 : number : 0;
};
const safeSkillText = (value) => String(value ?? '').replace(/(?:[A-Za-z]:[\\/]|\\\\|\/(?:[^/\s]+\/))[^\r\n]*/g, '[路径已隐藏]').slice(0, 240);
function step(title, content, failed = false) {
  const detail = document.createElement('details');
  detail.className = `agent-execution-step${failed ? ' is-unconfirmed' : ''}`;
  const summary = document.createElement('summary');
  summary.textContent = title;
  const icon = document.createElement('span');
  icon.className = 'agent-execution-tool-icon';
  icon.innerHTML = icons['agent-tool'];
  summary.append(icon);
  detail.append(summary);
  if (content) {
    const pre = document.createElement('pre');
    pre.textContent = content;
    detail.append(pre);
  }
  return detail;
}

export function renderModelEvent(event, platformName) {
  const name = `${platformName(event.platformId)} / ${event.model || ''}`;
  const detail = step(event.type === 'model_attempt' ? `正在调用模型：${name}`
    : event.type === 'model_switch' ? `正在切换备用模型：${name}`
      : event.type === 'model_failed' ? `模型调用失败：${name}${event.elapsedMs != null ? ` · ${(event.elapsedMs / 1000).toFixed(1)}s` : ''} · ${event.reason || '请求失败'}`
        : `模型响应成功：${name}${event.elapsedMs != null ? ` · ${(event.elapsedMs / 1000).toFixed(1)}s` : ''}`);
  detail.classList.add('agent-model-event');
  return detail;
}

export function renderImageEvent(event, platformName) {
  const name = `${platformName(event.platformId)} / ${event.model || ''}`;
  const elapsed = Number.isFinite(Number(event.elapsedMs)) ? `${(Number(event.elapsedMs) / 1000).toFixed(1)}s` : '';
  const index = (Number(event.index) || 0) + 1;
  const target = `${platformName(event.switchTo?.platformId)} / ${event.switchTo?.model || ''}`;
  const title = event.type === 'image_model_attempt' ? `正在使用 ${name} 生成图片…（第 ${index} 张）`
    : event.type === 'image_model_switch' ? `已切换平台：${name} → ${target}（原因：${event.reason || '请求失败'}）`
      : event.type === 'image_model_failed' ? `生图失败：${name} — ${event.reason || '请求失败'}${elapsed ? `（等待 ${elapsed}）` : ''}`
        : `生图成功：${name}（耗时 ${elapsed || '未知'}，共尝试 ${Number(event.attempts) || 1} 个平台）`;
  const detail = step(title);
  detail.classList.add('agent-image-event');
  if (event.type === 'image_model_failed') detail.classList.add('is-failed');
  return detail;
}

export function renderSkillEvent(event, platformName) {
  const failed = event.type === 'skill_failed';
  const title = failed ? `技能加载失败 · ${safeSkillText(event.skillId || '未知技能')}`
    : event.type === 'skill_request' ? '技能正文已加入本次请求'
      : `技能加载完成 · ${safeSkillText(event.name || event.skillId || '未知技能')}`;
  const content = failed ? `错误代码：${safeSkillText(event.code || '未知')}\n失败原因：${safeSkillText(event.reason || '加载失败')}`
    : `技能：${safeSkillText(event.name || event.skillId || '未知技能')}\n冻结 skillId：${safeSkillText(event.skillId || '未知')}\n实际版本：${safeSkillText(event.version || '未知')}${event.type === 'skill_request' ? `\n模型：${safeSkillText(platformName(event.platformId))} / ${safeSkillText(event.model || '未知')}` : '\n仅表示技能正文加载并冻结成功'}`;
  const detail = step(title, content, failed);
  detail.classList.add('agent-skill-event');
  detail.open = failed;
  return detail;
}

// 只读服务端执行记录；不授权操作、不请求模型，也不重放历史工具。
export function renderAgentExecution(job, platformName = (id) => id || '未知平台', { onAnswer, onCancel, questionDrafts, onQuestionDraftChange } = {}) {
  const records = document.createElement('div');
  records.className = 'agent-execution-records';
  const entries = [];
  const events = Array.isArray(job.events) ? job.events : [];
  const history = Array.isArray(job.toolHistory) ? job.toolHistory : [];
  const questions = Array.isArray(job.questions) ? job.questions : [];
  const renderedQuestions = new Set();
  const isExecutionReceipt = (result) => result.phase === 'execution';
  let answerIndex = 0;
  for (const event of events) {
    let node;
    if (['model_attempt', 'model_switch', 'model_selected', 'model_failed'].includes(event.type)) node = renderModelEvent(event, platformName);
    else if (['skill_loaded', 'skill_request', 'skill_failed'].includes(event.type)) node = renderSkillEvent(event, platformName);
    else if (event.type?.startsWith('image_model_')) node = renderImageEvent(event, platformName);
    else if (event.type === 'tool_authorized') node = step(`已授权工具 · ${labels[event.tool] || event.tool}`);
    else if (event.type === 'user_answer') {
      const saved = questions.find((item) => event.questionId && item.questionId === event.questionId
        || event.step != null && item.step === event.step)
        || questions.filter((item) => item.answerStatus === 'answered')[answerIndex];
      answerIndex += 1;
      if (saved) renderedQuestions.add(saved);
      const question = event.question?.question ? event : saved;
      node = question ? renderAgentQuestion({ ...question, answerStatus: 'answered' }) : step('已提交回答 · 继续任务');
    }
    if (node) {
      node.dataset.stepKey = `event:${event.type}:${event.at}:${entries.length}`;
      entries.push({ at: at(event.at), node });
    }
  }
  for (const result of history) {
    const supersededValidation = result.phase === 'validation' && history.some((item) => item.phase === 'execution'
      && (item.operationId ? item.operationId === result.operationId : item.step === result.step && item.index === result.index && item.tool === result.tool));
    if (result.tool === 'ask_user' || supersededValidation) continue;
    const executionReceipt = isExecutionReceipt(result);
    const failed = executionReceipt && result.ok === false;
    const status = executionReceipt ? result.ok === true ? '已完成' : failed ? '失败' : '结果未确认' : '已校验 · 待执行';
    const title = `${labels[result.tool] || result.tool} · ${status}`;
    const node = step(title, `${result.tool}\n参数：${JSON.stringify(result.args || {}, null, 2)}\n结果：${JSON.stringify(result.result ?? result.error ?? (executionReceipt ? '未确认' : '等待执行回执'), null, 2)}`, failed);
    node.open = failed;
    node.dataset.stepKey = `tool:${result.step}:${result.operationId || result.index || result.tool}:${result.at}`;
    entries.push({ at: at(result.at), node });
  }
  for (const question of questions) {
    if (renderedQuestions.has(question)) continue;
    const node = renderAgentQuestion(question);
    node.dataset.stepKey = `question:${question.questionId || question.step}`;
    entries.push({ at: at(question.at), node });
  }
  if (!['success', 'error', 'cancelled', 'interrupted'].includes(job.status)) {
    const pending = [...history.filter((result) => result.step === job.step
      && (result.phase === 'execution' || result.phase == null && result.ok !== true))];
    for (const operation of job.result?.operations || []) {
      if (operation.tool === 'plan_update') continue;
      if (operation.tool === 'ask_user') {
        if (events.some((event) => event.type === 'user_answer' && (event.questionId === operation.operationId || event.step === job.step))) continue;
        const record = job.questionRecord || { question: operation.args, content: job.result?.reply };
        const questionKey = `${job.jobId || job.runId || ''}:${operation.operationId || record.questionId || record.step || job.step}`;
        const questionRecord = { ...record, questionId: record.questionId || operation.operationId,
          question: record.question || operation.args };
        const node = renderAgentQuestion(questionRecord, { active: job.status === 'waiting_user' && job.clientStatus !== 'stopping' && !questionRecord.answerStatus, onAnswer, onCancel,
          onDraft: questionDrafts?.get?.(questionKey) || '', onDraftChange: (value) => onQuestionDraftChange?.(questionKey, value) });
        node.dataset.stepKey = `question:${questionKey}`;
        entries.push({ at: at(events[events.length - 1]?.at) || at(job.startedAt), node });
        continue;
      }
      const index = pending.findIndex((result) => result.operationId && operation.operationId
        ? result.operationId === operation.operationId
        : result.tool === operation.tool && JSON.stringify(result.args || {}) === JSON.stringify(operation.args || {}));
      if (index >= 0) { pending.splice(index, 1); continue; }
      const node = step(`${labels[operation.tool] || operation.tool} · ${job.status === 'waiting_user' ? '等待回答' : '处理中'}`, `参数：${JSON.stringify(operation.args || {}, null, 2)}`);
      node.dataset.stepKey = `pending:${operation.operationId || operation.tool}`;
      entries.push({ at: Date.now(), node });
    }
  }
  entries.sort((a, b) => a.at - b.at);
  for (const entry of entries) records.append(entry.node);
  const plan = Array.isArray(job.plan) ? job.plan : [];
  if (plan.length) {
    const details = document.createElement('details');
    details.className = 'agent-plan agent-run-plan';
    details.dataset.stepKey = 'plan';
    details.open = true;
    const summary = document.createElement('summary');
    summary.textContent = '执行计划';
    const list = document.createElement('ol');
    for (const item of plan) {
      const row = document.createElement('li');
      const status = item.status || 'pending';
      row.className = `is-${status}`;
      row.textContent = `${status === 'completed' ? '✓' : status === 'running' ? '…' : status === 'cancelled' ? '×' : '○'} ${typeof item === 'string' ? item : item.title || item.text || item.content || ''}`;
      list.append(row);
    }
    details.append(summary, list);
    records.prepend(details);
  }
  if (!records.childElementCount) return records;
  if (job.status === 'success' && !events.some((event) => ['model_failed', 'skill_failed', 'tool_failed'].includes(event.type)) && history.filter(isExecutionReceipt).every((result) => result.ok === true)) {
    const details = document.createElement('details');
    details.className = 'agent-execution-history';
    details.dataset.stepKey = 'history';
    const summary = document.createElement('summary');
    const count = events.filter((event) => ['model_attempt', 'model_switch'].includes(event.type)).length;
    summary.textContent = [count && `${count} 次模型请求`, history.filter(isExecutionReceipt).length && `${history.filter(isExecutionReceipt).length} 次工具调用`].filter(Boolean).join(' · ') || '执行记录';
    details.append(summary, records);
    return details;
  }
  return records;
}

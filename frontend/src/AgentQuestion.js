const optionText = (value) => String(value && typeof value === 'object'
  ? value.label ?? value.text ?? value.title ?? value.name ?? value.style ?? value.value ?? '' : value ?? '').slice(0, 200).trim();

export function renderAgentQuestion(record, { active = false, onAnswer, onCancel, onDraftChange, onDraft = '' } = {}) {
  const snapshot = record.question || {};
  const answered = record.answerStatus === 'answered';
  const card = document.createElement(answered ? 'details' : 'div');
  card.className = `agent-question${answered ? ' is-answered' : ''}`;
  const header = answered ? document.createElement('summary') : card;
  const body = answered ? document.createElement('div') : card;
  if (answered) { body.className = 'agent-question-body'; card.open = !record.collapsed; card.append(header); }
  if (record.content && record.content !== snapshot.question) {
    const context = document.createElement('div'); context.className = 'agent-question-context'; context.textContent = record.content; body.append(context);
  }
  const title = document.createElement('strong'); title.textContent = snapshot.question || '请补充创作需求'; header.append(title);
  if (record.answerStatus || !active) {
    const label = document.createElement('span'); label.className = `agent-question-label${answered ? ' is-answered' : ''}`;
    label.textContent = answered ? '已回答' : record.answerStatus === 'submitted' ? '已提交 · 等待确认'
      : record.answerStatus === 'unconfirmed' ? '回答未确认 · 请核对服务端状态' : '历史问题';
    header.append(label);
    if (answered) { const arrow = document.createElement('span'); arrow.className = 'agent-question-chevron'; arrow.setAttribute('aria-hidden', 'true'); header.append(arrow); }
    else if (record.answerStatus) card.dataset.unconfirmed = '1';
  }
  const options = document.createElement('div'); options.className = 'agent-question-options';
  for (const [index, option] of (Array.isArray(snapshot.options) ? snapshot.options : []).entries()) {
    const answer = optionText(option);
    const row = document.createElement(active && answer ? 'button' : 'div');
    row.textContent = `${index + 1}. ${option && typeof option === 'object' ? JSON.stringify(option, null, 2) : String(option ?? '')}`;
    if (row.tagName === 'BUTTON') { row.type = 'button'; row.addEventListener('click', () => onAnswer?.(answer)); }
    options.append(row);
  }
  body.append(options);
  if (active && (snapshot.allowFreeform ?? !(Array.isArray(snapshot.options) && snapshot.options.length))) {
    const form = document.createElement('form'); form.className = 'agent-question-form';
    const input = document.createElement('input'); input.placeholder = '输入你的回答'; input.setAttribute('aria-label', '输入你的回答'); input.maxLength = 1000; input.required = true; input.value = String(onDraft ?? '');
    input.addEventListener('input', () => onDraftChange?.(input.value));
    const submit = document.createElement('button'); submit.type = 'submit'; submit.textContent = '回答';
    form.append(input, submit); form.addEventListener('submit', (event) => { event.preventDefault(); if (input.value.trim()) onAnswer?.(input.value.trim()); }); body.append(form);
  }
  if (Object.hasOwn(record, 'answer')) {
    const answer = document.createElement('div'); answer.className = 'agent-question-answer'; answer.textContent = `提交回答：\n${record.answer}`; body.append(answer);
  }
  if (active) {
    const cancel = document.createElement('button'); cancel.type = 'button'; cancel.className = 'agent-question-cancel'; cancel.textContent = '取消任务'; cancel.addEventListener('click', () => onCancel?.()); card.append(cancel);
  }
  if (answered) card.append(body);
  return card;
}

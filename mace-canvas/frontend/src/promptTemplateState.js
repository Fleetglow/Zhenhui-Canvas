export const DEFAULT_GROUP_ID = 'group-default';
export const MAX_GROUP_NAME_LENGTH = 30;
export const MAX_TEMPLATE_NAME_LENGTH = 30;

function characterCount(value) {
  return Array.from(value).length;
}

function createInitialTemplates() {
  const rows = [
    ['template-default', '通用提示词', DEFAULT_GROUP_ID, '请清晰描述目标、限制条件和期望输出。'],
    ['template-view', '多机位九宫格', 'group-view', '使用多个互补机位展示同一主体。'],
    ['template-storyboard-1', '三段式分镜', 'group-storyboard', '按开场、发展、结尾拆分画面。'],
    ['template-storyboard-2', '动作连续分镜', 'group-storyboard', '保持人物动作和空间关系连续。'],
    ['template-storyboard-3', '情绪递进分镜', 'group-storyboard', '让情绪逐镜递进并在末镜收束。'],
    ...Array.from({ length: 6 }, (_, index) => [
      `template-character-${index + 1}`,
      `角色模板 ${index + 1}`,
      'group-character',
      `描述角色外观、姿态与情绪 ${index + 1}。`,
    ]),
    ['template-product-1', '产品主视觉', 'group-product', '突出产品主体、材质和核心卖点。'],
    ['template-product-2', '产品场景图', 'group-product', '将产品置于真实使用场景中。'],
    ['template-light', '柔和侧光', 'group-light', '使用柔和侧光塑造层次和体积。'],
    ['template-mine-1', '我的模板 1', 'group-mine', '自定义提示词示例一。'],
    ['template-mine-2', '我的模板 2', 'group-mine', '自定义提示词示例二。'],
  ];
  return rows.map(([id, name, groupId, content]) => ({ id, name, groupId, content }));
}

export function createPromptTemplateState() {
  return {
    version: 1,
    groups: [
      { id: DEFAULT_GROUP_ID, name: '默认', isDefault: true, order: 0 },
      { id: 'group-view', name: '视角', isDefault: false, order: 1 },
      { id: 'group-storyboard', name: '分镜', isDefault: false, order: 2 },
      { id: 'group-character', name: '角色', isDefault: false, order: 3 },
      { id: 'group-product', name: '产品', isDefault: false, order: 4 },
      { id: 'group-light', name: '光影', isDefault: false, order: 5 },
      { id: 'group-mine', name: '我的', isDefault: false, order: 6 },
    ],
    templates: createInitialTemplates(),
    nextTemplateId: 100,
    nextGroupId: 100,
  };
}

export function restorePromptTemplateState(payload) {
  if (!payload || !Array.isArray(payload.groups) || !Array.isArray(payload.templates)) {
    return createPromptTemplateState();
  }

  const groups = payload.groups
    .filter((group) => group && String(group.id || '').trim() && String(group.name || '').trim())
    .map((group, order) => ({
      id: String(group.id),
      name: String(group.name).trim(),
      isDefault: String(group.id) === DEFAULT_GROUP_ID,
      order,
    }));
  if (!groups.some((group) => group.id === DEFAULT_GROUP_ID)) {
    groups.unshift({ id: DEFAULT_GROUP_ID, name: '默认', isDefault: true, order: 0 });
  }
  const uniqueGroups = [...new Map(groups.map((group) => [group.id, group])).values()]
    .sort((a, b) => (a.id === DEFAULT_GROUP_ID ? -1 : b.id === DEFAULT_GROUP_ID ? 1 : Number(a.order) - Number(b.order)))
    .map((group, order) => ({ ...group, order }));
  const groupIds = new Set(uniqueGroups.map((group) => group.id));
  const templates = payload.templates
    .filter((template) => template && String(template.id || '').trim() && String(template.name || '').trim() && String(template.content || '').trim())
    .map((template) => ({
      id: String(template.id),
      name: String(template.name).trim(),
      groupId: groupIds.has(String(template.groupId)) ? String(template.groupId) : DEFAULT_GROUP_ID,
      content: String(template.content).trim(),
      image: String(template.image || ''),
    }));
  const nextId = (items, prefix) => Math.max(99, ...items.map((item) => Number(String(item.id).match(new RegExp(`^${prefix}-(\\d+)$`))?.[1]) || 0)) + 1;
  return {
    version: 1,
    groups: uniqueGroups,
    templates,
    nextTemplateId: Math.max(Number(payload.nextTemplateId) || 0, nextId(templates, 'template')),
    nextGroupId: Math.max(Number(payload.nextGroupId) || 0, nextId(uniqueGroups, 'group')),
  };
}

function requireGroup(state, groupId) {
  const group = state.groups.find((item) => item.id === groupId);
  if (!group) throw new Error('所属分组不存在');
  return group;
}

function normalizedGroupName(name) {
  const normalized = String(name ?? '').trim();
  if (!normalized) throw new Error('请输入分组名称');
  if (characterCount(normalized) > MAX_GROUP_NAME_LENGTH) {
    throw new Error(`分组名称不能超过${MAX_GROUP_NAME_LENGTH}个字符`);
  }
  return normalized;
}

function ensureUniqueGroupName(state, name, exceptId = null) {
  if (state.groups.some((group) => group.id !== exceptId && group.name === name)) {
    throw new Error('分组名称已存在');
  }
}

export function filterTemplates(state, { groupId = 'all', query = '' } = {}) {
  const normalized = String(query).trim().toLocaleLowerCase('zh-CN');
  return state.templates.filter((template) => {
    const inGroup = groupId === 'all' || template.groupId === groupId;
    const searchable = `${template.name}\n${template.content}`.toLocaleLowerCase('zh-CN');
    return inGroup && (!normalized || searchable.includes(normalized));
  });
}

export function validateTemplateInput(input) {
  const normalizedName = String(input.name ?? '').trim();
  return Object.fromEntries([
    ['name', !normalizedName
      ? '请输入模板名称'
      : characterCount(normalizedName) > MAX_TEMPLATE_NAME_LENGTH
        ? `模板名称不能超过${MAX_TEMPLATE_NAME_LENGTH}个字符`
        : ''],
    ['groupId', input.groupId ? '' : '请选择所属分组'],
    ['content', input.content?.trim() ? '' : '请输入提示词内容'],
  ].filter(([, message]) => message));
}

export function saveTemplate(state, input) {
  const errors = validateTemplateInput(input);
  if (Object.keys(errors).length) throw new Error(Object.values(errors)[0]);
  requireGroup(state, input.groupId);

  const values = {
    name: input.name.trim(),
    groupId: input.groupId,
    content: input.content.trim(),
    image: String(input.image ?? ''),
  };

  if (input.id) {
    const existing = state.templates.find((template) => template.id === input.id);
    if (!existing) throw new Error('模板不存在');
    Object.assign(existing, values);
    return existing;
  }

  const template = { id: `template-${state.nextTemplateId++}`, ...values };
  state.templates.push(template);
  return template;
}

export function duplicateTemplate(state, templateId) {
  const source = state.templates.find((template) => template.id === templateId);
  if (!source) throw new Error('模板不存在');
  return saveTemplate(state, {
    name: `${source.name} 副本`,
    groupId: source.groupId,
    content: source.content,
    image: source.image,
  });
}

export function deleteTemplate(state, templateId) {
  const index = state.templates.findIndex((template) => template.id === templateId);
  if (index < 0) return false;
  state.templates.splice(index, 1);
  return true;
}

export function addGroup(state, name) {
  const normalized = normalizedGroupName(name);
  ensureUniqueGroupName(state, normalized);
  const group = {
    id: `group-${state.nextGroupId++}`,
    name: normalized,
    isDefault: false,
    order: state.groups.length,
  };
  state.groups.push(group);
  return group;
}

export function renameGroup(state, groupId, name) {
  const group = requireGroup(state, groupId);
  if (group.isDefault) throw new Error('默认分组不可重命名');
  const normalized = normalizedGroupName(name);
  ensureUniqueGroupName(state, normalized, groupId);
  group.name = normalized;
  return group;
}

export function reorderGroups(state, orderedIds) {
  const available = new Map(state.groups.map((group) => [group.id, group]));
  const uniqueIds = [...new Set(orderedIds)].filter((id) => available.has(id) && id !== DEFAULT_GROUP_ID);
  const missingIds = state.groups
    .map((group) => group.id)
    .filter((id) => id !== DEFAULT_GROUP_ID && !uniqueIds.includes(id));
  const finalIds = [DEFAULT_GROUP_ID, ...uniqueIds, ...missingIds];
  state.groups = finalIds.map((id, order) => ({ ...available.get(id), order }));
  return finalIds;
}

export function deleteGroup(state, groupId, strategy) {
  const group = requireGroup(state, groupId);
  if (group.isDefault) throw new Error('默认分组不可删除');
  const templateIds = state.templates.filter((template) => template.groupId === groupId);

  if (templateIds.length && !['delete-templates', 'move-to-default'].includes(strategy)) {
    throw new Error('请选择分组内模板的处理方式');
  }

  if (strategy === 'delete-templates') {
    state.templates = state.templates.filter((template) => template.groupId !== groupId);
  } else if (strategy === 'move-to-default') {
    state.templates.forEach((template) => {
      if (template.groupId === groupId) template.groupId = DEFAULT_GROUP_ID;
    });
  }

  state.groups = state.groups.filter((item) => item.id !== groupId);
  reorderGroups(state, state.groups.map((item) => item.id));
  return true;
}

export function countTemplatesByGroup(state) {
  const counts = new Map(state.groups.map((group) => [group.id, 0]));
  state.templates.forEach((template) => {
    counts.set(template.groupId, (counts.get(template.groupId) || 0) + 1);
  });
  return counts;
}

export function resolveSelectedTemplateId(visibleTemplates, currentId) {
  if (visibleTemplates.some((template) => template.id === currentId)) return currentId;
  return visibleTemplates[0]?.id ?? null;
}

export function mergePrompt(current, template, mode) {
  const templateText = String(template ?? '');
  if (mode === 'replace' || !String(current ?? '').trim()) return templateText;
  if (mode !== 'append') throw new Error('不支持的模板应用方式');
  return `${String(current).replace(/\s+$/, '')}\n${templateText}`;
}

export const DEFAULT_GROUP_ID = 'group-default';
export const MAX_GROUP_NAME_LENGTH = 30;
export const MAX_TEMPLATE_NAME_LENGTH = 30;

function characterCount(value) {
  return Array.from(value).length;
}

export function createPromptTemplateState() {
  return {
    version: 1,
    groups: [{ id: DEFAULT_GROUP_ID, name: '默认', isDefault: true, order: 0 }],
    templates: [],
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
      groupId: groupIds.has(String(template.groupId)) ? String(template.groupId) : uniqueGroups[0].id,
      content: String(template.content).trim(),
      image: String(template.image || ''),
      updatedAt: Number(template.updatedAt) || 0,
      favorite: Boolean(template.favorite),
      source: String(template.source ?? '').trim(),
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

export function filterTemplates(state, { groupId = 'all', query = '', favoriteOnly = false, source = 'all' } = {}) {
  const normalized = String(query).trim().toLocaleLowerCase('zh-CN');
  const groupOrder = new Map(state.groups.map((group) => [group.id, group.order]));
  return state.templates.filter((template) => {
    const inGroup = groupId === 'all' || template.groupId === groupId;
    const matchesFavorite = !favoriteOnly || Boolean(template.favorite);
    const templateSource = template.source || 'custom';
    const matchesSource = source === 'all' || templateSource === source;
    const searchable = `${template.name}\n${template.content}`.toLocaleLowerCase('zh-CN');
    return inGroup && matchesFavorite && matchesSource && (!normalized || searchable.includes(normalized));
  }).sort((a, b) => (groupOrder.get(a.groupId) ?? Infinity) - (groupOrder.get(b.groupId) ?? Infinity) || Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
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

  const existing = input.id ? state.templates.find((template) => template.id === input.id) : null;
  if (input.id && !existing) throw new Error('模板不存在');

  const values = {
    name: input.name.trim(),
    groupId: input.groupId,
    content: input.content.trim(),
    image: String(input.image ?? ''),
    updatedAt: Date.now(),
    favorite: input.favorite !== undefined ? Boolean(input.favorite) : Boolean(existing?.favorite),
    source: input.source !== undefined ? String(input.source ?? '').trim() : (existing?.source || 'custom'),
  };

  if (existing) {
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
    favorite: false,
    source: 'custom',
  });
}

export function toggleTemplateFavorite(state, templateId, favorite) {
  const template = state.templates.find((item) => item.id === templateId);
  if (!template) throw new Error('模板不存在');
  template.favorite = favorite === undefined ? !template.favorite : Boolean(favorite);
  return template;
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
  const missingIds = state.groups.map((group) => group.id).filter((id) => id !== DEFAULT_GROUP_ID && !uniqueIds.includes(id));
  const finalIds = [DEFAULT_GROUP_ID, ...uniqueIds, ...missingIds];
  state.groups = finalIds.map((id, order) => ({ ...available.get(id), order }));
  return finalIds;
}

export function deleteGroup(state, groupId, strategy) {
  const group = requireGroup(state, groupId);
  if (group.isDefault) throw new Error('默认分组不可删除');
  if (state.groups.length <= 1) throw new Error('至少保留一个分组');
  const templateIds = state.templates.filter((template) => template.groupId === groupId);
  const targetGroupId = state.groups.find((item) => item.id !== groupId)?.id;

  if (templateIds.length && !['delete-templates', 'move-to-default'].includes(strategy)) {
    throw new Error('请选择分组内模板的处理方式');
  }

  if (strategy === 'delete-templates') {
    state.templates = state.templates.filter((template) => template.groupId !== groupId);
  } else if (strategy === 'move-to-default') {
    state.templates.forEach((template) => {
      if (template.groupId === groupId) template.groupId = targetGroupId;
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

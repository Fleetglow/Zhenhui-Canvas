import { describe, it, expect } from 'vitest';
import {
  DEFAULT_GROUP_ID,
  MAX_GROUP_NAME_LENGTH,
  MAX_TEMPLATE_NAME_LENGTH,
  createPromptTemplateState,
  restorePromptTemplateState,
  filterTemplates,
  validateTemplateInput,
  saveTemplate,
  duplicateTemplate,
  deleteTemplate,
  addGroup,
  renameGroup,
  reorderGroups,
  deleteGroup,
  countTemplatesByGroup,
  resolveSelectedTemplateId,
  mergePrompt,
} from '../src/promptTemplateState.js';

// 断言全部基于 promptTemplateState.js 的实际实现行为（非源码文本）。
// 该模块是纯状态机：零 import、零 DOM 依赖，可直接在 node 环境下测试。

describe('createPromptTemplateState', () => {
  it('返回带默认分组的初始状态', () => {
    expect(createPromptTemplateState()).toEqual({
      version: 1,
      groups: [{ id: DEFAULT_GROUP_ID, name: '默认', isDefault: true, order: 0 }],
      templates: [],
      nextTemplateId: 100,
      nextGroupId: 100,
    });
  });

  it('每次调用返回全新对象（避免跨用例状态污染）', () => {
    const a = createPromptTemplateState();
    const b = createPromptTemplateState();
    a.templates.push({ id: 'x' });
    expect(b.templates).toHaveLength(0);
  });
});

describe('restorePromptTemplateState', () => {
  it('payload 为空或结构非法时回退到初始状态', () => {
    const initial = createPromptTemplateState();
    expect(restorePromptTemplateState(null)).toEqual(initial);
    expect(restorePromptTemplateState(undefined)).toEqual(initial);
    expect(restorePromptTemplateState({ groups: 'x', templates: [] })).toEqual(initial);
    expect(restorePromptTemplateState({ groups: [], templates: 'x' })).toEqual(initial);
  });

  it('缺失默认分组时自动补回，并按 id 去重后重排 order', () => {
    const restored = restorePromptTemplateState({
      groups: [
        { id: 'group-7', name: ' 风景 ' },
        { id: 'group-7', name: 'dup' },
      ],
      templates: [],
    });
    // 去重保留后者；默认分组被 unshift 到最前，order 连续重排
    expect(restored.groups).toEqual([
      { id: DEFAULT_GROUP_ID, name: '默认', isDefault: true, order: 0 },
      { id: 'group-7', name: 'dup', isDefault: false, order: 1 },
    ]);
  });

  it('模板字段被 trim，且指向不存在分组的模板回落到首个分组', () => {
    const restored = restorePromptTemplateState({
      groups: [{ id: 'group-default', name: '默认' }],
      templates: [{ id: 'template-5', name: ' A ', content: ' c ', groupId: 'nope' }],
    });
    expect(restored.templates).toEqual([
      { id: 'template-5', name: 'A', groupId: 'group-default', content: 'c', image: '', updatedAt: 0 },
    ]);
  });

  it('丢弃 id/name/content 缺失的模板与分组', () => {
    const restored = restorePromptTemplateState({
      groups: [{ id: '', name: '无 id' }, { id: 'g', name: '   ' }],
      templates: [{ id: 'template-1', name: '', content: 'c' }, { id: '', name: 'n', content: 'c' }],
    });
    expect(restored.groups).toHaveLength(1); // 仅保留默认分组
    expect(restored.templates).toHaveLength(0);
  });

  it('nextTemplateId/nextGroupId 取 payload 值与现存 id 最大值 +1 的较大者', () => {
    const restored = restorePromptTemplateState({
      groups: [{ id: 'group-default', name: '默认' }, { id: 'group-105', name: 'g' }],
      templates: [{ id: 'template-142', name: 'n', content: 'c', groupId: 'group-105' }],
      nextTemplateId: 3,
      nextGroupId: 0,
    });
    expect(restored.nextTemplateId).toBe(143);
    expect(restored.nextGroupId).toBe(106);
  });
});

describe('validateTemplateInput', () => {
  it('返回所有命中的错误信息', () => {
    expect(validateTemplateInput({})).toEqual({
      name: '请输入模板名称',
      groupId: '请选择所属分组',
      content: '请输入提示词内容',
    });
  });

  it('名称超长报错，且按字符（码点）计数', () => {
    expect(validateTemplateInput({ name: 'x'.repeat(MAX_TEMPLATE_NAME_LENGTH + 1), groupId: 'g', content: 'c' }))
      .toEqual({ name: `模板名称不能超过${MAX_TEMPLATE_NAME_LENGTH}个字符` });
    // emoji 每个算 1 个字符（Array.from 按码点计数）
    expect(validateTemplateInput({ name: '😀'.repeat(31), groupId: 'g', content: 'c' }))
      .toEqual({ name: `模板名称不能超过${MAX_TEMPLATE_NAME_LENGTH}个字符` });
  });

  it('全部合法时返回空对象', () => {
    expect(validateTemplateInput({ name: 'n', groupId: 'g', content: 'c' })).toEqual({});
  });
});

describe('saveTemplate', () => {
  it('新建模板使用自增 id 并 trim 字段', () => {
    const state = createPromptTemplateState();
    const group = addGroup(state, '风景');
    const template = saveTemplate(state, { name: ' 日落 ', groupId: group.id, content: ' sunset ', image: null });
    expect(template).toMatchObject({
      id: 'template-100',
      name: '日落',
      groupId: group.id,
      content: 'sunset',
      image: '',
    });
    expect(state.nextTemplateId).toBe(101);
    expect(state.templates).toHaveLength(1);
  });

  it('输入非法时抛出首个错误信息', () => {
    const state = createPromptTemplateState();
    expect(() => saveTemplate(state, { name: '', groupId: '', content: '' })).toThrow('请输入模板名称');
  });

  it('分组不存在时抛错', () => {
    const state = createPromptTemplateState();
    expect(() => saveTemplate(state, { name: 'n', groupId: 'ghost', content: 'c' })).toThrow('所属分组不存在');
  });

  it('带 id 时更新现有模板', () => {
    const state = createPromptTemplateState();
    const created = saveTemplate(state, { name: 'n', groupId: DEFAULT_GROUP_ID, content: 'c' });
    const updated = saveTemplate(state, { id: created.id, name: 'n2', groupId: DEFAULT_GROUP_ID, content: 'c2' });
    expect(updated.id).toBe(created.id);
    expect(updated.name).toBe('n2');
    expect(updated.content).toBe('c2');
    expect(state.templates).toHaveLength(1);
  });

  it('带 id 但模板不存在时抛错', () => {
    const state = createPromptTemplateState();
    expect(() => saveTemplate(state, { id: 'template-999', name: 'n', groupId: DEFAULT_GROUP_ID, content: 'c' }))
      .toThrow('模板不存在');
  });
});

describe('duplicateTemplate', () => {
  it('复制出带「副本」后缀的新模板，内容一致', () => {
    const state = createPromptTemplateState();
    const source = saveTemplate(state, { name: '日落', groupId: DEFAULT_GROUP_ID, content: 'c', image: 'i' });
    const copy = duplicateTemplate(state, source.id);
    expect(copy).toMatchObject({ name: '日落 副本', content: 'c', image: 'i', groupId: DEFAULT_GROUP_ID });
    expect(copy.id).not.toBe(source.id);
    expect(state.templates).toHaveLength(2);
  });

  it('源模板不存在时抛错', () => {
    const state = createPromptTemplateState();
    expect(() => duplicateTemplate(state, 'ghost')).toThrow('模板不存在');
  });
});

describe('deleteTemplate', () => {
  it('存在则删除并返回 true', () => {
    const state = createPromptTemplateState();
    const t = saveTemplate(state, { name: 'n', groupId: DEFAULT_GROUP_ID, content: 'c' });
    expect(deleteTemplate(state, t.id)).toBe(true);
    expect(state.templates).toHaveLength(0);
  });

  it('不存在返回 false 且不抛错', () => {
    const state = createPromptTemplateState();
    expect(deleteTemplate(state, 'ghost')).toBe(false);
  });
});

describe('addGroup', () => {
  it('新增分组 id 自增、order 追加在末尾', () => {
    const state = createPromptTemplateState();
    const group = addGroup(state, ' 风景 ');
    expect(group).toEqual({ id: 'group-100', name: '风景', isDefault: false, order: 1 });
    expect(state.nextGroupId).toBe(101);
  });

  it('空名、超长名、重名分别抛错', () => {
    const state = createPromptTemplateState();
    expect(() => addGroup(state, '   ')).toThrow('请输入分组名称');
    expect(() => addGroup(state, 'x'.repeat(MAX_GROUP_NAME_LENGTH + 1))).toThrow('分组名称不能超过30个字符');
    addGroup(state, '风景');
    expect(() => addGroup(state, '风景')).toThrow('分组名称已存在');
  });
});

describe('renameGroup', () => {
  it('重命名非默认分组', () => {
    const state = createPromptTemplateState();
    const group = addGroup(state, '风景');
    expect(renameGroup(state, group.id, ' 山川 ')).toMatchObject({ id: group.id, name: '山川' });
  });

  it('默认分组不可重命名', () => {
    const state = createPromptTemplateState();
    expect(() => renameGroup(state, DEFAULT_GROUP_ID, 'x')).toThrow('默认分组不可重命名');
  });

  it('与其它分组重名时抛错，但允许改成自身原名', () => {
    const state = createPromptTemplateState();
    const a = addGroup(state, 'A');
    addGroup(state, 'B');
    expect(() => renameGroup(state, a.id, 'B')).toThrow('分组名称已存在');
    expect(renameGroup(state, a.id, 'A')).toBeDefined();
  });

  it('分组不存在时抛错', () => {
    const state = createPromptTemplateState();
    expect(() => renameGroup(state, 'ghost', 'x')).toThrow('所属分组不存在');
  });
});

describe('reorderGroups', () => {
  it('默认分组永远第一，忽略未知 id，漏掉的 id 补到末尾，order 连续重排', () => {
    const state = createPromptTemplateState();
    const a = addGroup(state, 'A');
    const b = addGroup(state, 'B');
    const c = addGroup(state, 'C');
    const result = reorderGroups(state, [c.id, a.id, 'unknown']);
    expect(result).toEqual([DEFAULT_GROUP_ID, c.id, a.id, b.id]);
    expect(state.groups.map((g) => `${g.id}#${g.order}`)).toEqual([
      `${DEFAULT_GROUP_ID}#0`, `${c.id}#1`, `${a.id}#2`, `${b.id}#3`,
    ]);
  });
});

describe('deleteGroup', () => {
  function stateWithGroup() {
    const state = createPromptTemplateState();
    const group = addGroup(state, 'A');
    saveTemplate(state, { name: 't1', groupId: group.id, content: 'c1' });
    return { state, group };
  }

  it('删除空分组无需策略', () => {
    const state = createPromptTemplateState();
    const group = addGroup(state, '空组');
    expect(deleteGroup(state, group.id)).toBe(true);
    expect(state.groups.map((g) => g.id)).toEqual([DEFAULT_GROUP_ID]);
  });

  it('组内有模板且未给策略时抛错', () => {
    const { state, group } = stateWithGroup();
    expect(() => deleteGroup(state, group.id)).toThrow('请选择分组内模板的处理方式');
  });

  it('策略 delete-templates：连模板一起删除', () => {
    const { state, group } = stateWithGroup();
    expect(deleteGroup(state, group.id, 'delete-templates')).toBe(true);
    expect(state.templates).toHaveLength(0);
    expect(state.groups.map((g) => g.id)).toEqual([DEFAULT_GROUP_ID]);
  });

  it('策略 move-to-default：模板迁移到目标分组后删除分组', () => {
    const { state, group } = stateWithGroup();
    expect(deleteGroup(state, group.id, 'move-to-default')).toBe(true);
    expect(state.templates.map((t) => t.groupId)).toEqual([DEFAULT_GROUP_ID]);
    expect(state.groups.map((g) => g.id)).toEqual([DEFAULT_GROUP_ID]);
  });

  it('默认分组不可删除、不存在的分组抛错', () => {
    const state = createPromptTemplateState();
    expect(() => deleteGroup(state, DEFAULT_GROUP_ID, 'delete-templates')).toThrow('默认分组不可删除');
    expect(() => deleteGroup(state, 'ghost', 'delete-templates')).toThrow('所属分组不存在');
  });
});

describe('filterTemplates', () => {
  function seeded() {
    const state = createPromptTemplateState();
    const groupA = addGroup(state, 'A');
    const sunset = saveTemplate(state, { name: '日落', groupId: groupA.id, content: 'sunset' });
    const sunrise = saveTemplate(state, { name: '日出', groupId: DEFAULT_GROUP_ID, content: 'sunrise' });
    sunset.updatedAt = 1000;
    sunrise.updatedAt = 5000;
    return { state, groupA, sunset, sunrise };
  }

  it('默认返回全部，按分组 order 升序、组内 updatedAt 降序', () => {
    const { state } = seeded();
    expect(filterTemplates(state, {}).map((t) => t.name)).toEqual(['日出', '日落']);
  });

  it('组内按 updatedAt 降序', () => {
    const state = createPromptTemplateState();
    const older = saveTemplate(state, { name: '旧', groupId: DEFAULT_GROUP_ID, content: 'c' });
    const newer = saveTemplate(state, { name: '新', groupId: DEFAULT_GROUP_ID, content: 'c' });
    older.updatedAt = 1000;
    newer.updatedAt = 2000;
    expect(filterTemplates(state, {}).map((t) => t.name)).toEqual(['新', '旧']);
  });

  it('按分组过滤', () => {
    const { state, groupA } = seeded();
    expect(filterTemplates(state, { groupId: groupA.id }).map((t) => t.name)).toEqual(['日落']);
  });

  it('query 同时匹配 name/content，大小写不敏感', () => {
    const { state } = seeded();
    expect(filterTemplates(state, { query: '日' })).toHaveLength(2);
    expect(filterTemplates(state, { query: 'SUNSET' }).map((t) => t.name)).toEqual(['日落']);
  });
});

describe('countTemplatesByGroup', () => {
  it('返回每个分组的模板数量（含 0）', () => {
    const state = createPromptTemplateState();
    const groupA = addGroup(state, 'A');
    saveTemplate(state, { name: 'a1', groupId: groupA.id, content: 'c' });
    saveTemplate(state, { name: 'a2', groupId: groupA.id, content: 'c' });
    saveTemplate(state, { name: 'd1', groupId: DEFAULT_GROUP_ID, content: 'c' });
    const counts = countTemplatesByGroup(state);
    expect(counts).toBeInstanceOf(Map);
    expect(counts.get(groupA.id)).toBe(2);
    expect(counts.get(DEFAULT_GROUP_ID)).toBe(1);
  });
});

describe('resolveSelectedTemplateId', () => {
  it('当前 id 可见则保留', () => {
    expect(resolveSelectedTemplateId([{ id: 'x' }, { id: 'y' }], 'y')).toBe('y');
  });
  it('当前 id 不可见时回落到首个', () => {
    expect(resolveSelectedTemplateId([{ id: 'x' }], 'zz')).toBe('x');
  });
  it('列表为空时返回 null', () => {
    expect(resolveSelectedTemplateId([], 'zz')).toBeNull();
  });
});

describe('mergePrompt', () => {
  it('replace 模式直接返回模板', () => {
    expect(mergePrompt('旧内容', '新模板', 'replace')).toBe('新模板');
  });
  it('当前内容为空时（任意模式）返回模板', () => {
    expect(mergePrompt('   ', '新模板', 'append')).toBe('新模板');
    expect(mergePrompt(null, '新模板', 'append')).toBe('新模板');
    // 空当前内容会短路 mode 校验，非法 mode 也不抛错
    expect(mergePrompt('', '新模板', '不合法')).toBe('新模板');
  });
  it('append 模式去掉当前内容尾部空白后换行拼接', () => {
    expect(mergePrompt('你好   ', '世界', 'append')).toBe('你好\n世界');
  });
  it('当前内容非空且 mode 非法时抛错', () => {
    expect(() => mergePrompt('a', 'b', 'zzz')).toThrow('不支持的模板应用方式');
  });
  it('模板为 null 时视为空串', () => {
    expect(mergePrompt('a', null, 'append')).toBe('a\n');
  });
});

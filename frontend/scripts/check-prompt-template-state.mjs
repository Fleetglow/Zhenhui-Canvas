import assert from 'node:assert/strict';
import {
  DEFAULT_GROUP_ID,
  MAX_GROUP_NAME_LENGTH,
  MAX_TEMPLATE_NAME_LENGTH,
  addGroup,
  countTemplatesByGroup,
  createPromptTemplateState,
  deleteGroup,
  deleteTemplate,
  duplicateTemplate,
  filterTemplates,
  mergePrompt,
  renameGroup,
  reorderGroups,
  resolveSelectedTemplateId,
  restorePromptTemplateState,
  saveTemplate,
  validateTemplateInput,
} from '../src/promptTemplateState.js';

const state = createPromptTemplateState();
const defaultGroup = state.groups.find((group) => group.isDefault);

assert.equal(defaultGroup.id, DEFAULT_GROUP_ID);
assert.equal(defaultGroup.name, '默认');
assert.equal(state.templates.length, 0);
assert.equal(state.groups.length, 1);

saveTemplate(state, { name: '多机位九宫格', groupId: DEFAULT_GROUP_ID, content: '九宫格构图' });
saveTemplate(state, { name: '动作连续分镜', groupId: DEFAULT_GROUP_ID, content: '空间关系连续' });
const defaultTemplates = filterTemplates(state, { groupId: DEFAULT_GROUP_ID });
assert.ok(defaultTemplates.every((template) => template.groupId === DEFAULT_GROUP_ID));
assert.ok(filterTemplates(state, { query: '九宫格' }).some((template) => template.name === '多机位九宫格'));
assert.ok(filterTemplates(state, { query: '空间关系' }).some((template) => template.name === '动作连续分镜'));

const image = 'data:image/png;base64,dGVzdA==';
const added = saveTemplate(state, {
  name: '测试模板',
  groupId: DEFAULT_GROUP_ID,
  content: '测试提示词',
  image,
});
assert.equal(added.name, '测试模板');
assert.equal(added.image, image);

const edited = saveTemplate(state, {
  id: added.id,
  name: '测试模板已编辑',
  groupId: DEFAULT_GROUP_ID,
  content: '新内容',
  image: '',
});
assert.equal(edited.content, '新内容');
assert.equal(edited.image, '');

edited.image = image;
const copied = duplicateTemplate(state, edited.id);
assert.equal(copied.name, '测试模板已编辑 副本');
assert.equal(copied.image, image);
assert.equal(deleteTemplate(state, copied.id), true);
assert.equal(deleteTemplate(state, 'missing'), false);

assert.deepEqual(validateTemplateInput({ name: '', groupId: '', content: '' }), {
  name: '请输入模板名称',
  groupId: '请选择所属分组',
  content: '请输入提示词内容',
});
assert.equal(MAX_GROUP_NAME_LENGTH, 30);
assert.equal(MAX_TEMPLATE_NAME_LENGTH, 30);
assert.equal(validateTemplateInput({
  name: 'a'.repeat(30),
  groupId: DEFAULT_GROUP_ID,
  content: 'x',
}).name, undefined);
assert.equal(validateTemplateInput({
  name: 'a'.repeat(31),
  groupId: DEFAULT_GROUP_ID,
  content: 'x',
}).name, '模板名称不能超过30个字符');

const newGroup = addGroup(state, '新分组');
assert.equal(newGroup.name, '新分组');
const limitGroup = addGroup(state, '分'.repeat(30));
assert.equal(limitGroup.name.length, 30);
assert.throws(() => addGroup(state, '分'.repeat(31)), /分组名称不能超过30个字符/);
assert.throws(() => renameGroup(state, limitGroup.id, '组'.repeat(31)), /分组名称不能超过30个字符/);
assert.throws(() => addGroup(state, ' 新分组 '), /分组名称已存在/);
assert.throws(() => renameGroup(state, newGroup.id, '默认'), /分组名称已存在/);
assert.throws(() => renameGroup(state, DEFAULT_GROUP_ID, '新默认'), /默认分组不可重命名/);

const orderedIds = reorderGroups(state, state.groups.map((group) => group.id).reverse());
assert.equal(orderedIds[0], DEFAULT_GROUP_ID);

const movable = saveTemplate(state, {
  name: '待迁移',
  groupId: newGroup.id,
  content: '迁移内容',
});
deleteGroup(state, newGroup.id, 'move-to-default');
assert.equal(state.templates.find((template) => template.id === movable.id).groupId, DEFAULT_GROUP_ID);

const deleteGroupState = createPromptTemplateState();
const deleteTarget = addGroup(deleteGroupState, '视角');
const doomed = saveTemplate(deleteGroupState, { name: '视角模板', groupId: deleteTarget.id, content: '视角内容' });
deleteGroup(deleteGroupState, deleteTarget.id, 'delete-templates');
assert.equal(deleteGroupState.templates.some((template) => template.id === doomed.id), false);
assert.throws(() => deleteGroup(state, DEFAULT_GROUP_ID, 'delete-templates'), /默认分组不可删除/);

const counts = countTemplatesByGroup(state);
assert.equal(counts.get(DEFAULT_GROUP_ID), 4);

assert.equal(resolveSelectedTemplateId([], edited.id), null);
assert.equal(resolveSelectedTemplateId(state.templates, 'missing'), state.templates[0].id);
assert.equal(resolveSelectedTemplateId(state.templates, edited.id), edited.id);

assert.equal(mergePrompt('', '模板', 'append'), '模板');
assert.equal(mergePrompt('原内容', '模板', 'append'), '原内容\n模板');
assert.equal(mergePrompt('原内容\n', '模板', 'append'), '原内容\n模板');
assert.equal(mergePrompt('原内容', '模板', 'replace'), '模板');

const restored = restorePromptTemplateState({
  version: 1,
  groups: [
    { id: 'group-custom', name: '持久化分组', order: 0 },
    { id: DEFAULT_GROUP_ID, name: '默认', order: 1 },
  ],
  templates: [
    { id: 'template-250', name: '持久化模板', groupId: 'group-custom', content: '持久化内容', image: '/api/assets/input/template.png' },
    { id: 'template-251', name: '失效分组模板', groupId: 'missing', content: '迁移到默认' },
  ],
  nextTemplateId: 200,
  nextGroupId: 120,
});
assert.equal(restored.groups[0].id, DEFAULT_GROUP_ID);
assert.equal(restored.templates[0].image, '/api/assets/input/template.png');
assert.equal(restored.templates[1].groupId, DEFAULT_GROUP_ID);
assert.equal(restored.nextTemplateId, 252);
assert.equal(restored.nextGroupId, 120);
assert.equal(restorePromptTemplateState(null).templates.length, 0);

console.log('prompt template state checks passed');

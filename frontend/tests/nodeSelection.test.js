import { describe, it, expect } from 'vitest';
import { NodeManager } from '../src/NodeManager.js';

// setSelection 是选中态的唯一入口（不变量由 check-selection-ownership.mjs 静态锁定）。
// 这里用 Object.create 绕过 constructor（其依赖 DOM / PixiJS），只测该方法的纯逻辑：
// 重设选中集合与活动节点，并把结果同步到 main.js 消费的 state 镜像。
const makeManager = () => {
  const manager = Object.create(NodeManager.prototype);
  manager.state = {};
  return manager;
};

describe('NodeManager.setSelection', () => {
  it('显式 active：重设源与镜像', () => {
    const manager = makeManager();
    manager.setSelection([1, 2], { active: 2 });

    expect(manager.selectedId).toBe(2);
    expect([...manager.selectedIds]).toEqual([1, 2]);
    // 镜像必须与源一致 —— 这正是原先 9 处手工赋值最容易漏掉的一点
    expect(manager.state.selectedNodeId).toBe(2);
    expect([...manager.state.selectedNodeIds]).toEqual([1, 2]);
  });

  it('未传 active：推断为集合最后一个（与原实现 at(-1) 语义一致）', () => {
    const manager = makeManager();
    manager.setSelection([3, 5, 7], {});

    expect(manager.selectedId).toBe(7);
    expect(manager.state.selectedNodeId).toBe(7);
  });

  it('显式 active 为 null：不推断，用于「集合非空但无活动节点」', () => {
    const manager = makeManager();
    manager.setSelection([1, 2], { active: null });

    expect(manager.selectedId).toBeNull();
    expect([...manager.selectedIds]).toEqual([1, 2]);
    expect(manager.state.selectedNodeId).toBeNull();
    expect([...manager.state.selectedNodeIds]).toEqual([1, 2]);
  });

  it('空集合：清空源与镜像（deselectAll 路径）', () => {
    const manager = makeManager();
    manager.setSelection([]);

    expect(manager.selectedId).toBeNull();
    expect(manager.selectedIds.size).toBe(0);
    expect(manager.state.selectedNodeId).toBeNull();
    expect(manager.state.selectedNodeIds.size).toBe(0);
  });

  it('写入的是集合副本：外部数组后续变化不影响内部状态', () => {
    const manager = makeManager();
    const ids = [1, 2];
    manager.setSelection(ids, { active: 1 });
    ids.push(3);

    expect([...manager.selectedIds]).toEqual([1, 2]);
    expect([...manager.state.selectedNodeIds]).toEqual([1, 2]);
  });

  it('重复调用是幂等的：镜像不会因多次同步而与源分叉', () => {
    const manager = makeManager();
    manager.setSelection([1, 2], { active: 2 });
    manager.setSelection(manager.selectedIds, { active: manager.selectedId });

    expect(manager.selectedId).toBe(2);
    expect([...manager.selectedIds]).toEqual([1, 2]);
    expect(manager.state.selectedNodeId).toBe(2);
    expect([...manager.state.selectedNodeIds]).toEqual([1, 2]);
  });
});

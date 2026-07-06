// Mace Canvas - 视口裁剪 (PixiJS v8 版本)
// 只渲染视口内的对象，提升性能

export class ViewportCulling {
  constructor(app) {
    this.app = app;
    this.position = { x: 0, y: 0 };
    this.zoom = 1;

    // 空间索引对象列表
    /** @type {Map<string, {id, x, y, width, height, visible}>} */
    this.objects = new Map();
  }

  // 注册对象到空间索引
  addObject(obj) {
    this.objects.set(obj.id, {
      id: obj.id,
      x: obj.x,
      y: obj.y,
      width: obj.width,
      height: obj.height,
      visible: true,
      obj,
    });
  }

  // 从空间索引移除对象
  removeObject(id) {
    this.objects.delete(id);
  }

  // 更新对象位置
  updateObjectPosition(obj) {
    const entry = this.objects.get(obj.id);
    if (entry) {
      entry.x = obj.x;
      entry.y = obj.y;
    }
  }

  // 更新视口状态
  update(position, zoom) {
    this.position = position;
    this.zoom = zoom;
    this.cull();
  }

  // 执行裁剪：隐藏视口外的对象
  cull() {
    if (!this.app.canvas) return;

    const canvasWidth = this.app.canvas.width / (window.devicePixelRatio || 1);
    const canvasHeight = this.app.canvas.height / (window.devicePixelRatio || 1);

    // 计算视口的边界（世界坐标）
    const viewportLeft = -this.position.x / this.zoom;
    const viewportTop = -this.position.y / this.zoom;
    const viewportRight = viewportLeft + canvasWidth / this.zoom;
    const viewportBottom = viewportTop + canvasHeight / this.zoom;

    // 添加缓冲区（避免边缘闪烁）
    const buffer = 100 / this.zoom;

    for (const [, entry] of this.objects) {
      const inView =
        entry.x + entry.width >= viewportLeft - buffer &&
        entry.x <= viewportRight + buffer &&
        entry.y + entry.height >= viewportTop - buffer &&
        entry.y <= viewportBottom + buffer;

      // 更新可见性（如果变化了）
      if (entry.visible !== inView) {
        entry.visible = inView;
        if (entry.obj && entry.obj.graphics) {
          entry.obj.graphics.visible = inView;
        }
      }
    }
  }

  // 获取视口内所有对象
  getVisibleObjects() {
    const result = [];
    for (const [, entry] of this.objects) {
      if (entry.visible) {
        result.push(entry.obj);
      }
    }
    return result;
  }

  // 获取视口内的对象数量
  getVisibleCount() {
    let count = 0;
    for (const [, entry] of this.objects) {
      if (entry.visible) count++;
    }
    return count;
  }

  // 获取总对象数
  getTotalCount() {
    return this.objects.size;
  }

  // 调试信息
  getDebugInfo() {
    return {
      total: this.getTotalCount(),
      visible: this.getVisibleCount(),
      culled: this.getTotalCount() - this.getVisibleCount(),
      ratio: this.getTotalCount() > 0 ? ((this.getVisibleCount() / this.getTotalCount()) * 100).toFixed(1) + '%' : 'N/A',
    };
  }
}

// QuadTree 类 - 空间索引，用于快速查询视口内的对象
export class QuadTree {
  constructor(boundary, capacity = 4) {
    this.boundary = boundary; // {x, y, width, height}
    this.capacity = capacity; // 每个节点最大对象数
    this.objects = [];
    this.nodes = []; // 四个子节点
    this.divided = false;
  }

  // 插入对象
  insert(object) {
    if (!this.boundary.contains(object.x, object.y)) {
      return false;
    }

    if (this.objects.length < this.capacity) {
      this.objects.push(object);
      return true;
    }

    if (!this.divided) {
      this.subdivide();
    }

    for (let i = 0; i < this.nodes.length; i++) {
      if (this.nodes[i].insert(object)) {
        return true;
      }
    }

    return false;
  }

  // 分割
  subdivide() {
    const x = this.boundary.x;
    const y = this.boundary.y;
    const w = this.boundary.width / 2;
    const h = this.boundary.height / 2;

    const ne = new Rectangle(x + w, y, w, h);
    this.nodes[0] = new QuadTree(ne, this.capacity);

    const nw = new Rectangle(x, y, w, h);
    this.nodes[1] = new QuadTree(nw, this.capacity);

    const sw = new Rectangle(x, y + h, w, h);
    this.nodes[2] = new QuadTree(sw, this.capacity);

    const se = new Rectangle(x + w, y + h, w, h);
    this.nodes[3] = new QuadTree(se, this.capacity);

    this.divided = true;
  }

  // 查询视口内的对象
  query(range, found = []) {
    if (!this.boundary.intersects(range)) {
      return found;
    }

    for (let i = 0; i < this.objects.length; i++) {
      if (range.contains(this.objects[i].x, this.objects[i].y)) {
        found.push(this.objects[i]);
      }
    }

    if (this.divided) {
      for (let i = 0; i < this.nodes.length; i++) {
        this.nodes[i].query(range, found);
      }
    }

    return found;
  }

  // 清空
  clear() {
    this.objects = [];
    this.nodes = [];
    this.divided = false;
  }
}

// 辅助类：矩形
class Rectangle {
  constructor(x, y, width, height) {
    this.x = x;
    this.y = y;
    this.width = width;
    this.height = height;
  }

  contains(x, y) {
    return (
      x >= this.x &&
      x <= this.x + this.width &&
      y >= this.y &&
      y <= this.y + this.height
    );
  }

  intersects(range) {
    return !(
      range.x > this.x + this.width ||
      range.x + range.width < this.x ||
      range.y > this.y + this.height ||
      range.y + range.height < this.y
    );
  }
}

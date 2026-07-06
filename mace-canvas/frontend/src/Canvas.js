// Canvas 类 - 封装画布操作
export class Canvas {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
  }

  // 获取画布
  getCanvas() {
    return this.canvas;
  }

  // 获取上下文
  getContext() {
    return this.ctx;
  }

  // 清空画布
  clear() {
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }
}

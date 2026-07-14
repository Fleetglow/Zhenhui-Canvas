import * as PIXI from 'pixi.js';

// Mace Canvas - connection manager (PixiJS v8)
// Manages node-to-node Bezier connections.
export class ConnectionManager {
  constructor(state) {
    this.state = state;
    this.connections = [];
    this.drawingConnection = null;
  }

  createConnection(fromNodeId, toNodeId) {
    const conn = { fromNodeId, toNodeId };
    this.connections.push(conn);
    this.redrawConnection(conn);
  }

  redrawConnection(conn) {
    const from = this.state.nodeManager.getOutputPoint(conn.fromNodeId);
    const to = this.state.nodeManager.getInputPoint(conn.toNodeId);
    if (!from || !to) return;

    if (!conn.graphics) {
      conn.graphics = new PIXI.Graphics();
      this.state.connectionLayer.addChild(conn.graphics);
    }

    const g = conn.graphics;
    g.clear();

    const dx = Math.abs(to.x - from.x) * 0.5;
    g.moveTo(from.x, from.y);
    g.bezierCurveTo(from.x + dx, from.y, to.x - dx, to.y, to.x, to.y);
    g.setStrokeStyle({ width: 3, color: 0x4F46E5, alpha: 0.7 });
    g.stroke();
  }

  redraw() {
    this.connections.forEach(conn => this.redrawConnection(conn));
  }

  removeConnectionsForNode(nodeId) {
    this.connections.forEach(conn => {
      if (conn.fromNodeId === nodeId || conn.toNodeId === nodeId) {
        conn.graphics?.destroy();
      }
    });
    this.connections = this.connections.filter(conn =>
      conn.fromNodeId !== nodeId && conn.toNodeId !== nodeId
    );
  }

  startDrawConnection(nodeId) {
    this.cancelDrawConnection();
    this.drawingConnection = { fromNodeId: nodeId };
    this.drawingConnection.graphics = new PIXI.Graphics();
    this.state.connectionLayer.addChild(this.drawingConnection.graphics);
  }

  updateDrawingConnection(mouseX, mouseY) {
    if (!this.drawingConnection) return;
    const from = this.state.nodeManager.getOutputPoint(this.drawingConnection.fromNodeId);
    if (!from) return;

    const g = this.drawingConnection.graphics;
    g.clear();
    const dx = Math.abs(mouseX - from.x) * 0.5;
    g.moveTo(from.x, from.y);
    g.bezierCurveTo(from.x + dx, from.y, mouseX - dx, mouseY, mouseX, mouseY);
    g.setStrokeStyle({ width: 3, color: 0x4F46E5, alpha: 0.5, dashPattern: [6, 4] });
    g.stroke();
  }

  finishDrawConnection(toNodeId) {
    if (!this.drawingConnection) return;
    const { fromNodeId, graphics } = this.drawingConnection;
    graphics.destroy();
    this.drawingConnection = null;
    if (fromNodeId === toNodeId) return;
    this.createConnection(fromNodeId, toNodeId);
  }

  cancelDrawConnection() {
    if (!this.drawingConnection) return;
    this.drawingConnection.graphics.destroy();
    this.drawingConnection = null;
  }
}

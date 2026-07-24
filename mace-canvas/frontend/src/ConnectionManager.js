import * as PIXI from 'pixi.js';

function pointSegmentDistanceSquared(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSquared)) : 0;
  const x = ax + dx * t;
  const y = ay + dy * t;
  return (px - x) ** 2 + (py - y) ** 2;
}

// Mace Canvas - connection manager (PixiJS v8)
// Manages node-to-node Bezier connections.
export class ConnectionManager {
  constructor(state) {
    this.state = state;
    this.connections = [];
    this.drawingConnection = null;
    this.selectedConnection = null;
  }

  canConnectTypes(fromType, toType) {
    if (!fromType || !toType || fromType === 'preview') return false;
    if (toType === 'preview' && !['generation', 'img2img'].includes(fromType)) return false;
    return true;
  }

  canConnect(fromNodeId, toNodeId) {
    const fromNode = this.state.nodeManager?.nodes?.get(fromNodeId);
    const toNode = this.state.nodeManager?.nodes?.get(toNodeId);
    if (!fromNode || !toNode || fromNodeId === toNodeId) return false;
    return this.canConnectTypes(fromNode.type, toNode.type);
  }

  createConnection(fromNodeId, toNodeId) {
    if (!this.canConnect(fromNodeId, toNodeId)) return false;
    if (this.connections.some((connection) =>
      connection.fromNodeId === fromNodeId && connection.toNodeId === toNodeId
    )) return false;
    const conn = { fromNodeId, toNodeId };
    this.connections.push(conn);
    this.redrawConnection(conn);
    this.state.nodeManager?.updateParamPanels();
    return true;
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
    const selected = conn === this.selectedConnection;
    g.setStrokeStyle({ width: selected ? 5 : 3, color: 0x4F46E5, alpha: selected ? 1 : 0.7 });
    g.stroke();
  }

  isConnectionNear(conn, x, y, threshold) {
    const from = this.state.nodeManager.getOutputPoint(conn.fromNodeId);
    const to = this.state.nodeManager.getInputPoint(conn.toNodeId);
    if (!from || !to) return false;

    const controlOffset = Math.abs(to.x - from.x) * 0.5;
    const thresholdSquared = threshold * threshold;
    let previous = from;
    for (let step = 1; step <= 24; step += 1) {
      const t = step / 24;
      const inverse = 1 - t;
      const current = {
        x: inverse ** 3 * from.x
          + 3 * inverse ** 2 * t * (from.x + controlOffset)
          + 3 * inverse * t ** 2 * (to.x - controlOffset)
          + t ** 3 * to.x,
        y: inverse ** 3 * from.y
          + 3 * inverse ** 2 * t * from.y
          + 3 * inverse * t ** 2 * to.y
          + t ** 3 * to.y,
      };
      if (pointSegmentDistanceSquared(x, y, previous.x, previous.y, current.x, current.y) <= thresholdSquared) {
        return true;
      }
      previous = current;
    }
    return false;
  }

  findConnectionAt(x, y) {
    const threshold = 8 / Math.max(this.state.scale || 1, 0.1);
    for (let index = this.connections.length - 1; index >= 0; index -= 1) {
      if (this.isConnectionNear(this.connections[index], x, y, threshold)) {
        return this.connections[index];
      }
    }
    return null;
  }

  selectConnectionAt(x, y) {
    const selected = this.findConnectionAt(x, y);
    this.selectConnection(selected);
    return Boolean(selected);
  }

  selectConnection(connection) {
    if (connection === this.selectedConnection) return;
    const previous = this.selectedConnection;
    this.selectedConnection = connection;
    if (previous) this.redrawConnection(previous);
    if (connection) this.redrawConnection(connection);
  }

  clearSelection() {
    this.selectConnection(null);
  }

  deleteSelectedConnection() {
    const connection = this.selectedConnection;
    if (!connection) return false;
    return this.removeConnection(connection.fromNodeId, connection.toNodeId);
  }

  removeConnectionAt(x, y) {
    const connection = this.findConnectionAt(x, y);
    if (!connection) return false;
    return this.removeConnection(connection.fromNodeId, connection.toNodeId);
  }

  redraw() {
    this.connections.forEach(conn => this.redrawConnection(conn));
  }

  removeConnection(fromNodeId, toNodeId) {
    const index = this.connections.findIndex((connection) =>
      connection.fromNodeId === fromNodeId && connection.toNodeId === toNodeId
    );
    if (index < 0) return false;
    const [connection] = this.connections.splice(index, 1);
    if (this.selectedConnection === connection) this.selectedConnection = null;
    connection.graphics?.destroy();
    this.state.nodeManager?.updateParamPanels();
    return true;
  }

  removeConnectionsForNode(nodeId) {
    if (this.selectedConnection?.fromNodeId === nodeId || this.selectedConnection?.toNodeId === nodeId) {
      this.selectedConnection = null;
    }
    this.connections.forEach(conn => {
      if (conn.fromNodeId === nodeId || conn.toNodeId === nodeId) {
        conn.graphics?.destroy();
      }
    });
    this.connections = this.connections.filter(conn =>
      conn.fromNodeId !== nodeId && conn.toNodeId !== nodeId
    );
    this.state.nodeManager?.updateParamPanels();
  }

  startDrawConnection(nodeId) {
    this.cancelDrawConnection();
    this.clearSelection();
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

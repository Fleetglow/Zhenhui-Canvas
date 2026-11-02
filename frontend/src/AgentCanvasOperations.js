export const MAX_CREATED_NODES = 24;

const LAYOUT_ACTIONS = new Set([
  "left",
  "right",
  "top",
  "bottom",
  "center-x",
  "center-y",
  "distribute-x",
  "distribute-y",
  "arrange",
]);

const text = (value, limit = 20000) => String(value ?? "").slice(0, limit);

export const agentCanvasMethods = {
  resolveNodeId(value, refs, allowed) {
    const id =
      typeof value === "string" && value.startsWith("$")
        ? Number(refs[value.slice(1)])
        : Number(value);
    if (
      !Number.isFinite(id) ||
      !allowed.has(id) ||
      !this.state.nodeManager?.nodes.has(id)
    )
      throw new Error(`节点不可用：${value}`);
    return id;
  },

  resolveNodeIds(values, refs, allowed) {
    const list = Array.isArray(values) ? values : [values];
    return [
      ...new Set(list.map((value) => this.resolveNodeId(value, refs, allowed))),
    ];
  },

  placement(index = 0, session = this.session()) {
    const attached =
      this.draftAttachments.at(-1) ||
      (session?.messages || [])
        .flatMap((message) => message.attachments || [])
        .at(-1);
    const anchor =
      attached && this.state.nodeManager?.nodes.get(Number(attached.nodeId));
    if (anchor)
      return {
        x: anchor.x + anchor.w + 80 + (index % 3) * 340,
        y: anchor.y + Math.floor(index / 3) * 260,
      };
    const rect = this.state.app.canvas.getBoundingClientRect();
    return {
      x:
        (rect.width / 2 - this.state.position.x) / this.state.scale -
        150 +
        (index % 3) * 340,
      y:
        (rect.height / 2 - this.state.position.y) / this.state.scale -
        100 +
        Math.floor(index / 3) * 260,
    };
  },

  readCanvasNodeIds(value) {
    const values = value == null ? [] : Array.isArray(value) ? value : [value];
    return new Set(
      values
        .filter((id) => String(id ?? "").trim())
        .map((id) => Number(String(id).replace(/^\$/, "")))
        .filter(Number.isFinite),
    );
  },

  async executeCanvasOperation(operation, refs, allowed, session, scope = null) {
    const args = operation.args || {};
    const manager = this.state.nodeManager;
    const connectionManager = this.state.connectionManager;
    const ids = new Set(scope?.allowedNodeIds || []);
    const nodes = scope ? {
      nodes: new Map([...(manager.nodes?.entries() || [])].filter(([id]) => ids.has(id))),
      selectedIds: new Set([...(manager.selectedIds || [])].filter((id) => ids.has(id))),
    } : manager;
    const connections = scope ? { serializeConnections: () => connectionManager.serializeConnections()
      .filter((link) => ids.has(link.fromNodeId) && ids.has(link.toNodeId)) } : connectionManager;
    switch (operation.tool) {
      case "canvas_get_state": {
        const limit = Math.min(Math.max(Number(args.limit) || 50, 1), 100);
        const all = [...nodes.nodes.values()];
        const links = connections.serializeConnections();
        return {
          projectId: this.state.projectId,
          nodeCount: all.length,
          selectedNodeIds: [...nodes.selectedIds],
          viewport: {
            x: this.state.position?.x || 0,
            y: this.state.position?.y || 0,
            scale: this.state.scale || 1,
          },
          nodes: all.slice(0, limit).map((node) => this.agentNodeSummary(node)),
          connections: links.slice(0, 200),
          omittedNodeCount: Math.max(0, all.length - limit),
          omittedConnectionCount: Math.max(0, links.length - 200),
          truncated: all.length > limit || links.length > 200,
        };
      }
      case "canvas_list_nodes": {
        const ids = this.readCanvasNodeIds(args.nodeIds);
        const keyword = text(args.keyword, 200).trim().toLowerCase();
        const selectedOnly = args.selectedOnly === true;
        const filtered = [...nodes.nodes.values()].filter((node) => {
          const data = node.data || {};
          const searchable = `${data.text || ""} ${data.prompt || ""}`.toLowerCase();
          return (!ids.size || ids.has(node.id)) &&
            (!args.type || node.type === args.type) &&
            (!keyword || searchable.includes(keyword)) &&
            (!selectedOnly || nodes.selectedIds.has(node.id));
        });
        const offset = Math.max(Number(args.offset) || 0, 0);
        const limit = Math.min(Math.max(Number(args.limit) || 50, 1), 100);
        return {
          nodes: filtered.slice(offset, offset + limit).map((node) => this.agentNodeSummary(node)),
          offset,
          limit,
          total: filtered.length,
          hasMore: offset + limit < filtered.length,
          omittedNodeCount: filtered.length - filtered.slice(offset, offset + limit).length,
          truncated: offset > 0 || offset + limit < filtered.length,
        };
      }
      case "canvas_get_node": {
        const id = Number(String(args.nodeId ?? "").replace(/^\$/, ""));
        const node = nodes.nodes.get(id);
        if (!node) throw new Error("目标节点不存在或不在本轮读取范围");
        const related = connections.serializeConnections().filter(
          (item) => item.fromNodeId === id || item.toNodeId === id,
        );
        return { node: this.agentNodeSummary(node), connections: related.slice(0, 200), omittedConnectionCount: Math.max(0, related.length - 200), truncated: related.length > 200 };
      }
      case "canvas_read_connections": {
        const ids = this.readCanvasNodeIds(args.nodeIds);
        const all = connections.serializeConnections().filter((item) => !ids.size || ids.has(item.fromNodeId) || ids.has(item.toNodeId));
        return { connections: all.slice(0, 200), omittedConnectionCount: Math.max(0, all.length - 200), truncated: all.length > 200 };
      }
      case "canvas_read_selection": {
        const selected = [...nodes.selectedIds].map((id) => nodes.nodes.get(id)).filter(Boolean);
        return {
          selectedNodeIds: selected.map((node) => node.id),
          nodes: selected.slice(0, 100).map((node) => this.agentNodeSummary(node)),
          omittedNodeCount: Math.max(0, selected.length - 100),
          truncated: selected.length > 100,
        };
      }
      case "canvas_list_node_types": {
        const counts = {};
        for (const node of nodes.nodes.values()) counts[node.type] = (counts[node.type] || 0) + 1;
        return { types: Object.entries(counts).map(([type, count]) => ({ type, count })) };
      }
      case "create_node": {
        const type =
          args.type === "preview"
            ? "preview"
            : args.type === "text"
              ? "text"
              : "image-generation";
        const point = this.placement(Object.keys(refs).length, session);
        const id = nodes.createNode(type, point.x, point.y);
        const ref = text(args.ref || `n${id}`, 64).replace(/^\$/, "");
        refs[ref] = id;
        allowed.add(id);
        this.applyPatch(id, { ...(args.params || {}), text: args.text, prompt: args.prompt });
        return { nodeId: id, nodeIds: [id], ref };
      }
      case "update_node": {
        const id = this.resolveNodeId(args.nodeId, refs, allowed);
        this.applyPatch(id, args.patch || {});
        return { nodeId: id };
      }
      case "duplicate_nodes": {
        const ids = this.resolveNodeIds(args.nodeIds, refs, allowed);
        const selected = new Set(ids);
        const snapshots = nodes
          .serializeNodes()
          .filter((node) => selected.has(node.id));
        const links = connections
          .serializeConnections()
          .filter(
            (item) =>
              selected.has(item.fromNodeId) && selected.has(item.toNodeId),
          );
        const map = nodes.duplicateSnapshots(snapshots, links, 32, 32, false);
        const copies = [...map.values()];
        copies.forEach((id) => allowed.add(id));
        return { nodeIds: copies };
      }
      case "delete_nodes": {
        const ids = this.resolveNodeIds(args.nodeIds, refs, allowed);
        ids.forEach((id) => nodes.deleteNode(id, false));
        return { nodeIds: ids };
      }
      case "move_nodes": {
        const ids = this.resolveNodeIds(args.nodeIds, refs, allowed);
        const dx = Number(args.dx);
        const dy = Number(args.dy);
        const x = Number(args.x);
        const y = Number(args.y);
        nodes.moveNodes(ids, {
          x: Number.isFinite(x) ? x : undefined,
          y: Number.isFinite(y) ? y : undefined,
          dx: Number.isFinite(dx) ? dx : 0,
          dy: Number.isFinite(dy) ? dy : 0,
        });
        return { nodeIds: ids };
      }
      case "resize_node": {
        const id = this.resolveNodeId(args.nodeId, refs, allowed);
        nodes.resizeNode(id, args.width, args.height);
        return { nodeId: id };
      }
      case "connect_nodes": {
        const from = this.resolveNodeId(args.fromNodeId, refs, allowed);
        const to = this.resolveNodeId(args.toNodeId, refs, allowed);
        if (!connections.createConnection(from, to, false))
          throw new Error("无法创建连线");
        return { nodeIds: [from, to] };
      }
      case "disconnect_nodes": {
        const from = this.resolveNodeId(args.fromNodeId, refs, allowed);
        const to = this.resolveNodeId(args.toNodeId, refs, allowed);
        if (!connections.removeConnection(from, to))
          throw new Error("连线不存在");
        return { nodeIds: [from, to] };
      }
      case "layout_nodes": {
        const ids = this.resolveNodeIds(args.nodeIds, refs, allowed);
        if (!LAYOUT_ACTIONS.has(args.action)) throw new Error("布局方式无效");
        nodes.restoreSelection(ids);
        if (!nodes.applyLayoutAction(args.action))
          throw new Error("当前节点无法执行该布局");
        return { nodeIds: ids };
      }
      case "focus_nodes": {
        const ids = this.resolveNodeIds(args.nodeIds, refs, allowed);
        nodes.restoreSelection(ids);
        this.state.focusSelection?.();
        return { nodeIds: ids };
      }
      case "send_images_to_canvas": {
        const previous = session.messages.filter((item) => item.role === "assistant" && item.images?.length);
        const allImages = previous.flatMap((item) => item.images);
        const requested = Array.isArray(args.imageIds) && args.imageIds.length
          ? args.imageIds.map((id) => allImages.find((image) => `agent-image:${image.id}` === id || image.id === id))
          : previous.at(-1)?.images || [];
        if (!requested.length || requested.some((image) => !image?.url))
          throw new Error("未找到可发送的对话图片，请指定已生成的图片");
        if (requested.length > MAX_CREATED_NODES) throw new Error(`单次最多创建 ${MAX_CREATED_NODES} 个节点`);
        const nodeIds = [];
        for (const image of requested) {
          const id = await nodes.createPreviewDerivedNode(image, "send", { focus: false });
          if (!id) throw new Error("发送图片到画布失败");
          nodeIds.push(id);
        }
        nodes.restoreSelection(nodeIds);
        this.state.focusSelection?.();
        return { nodeIds };
      }
      default:
        throw new Error(`不支持的操作：${operation.tool}`);
    }
  },

  applyPatch(id, patch) {
    this.state.nodeManager.updateNode(id, patch, {
      textPlatformId: this.settings.textPlatformId,
      textModel: this.settings.textModel,
      imagePlatformId: this.settings.imagePlatformId,
      imageModel: this.settings.imageModel,
    });
  },
};

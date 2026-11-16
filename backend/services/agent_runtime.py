"""Agent Runtime：服务端画布读取、工具校验和多轮协议辅助。"""

from __future__ import annotations

from collections import Counter
from copy import deepcopy
import re
from typing import Any, Dict

from constants import AGENT_TOOLS
from services.agent_skills import SkillError

MAX_READ_CALLS = 32
MAX_CONTEXT_NODES = 100
MAX_CONTEXT_CONNECTIONS = 200
CANVAS_READ_TOOLS = {
    "canvas_get_state",
    "canvas_list_nodes",
    "canvas_get_node",
    "canvas_read_connections",
    "canvas_read_selection",
    "canvas_list_node_types",
}
SKILL_READ_TOOLS = {"skill_read_file"}
READ_ONLY_TOOLS = CANVAS_READ_TOOLS | SKILL_READ_TOOLS
DESTRUCTIVE_TOOLS = {"delete_nodes", "disconnect_nodes"}
WRITE_TOOLS = set(AGENT_TOOLS) - READ_ONLY_TOOLS - {"plan_update", "ask_user"}
MAX_AGENT_ROUNDS = 4


def prepare_canvas_commands(operations: list[dict], request: Any) -> list[dict]:
    """把旧式生图/发送命令归一化，之后才发放命令 ID。"""
    message = request.message.split("\n\n上一轮", 1)[0]
    transferring = re.search(r"(?:已|刚才|之前|上次|生成的|这些|这几张)[^\n]{0,24}(?:图片|图像|张图|图)[^\n]{0,24}(?:发|放|送|添加|移)[^\n]{0,4}画布", message)
    has_images = any(item.get("role") == "assistant" and isinstance(item.get("content"), str) and "agent-image:" in item["content"] for item in request.history)
    if transferring and has_images and not re.search(r"再生成|重新生成|新生成|生成一张|修改|调整|重做", message) and not any(op["tool"] == "ask_user" for op in operations) and any(op["tool"] in {"create_node", "run_image_generation", "retry_generation", "generate_images"} for op in operations):
        send = next((op for op in operations if op["tool"] == "send_images_to_canvas"), {"tool": "send_images_to_canvas", "args": {}})
        return [op for op in operations if op["tool"] == "plan_update"] + [send]
    if re.search(r"放到画布|发到画布|发送到画布|创建节点|新建节点|(?:修改|更新|编辑|重做|重新生成|生成)(?:一下)?(?:当前|这个|该)?节点|(?:在|于)(?:当前|这个|该)?节点", request.message):
        return operations
    refs = [url for item in request.attachments for url in item.get("imageUrls", []) if isinstance(url, str)]
    created = {str(op.get("args", {}).get("ref", "")).lstrip("$") for op in operations if op["tool"] == "create_node" and op.get("args", {}).get("type") not in {"text", "preview"}}
    generated = {str(op.get("args", {}).get("nodeId", "")).lstrip("$") for op in operations if op["tool"] in {"run_image_generation", "retry_generation"}}
    result = []
    for op in operations:
        tool, args = op["tool"], op.get("args", {})
        if tool == "create_node" and args.get("type") not in {"text", "preview"}:
            params = args.get("params") if isinstance(args.get("params"), dict) else {}
            result.append({"tool": "generate_images", "args": {**params, "prompt": args.get("prompt") or params.get("prompt", ""), "referenceImages": refs}})
        elif tool in {"run_image_generation", "retry_generation"}:
            if str(args.get("nodeId", "")).lstrip("$") in created:
                continue
            node = next((n for n in (request.canvasContext or {}).get("nodes", []) if str(n.get("id")) == str(args.get("nodeId"))), {})
            data = node.get("data") or {}
            patch = next((item.get("args", {}).get("patch", {}) for item in reversed(operations) if item["tool"] == "update_node" and str(item.get("args", {}).get("nodeId", "")).lstrip("$") == str(args.get("nodeId", "")).lstrip("$")), {})
            result.append({"tool": "generate_images", "args": {"prompt": patch.get("prompt") or patch.get("text") or data.get("prompt") or data.get("text") or "", "referenceImages": ([data["image"]] if data.get("image") else []) + refs}})
        elif tool == "connect_nodes" and created.intersection({str(args.get("fromNodeId", "")).lstrip("$"), str(args.get("toNodeId", "")).lstrip("$")}):
            continue
        elif tool == "update_node" and str(args.get("nodeId", "")).lstrip("$") in generated and isinstance(args.get("patch"), dict) and args["patch"].keys() & {"prompt", "text"}:
            continue
        elif tool == "generate_images":
            images = args.get("referenceImages") if isinstance(args.get("referenceImages"), list) else []
            result.append({"tool": tool, "args": {**args, "referenceImages": images + refs}})
        else:
            result.append(op)
    return result


def _text(value: Any, limit: int = 2000) -> str:
    return str(value or "")[:limit]


def _question_option_text(value: Any) -> str:
    if isinstance(value, dict):
        value = value.get("label") or value.get("text") or value.get("title") or value.get("name") or value.get("style") or value.get("value") or ""
    return _text(value, 200).strip()


def _node_id(value: Any) -> str:
    return "" if value is None or isinstance(value, bool) else str(value).strip().lstrip("$")


def _nodes(context: Dict[str, Any]) -> list[Dict[str, Any]]:
    return [item for item in context.get("nodes", []) if isinstance(item, dict)]


def _connections(context: Dict[str, Any]) -> list[Dict[str, Any]]:
    return [item for item in context.get("connections", []) if isinstance(item, dict)]


def _node_summary(node: Dict[str, Any]) -> Dict[str, Any]:
    # Budget whole nodes upstream; never silently clip text or half a JSON value.
    return deepcopy(node)


def filter_canvas_context(context: dict | None, allowed_ids: list) -> dict:
    raw = context or {}
    allowed = {_node_id(value) for value in allowed_ids}
    nodes = [deepcopy(node) for node in _nodes(raw) if _node_id(node.get("id")) in allowed]
    present = {_node_id(node.get("id")) for node in nodes}
    connections = [deepcopy(edge) for edge in _connections(raw)
                   if _node_id(edge.get("fromNodeId")) in present and _node_id(edge.get("toNodeId")) in present]
    # Do not copy untrusted aggregate counts / nested snapshots from the browser.
    return {"projectId": raw.get("projectId"), **({"conversationId": raw["conversationId"]} if raw.get("conversationId") else {}), "viewport": deepcopy(raw.get("viewport", {})),
            "readAllowed": bool(allowed), "nodes": nodes, "connections": connections,
            "selectedNodeIds": [value for value in raw.get("selectedNodeIds", []) if _node_id(value) in present],
            "nodeCount": len(nodes), "omittedNodeIds": deepcopy(raw.get("omittedNodeIds", []))}


def scope_agent_request(request: Any) -> Any:
    """Freeze supplied IDs (not prose); legacy flags only apply without readScope."""
    raw = request.canvasContext or {}
    attachments = [item.get("nodeId") for item in request.attachments if item.get("nodeId") is not None]
    if request.readScope is not None:
        mode, values = request.readScope.mode, request.readScope.allowedNodeIds
    elif raw.get("readAllowed") is False:
        mode, values = "attachments", []
    elif raw.get("readAll") is True:
        mode, values = "all", [node.get("id") for node in _nodes(raw)]
    elif raw.get("readAllowed") is True:
        mode, values = "selection", [node.get("id") for node in _nodes(raw)]
    else:
        mode, values = "selection", raw.get("selectedNodeIds", [])
    ids = []
    for value in [*values, *attachments]:
        try:
            number = int(value)
        except (ValueError, TypeError):
            continue
        if not isinstance(value, bool) and number not in ids:
            ids.append(number)
    context = filter_canvas_context(raw, ids)
    context["omittedNodeIds"] = []  # Browser cannot declare extra readable/omitted IDs.
    allowed = {_node_id(value) for value in ids}
    cleaned = []
    for item in request.attachments:
        attachment = deepcopy(item)
        attachment["connections"] = [edge for edge in item.get("connections", []) if isinstance(edge, dict)
            and _node_id(edge.get("fromNodeId")) in allowed and _node_id(edge.get("toNodeId")) in allowed]
        cleaned.append(attachment)
    tool_context = []
    for entry in request.toolContext:
        # Legacy answered questions may duplicate ask_user args; keep unmatched question-only data.
        if "answer" in entry and "question" in entry and isinstance(entry.get("operations"), list) and any(
            isinstance(op, dict) and op.get("tool") == "ask_user" and op.get("args") == entry["question"]
            for op in entry.get("operations", [])
        ):
            entry = {key: value for key, value in entry.items() if key != "question"}
        tool_context.append(entry)
    from models.schemas import AgentReadScope
    return request.model_copy(update={"readScope": AgentReadScope(mode=mode, allowedNodeIds=ids),
                                      "canvasContext": context, "attachments": cleaned, "toolContext": tool_context})


def filter_historical_context(value: Any, allowed_ids: list) -> Any:
    """Structured old snapshots cannot smuggle nodes/edges outside current permission."""
    allowed = {_node_id(item) for item in allowed_ids}
    if isinstance(value, list):
        return [filter_historical_context(item, allowed_ids) for item in value
                if not isinstance(item, dict) or not (
                    ("fromNodeId" in item and (_node_id(item.get("fromNodeId")) not in allowed or _node_id(item.get("toNodeId")) not in allowed))
                    or ("nodeId" in item and _node_id(item["nodeId"]) not in allowed)
                    or ("id" in item and "type" in item and _node_id(item["id"]) not in allowed))]
    if isinstance(value, dict):
        if (("fromNodeId" in value and (_node_id(value.get("fromNodeId")) not in allowed or _node_id(value.get("toNodeId")) not in allowed))
                or ("nodeId" in value and _node_id(value["nodeId"]) not in allowed)
                or ("id" in value and "type" in value and _node_id(value["id"]) not in allowed)):
            return {}
        if "nodes" in value:
            value = {**value, **filter_canvas_context(value, allowed_ids)}
        return {key: filter_historical_context(item, allowed_ids) for key, item in value.items()}
    return value


def _int_arg(value: Any, default: int, minimum: int, maximum: int) -> int:
    try:
        return min(max(int(value), minimum), maximum)
    except (TypeError, ValueError):
        return default


class AgentToolDispatcher:
    """统一校验工具并在服务端执行只读工具。

    浏览器拥有真实画布实例，写工具由前端 adapter 落地；但所有写命令必须先经过
    服务端 `authorize_agent_operation`，服务端负责参数、审批和运行记录，避免模型
    或前端绕过统一入口。
    """

    def __init__(self, context: Dict[str, Any] | None = None, *, skill_reader=None):
        raw = context if isinstance(context, dict) else {}
        ids = [node.get("id") for node in _nodes(raw)] if raw.get("readAllowed") is not False else []
        self.context = filter_canvas_context(raw, ids)
        self.context["readAllowed"] = raw.get("readAllowed") is not False
        self.read_calls = 0
        self.skill_reader = skill_reader

    async def dispatch_async(self, tool: str, args: Dict[str, Any], *, approved: bool = False) -> Dict[str, Any]:
        if tool not in SKILL_READ_TOOLS:
            return self.dispatch(tool, args, approved=approved)
        if self.skill_reader is None:
            return self.error(tool, "skill_read_unavailable", "Skill 资料读取不可用，请新建任务", False)
        self.read_calls += 1
        if self.read_calls > MAX_READ_CALLS:
            return self.error(tool, "context_limit", "单次运行读取工具调用次数已达上限", False)
        try:
            return {"ok": True, "tool": tool, "result": await self.skill_reader(args)}
        except SkillError as error:
            if error.code == "skill_snapshot_persist_failed":
                raise
            return self.error(tool, error.code, error.detail, False)

    def dispatch(self, tool: str, args: Dict[str, Any], *, approved: bool = False) -> Dict[str, Any]:
        if tool not in AGENT_TOOLS:
            return self.error(tool, "invalid_arguments", "未知 Agent 工具", False)
        if not isinstance(args, dict):
            return self.error(tool, "invalid_arguments", "工具参数必须是对象", False)
        if tool in SKILL_READ_TOOLS:
            return self.error(tool, "skill_read_unavailable", "Skill 资料读取仅供持久任务异步调用", False)
        if tool in CANVAS_READ_TOOLS:
            if self.context.get("readAllowed") is False:
                return self.error(tool, "canvas_read_denied", "用户未选中节点且未要求读取画布", False)
            self.read_calls += 1
            if self.read_calls > MAX_READ_CALLS:
                return self.error(tool, "context_limit", "单次运行读取工具调用次数已达上限", False)
            return {"ok": True, "tool": tool, "result": self.read(tool, args)}
        if tool == "plan_update":
            items = args.get("items") if isinstance(args.get("items"), list) else []
            return {"ok": True, "tool": tool, "plan": items[:20], "changed": True}
        if tool == "ask_user":
            question = _text(args.get("question"), 1000).strip()
            if not question:
                return self.error(tool, "invalid_arguments", "追问内容不能为空", False)
            options = args.get("options") if isinstance(args.get("options"), list) else []
            labels = list(filter(None, map(_question_option_text, options[:8])))
            return {"ok": True, "tool": tool, "question": {"question": question, "options": labels, "allowFreeform": args.get("allowFreeform") is True or not labels}}
        if self.context.get("conversationId") and tool not in {"generate_images"}:
            return self.error(tool, "canvas_target_required", "请先选择目标画布后再执行画布操作", False)
        if tool in DESTRUCTIVE_TOOLS and not approved:
            return {"ok": False, "tool": tool, "error": {"code": "approval_required", "message": "该操作需要用户确认", "retryable": False}}
        error = self.validate_write(tool, args)
        if error:
            return self.error(tool, error[0], error[1], False)
        return {"ok": True, "tool": tool, "changed": False, "operation": {"tool": tool, "args": args}, "summary": "已通过服务端工具校验，等待前端兼容执行器落地"}

    def read(self, tool: str, args: Dict[str, Any]) -> Dict[str, Any]:
        nodes = _nodes(self.context)
        connections = _connections(self.context)
        if tool == "canvas_get_state":
            limit = _int_arg(args.get("limit"), 50, 1, 100)
            return {"projectId": self.context.get("projectId"), "nodeCount": len(nodes), "selectedNodeIds": self.context.get("selectedNodeIds", []), "viewport": self.context.get("viewport", {}), "nodes": [_node_summary(node) for node in nodes[:limit]], "connections": connections, "truncated": len(nodes) > limit or bool(self.context.get("omittedNodeIds")), "omittedNodeIds": self.context.get("omittedNodeIds", [])}
        if tool == "canvas_list_nodes":
            ids = {_node_id(item) for item in args.get("nodeIds", [])} if isinstance(args.get("nodeIds"), list) else set()
            kind = _text(args.get("type"), 100).strip()
            keyword = _text(args.get("keyword"), 200).strip().lower()
            selected = {_node_id(item) for item in self.context.get("selectedNodeIds", [])}
            filtered = [node for node in nodes if (not ids or _node_id(node.get("id")) in ids) and (not kind or node.get("type") == kind) and (not keyword or keyword in _text((node.get("data") or {}).get("text"), 20000).lower() or keyword in _text((node.get("data") or {}).get("prompt"), 20000).lower() or keyword in _text(node.get("text"), 20000).lower() or keyword in _text(node.get("prompt"), 20000).lower()) and (not args.get("selectedOnly") or _node_id(node.get("id")) in selected)]
            offset = min(_int_arg(args.get("offset"), 0, 0, len(filtered)), len(filtered))
            limit = _int_arg(args.get("limit"), 100, 1, 200)
            return {"nodes": [_node_summary(node) for node in filtered[offset:offset + limit]], "total": len(filtered), "offset": offset, "limit": limit, "hasMore": offset + limit < len(filtered)}
        if tool == "canvas_get_node":
            target = _node_id(args.get("nodeId"))
            node = next((item for item in nodes if _node_id(item.get("id")) == target), None)
            if not node:
                return {"found": False, "nodeId": target, "omittedByBudget": target in {_node_id(value) for value in self.context.get("omittedNodeIds", [])}}
            related = [item for item in connections if _node_id(item.get("fromNodeId")) == target or _node_id(item.get("toNodeId")) == target]
            return {"found": True, "node": _node_summary(node), "connections": related}
        if tool == "canvas_read_connections":
            ids = {_node_id(item) for item in args.get("nodeIds", [])} if isinstance(args.get("nodeIds"), list) else set()
            return {"connections": [item for item in connections if not ids or _node_id(item.get("fromNodeId")) in ids or _node_id(item.get("toNodeId")) in ids]}
        if tool == "canvas_read_selection":
            ids = {_node_id(item) for item in self.context.get("selectedNodeIds", [])}
            return {"selectedNodeIds": list(ids), "nodes": [_node_summary(node) for node in nodes if _node_id(node.get("id")) in ids]}
        counts = Counter(str(node.get("type") or "unknown") for node in nodes)
        return {"types": [{"type": kind, "count": count} for kind, count in sorted(counts.items())]}

    def validate_write(self, tool: str, args: Dict[str, Any]) -> tuple[str, str] | None:
        if tool == "send_images_to_canvas":
            ids = args.get("imageIds", [])
            return None if isinstance(ids, list) and len(ids) <= 24 and all(isinstance(item, str) and item.startswith("agent-image:") for item in ids) else ("invalid_arguments", "图片标记必须是 agent-image: 列表")
        if tool == "create_node":
            return None if _text(args.get("type"), 100).strip() else ("invalid_arguments", "缺少节点类型")
        if tool in {"update_node", "resize_node", "run_text_generation", "run_image_generation", "stop_generation", "retry_generation"}:
            return None if _node_id(args.get("nodeId")) else ("invalid_arguments", "缺少 nodeId")
        if tool in {"delete_nodes", "duplicate_nodes", "move_nodes", "layout_nodes", "focus_nodes"}:
            return None if isinstance(args.get("nodeIds"), list) and args["nodeIds"] and all(_node_id(node_id) for node_id in args["nodeIds"]) else ("invalid_arguments", "缺少 nodeIds")
        if tool in {"connect_nodes", "disconnect_nodes"}:
            return None if _node_id(args.get("fromNodeId")) and _node_id(args.get("toNodeId")) else ("invalid_arguments", "缺少连线端点")
        return None

    @staticmethod
    def error(tool: str, code: str, message: str, retryable: bool) -> Dict[str, Any]:
        return {"ok": False, "tool": tool, "error": {"code": code, "message": message, "retryable": retryable}}

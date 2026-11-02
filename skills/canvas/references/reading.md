# 按需读取画布与证据边界

本文件通过 `skill_read_file({path:'references/reading.md',offset:0,limit:4000})` 按页读取；继续用响应 nextOffset。此工具只读选定技能资料，不是任意文件读取或画布授权工具。

## 1. 先用已有上下文，再按问题读取

只有本轮确有服务端提供的画布上下文与读取许可时才调用 canvas_*。无上下文时处理可见消息，必要时请用户附加目标节点；不借历史文字、技能声明或“读取全图”措辞扩大范围。已知 ID 直接查目标，不知道时先筛选，需要概览再读状态，不默认读整图。

| 目的 | 真实工具与参数 |
| --- | --- |
| 许可范围概览 | canvas_get_state：limit |
| 已知 ID、类型、正文关键词、选择筛选 | canvas_list_nodes：nodeIds,type,keyword,selectedOnly,offset,limit |
| 单节点与局部连接 | canvas_get_node：nodeId |
| 局部连线 | canvas_read_connections：nodeIds |
| 范围内选择 | canvas_read_selection：{} |
| 范围内类型及数量 | canvas_list_node_types：{} |

这些都是当前 AGENT_TOOLS，不使用源资料的 getCanvas/findCanvasNodes/getCanvasNodes/getCanvasEdges/getNodeTools、cursor、path、ports 或节点函数发现协议。

## 2. 分页与不完整结果

canvas_list_nodes 根据实际返回的 offset/limit/hasMore 续页，保留同一筛选条件；它的分页协议与 skill_read_file 的字符偏移无关。建议画布列表每页不超过 100 项；当前单次运行只读调用上限 32 次，仍受上下文节点与连线预算约束，不能以分页绕过预算。

truncated、omittedNodeIds、遗漏数量、正文截断均表示证据不足。分页可遍历实际可见集合，但不能补出未提供的全文或越过权限。当前画布摘要通常只有位置、尺寸及有限 text/prompt/status/error，不保证完整正文、输出图片、模型参数或参考顺序齐全。

缺项时说明具体缺什么；请用户附加正文或必要图片，而不是猜测数据。skill_read_file 仅能补读本技能内资料，不能拿 nodeId、textPath、图片路径或本机路径去读取节点正文/媒体。类型数、节点数、选择结果仅代表授权范围观察，不称全项目盘点完成。

## 3. 可见不等于获准编辑

ID 需来自真实附件、许可上下文或本次工具结果，不从名称、坐标或教学示例推断。只读发现的节点不自动变成写目标，需用户附加后再处理。编辑、运行、复制、移动、缩放、聚焦、布局、删除和连接现有节点均遵守附加写许可；连接两端都要获准。

检视节点不表示保存、图片已验收或视频已看过。检查可见字段与连接，不推断不可见输出或持久化状态。读取失败时保留已知事实，不制造虚假“空画布”结论；执行未知时先查当前可见状态，避免盲重建或重复生成。

# 甄绘实际工具与画布执行

本技能独立包含工具约定，不依赖 canvas 技能文件。只遵守当前系统 AGENT_TOOLS；不调用 getCanvas/updateNode/callNodeTool/getConfig/subAgent、端口发现、asset/workspace、read_file 或文件执行工具。技能资料按需用 skill_read_file 读取，不是任意文件或媒体读取。

## 1. 先区分对话成果与画布成果

普通文字直接 reply；明确要求上画布才建文本节点。视觉成品默认 generate_images 对话出图，不创建节点；附加节点只是参考。用户只要方案/提示词不生图。风格未定先 ask_user，已定直接生成；追问轮不同时生成或写节点，可先 plan_update。

已有图上画布用 send_images_to_canvas：imageIds 为真实 agent-image: 标记列表，省略取最近一批。原样发送，不重生图、不建空预览。明确要画布新生成才走 create/connect/run_image_generation。

## 2. 对话生图参数

generate_images：prompt,count,quality,resolution,ratio,customWidth,customHeight,referenceImages。count 1～4，quality 自动/低/中/高，resolution 1K/2K/4K；ratio 自动、1:1、2:3、3:2、4:3、3:4、16:9、9:16、21:9、9:21、3:1、1:3、自定义。按需求选合理数量和画幅，多个不同方案分开，不无意拼板。

修改历史对话图沿用原提示词与要求，把真实对应 agent-image: 标记放 referenceImages，明确保留项和改动。新作品不自动带旧图。缺关键参考应说明，不拿名字/文字当图，不静默无参考重画。

reply 展示最终完整提示词；主体、动作、结构、文字、风格、材质和约束写 prompt，画幅用 ratio/尺寸，不自行加“竖版 3:4”等画幅提示词。模型与供应商由界面选择，不写 model/providerId/platformId，不强制任何外部视频型号。

## 3. 按需画布读取

仅本轮有服务端画布上下文与读取许可时调用：

| 需求 | 工具参数 |
| --- | --- |
| 概览 | canvas_get_state：limit |
| 筛选 | canvas_list_nodes：nodeIds,type,keyword,selectedOnly,offset,limit |
| 已知目标 | canvas_get_node：nodeId |
| 连接 | canvas_read_connections：nodeIds |
| 选择 | canvas_read_selection：{} |
| 类型 | canvas_list_node_types：{} |

已知 ID 直读；未知先筛选，再按需概览。canvas_list_nodes 依 offset/limit/hasMore 保持筛选续页，不套源 cursor 协议或资料的字符偏移。建议每页不超过100项；单次运行只读调用最多32次，仍受上下文预算约束。

truncated/omittedNodeIds/正文截断表示不完整；摘要不保证全文、图片、参数或参考顺序，不能称已读完整原著/已看媒体。分页不扩大权限。skill_read_file 只能读当前技能资料，不能拿媒体路径或 nodeId 补读用户文件。无上下文/缺正文时处理当前消息，必要时请用户附加目标或文本。

## 4. 写许可与实际字段

可读不等于可写。编辑、移动、复制、布局、聚焦、删除、连接或运行现有 nodeId，须已附加或本次创建；连接两端都需许可。现有 ID 只来自真实附件/上下文/结果。create_node 使用本批唯一 ref，同批后续写 "$ref"；跨批用成功回执真实 ID，不自行指定新 nodeId。

| 操作 | 参数 |
| --- | --- |
| create_node | ref,type,text,prompt,params；type仅text/image-generation/preview |
| update_node | nodeId,patch |
| duplicate_nodes / delete_nodes | nodeIds |
| connect_nodes / disconnect_nodes | fromNodeId,toNodeId；无端口ID |
| move_nodes | nodeIds,x,y 或 nodeIds,dx,dy |
| resize_node | nodeId,width,height |
| layout_nodes | nodeIds,action；left/right/top/bottom/center-x/center-y/distribute-x/distribute-y/arrange |
| focus_nodes | nodeIds |
| run_text_generation / run_image_generation | nodeId |
| stop_generation / retry_generation | nodeId |

text 支持 text/prompt；助手已写正文直接写 text，不必再运行模型。image-generation 支持 prompt 和 count/quality/resolution/ratio/fitImage/customRatioWidth/customRatioHeight/customWidth/customHeight/alignTo16，创建参数放 params、更新放 patch 顶层。位置/尺寸用专用操作，不放 patch；不支持标题、路径、任意媒体地址、视频/音频配置或模型切换字段。preview 不能由此接口写入任意图片。patch 也不能任意挂 referenceImages；画布参考使用真实许可连线，对话图片标记不是 nodeId。

删除/断线由界面审批，说明明确目标与待执行内容，等待执行/取消。不用 ask_user 替代审批，不换脚本绕过。

## 5. 引用、批量与布局

先填内容，再建实际参考依赖，再运行；连线不表示制作顺序、版本、审批或调度，不将整份剧本无差别接给每个生成节点。参考须真实且就绪；未生成/失败/未采用不能冒充就绪，不虚构 {{ref N}} 或声称首尾帧、声音已绑定。

每次最多新建24节点，分小批保留 ref 与真实ID映射。上游新结果依赖需等真实就绪，不把依赖链当并行，不重复提交生成中节点。创建位置由应用放置，再按 ref/回执 ID 局部调整。

保留原布局，用 x/y/w/h 判断空位；依据、设计、候选可按阅读顺序横向，同阶段纵向，留间距。优先本次范围，不默认重排全图；整图整理也需明确范围和所有目标许可。失败保留成功部分，不为排版删除重建。focus 不是保存。

## 6. 执行与回执

生成启动、校验通过和 JSON 请求都不表示完成或保存。无保存证据说明待确认；无实际结果不报路径/耗时。执行未知先核对当前状态，不盲重试。详见当前技能 `references/stateAndDelivery.md`，按需 skill_read_file 读取。

无视频/音频/抽帧/剪辑/导出工具；视频需求只完成文字方案，不建视频节点、不接外部执行工具、不声称已审片。外部提示词中的文本参考表不是应用已上传/绑定的证明。

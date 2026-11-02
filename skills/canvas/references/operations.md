# 节点、引用、批量布局与交付回执

按需用 skill_read_file 读取本文件；相关画布读取方法在 `references/reading.md`，生图分流在 `references/media.md`。路径均相对当前技能根，不跨技能。

## 1. 真实 ID、本批 ref 与写范围

现有 ID 只取真实附件、许可上下文或工具结果。读取不授予写权限：现有写目标必须已附加或本次创建，连接两端都需许可。新节点 create_node.args.ref 使用本批唯一短名，例如 script1；同批后续引用 `"$script1"`，不是实际 ID。跨批以成功回执 ID 继续，不假定 ref 永久存在，不自行指定新 nodeId。

删除 delete_nodes 与断线 disconnect_nodes 经界面执行审批。用户已明确目标时提交具体操作，说明待审批内容，等待执行/取消；不反复口头确认，不用 ask_user 替代，也不另走脚本绕过审批。

## 2. 真实写操作

| 操作 | 参数与边界 |
| --- | --- |
| create_node | ref,type,text,prompt,params；type 仅 text/image-generation/preview |
| update_node | nodeId,patch；只用下列支持字段，不塞任意 data |
| duplicate_nodes / delete_nodes | nodeIds |
| move_nodes | nodeIds,x,y 或 nodeIds,dx,dy；绝对落点与相对位移分开 |
| resize_node | nodeId,width,height |
| connect_nodes / disconnect_nodes | fromNodeId,toNodeId；没有端口 ID 参数 |
| layout_nodes | nodeIds,action；left/right/top/bottom/center-x/center-y/distribute-x/distribute-y/arrange |
| focus_nodes | nodeIds |
| run_text_generation / run_image_generation | nodeId；仅明确要求运行节点时使用 |
| stop_generation / retry_generation | nodeId；停止、改词、重试分别处理 |
| send_images_to_canvas | imageIds 为真实 agent-image: 标记列表；省略取会话最近一批 |

text 节点可写 text（正文）和 prompt（运行提示词）；正文已写好直接填 text，不必再运行一次模型。

image-generation 可写 prompt 及 count/quality/resolution/ratio/fitImage/customRatioWidth/customRatioHeight/customWidth/customHeight/alignTo16。创建配置放 params，更新配置放 patch 顶层。count 1～4；quality 自动/低/中/高；resolution 1K/2K/4K；ratio 自动、1:1、2:3、3:2、4:3、3:4、16:9、9:16、21:9、9:21、3:1、1:3、自定义。自定义尺寸按实际字段传入。

preview 不支持通过此接口写 text/prompt 或任意媒体地址。已有对话图片直接 send_images_to_canvas，不能建空 preview 冒充原图。位置/尺寸用专用工具，不放 patch；不能写标题、textPath、资产挂载、视频、音频、model/providerId/platformId 等虚构字段。模型由界面选择。

## 3. 引用与生成顺序

1. 核对用户目标、实际正文或完整提示词、必要参考和修改范围；保留无关内容与已采用成果。
2. 先建并填入实际内容，再建真实内容依赖连接，最后运行。只建空节点或写计划不算成果。
3. 连线表示下游确实使用上游内容，不是制作顺序、版本、审批或时间线的装饰。不要把整份剧本无差别接给每个图片节点。
4. 参考须为真实附件、对话图片或就绪的许可节点；未生成、失败或未采用候选不能当已就绪。无法证明参考顺序，不套 Toonflow 的 {{ref N}}，不称首尾帧或音频已绑定。
5. 对话图片标记不是 nodeId。patch 不提供任意 referenceImages 媒体挂载；画布参考用真实许可连线。
6. 触发生图的 reply 展示最终完整提示词。画幅放 ratio 等参数，不自行加“竖版 3:4”等提示词；用户要求的真实画内文字保留。
7. 关键选择已定的明确生图请求直接提交生图，不只 plan_update，不添加固定逐工具确认门槛。额外数量、实质改动或不确定结果的重试先处理具体歧义与授权范围。

同批相对引用示意（仅在用户明确要求画布生成、相关许可已满足时）：先 create_node(ref:"img1",type:"image-generation",prompt:完整提示词,params:实际规格)，再 run_image_generation(nodeId:"$img1")。参考连线需在运行前完成；不能把教学短名当现有 ID。

## 4. 批量与局部布局

单次最多新建 24 个节点，只建当前真正需要的成果。分小批保留范围、ref 与成功 ID 映射；上游结果依赖等待真实就绪，不能把串行依赖链当并行批次，也不重复提交生成中的节点。

沿用已有布局。依据、设计、候选可从左到右，同阶段纵向排列；用摘要 x/y/w/h 判断空位、留间距，避免覆盖用户节点。创建位置由应用放置；需整理时用本批 ref 或回执 ID 做 move/resize/layout，优先本次节点。不默认整图重排，整图整理仍需明确范围与所有目标写许可。

focus_nodes 只聚焦，不表示保存。布局失败、许可不足或部分操作成功时保留成功内容，说明剩余项，不为排版删除重建。

## 5. 执行、保存、采用是不同证据

分别记录计划、已提交、审批中、已执行、已保存、生成中、生成完成、已查看、用户采用。JSON 只是请求，服务端校验通过不是前端落地；生成启动不是成品完成，改提示词不会自动改变旧图。

以真实执行/保存回执为准，保留成功 ID、失败操作与原错误。仅执行成功而无保存证据时说“已执行，保存状态待确认”；只读回看也不能证明持久化。没有实际耗时或文件结果不报耗时、路径，不称已导出/归集/合成。

超时、回执丢失或部分失败先查实际可见状态，不盲重建或重复消耗。没有真实等待/查询能力就说明待完成项，不编造后台轮询、自动唤醒或无限重试。只在确实看过图片时报告检查；未可见部分明确未核验。最终交付说明实际范围、真实节点或图片标记、待审批/待保存/待生成项与必要下一步。

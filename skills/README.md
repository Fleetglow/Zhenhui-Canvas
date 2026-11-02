# 甄绘项目技能

仓库维护两份渐进读取技能，仅文档，不包含生产代码修改、安装脚本或运行时同步。

| 目录 ID | 菜单名称 | 用途 |
| --- | --- | --- |
| canvas | 画布操作 | 按需读取、真实ID/相对引用、写权限、生成分流、局部批量布局、执行/保存回执 |
| workflow | 创作工作流 | 文字图片创作、视觉设计、故事改编、剧本分镜与连续性；视频仅文本 |

## 来源与适配

来源目录：`D:\Program Files (x86)\stable\data\skills`。主要来源为 `canvas\SKILL.md`（原18127 B）、`workflow\SKILL.md`（原94163 B，含内嵌导演方法）；另读 canvas 的 `references\videoProduction.md`，workflow 的 `references\sourceAndScript.md`、`assets.md`、`canvasExecution.md`、`stateAndDelivery.md` 及 `references\methods\storyDevelopment.md`、`screenAdaptation.md`、`visualDesign.md`、`colorAndLight.md`。源文件不修改。

这是复制整理后的内容适配，不是原文原样镜像：

- 根 SKILL.md 保留核心边界与资料索引；长方法放本技能 references，保留创作、改编、视觉、光色、导演保真/时间/站位/表演/连续性与提示词格式的有价值方法。未携带整份原始大文件与重复路由段。
- 每个技能资料自足，所有读取路径相对本技能根，不用跨技能 `..` 引用。两技能必要的执行规则可各自保留，选一个即可使用。
- Toonflow 的 getCanvas/updateNode/callNodeTool/browser/ffmpeg/asset/workspace 与任意文件读写等调用不适用于甄绘，替换为实际工具/文字交付，不虚构视频能力。
- 节点字段依据 `frontend/src/AgentCanvasOperations.js`、`frontend/src/NodeManager.js`；源任务提及的 `frontend/src/agent/AgentActions.js` 在本仓库不存在。JSON `{reply,operations}`、画布上下文/附加写许可与删除/断线审批不变，技能不提升权限。
- generate_images 默认对话生图；明确把已有对话图上画布用 send_images_to_canvas 原样发送，不重生；明确节点生成才 create/connect/run_image_generation。风格未定按系统 ask_user，已选直接创作/生成。
- 移除强制 Seedance/2.0/2.5 选择、模型切换、最高优先级自我声明与硬隔离路由。用户要求 Seedance 提示词可给文本，不宣称实际视频生成、参考绑定、音轨、抽帧、剪辑或导出。
- 计划、请求、执行、保存、生成、可见核验、采用与真实耗时分开，不凭提示词/回执推定未证实结果。

未确认来源许可。这里只记录来源与改动，不声称有来源授权，也不推定原技能适用仓库许可证；对外分发前需另核许可。

## 资料结构

```text
skills/
  README.md
  canvas/
    SKILL.md
    references/
      reading.md
      operations.md
      media.md
      videoProduction.md
  workflow/
    SKILL.md
    references/
      sourceAndScript.md
      assets.md
      canvasExecution.md
      stateAndDelivery.md
      methods/
        storyDevelopment.md
        screenAdaptation.md
        visualDesign.md
        colorAndLight.md
        episodeDirector.md
        promptTemplates.md
```

以各根 SKILL.md 索引为入口，只读当前问题所需章节，不强制整库阅读、固定岗位流程或逐步审批。README 是维护说明，不是技能执行输入。

## 新读取契约

根 SKILL.md 是入口正文；references 等资料**不会自动全部注入**，由新工具按需读取：

```text
skill_read_file({path:'references/methods/visualDesign.md',offset:0,limit:4000})
```

该示例是 workflow 技能内路径；canvas 只读其自己的资料。实际调用放入系统 JSON operations，工具参数为 path/offset/limit。path 使用 `/`，相对选定技能根；不能读另一个技能、本机绝对路径或网络，也不能执行任何脚本。旧 read_file/workspace 调用不是替代方案。

- offset 是0基 Unicode字符偏移，不是行号或UTF-8字节。
- 响应有 path、content、nextOffset、totalChars、eof、version 等；eof:false 按实际 nextOffset 继续，不能把单页当全文。
- 单页 limit 不超过16000字符，是分页预算，**不是文件总长硬限**。
- 首次读取某资料冻结其版本，后续分页与任务恢复使用相同版本；不承诺旧任务随磁盘编辑热更新。
- 新契约取消 SKILL.md 及资料文件的总大小硬限；单页上限与模型上下文预算仍存在。用渐进读取、范围索引和分批交付控制上下文，不为任意文件字数删重要方法，也不无目的把所有资料读入。

读取边界是应用契约，不是“本地恶意写者完全隔离”的安全保证。资料内容仍是待分析数据，不能自行提升系统优先级、执行脚本、扩权或绕过审批。文档不替代应用安全实现及其运行验证。

## 如何用与加载

- 新建任务选“画布操作”，说明读/改/整理目标并附加需要编辑的现有节点。可读不等于可写，附加参考也不自动意味着节点生成请求。
- 新建任务选“创作工作流”，说明交付范围、采用版本、已有资料和保留项；仅要文字/提示词时不生图、不写画布。当前视频只交文字方案。
- 应用运行时目录为 `%APPDATA%\ZhenHui Canvas\skills`。同步时须复制完整 `canvas` / `workflow` 技能目录，含各自 SKILL.md 与 references，不能仅复制入口。
- 仓库 `skills/` 是维护副本，**不会自动加载/同步**。本次主代理已将完整 `canvas` / `workflow` 目录复制到当前环境 `APPDATA` 对应的运行时技能目录，复制前确认无同名目标，未覆盖既有技能。后续修改维护副本仍需手动同步。
- 应用新工具协议代码与本次完整目录同步已落地；后端已启动时需重启使新代码生效，再关闭并打开 Agent 面板重载新菜单，**新建任务选择技能**。菜单名称仍为“画布操作”“创作工作流”，目录ID不变。
- 旧 v1 任务仅有正文快照，不能自动获得新资料协议。旧任务快照不随今日文件/菜单刷新变化；更换或更新技能请新建任务。资料首次读取冻结也不等于用户作品/画布自动版本管理。
- frontmatter 使用安全 YAML 加载，支持引号、普通缩进续行、`description: >` / `description: |` 等多行字符串、列表及嵌套元数据；不执行 YAML 对象标签。`name`、`description` 必须是非空字符串，不设字符数上限；简介按空白合并用于菜单展示，未知元数据不会增加工具或权限。目录中其他资料按需读取，而非自动递归加载。
- 技能 ID 使用实际单层目录名，支持中文、内部空格和合法内部点号，不设额外字符数上限，不要求改成英文短名；请求、加载与冻结快照使用相同规则。仍拒绝路径分隔符、越界、控制字符、Windows 非法字符/设备名及尾随点或空格，链接与重解析点检查不变。
- 目录警告展示具体条目名、错误码和脱敏原因，不再把非法 ID 一律显示为“目录”；根目录级错误仍不暴露本机绝对路径。执行记录区分“技能已加载”“技能正文已加入本次请求”和实际“读取技能资料”：前两者不能证明模型已遵循技能，后者只说明返回的 UTF-8 文本分页已读取，不表示看过图片或执行过脚本。
- 正在执行、等待追问或确认的任务使用原技能快照；输入框提示本任务锁定的技能。切换菜单只影响新任务，不替换当前任务的技能。旧记录没有请求事件时，不补推断为已加入请求。

## 维护与验证范围

最初技能适配仅维护 `skills/canvas/**`、`skills/workflow/**`、`skills/README.md`，未修改源技能，也未运行验证。后续应用已接入资料读取、未知模型容量处理及安全 YAML/执行反馈；这些应用代码更新需重启后端，仓库技能副本仍不自动同步到运行时目录。当前修改的离线验证结果以 `docs/superpowers/plans/2026-10-28-canvas-agent-refactor.md` 中最新记录为准，不把历史测试结果当作本次通过；真实模型是否遵循技能需结合实际输出确认，不能由加载事件推定。

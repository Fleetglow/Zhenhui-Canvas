from pathlib import Path

DEVLOG = Path(r"D:\AI\ZhenHui Canvas\mace-canvas\docs\DEVLOG.zh-CN.md")
HANDOVER = Path(r"D:\AI\ZhenHui Canvas\mace-canvas\docs\AGENT_HANDOVER.zh-CN.md")
BT = chr(96)
SQ = chr(39)

def md(value):
    return value.replace("§", BT)

def replace_once(text, old, new, label):
    if old not in text:
        raise RuntimeError(f"未找到替换标记：{label}")
    return text.replace(old, new, 1)

devlog = DEVLOG.read_text(encoding="utf-8")
devlog_section = md("""## 2026-07-15（生成节点与参数浮层）

### 今日完成

- 根据 Figma 完善生成节点主体：
  - 支持 §idle§、§generating§、§success§、§error§ 四种状态。
  - 支持一次生成多个结果，并以网格形式展示。
  - 节点尺寸会根据生成比例联动，支持自定义宽高和 16 像素倍数对齐。
  - 上游连接变化后会刷新参数浮层中的输入来源。
- 完善生成节点参数设置浮层：
  - 单击生成节点显示参数浮层；浮层样式参考 Figma 节点 §293:2267§。
  - 参数下拉菜单参考 Figma 节点 §785:3573§，显示在按钮上方并与按钮左对齐，背景使用 §var(--Panel-solid)§。
  - 浮层增加与文本节点参数浮层一致的鼠标光晕追踪效果。
  - 没有上游连接时隐藏输入缩略项，使提示词区域顶到浮层上方。
  - 输入来源角标表示同类型来源序号，例如文本1、文本2、图片1、图片2，不表示数量。
  - 输入缩略项 hover 时将序号角标替换为关闭按钮，点击可删除对应连接。
- 完善生成参数与交互：
  - 支持平台、模型、生成数量、比例和自定义宽高等参数。
  - 比例变化与节点尺寸、结果区域保持同步；自定义尺寸按 16 像素倍数约束。

### 回归修复

- 修复提示词文本区域无法调整高度：
  - 根因是 §.generation-prompt-box§ 的 §flex: 1 1 auto§ 与固定面板高度共同抵消内联高度变化。
  - 参数面板改为 §height: auto§，提示词区域改为 §flex: 0 0 auto§。
  - 浏览器实测提示词区域可从 151px 调整到 211px，参数浮层同步从 217px 增长到 277px。
- 修复下拉菜单被节点圆形接口和 resize 手柄遮挡：
  - 菜单打开时将 §.canvas-gen-node-content§ 提升到 §z-index: 4§，跨过接口和 resize 手柄所在层级。
  - 菜单打开期间禁用 resize 手柄指针事件，避免误触。
  - 使用 §elementFromPoint()§ 验证交叠位置的最上层元素属于菜单。

### 验证记录

- §node --check frontend/src/main.js§ 通过。
- §node --check frontend/src/NodeManager.js§ 通过。
- §node --check frontend/src/ConnectionManager.js§ 通过。
- §node frontend/scripts/check-generation-node.mjs§ 通过。
- §node frontend/scripts/check-theme-support.mjs§ 通过。
- §node frontend/scripts/check-dom-node-rendering.mjs§ 通过。
- §node frontend/scripts/check-canvas-interactions.mjs§ 通过。
- §node frontend/scripts/check-connections.mjs§ 通过。
- §node frontend/scripts/check-node-delete.mjs§ 通过。
- §node frontend/scripts/check-text-node-style.mjs§ 通过。
- §npm --prefix frontend run build§ 生产构建通过。
- §git diff --check§ 通过。
- 浏览器复核通过：提示词高度可拖动、浮层高度自适应、菜单层级正确，控制台无错误。

### 后续建议

- 将生成按钮接入真实图像生成服务，并补充生成中取消、失败重试和错误详情。
- 将平台、模型、尺寸和生成数量等参数纳入项目持久化。
- 补充浏览器级自动化测试，覆盖输入连接序号、删除连接、下拉菜单层级和提示词高度调整。

""")
devlog = replace_once(devlog, "# 开发日志\n\n", "# 开发日志\n\n" + devlog_section, "开发日志标题")
DEVLOG.write_text(devlog, encoding="utf-8")

handover = HANDOVER.read_text(encoding="utf-8")
handover = replace_once(handover, "更新日期：2026-07-14", "更新日期：2026-07-15", "更新日期")
handover = replace_once(
    handover,
    "猫猫画布是一个面向 AI 图像创作的无限画布节点工具。当前主要完成的是前端画布交互、节点 DOM/SVG 渲染、节点端口拖拽连线、Figma 变量接入、基础视觉还原、地图控件、画布背景色设置、节点 resize、文本节点编辑与参数浮层，以及文本节点提示词模板库。后端仍是 FastAPI mock，占位为主。",
    "猫猫画布是一个面向 AI 图像创作的无限画布节点工具。当前主要完成的是前端画布交互、节点 DOM/SVG 渲染、节点端口拖拽连线、Figma 变量接入、基础视觉还原、地图控件、画布背景色设置、节点 resize、文本节点编辑与参数浮层、提示词模板库，以及生成节点主体和参数设置浮层。后端仍是 FastAPI mock，占位为主。",
    "项目概况",
)
handover = replace_once(
    handover,
    "- 生成节点：未来用于调用图像生成接口。",
    "- 生成节点：已完成主体、状态展示、结果网格、比例联动和参数设置浮层，真实图像生成接口尚未接入。",
    "生成节点概况",
)
handover = replace_once(
    handover,
    "      check-connections.mjs      节点端口拖拽连线回归检查\n      check-*.mjs                现有回归检查脚本",
    "      check-connections.mjs      节点端口拖拽连线回归检查\n      check-generation-node.mjs   生成节点主体、参数浮层和菜单回归检查\n      check-*.mjs                现有回归检查脚本",
    "关键检查脚本",
)
generation_section = md("""生成节点：

- 生成节点已按 Figma 完成主体与参数设置浮层，主体支持 §idle§、§generating§、§success§、§error§ 状态。
- 支持一次生成多个结果并以网格展示；比例、节点尺寸和结果区域会联动更新。
- 支持平台、模型、生成数量、预设比例和自定义宽高；自定义宽高按 16 像素倍数约束。
- 单击生成节点打开参数浮层，浮层参考 Figma 节点 §293:2267§；参数下拉菜单参考 §785:3573§。
- 下拉菜单显示在触发按钮上方并与按钮左对齐，背景必须使用 §var(--Panel-solid)§。
- 参数浮层复用文本节点浮层的鼠标光晕追踪效果。
- 没有上游连接时不渲染输入缩略项，提示词区域直接顶到面板上方。
- 输入来源角标是同类型来源序号，不是数量：文本1、文本2、图片1、图片2分别独立编号。
- 输入缩略项 hover 时隐藏序号角标并显示关闭按钮，点击删除对应连接；连接变化后必须刷新参数浮层。
- 提示词区域使用 §flex: 0 0 auto§，参数面板使用 §height: auto§，否则拖动高度会被 flex 布局抵消。
- 菜单打开时 §.canvas-gen-node-content§ 提升到 §z-index: 4§，避免被端口和 resize 手柄遮挡；同时禁用 resize 手柄指针事件。

""")
handover = replace_once(handover, "提示词模板库：\n", generation_section + "提示词模板库：\n", "生成节点能力")
theme_line = f"rtk powershell -NoProfile -Command \"cd {SQ}D:\\AI\\ZhenHui Canvas\\mace-canvas\\frontend{SQ}; node scripts/check-theme-support.mjs\"\n"
generation_line = f"rtk powershell -NoProfile -Command \"cd {SQ}D:\\AI\\ZhenHui Canvas\\mace-canvas\\frontend{SQ}; node scripts/check-generation-node.mjs\"\n"
handover = replace_once(handover, theme_line, theme_line + generation_line, "验证命令")
old_validation = md("""模板网格宽度和主要按钮动效已完成源码回归检查，§npm run build§ 通过。§npm run test:templates§ 的状态检查通过，UI 检查仍被产品已移除的底部 §copy-template§ 按钮旧断言阻断。

服务已在 §http://127.0.0.1:3004/§ 验证，首页返回 §HTTP 200§。""")
new_validation = md("""模板网格宽度和主要按钮动效已完成源码回归检查，§npm run build§ 通过。§npm run test:templates§ 的状态检查通过，UI 检查仍被产品已移除的底部 §copy-template§ 按钮旧断言阻断。

生成节点本轮已通过 §check-generation-node.mjs§、主题、DOM 节点渲染、画布交互、连线、节点删除和文本节点样式检查，并通过 §node --check§、生产构建和 §git diff --check§。浏览器已复核提示词高度拖动、参数面板自适应、菜单层级与控制台状态。

服务已在 §http://127.0.0.1:3004/§ 验证，首页返回 §HTTP 200§。""")
handover = replace_once(handover, old_validation, new_validation, "生成节点验证记录")
handover = replace_once(
    handover,
    md("- 文本节点参数浮层：§575:2975§\n- 左上角项目控件：§925:3505§"),
    md("- 文本节点参数浮层：§575:2975§\n- 生成节点主体：§1253:5043§\n- 生成节点参数浮层：§293:2267§\n- 生成节点参数下拉菜单：§785:3573§\n- 左上角项目控件：§925:3505§"),
    "Figma 生成节点",
)
old_git = md("""## 9. 当前 Git 状态提醒

- 本轮提交包含节点端口拖拽连线、模板网格自适应宽度、主要按钮气泡 Hover 动效及对应文档和回归检查。
- 文本编辑态滚轮修复提交为 §5379e39§，设计记录提交为 §558e0f4§。
- 最新提交哈希以 §git log -1 --oneline§ 为准；继续开发前先查看 §git status --short§。
- 不自动 push，除非用户明确要求。
- §frontend/dist§ 是构建产物，通常不要提交。

## 10. 最新提交记录

- 本轮：完善节点连线、模板网格宽度和主要按钮动效（哈希以 §git log -1 --oneline§ 为准）
- §5379e39§ 修复文本编辑态滚轮缩放冲突
- §558e0f4§ 记录文本编辑态滚轮滚动设计
- §ac87b04§ 实现网格卡片hover交互与图标替换
- §56864b9§ 实现提示词模板网格视图和全宽页面样式
- §292290a§ 实现提示词模板库工具栏切换按钮和网格视图三状态渲染
""")
new_git = md("""## 9. 当前 Git 状态提醒

- 生成节点实现仍处于未提交状态，继续开发前必须保留现有改动，不要回滚：
  - §mace-canvas/frontend/index.html§
  - §mace-canvas/frontend/scripts/check-theme-support.mjs§
  - §mace-canvas/frontend/src/ConnectionManager.js§
  - §mace-canvas/frontend/src/NodeManager.js§
  - §mace-canvas/frontend/src/main.js§
  - §mace-canvas/frontend/scripts/check-generation-node.mjs§（未跟踪）
  - §docs/superpowers/plans/2026-07-15-generation-node.md§（未跟踪）
- 根目录 §.cache/§ 为未跟踪验证产物，其中包含生成节点浏览器复核截图；提交前按实际需要清理或忽略，不要整目录提交。
- 本次仅更新开发日志和交接文档，按约定不自动提交。
- 不自动 push，除非用户明确要求。
- §frontend/dist§ 是构建产物，通常不要提交。

## 10. 最新提交记录

- §52d7661§ 补充生成节点比例自适应与缩放设计
- §4a16908§ 记录生成节点交互与参数浮层设计
- §6cffb7a§ 优化网格视图宽度，增加特殊按钮hover动效
- §5379e39§ 修复文本编辑态滚轮缩放冲突
- §558e0f4§ 记录文本编辑态滚轮滚动设计
""")
handover = replace_once(handover, old_git, new_git, "Git 状态与提交记录")
handover = replace_once(
    handover,
    "事件：\n\n- 鼠标在非编辑态节点上时仍应能滚轮缩放。",
    md("层级：\n\n- 子元素自身的高 §z-index§ 无法跨越父 stacking context；生成参数菜单被端口或 resize 手柄遮挡时，应调整 §.canvas-gen-node-content§ 所在层级，而不是只继续提高菜单自身层级。\n- 菜单打开期间禁用 resize 手柄指针事件，避免视觉层级修复后仍发生误触。\n\n事件：\n\n- 鼠标在非编辑态节点上时仍应能滚轮缩放。"),
    "架构层级提醒",
)
handover = replace_once(
    handover,
    "## 12. 下一步建议\n\nP1：继续完善节点连线。",
    "## 12. 下一步建议\n\nP1：接入生成节点真实能力。\n\n- 将生成按钮接入真实图像生成接口。\n- 补充生成中取消、失败重试、错误详情和结果持久化。\n- 保存平台、模型、数量、比例、自定义尺寸和提示词等参数。\n- 增加浏览器级回归测试，覆盖输入序号、删除连接、菜单层级和提示词高度拖动。\n\nP1：继续完善节点连线。",
    "下一步生成节点",
)
handover = replace_once(handover, "- 生成按钮接入后端。", "- 文本节点运行按钮接入 LLM 后端。", "节点按钮建议")
HANDOVER.write_text(handover, encoding="utf-8")
print("文档已更新")

# 代码质量审阅报告

范围：全仓可维护性/最佳实践；重点 frontend/src/SettingsPanel.js（1161 行）是否拆分。
结论：CHANGES_REQUIRED。SettingsPanel 不必按 4 页拆文件。先删死代码、抽重复 util、修吞错。

## 代码质量亮点

- 无重框架。前端 pixi.js + fflate + vite；后端标准库 + cryptography + httpx。依赖面小。
- SettingsPanel 方法已分层：load/save/render/drag/selector。apiSaveVersion + apiSaveQueued 防并发覆盖。
- 用户可见字符串基本走 escapeHtml。删除确认用 popover，不用 window.confirm。
- 后端 encryption.py + public_settings 只回 mask。backend/tests/ 覆盖协议、密钥、生成契约、zip 预算。
- frontend/scripts/ 有 28 个 check-*.mjs 契约脚本（源码/DOM 断言）。

## 待改进项（按优先级）

### P0 结构债

1. God file
   - frontend/src/NodeManager.js:4114-4875 bindEvents() 762 行，文件 4895 行。
   - frontend/src/main.js:1924-2467 bindEvents() 544 行，文件 2838 行。
   - frontend/src/AgentPanel.js 2716 行。
   - backend/main.py 2422 行：路由/存储/生成/agent 全堆。

2. 死代码（零引用）
   - frontend/src/Canvas.js（22 行 2D wrapper）
   - frontend/src/QuadTree.js（112 行）
   - frontend/src/ViewportCulling.js（116 行）
   全仓无 from './Canvas' | './QuadTree' | './ViewportCulling' 命中。

### P1 SettingsPanel（任务重点）

不必按「通用/API/数据/关于」拆 4 文件。render*() 已按页切开。真问题：

1. frontend/src/SettingsPanel.js:376-531 handleClick() 157 行 if 链。close/backdrop 无 return，后续 if 仍跑。
2. frontend/src/SettingsPanel.js:1081 内联 tabs；renderApiTabs() L1049 已存在。生成/翻译表单（协议选择、模型行）复制。
3. frontend/src/SettingsPanel.js:758-911 renderModelSelector() 挂 document.body，每次重绘重绑 listener。与 this.root 委托两套事件系统。
4. frontend/src/SettingsPanel.js:669-675 testConnection()：先设 apiVerifying='address' 再 if (!platform) return，跳过 finally，按钮卡「验证中...」。detectProtocol() 同。
5. handleDrop：模型重排只 notifyApiSettingsChange，平台重排 saveApiSettings。行为不一致。
6. handleInput：name 走 notify；baseURL/apiKey 只 apiSaveVersion++，未通知。
7. 空 catch：writeSetting L79、loadGeneralSettings L65、EventSource L46。设置同步失败静默。
8. fetchModels L617：成功手动恢复按钮，失败 setTimeout 2000ms；无 finally。注释「总是显示弹窗」。
9. 翻译 tab textOnly 仍渲染图像/文本 filter。
10. saveApiSettings L326 缩进错位。SETTINGS key 仍 mace-*。package.json name mace-canvas，description「猫猫画布」。

### P1 重复代码

- escapeHtml x5：SettingsPanel.js:13、GenerationLog.js:3、ImageLightbox.js:3、NodeManager.js:44、PromptTemplateLibrary.js:21
- getConfirmationAnchor x3：SettingsPanel.js:596（280/156）、GenerationLog.js:318（280/170）、PromptTemplateLibrary.js:1009（280/190）；另 ImageLightbox.js:624、main.js:1836、project-home.js:265 内联同一公式
- icon() x4：SettingsPanel / NodeManager / AgentPanel / PromptTemplateLibrary
- 删除 popover HTML：settings / prompt / project / workspace / il / agent session，结构相同

### P1 错误处理与测试

- frontend/src/AgentPanel.js:872-889 saveSettings() catch 空。保存失败用户无感知。
- window.playSuccessSound 全局耦合 NodeManager/AgentPanel。
- 前端测试：28 个 check 脚本，package.json 只接 test:templates。check-settings-interactions.mjs 是源码正则，不跑行为。
- NodeManager / SettingsPanel 类无单测（codegraph: no covering tests）。
- 后端 3 个 test 文件，相对 2422 行 main.py 偏薄。

### P2 风格

- AgentPanel 双引号，其余单引号。
- 旧品牌：mace-canvas clipboard MIME、localStorage keys。
- 魔法数 280/156/170/190/8/2000/3000 散落。
- Canvas.js 注释废话。

## 重构建议（收益 / 风险）

1. 删 Canvas.js / QuadTree.js / ViewportCulling.js
   收益：立刻约 -250 行噪音。风险：无（确认无动态 import）。

2. 抽 1 个 util：escapeHtml + getConfirmationAnchor + clone
   收益：约 80 行重复消失，popover 定位一致。风险：低。

3. SettingsPanel：不拆 4 页文件。抽 ModelSelector（已是独立 DOM）；handleClick 改 action map；生成/翻译共用 renderApiFields()。顺手修 testConnection early-return。
   收益：约 150 行重复消失，验证按钮不再卡住。风险：中（选择器事件）。

4. NodeManager.bindEvents 按节点类型抽函数（先不换文件）
   收益：可维护性最大。风险：高，事件时序易回归。

5. backend/main.py 按域拆 settings / generation / storage / agent
   收益：测更易挂。风险：中。现有 tests 用 importlib 加载 main.py，拆文件要改 tests。

6. 把 check-*.mjs 接入 npm test（至少 settings + canvas + generation）
   收益：契约不再摆设。风险：低。

净效果：死代码 + 5x escapeHtml + 3x anchor 立刻约 -300 行。SettingsPanel 表单合并约 -80。不要为 4 个 tab 造 4 个文件。

## 详细问题列表

### 死代码
| 文件 | 行数 | 状态 | 影响 |
|------|------|------|------|
| Canvas.js | 22 | 零引用 | 噪音 |
| QuadTree.js | 112 | 零引用 | 噪音 |
| ViewportCulling.js | 116 | 零引用 | 噪音 |

### 重复代码
| 函数 | 重复次数 | 位置 | 建议 |
|------|----------|------|------|
| escapeHtml | 5 | SettingsPanel, GenerationLog, ImageLightbox, NodeManager, PromptTemplateLibrary | 抽取到 utils.js |
| getConfirmationAnchor | 3 | SettingsPanel, GenerationLog, PromptTemplateLibrary | 抽取到 utils.js |
| icon() | 4 | SettingsPanel, NodeManager, AgentPanel, PromptTemplateLibrary | 抽取到 utils.js |

### 空 catch 问题
| 位置 | 问题 | 影响 |
|------|------|------|
| SettingsPanel.js:79 | writeSetting catch 空 | 设置保存失败静默 |
| SettingsPanel.js:65 | loadGeneralSettings catch 空 | 设置加载失败静默 |
| SettingsPanel.js:46 | EventSource catch 空 | 设置同步失败静默 |
| AgentPanel.js:872-889 | saveSettings catch 空 | Agent 设置保存失败静默 |

### 逻辑问题
| 位置 | 问题 | 影响 |
|------|------|------|
| SettingsPanel.js:669-675 | testConnection early-return 跳过 finally | 按钮卡「验证中...」 |
| SettingsPanel.js:376-531 | handleClick 157 行 if 链，缺少 return | 逻辑继续执行 |
| SettingsPanel.js:758-911 | renderModelSelector 每次重绑 listener | 内存泄漏风险 |

## 推荐行动计划

### 第一阶段（本周，低风险）
1. 删除 3 个死代码文件（-250 行）
2. 创建 utils.js，抽取 escapeHtml/getConfirmationAnchor/clone
3. 修复 SettingsPanel.js testConnection early-return bug

### 第二阶段（下周，中风险）
4. SettingsPanel handleClick 改 action map
5. 修复所有空 catch（至少加 console.error）
6. 统一引号风格（全部改单引号）

### 第三阶段（本月，高风险）
7. 抽取 ModelSelector 组件
8. NodeManager.bindEvents 按节点类型拆分
9. 接入 check-*.mjs 到 npm test

### 第四阶段（长期）
10. Backend main.py 分层拆分
11. 增加单元测试覆盖
12. TypeScript 迁移

---

**审阅完成时间**: 2026-09-14  
**审阅员**: 代码质量审阅员

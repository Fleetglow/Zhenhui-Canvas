# 甄绘画布 (ZhenHui Canvas)

无限画布 AI 创作工具，支持文生图、图生图、多模型切换和智能对话辅助。

## 功能特性

- **无限画布** — 基于 PixiJS 的流畅缩放、平移和节点管理
- **AI 图像生成** — 文生图、图生图、局部重绘、图像扩展
- **多模型支持** — 经 OpenAI 兼容 / APIMart 协议接入任意兼容网关
- **智能对话面板** — 内置 Agent 助手，支持画布操作和项目管理
- **提示词模板库** — 预设风格模板，快速生成创意
- **图像标注编辑** — 区域标记、蒙版编辑、局部重绘
- **项目管理** — 保存、加载、导出完整画布项目

## 快速开始

### 环境要求

- **操作系统：仅支持 Windows**（依赖 `%APPDATA%`、Windows DPAPI 加密、`SHGetKnownFolderPath` 以及 `netstat`/`taskkill` 命令）
- Python 3.10+
- Node.js **≥ 22.12**（检查脚本需在 Node 下加载前端源码，`pixi.js` 8 依赖 Node 21+ 才有的 `navigator` 全局；构建工具 Vite 7 要求 `^20.19.0 || >=22.12.0`）
- npm

### 安装

```bash
# 克隆仓库
git clone https://github.com/Fleetglow/Zhenhui-Canvas.git
cd Zhenhui-Canvas

# 安装前端依赖
cd frontend
npm install
cd ..

# 安装后端依赖（推荐：使用锁定版本，复现验证过的环境）
pip install -r backend/requirements.lock

# 宽松入口（仅在需要升级依赖时使用；只有 >= 下限，不保证复现）
# pip install -r backend/requirements.txt
```

### 启动

```bash
# Windows
run.bat

# 或使用 Python 启动脚本
python run.py
```

访问 http://127.0.0.1:3004/

首次使用需在右上角设置面板配置 API 密钥（经 OpenAI 兼容 / APIMart 协议接入任意兼容网关）。API 密钥在本地加密存储（Windows DPAPI，绑定当前用户账户）。

## 使用指南

### 基础操作

- **拖拽画布** — 鼠标中键或 Space + 左键拖动
- **缩放** — 鼠标滚轮或触控板双指缩放
- **选择节点** — 左键点击选中，Shift/Ctrl 多选
- **移动节点** — 拖拽选中的节点
- **连接节点** — 拖拽节点边缘的连接点到另一节点

### 图像生成

1. 点击左下角 **+** 按钮打开提示词模板库
2. 选择模板或输入自定义提示词
3. 点击生成，图像节点将自动添加到画布
4. 选中图像节点可进行：
   - 图生图
   - 局部重绘
   - 图像扩展
   - 裁切和标注

### Agent 对话

1. 点击右上角 Agent 图标打开对话面板
2. 支持操作：
   - 排列选中节点为网格
   - 定位到特定节点
   - 项目同步和管理
   - 自然语言画布操作

### 项目管理

- **保存项目** — 自动保存到数据目录下的 `projects/<项目ID>/project.json`，索引记录在 `projects.json`
- **加载项目** — 启动时自动加载上次项目
- **导出数据包** — 右上角设置 → 通过系统「另存为」对话框导出数据包（含 `settings.json`、`projects.json`、模板和图像资源）
- **导入数据包** — 默认上限 10 GiB、10000 个文件；可在启动前设置环境变量 `ZHC_MAX_IMPORT_GIB` 调整容量（正整数，单位 GiB）。导入前需有足够磁盘空间存放解压数据和自动备份。

## 技术架构

### 前端

- **PixiJS 8** — 高性能 WebGL 渲染
- **Vite** — 快速开发构建
- **原生 JavaScript** — 模块化架构，无重框架依赖

### 后端

- **FastAPI** — 异步 Python Web 框架
- **流式生成** — 支持 SSE 实时推送生成进度
- **多模型代理** — 统一接口适配多个 AI 提供商

### 核心模块

完整的前端模块清单见 `frontend/src/`。后端结构：

```
backend/
├── main.py            # FastAPI 应用入口与路由
├── api/               # API 路由模块
├── middleware/        # 中间件（错误处理等）
├── models/            # 数据模型
├── utils/             # 工具模块（配置、加密、文件等）
├── migrations.py      # 项目数据迁移入口
├── requirements.txt   # Python 依赖（安装入口，宽松下限）
└── requirements.lock  # 运行时直接依赖的精确版本锁定
```

## 配置

### 数据目录

默认数据目录：`%APPDATA%\ZhenHui Canvas\`

包含：
- `projects.json` — 项目索引
- `projects/<项目ID>/` — 各项目的画布数据（`project.json` 等）
- `settings.json` — 用户设置
- `assets/input/` — 上传的输入图像
- `assets/output/` — 生成的图像输出
- `templates/` — 提示词模板
- `backups/` — 自动备份
- `trash/` — 回收站

可通过应用设置面板修改数据目录位置。

### 模型配置

在设置面板中配置：
- API 密钥
- 默认模型选择
- 生成参数（尺寸、质量、步数等）
- 自定义 API 端点

## 开发

### 项目结构

```
ZhenHui Canvas/
├── frontend/           # 前端源码
│   ├── src/           # JavaScript 模块与样式（含生成的设计 token CSS）
│   ├── scripts/       # check-*.mjs 契约校验脚本与 build-tokens.mjs
│   ├── tokens/        # Figma 变量源（tokens/figma）与生成规则
│   ├── public/        # 静态资源
│   ├── index.html     # 项目首页
│   ├── canvas.html    # 画布主页面
│   └── package.json
├── backend/           # 后端服务
│   ├── main.py
│   ├── api/
│   ├── middleware/
│   ├── models/
│   ├── utils/
│   ├── migrations.py
│   ├── requirements.txt
│   └── requirements.lock
├── tests/             # 后端 pytest 用例（conftest.py 负责数据目录隔离）
├── run.py             # 启动脚本
└── run.bat            # Windows 启动脚本
```

### 开发模式

```bash
# 前端开发服务器（热重载）
cd frontend
npm run dev

# 后端开发服务器（独立启动）
cd backend
python main.py
```

> `run.py` / `run.bat` 走 `npm run dev` 开发模式，**不产出 `frontend/dist/`**；如需发布构建请手动执行下方的 `npm run build`。

### 构建

```bash
cd frontend
npm run build
```

构建产物输出到 `frontend/dist/`

### 测试

```bash
# 前端契约校验（聚合执行 scripts/ 下全部 check-*.mjs，逐条输出 PASS/FAIL）
cd frontend
npm test

# 前端 lint
npm run lint

# 模板相关子集
npm run test:templates

# 设计 token 重新生成（仅在修改 frontend/tokens/figma 后需要）
npm run tokens
```

```bash
# 后端 pytest（tests/conftest.py 会把数据目录隔离到临时目录，不写真实用户目录）
python -m pytest tests -q

# 后端冒烟：真启动服务并验证 health → projects → settings → 保存后读回
# （数据目录指向临时目录，不触碰真实用户数据）
python scripts/smoke_backend.py
```

### 日志与健康检查

- **日志文件** — `%APPDATA%\ZhenHui Canvas\zhenhui-canvas.log`，单文件上限 2MB，保留 3 个轮转文件
- **健康检查** — `GET /api/health` 返回服务运行状态

## 许可证

MIT License，详见根目录 [`LICENSE`](LICENSE) 文件。


## 致谢

- [PixiJS](https://pixijs.com/) — WebGL 渲染引擎
- [FastAPI](https://fastapi.tiangolo.com/) — Python Web 框架
- [Vite](https://vitejs.dev/) — 前端构建工具

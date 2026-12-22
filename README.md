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

- **操作系统** — 桌面版可在 Windows 或 macOS 上打包，以下网页端启动步骤以 Windows 为例。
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

# 日常使用：先构建，再启动本机服务
python run.py --production
```

在 http://127.0.0.1:3004/ 打开画布。如果端口被占用，先关闭占用它的服务再启动；网址固定，浏览器才能继续读取原有草稿和偏好。

首次使用需在右上角设置面板配置 API 密钥（经 OpenAI 兼容 / APIMart 协议接入任意兼容网关）。Windows 使用绑定当前账户的 DPAPI 保护密钥，macOS 使用本机 `.key` 文件混淆。

### 桌面版

桌面版将首页固定在第一个标签，每个画布独立打开。切换标签会保留画布的缩放、选区和撤销记录。点击已打开的项目会回到原标签。拖动标签可调整顺序，`Ctrl+Tab` 切换标签，`Ctrl+W`（Mac 上为 `⌘W`）关闭当前画布。

桌面版沿用已配置的数据目录。如果网页端和桌面版使用同一目录，两者可以读取其中的画布、图片和 API 配置。切换前，请先保存网页端或旧桌面版里的草稿，再退出原应用。桌面版有独立的草稿和偏好。灵感收藏和来源偏好可通过「设置 → 存储」导出，再导入桌面版。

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

### 灵感来源

「灵感 → 稿定 AI」同步稿定公开灵感目录，并按原站「发现」页公开展示的分类添加标签。每个分类最多同步无需登录即可读取的前三页，其他目录案例仍可在「全部」查看。滚动时按需加载封面；「做同款」可带入案例公开的提示词和参考图。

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
- **导出数据包** — 在「设置 → 数据保存」勾选配置时，设置备份密码，保护随包导出的 API Key。仅导出画布和素材时无需密码。
- **导入数据包** — 在另一台电脑用新版导入配置，输入导出时设置的备份密码即可恢复 API Key。若同一供应商在本机已有不同的接口地址，该供应商的平台地址和 API Key 会保留本机设置。旧数据包的 API Key 需在原电脑用新版重新导出才能迁移。导入默认上限 10 GiB、10000 个文件，可在启动前设置环境变量 `ZHC_MAX_IMPORT_GIB` 调整容量（正整数，单位 GiB）。导入前需有足够磁盘空间存放解压数据和自动备份。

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

默认数据目录为系统「文档」下的 `ZhenHui Canvas`。Windows 桌面版在 D 盘可用时默认用 `D:\ZH-Canvas data`，首次启动会提示选择目录，可以使用已拷贝的画布数据目录。确认的目录记在 `%APPDATA%\ZhenHui Canvas\data-location.json`。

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
│   ├── scripts/       # 设计 token 生成脚本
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

> `python run.py` / `run.bat` 默认使用开发模式，支持热重载。`python run.py --production` 使用本次启动独立的构建目录，适合日常使用；取消启动或构建失败时，原服务继续运行。修改前端代码后需重新启动才能看到变化。

### 构建桌面安装包

在目标平台上准备同架构、带 Tcl/Tk 的 Python 3.13 或 3.14，以及 Node.js 22.12 以上。Python 必须能导入 `tkinter`，否则安装包里的数据目录选择和导出窗口无法打开。安装依赖和打包时使用同一个 Python。macOS 上将第一条命令里的 `python` 换成 `python3`。

```bash
python -m pip install -r desktop/requirements.txt
npm --prefix frontend ci
npm --prefix desktop ci
npm --prefix desktop run dist
```

安装包输出到 `desktop/dist/`。Windows 生成 `.exe`，macOS 生成 `.dmg`。Windows 构建需要代码签名证书，例如在构建环境中配置 `WIN_CSC_LINK` 和 `WIN_CSC_KEY_PASSWORD`。使用安装后的应用无需另装 Python 或 Node.js。

本地开发时，先运行 `npm --prefix frontend run build`，再运行 `npm --prefix desktop start`。本地启动及安装包构建均可用 `ZHENHUI_PYTHON` 指定已安装对应依赖的 Python。桌面版启动时会自动分配可用端口。

### 构建

```bash
cd frontend
npm run build
```

构建产物输出到 `frontend/dist/`

### 设计 token

仅在修改 `frontend/tokens/figma` 后需要重新生成：

```bash
cd frontend
npm run tokens
```

### 日志与健康检查

- **日志文件** — Windows 在 `%APPDATA%\ZhenHui Canvas\zhenhui-canvas.log`，macOS 在 `~/Library/Application Support/ZhenHui Canvas/zhenhui-canvas.log`。沿用旧设置的 macOS 安装使用原配置目录（`APPDATA` 指定的位置，默认 `~/AppData/Roaming/ZhenHui Canvas/`）。单文件上限 2MB，保留 3 个轮转文件。
- **健康检查** — `GET /api/health` 返回服务运行状态

## 许可证

MIT License，详见根目录 [`LICENSE`](LICENSE) 文件。


## 致谢

- [PixiJS](https://pixijs.com/) — WebGL 渲染引擎
- [FastAPI](https://fastapi.tiangolo.com/) — Python Web 框架
- [Vite](https://vitejs.dev/) — 前端构建工具

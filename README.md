# 甄绘画布 (ZhenHui Canvas)

无限画布 AI 创作工具，支持文生图、图生图、多模型切换和智能对话辅助。

## 功能特性

- **无限画布** — 基于 PixiJS 的流畅缩放、平移和节点管理
- **AI 图像生成** — 文生图、图生图、局部重绘、图像扩展
- **多模型支持** — OpenAI、Anthropic Claude、Gemini、通义千问等
- **智能对话面板** — 内置 Agent 助手，支持画布操作和项目管理
- **提示词模板库** — 预设风格模板，快速生成创意
- **图像标注编辑** — 区域标记、蒙版编辑、局部重绘
- **项目管理** — 保存、加载、导出完整画布项目

## 快速开始

### 环境要求

- Python 3.8+
- Node.js 16+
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

# 安装后端依赖
pip install fastapi uvicorn httpx pydantic
```

### 配置 API 密钥

在项目根目录创建 `.env` 文件，添加你的 API 密钥：

```env
OPENAI_API_KEY=your_openai_key
ANTHROPIC_API_KEY=your_anthropic_key
GOOGLE_API_KEY=your_google_key
DASHSCOPE_API_KEY=your_dashscope_key
```

### 启动

```bash
# Windows
run.bat

# 或使用 Python 启动脚本
python run.py
```

访问 http://127.0.0.1:3004/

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

- **保存项目** — 自动保存到 `文档/ZhenHui Canvas/project.json`
- **加载项目** — 启动时自动加载上次项目
- **导出项目** — 右上角设置 → 导出项目为 ZIP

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

```
frontend/src/
├── Canvas.js              # 画布核心逻辑
├── NodeManager.js         # 节点管理和渲染
├── ConnectionManager.js   # 节点连接系统
├── AgentPanel.js          # Agent 对话面板
├── GenerationLog.js       # 生成日志和历史
├── ImageLightbox.js       # 图像预览
└── ImageAnnotationEditor.js  # 图像标注编辑器

backend/
└── main.py                # FastAPI 后端服务
```

## 配置

### 数据目录

默认数据目录：`文档/ZhenHui Canvas/`

包含：
- `project.json` — 画布项目数据
- `settings.json` — 用户设置
- `outputs/` — 生成的图像输出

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
│   ├── src/           # JavaScript 模块
│   ├── public/        # 静态资源
│   ├── canvas.html    # 主页面
│   └── package.json
├── backend/           # 后端服务
│   └── main.py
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

### 构建

```bash
cd frontend
npm run build
```

构建产物输出到 `frontend/dist/`

## 许可证

MIT License

## 贡献

欢迎提交 Issue 和 Pull Request。

## 致谢

- [PixiJS](https://pixijs.com/) — WebGL 渲染引擎
- [FastAPI](https://fastapi.tiangolo.com/) — Python Web 框架
- [Vite](https://vitejs.dev/) — 前端构建工具

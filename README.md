# 天灵 TianLing · 智能办公助手

> 运行在浏览器里的智能办公助手——**文档与数据不出本机，智能却不止于本地**。

天灵是一个以「端侧优先（Local-first）」为核心架构理念的智能办公助手。智能体内核由 Go 编写、编译为 WebAssembly（WASM）运行在浏览器中：文档解析、知识库检索、工具调用、沙箱文件系统等能力全部在本机完成；需要深度推理时自动调用在线大模型（DeepSeek / OpenAI / Claude / Qwen / GLM / Kimi / MiniMax / 小米 MiMo），隐私或轻量任务可走本地 Ollama，断网也能继续使用基础能力。

## 核心特性

| 能力 | 说明 |
|---|---|
| **端侧智能体内核** | Agent 运行时（检索增强、路由决策、工具调用、流式生成）编译为 WASM 在浏览器执行，纯静态部署、零后端 |
| **多家在线推理** | 内置 DeepSeek、OpenAI GPT、Claude、通义千问、智谱 GLM、Kimi、MiniMax、小米 MiMo 与自定义 OpenAI 兼容厂家；Claude 走 Anthropic 原生 Messages 协议 |
| **端云混合路由** | 按任务复杂度、隐私属性、提供方可用性自动分流本地 / 在线模型；主通道失败自动降级到另一端 |
| **浏览器内本地 RAG** | 分块、BM25 关键词与向量混合检索全部在 WASM 中完成，索引持久化在 IndexedDB，文档永不上传 |
| **多智能体编排** | Planner → Worker → Critic 协作并携带会话历史；工作模式可开启「确认计划」，先审阅/修改步骤再执行；过程默认只给一行结论式摘要 + 实时动态 + 步骤进度，明细收起后可按步骤展开，失败步骤可直接重跑 |
| **工作流复用** | 一次成功编排可「另存为工作流」，之后在「工作流」面板一键重跑同一任务 |
| **场景模板** | 首页内置文档问答、会议纪要、表格提取、邮件撰写，以及调研报告、市场方案、批量整理、项目周报，一键填入提示词再补充细节 |
| **后台索引** | 文档解析、分块与索引写入在独立 Worker 的第二个 WASM 实例中完成，大文档导入不阻塞对话；写完后主内核热重载索引 |
| **团队知识包** | 知识库、技能包与工作流可打包为口令加密文件，通过网盘或 WebDAV 与同事同步，零后端且不含 API Key |
| **工具与技能** | 模型可调用时间、计算、知识库、网络搜索、文件沙箱等工具，以及摘要、翻译、大纲、抽取、文案、理财、纪要、邮件、方案 9 项内置技能；技能市场另内置 13 个可启用、导入导出的模板 |
| **MCP 扩展** | 通过 Streamable HTTP 接入外部 MCP 服务，自动拉取工具并在编排中调用 |
| **插件系统** | 声明式 UI + 沙箱 iframe（`sandbox="allow-scripts"`）+ 权限白名单桥；扩展点覆盖侧栏页面、可拖动悬浮窗、输入区按钮、消息操作、技能/知识库/MCP、布局与主题；「插件开发」页支持对话生成插件并一键安装/管理/导入导出 |
| **插件增强能力（桌面客户端）** | 插件可读写文件（专属目录免审批；本机目录需在插件管理中授权并走本机能力审批）、发起 http(s) 请求（manifest 域名白名单或首次授权）、声明后台任务（cron / 固定间隔 / 一次性，由宿主调度器执行，界面关闭也能跑；支持启停、立即运行与运行日志） |
| **本机能力（桌面客户端）** | 智能体可执行命令行、读写与搜索本机文件，并通过 UI Automation 操作 Windows 桌面；分「关闭 / 需审批 / 完全控制」三档：关闭时工具不暴露，需审批时逐次确认，完全控制时不再弹窗 |
| **模拟器自动化（内置 ADB MCP）** | 桌面客户端内置 Android ADB 桥：自动探测各家模拟器端口并记住当前设备；抓取 UI 层级后按文本/描述/资源 id 一步点击，等待元素出现与界面稳定；支持方向化滑动、文本输入（含中文，需设备安装 ADBKeyboard）、按键、启动/停止应用、安装推送、截图（默认把画面回传给模型查看）、logcat 与唤醒解锁 |
| **DeepSeek 联网搜索** | 直接调用 DeepSeek 官方 `/v1/tools/search`，无需额外搜索 Key；无 Key 时回退 Bing 网页代理 |
| **沙箱文件系统** | 智能体可在隔离沙箱中创建目录、读写文件、规划目录结构，内容持久化在本地 IndexedDB；删除文件需用户确认 |
| **多模态输入** | 对话支持图片、文本与 Word / Excel / PPT / PDF 附件；文档在本地解析为文本后注入上下文，过长自动截取并提示改用知识库 |
| **模型手动选择** | 输入框可跳过智能路由手动指定本地 / 云端模型，或从 `/v1/models` 拉取的模型列表中选择 |
| **语音输入** | 基于 Web Speech API 的中文连续语音识别（Chrome / Edge），中间结果实时预览 |
| **生成中断** | 普通对话与深度编排均支持随时停止，保留已生成内容 |
| **工作记录** | 编排成果自动归档，可编辑、重命名、预览、导出 Markdown / Word / PDF |
| **对话体验** | 逐 token 打字机输出；回复以 Markdown 渲染；引用 `#qN` 定位原文并把引用内容注入上下文；回复支持复制、下载、引用 |
| **皮肤主题** | 朱砂 / 青瓷 / 黛蓝 / 鎏金 / 藕荷 5 套皮肤，每套适配浅色与深色，支持系统跟随与手动切换 |

## 整体架构

```
┌──────────────────── 浏览器（端侧运行时）────────────────────┐
│                                                             │
│  web/ · Vue3 + TS 界面层                                     │
│  ┌────────┐ ┌────────┐ ┌────────┐ ┌────────┐ ┌──────────┐  │
│  │ 对话    │ │ 知识库  │ │ 技能    │ │ MCP    │ │ 工作记录  │  │
│  └────────┘ └────────┘ └────────┘ └────────┘ └──────────┘  │
│                     │ JS ↔ WASM (syscall/js)                │
│  go/ · 编译为 WASM 智能体内核                                │
│  ┌──────────────────────────────┐                           │
│  │ agentcore 智能体核心           │ 规划 · 工具循环 · 评审      │
│  └──────────────────────────────┘                           │
│  ┌────────┐ ┌─────┐ ┌──────┐ ┌──────┐ ┌───────┐            │
│  │ doceng │ │ rag │ │ tool │ │ llm  │ │ store │            │
│  │文档解析 │ │混合检索│ │工具/技能│ │多厂家 │ │IndexedDB│      │
│  └────────┘ └─────┘ └──────┘ └──────┘ └───────┘            │
└───────────────────────┬─────────────────────────────────────┘
                        │ 同源代理（规避 CORS）
     ┌──────────┬───────┴────────┬─────────────┬──────────────┐
     ▼          ▼                ▼             ▼              ▼
  Ollama    DeepSeek         OpenAI/Claude   Qwen/GLM…     MCP 服务
 本地推理   推理+联网搜索      GPT/Anthropic   国内在线模型   Streamable HTTP
```

## 目录结构

```
tianling-harness/
├── go/                          # Go 源码 → 编译为 WASM
│   ├── cmd/wasm/main.go         # WASM 入口，向 JS 暴露 tianling API
│   └── internal/
│       ├── jshttp/              # 浏览器 fetch 封装（JSON / SSE / 原始响应）
│       ├── llm/                 # 多厂家客户端、流式工具调用、Anthropic 适配、路由
│       ├── doceng/              # 文档解析（txt/md/csv/docx）
│       ├── rag/                 # 分块 + BM25/向量混合检索 + 持久化
│       ├── agentcore/           # 多智能体编排、活动流事件、工具循环
│       ├── tool/                # 内置工具、技能、MCP 客户端、沙箱文件系统
│       ├── skill/               # 技能注册表（API 展示）
│       └── store/               # IndexedDB 持久化驱动
├── web/                         # Vue3 + TS + Vite + Pinia 前端
│   └── src/
│       ├── wasm/                # WASM 加载器 + IndexedDB KV 存储 + 索引 Worker 客户端
│       ├── worker/              # 索引 Worker：独立 WASM 实例，解析/建索引/持久化
│       ├── api/tianling.ts      # 内核类型化 API 封装
│       ├── stores/              # Pinia：对话 / 知识库 / 设置 / 工作记录 / Toast / 插件任务
│       ├── plugins/             # 插件：manifest 校验、沙箱桥、文件 / 网络、cron 与后台任务调度
│       ├── utils/               # 导出、主题、厂家预设、Markdown
│       └── components/          # 对话 / 知识库 / 技能 / MCP / 设置 / 工作记录 / 插件
├── desktop/                     # Electron 桌面客户端（本地服务 + /api 代理 + 本机能力 + 插件专属能力 + NSIS 安装包）
├── start.bat                    # Windows 一键启动
├── start.sh                     # macOS / Linux 一键启动
└── README.md
```

## 技术原理

### 1. Go WASM 智能体内核

`go/` 下的全部代码以 `GOOS=js GOARCH=wasm` 编译为单文件 `main.wasm`，通过 `syscall/js` 向浏览器暴露全局对象 `window.tianling`：

| API | 作用 |
|---|---|
| `chat(payload, onDelta)` | 普通对话：检索增强 → 路由 → 流式生成；payload 支持 `route`/`model` 手动指定模型、`images` 传入图片 |
| `orchestrate(payload, onEvent)` | 多智能体编排（携带会话历史），推送计划/步骤/活动/评审事件 |
| `stop()` | 中止当前生成或编排（含流式请求取消） |
| `ingestDoc(name, bytes)` / `ingestText(name, text)` | 文档解析、分块与索引 |
| `ragSearch / ragList / ragDelete / ragStats` | 本地知识库检索与管理 |
| `reembed(onProgress)` | 为存量分块补做向量化 |
| `getConfig / setConfig` | 推理、搜索、MCP 配置读写（IndexedDB） |
| `tools()` / `skills()` | 工具与技能元信息 |

流式输出不依赖 Go 的 `net/http`（js/wasm 下不支持响应体流式读取），而是直接驱动浏览器 `fetch` + `ReadableStream`，在 Go 侧以协程等待 Promise 的方式解析 SSE，把增量文本或工具调用通过回调推给前端。

### 2. 多厂家在线推理

设置中选择厂家会自动填充同源代理地址与默认模型，也可手动修改：

| 厂家 | 代理路径 | 协议 |
|---|---|---|
| DeepSeek | `/api/deepseek` | OpenAI 兼容 |
| OpenAI GPT | `/api/openai` | OpenAI 兼容 |
| Claude | `/api/claude` | Anthropic Messages（原生适配） |
| 通义千问 | `/api/qwen` | OpenAI 兼容（DashScope compatible-mode） |
| 智谱 GLM | `/api/glm` | OpenAI 兼容 |
| Kimi | `/api/moonshot` | OpenAI 兼容 |
| MiniMax | `/api/minimax` | OpenAI 兼容 |
| 小米 MiMo | `/api/mimo` | OpenAI 兼容 |
| 自定义 | 自行填写 | OpenAI 兼容 |

模型下拉框可通过所选厂家的 `/v1/models` 实时拉取当前可用模型。全部请求经 Vite 同源代理转发，避免浏览器 CORS，API Key 不经过天灵自己的服务器。

### 3. 智能路由与降级

`routeMode=auto` 时按以下优先级决策：

1. **隐私信号**：命中敏感关键词（合同 / 薪资 / 身份证…）→ 优先本地；
2. **复杂度信号**：总结、分析、代码、方案等 → 优先在线模型；
3. **轻量信号**：寒暄、短文本 → 本地快速响应；
4. **可用性降级**：本地不可达或在线未配置 Key 时自动切换；单次调用主通道失败会再降级到另一端。

编排中的规划、执行、评审都走同一降级逻辑，避免某一步本地模型缺失导致整个任务失败。输入框中的模型下拉可跳过智能路由手动指定模型（本地 / 云端 / `/v1/models` 拉取的完整列表）。

多模态：带图片的消息按 OpenAI 协议展开为 `text + image_url` 分段数组（Claude 转换为原生 image block）；前端发送前会将大图等比压缩到最长边 1280px。DeepSeek 聊天模型不支持视觉输入，带图发送时会得到明确报错提示。

### 4. 浏览器内本地 RAG

- **分块**：按段落聚合为约 500 字的块，块间保留约 60 字重叠；
- **混合检索**：BM25（k1=1.5, b=0.75，CJK 双字组分词）与向量余弦相似度各占约 50%，向量不可用时退化为纯 BM25；
- **文档解析**：txt / md / csv / docx / xlsx / pptx 在 WASM 内解析，旧版 xls 由前端 SheetJS 转换；PDF 由 pdf.js 逐页抽取并保留页码标记；
- **向量**：优先 Ollama `/api/embeddings`，未部署时使用确定性字符 bigram 哈希向量；
- **持久化**：索引序列化后经 `window.__tlStorage` 存入 IndexedDB，刷新不丢失；
- **位置引用**：PDF / PPT 片段保留「第 N 页」标记，Excel 保留工作表名，回答的参考来源可直接显示位置。

### 5. 多智能体编排与活动流

开启「智能组织」后：

- **Planner** 拆解任务为 2-5 步（末尾固定追加「汇总最终成果」）；Planner / Worker / Critic 都会注入最近 8 条会话历史（压缩后的摘要），多轮任务可引用前文；
- **Worker** 逐步执行，每步注入前置产出、知识库片段，并拥有工具调用能力（最多 4 轮 模型 → 工具 → 模型）；
- **Critic** 评审最终成果，不通过时携带意见对汇总步骤做一轮修订；
- 前端展示的不是静态 todo 清单，而是**实时活动流**：单行思考文案持续覆盖、检索/模型/工具/技能/MCP/文件操作按发生顺序追加、撰写内容逐 token 流式、不同工作类型有独立配色与可展开输出；
- 全部完成后活动流自动折叠为一行摘要，点击可展开回看。

### 6. 工具、技能、MCP 与沙箱

工具以 OpenAI function calling 方式提供给模型，执行器的 UI 类型分为 `tool / skill / mcp / web / kb / file`：

| 类型 | 内置能力 |
|---|---|
| 工具 | `get_time` 当前时间、`calc` 表达式计算 |
| 知识库 | `kb_search` 本地检索 |
| 网络搜索 | `web_search`（DeepSeek `/v1/tools/search`，可回退 Bing） |
| 技能 | 摘要提炼、翻译润色、结构大纲、信息抽取、文案创作、理财顾问、会议纪要、邮件撰写、方案策划 |
| 文件沙箱 | `fs_list` 查看目录、`fs_read` 读取、`fs_write` 写入、`fs_mkdir` 创建目录、`fs_remove` 删除（需用户确认） |
| MCP | 运行时通过 `initialize → tools/list → tools/call` 接入外部工具 |

沙箱是隔离的虚拟文件系统，不是操作系统文件；路径会做规范化并限制在根目录内，内容以 JSON 持久化在 IndexedDB（键 `sandbox:fs`），跨会话可继续读写。

### 7. 网络搜索

默认调用 DeepSeek 官方搜索接口 `POST /v1/tools/search`，返回标题、链接、摘要、站点与时间，复用 DeepSeek 推理 Key（也可单独配置搜索 Key）。未配置 Key 时自动回退到 Bing 网页代理 `/api/search`。

### 8. 多会话、工作记录与回复操作

- 会话持久化在 IndexedDB，支持新建、切换、重命名（双击标题或 ✎）、删除与清空（均有确认）；
- 编排成果自动进入「工作记录」，支持编辑、重命名、预览与导出 `.md`；
- 助手回复支持「引用 / 复制 / 下载」：引用生成 `#qN` 链接并可定位原文，发送时把引用内容注入上下文；下载支持 Markdown、真 Word（.docx）、Excel（.xlsx，表格转工作表）与 PDF（浏览器打印）。

### 9. 后台索引 Worker（性能）

- 文档解析、分块、BM25/向量索引与 IndexedDB 持久化放在独立 Web Worker 中，运行**第二个 Go WASM 实例**；主线程界面继续负责对话与检索，不会被大文档卡住。
- 写入完成后 Worker 才返回结果，主线程调用内核 `reloadIndex` 从 IndexedDB 热重载索引，检索立即能看到新文档。
- 删除文档、补向量化同样走 Worker，保证主内核与 Worker 的索引一致。
- Worker 空闲 60 秒自动销毁，释放第二个 WASM 实例与索引副本占用的内存；下次写入时按需重建。
- 如果 Worker 创建失败或启动被环境限制（例如严格 CSP 阻止脚本执行），会自动回退到主线程直连，功能不退化。

### 10. 团队协作与零后端同步

- **加密知识包**：设置 → 数据与备份 可把知识库索引、技能包与工作流打包为 `.tlpack`；口令经 PBKDF2（15 万次）派生 AES-GCM 密钥，文件内容无法直接读取；不包含会话、长期记忆、沙箱文件与 API Key。
- **WebDAV 同步**：填写坚果云等服务地址与应用密码，即可检测连接、上传或从远端恢复；远端文件默认 `tianling-team.tlpack`，设置页显示远端大小与修改时间。
- **跨域处理**：桌面客户端经本地 `/api/webdav` 转发请求，绕开浏览器跨域限制；纯浏览器部署若服务未开启 CORS，可直接用知识包文件手动同步。
- 导入/恢复会覆盖本地同名的知识库、技能包与工作流，操作前有二次确认，完成后自动刷新重建索引。

## 开发与测试

```bash
# Go 单元测试（路由决策、多模态消息序列化、沙箱路径规范化等纯逻辑）
# 通过 jshttp / store 的非 js 构建桩实现原生运行，无需浏览器
cd go
go test ./internal/...

# 前端单元测试（Markdown 渲染与消毒、厂家预设、插件校验、diff/stats/search 等纯逻辑）
cd web
npm install
npm test

# 类型检查（CI 会执行，要求 0 错误）
npm run typecheck

# 端到端测试（Playwright，不依赖真实模型）
npm run e2e
```

## 快速开始

环境要求：**Go 1.22+**、**Node.js 18+**。

```bash
# Windows
start.bat

# macOS / Linux
chmod +x start.sh
./start.sh
```

脚本自动完成：编译 WASM 内核 → 安装前端依赖 → 启动开发服务器（http://localhost:5173）。

启动后：

1. 侧边栏显示「内核就绪」即加载成功；
2. **⚙ 设置**：
   - 路由与通道：选择智能路由 / 仅本地 / 仅在线；
   - 在线推理：选择厂家、填写 API Key，点「刷新列表」拉取模型；
   - 网络搜索：DeepSeek 联网搜索（默认）或 Bing；
3. **知识库** 添加 txt / md / csv / docx / xlsx（含旧版 xls）/ pptx / pdf 文档，本地解析不上传；
4. **对话** 中提问，自动检索知识库并按路由策略选择模型；也可直接附加 Word / Excel / PPT / PDF，文件在本地解析后注入上下文；
5. **技能** 查看能力清单与文件沙箱工具；
6. **MCP** 添加 Streamable HTTP 服务地址与请求头，保存后编排启动时自动连接。

> 本地模型建议：`ollama pull qwen2.5:7b`（对话）与 `ollama pull nomic-embed-text`（向量化）。仅使用在线模型时本地无需任何模型。

## 桌面客户端（Windows / macOS / Ubuntu）

`desktop/` 是 Electron 桌面壳：内置静态资源服务与 `/api` 同源代理，终端用户无需安装 Go / Node，安装后即可使用。支持 Windows（NSIS）、macOS（dmg/zip，Intel + Apple Silicon）与 Ubuntu（AppImage/deb）。

```bash
cd desktop
npm install
npm run dist          # 编译 WASM → 构建前端 → 打包 NSIS 安装包
```

产物：`desktop/release/TianLing-Setup-<version>.exe`（按用户安装，无需管理员权限）。

开发调试：`npm start`（需先 `npm run prepare:web`）。

说明：

- 客户端固定监听 `127.0.0.1:17391`；会话、知识库、API Key 等 IndexedDB 数据按该 origin 保存在 `%APPDATA%\TianLing`，升级/重装不会丢失（卸载默认保留）。
- 桌面端自动跳过 PWA Service Worker 注册，避免升级后命中旧缓存。
- 安装包未做代码签名：Windows SmartScreen 可能提示“未知发布者”，macOS 首次打开需右键「打开」或执行 `xattr -dr com.apple.quarantine /Applications/天灵.app`；macOS 未签名时自动更新不可用（只提示下载），Linux AppImage 支持自动更新，deb 需手动升级。
- 桌面操作 MCP（uia-mcp）仅 Windows 可用；macOS / Linux 上命令执行与真实文件工具不受影响。

### 自动构建与发布（GitHub Actions）

仓库根目录需同时包含 `go/`、`web/`、`desktop/` 与 `.github/`（只推 `web/` 无法构建安装包）。

- `.github/workflows/ci.yml`：push / PR 时运行 Go 单测、WASM 编译、前端类型检查与单测、Playwright E2E。
- `.github/workflows/release.yml`：推送 `v*` 标签（或在 Actions 页面手动触发并填写版本号）时，在 Windows runner 上构建 NSIS 安装包并创建 GitHub Release，自动上传 `TianLing-Setup-<版本>.exe`、`latest.yml` 与 `.blockmap`。

```bash
git tag v0.2.1
git push origin v0.2.1
```

工作流会把标签版本写入 `desktop/package.json` 后再构建，因此不需要手动改版本号。发布完成后，已安装客户端的「设置 → 关于与更新」会自动检测并下载新版本。

## 部署

### 生产构建

```bash
# 1. 编译 WASM
cd go
GOOS=js GOARCH=wasm go build -o ../web/public/main.wasm ./cmd/wasm
cp "$(go env GOROOT)/lib/wasm/wasm_exec.js" ../web/public/

# 2. 构建静态资源
cd ../web
npm install
npm run build
```

产物为 `web/dist/` 纯静态文件。**本地预览**（含全部代理）：`npm run preview`，访问 http://localhost:4173。

静态托管到 Nginx / Caddy / OSS 时，需要把以下同源路径反向代理到对应服务，否则浏览器会受 CORS 限制：

| 路径 | 上游 |
|---|---|
| `/api/ollama` | `http://127.0.0.1:11434` |
| `/api/deepseek` | `https://api.deepseek.com` |
| `/api/openai` | `https://api.openai.com` |
| `/api/claude` | `https://api.anthropic.com` |
| `/api/qwen` | `https://dashscope.aliyuncs.com/compatible-mode` |
| `/api/glm` | `https://open.bigmodel.cn/api/paas/v4` |
| `/api/moonshot` | `https://api.moonshot.cn` |
| `/api/minimax` | `https://api.minimax.chat` |
| `/api/mimo` | `https://api.xiaomimimo.com` |
| `/api/search` | `https://cn.bing.com` |

### Nginx 参考配置

```nginx
server {
    listen 80;
    root /var/www/tianling/dist;
    index index.html;

    location /api/ollama/ {
        proxy_pass http://127.0.0.1:11434/;
        proxy_buffering off;      # SSE 流式必需
    }
    location /api/deepseek/ {
        proxy_pass https://api.deepseek.com/;
        proxy_ssl_server_name on;
        proxy_buffering off;
    }
    location /api/openai/ {
        proxy_pass https://api.openai.com/;
        proxy_buffering off;
    }
    location /api/claude/ {
        proxy_pass https://api.anthropic.com/;
        proxy_buffering off;
    }
    location /api/search/ {
        proxy_pass https://cn.bing.com/;
    }
}
```

## 配置说明

| 配置项 | 默认值 | 说明 |
|---|---|---|
| 路由模式 | auto | 智能路由 / 仅本地 / 仅在线 |
| 本地服务地址 | `/api/ollama` | Ollama 代理 |
| 本地对话模型 | `qwen2.5:7b` | Ollama 模型名 |
| 向量化模型 | `nomic-embed-text` | 留空使用哈希回退向量 |
| 在线厂家 | deepseek | 九种预设或自定义 |
| 在线服务地址 | `/api/deepseek` | 选厂家自动填充，可手改 |
| 在线模型 | `deepseek-chat` | 可通过「刷新列表」从 `/v1/models` 拉取 |
| API Key | 空 | 仅存浏览器 IndexedDB |
| 搜索服务 | deepseek | DeepSeek 联网搜索 / Bing |
| MCP 服务 | 空 | JSON 数组：`[{"name","url","headers"}]` |

所有配置、知识库索引、会话与沙箱文件均保存在浏览器本地（IndexedDB，数据库 `tianling`），不上传任何服务器。

## 路线图

- [x] **M1** 项目骨架 + WASM 编译链 + 端云流式对话 + 本地 RAG
- [x] **M2** PDF 解析 + 多会话管理
- [x] **M3** 多智能体编排 + 活动流 + 工作记录
- [x] **M4** 工具调用 / 技能 / MCP / 沙箱文件系统 / DeepSeek 联网搜索 / 多厂家在线推理
- [x] **M4.5** 附件与图片输入 / 模型手动选择 / 语音输入 / 生成中断 / 编排会话记忆 / 工具删除确认 / 单元测试打底
- [x] **M4.6** 计划可审阅与执行前确认 / 工作流另存与一键重跑 / 真 docx 与 xlsx 导出
- [x] **M4.7** 沙箱文件在线编辑与版本历史（快照持久化、回滚）/ 知识库 rerank 重排序与回答溯源引用 / Token 用量统计（消息徽章 + 会话累计）
- [x] **M5** 技能插件市场（内置模板/导入导出/启用注入） + 长期记忆（自动提取/管理/上下文注入） + PWA 离线（manifest + service worker + 可安装）
- [x] **M6** 数据备份导出/导入 + API Key 加密存储（AES-GCM） + CI（GitHub Actions） + 编排暂停/继续与失败步骤重跑 + 代码块语法高亮 + 流式韧性（45s 空闲超时/看门狗/AbortController 停止） + diff 视图/会话搜索/命令面板/用量仪表盘/移动端适配
- [x] **M7** 沙箱文件浏览器（目录树/在线编辑/新建/删除/下载） + 编排 DAG 依赖（拓扑分批执行/失败传播/环降级） + pptx 导出 + Playwright e2e（4 条用例并接入 CI）
- [x] **M8** 插件系统：声明式 UI + 沙箱 iframe（`sandbox="allow-scripts"`）+ 权限白名单桥；扩展点覆盖侧栏页面、可拖动悬浮窗、输入区按钮、消息操作、技能/知识库/MCP、布局与主题；侧栏「插件开发」支持对话生成插件并一键安装/管理/导入导出
- [x] **v0.4.0** 插件能力增强：文件读写（专属目录 + 用户授权目录）、网络请求（域名白名单 + 首次授权）、后台任务（声明式步骤 + cron / 间隔 / 一次性调度、补跑、启停、立即运行与运行日志）；ADB MCP 截图默认把画面回传给模型查看
- [x] **M9** 第二阶段增强：开箱引导与人性化错误提示 / Office 附件本地解析 / 知识库导入取消与超大文档保护 / 检索 O(N²) 修复与 WASM 哈希向量越界修复 / 加密知识包与 WebDAV 零后端同步
- [x] **M10** 办公闭环：旧版 xls 解析 / PDF 与 PPT 页级引用 / 首页场景模板（问答、纪要、表格、邮件、调研、方案、整理、周报）
- [x] **M11** 性能：索引 Worker（独立 WASM 实例、写入后热重载、空闲回收、失败回退）/ 知识库就绪后自动刷新
- [x] **M12** 皮肤主题：朱砂 / 青瓷 / 黛蓝 / 鎏金 / 藕荷 × 浅色 / 深色，设置页可视化选择，选择持久化
- [x] **v0.3.0** 本机能力（命令行 / 本机文件 / Windows 桌面自动化，关闭 / 需审批 / 完全控制三档）+ 内置 Android ADB MCP（设备发现、UI 抓取、点击输入、截图）+ 技能市场模板增至 13 个
- [x] **v0.3.1** 对话体验：消息列表只在用户停留底部时自动跟随（滚轮 / 拖动滚动条 / 触摸 / 键盘上翻即停，滚回底部恢复）；编排过程改为摘要式呈现
- [x] **v0.3.2** ADB MCP 增强：语义化操作（按元素点击 / 等待元素 / 界面稳定 / 方向滑动）、本机监听端口优先的快速连接与当前设备记忆、中文输入与落地校验、当前应用 / logcat / 唤醒解锁等可观测能力

## 安全与隐私说明

- 文档、向量索引、会话、沙箱文件与 API Key 只存在于本机浏览器存储；
- 对话与工具参数仅按路由决策发送给所选模型服务；
- 沙箱为浏览器内虚拟文件系统，不读写操作系统文件，路径限制在沙箱根目录；
- 插件只能使用 manifest 声明的权限：文件读写限定在插件专属目录与用户授权目录（绝对路径仍走本机能力审批），网络请求仅限 http(s) 且受域名白名单或首次授权约束，后台任务由宿主调度器执行并保留运行日志；
- MCP 服务地址与请求头由用户自行填写，调用会直接发往该服务，请只接入可信服务；
- 使用在线模型时，相关请求经同源代理直达厂家 API，天灵不设中转服务器；
- 团队知识包与 WebDAV 同步均为口令加密，口令只在本机参与加解密；WebDAV 凭据同样加密保存在本机。

## 参考

- [DeepSeek API · 网页搜索与抓取](https://api-docs.deepseek.com/zh-cn/guides/search/)
- [DeepSeek Search API Reference](https://api-docs.deepseek.com/zh-cn/api/search/)
- [Xiaomi MiMo 首次调用 API](https://mimo.mi.com/docs/zh-CN/quick-start/first-api-call)

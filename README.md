# Motion Rust

本地优先的 AI 视频制作工作台桌面应用。参阅[产品架构](docs/product-architecture.md)、[更新日志](CHANGELOG.md)和[协作与发布规范](AGENTS.md)。

## 技术栈

- 桌面壳与后端：Tauri 2 + Rust（SQLite / rusqlite，bundled；reqwest HTTP 客户端；keyring 系统钥匙串）
- 前端：React 19 + TypeScript + Vite + Tailwind CSS v4 + zustand + anime.js
- 无限画布：React Flow（`@xyflow/react` 13）
- 视频处理：本机 FFmpeg / ffprobe（`ffmpeg`、`ffprobe` 需在 PATH 中）
- 文件选择：`@tauri-apps/plugin-dialog`

## 当前进度

- [x] 阶段 1：桌面骨架 —— Tauri 壳、项目目录、SQLite、设置页、项目本地保存
- [x] 阶段 2：无限画布 —— 节点/连线、属性编辑、撤销重做、复制粘贴、自动保存、视口持久化、迷你地图
- [x] 阶段 3：生成队列 —— 任务快照、持久化队列、每服务商限并发、暂停派发、取消、可重试错误退避、启动恢复、失败分类、尝试记录、Tauri 事件；已接入真实 Tokon 中转站（Seedance / HappyWan 兼容路径）
- [x] 阶段 4：批量生产 —— 分镜场景/镜头表、CSV/JSON 导入导出、批次展开预览、变量提示词行 × 份数、花费上限、最大任务数、从分镜批量提交
- [x] 阶段 5：成片 —— 素材库（导入、哈希、ffprobe 信息、缩略图、标签、预览）、多轨时间线（视频/音频/字幕、拖动与裁切、分割、淡入转场）、FFmpeg 导出与进度事件、导出历史
- [x] 阶段 5.5：真实模型接入 —— Tokon 中转站（OpenAI 兼容文本、Anthropic 兼容文本、异步生图、异步生视频），Base URL 与 API Key 在设置页配置，Key 存入系统钥匙串
- [x] 画布 AI 文本节点（`textGen`）：底部生成器可选择 OpenAI 兼容 / Anthropic 兼容接口并调用已配置的 Tokon 文本模型，生成结果回填节点并记录历史
- [x] 画布 P1 交互：右上角搜索定位（Rust `canvas_search`）、选中图片/视频生成节点时底部生成器条（图片节点调用真实生图并回填缩略图，视频节点直接创建 1 个队列任务）、生成结果自动回填到画布节点（`canvas_node_id` / `canvas-changed`）、节点颜色标签、生成历史切换、快捷键面板、多选编组 / 取消编组（`⌘/Ctrl+G` / `⇧⌘/Ctrl+G`）、网格布局与左齐 / 顶齐对齐、文本生成历史回看
- [x] 画布性能：SQLite R-Tree 空间索引、增量补丁（`canvas_apply_patch`）、视口查询（`canvas_viewport`）、**大图模式**（1,500+ 节点自动切换，只渲染视口内最多 600 个节点，10 万节点平移/缩放/编辑流畅）与 10 万节点单元测试 + e2e
- [x] 性能优化（第二轮）：`assets_list` 不再内嵌 Base64 缩略图，改为前端按需 `asset_thumbnail` 懒加载（IntersectionObserver + 内存缓存/并发去重）；画布边查询改为物化 CTE + R-Tree，10 万节点 + 20 万连线局部视口查询约 12ms（debug 构建）
- [x] 可靠性：启动时把中断的 running 导出标记失败；删除项目时如仍有活动任务会阻止并提示；删除素材前检查时间线与画布引用；大图模式支持撤销 / 重做（节点编辑、拖动、删除、新增）
- [x] 画布界面收尾：隐藏 React Flow 右下角水印（`proOptions.hideAttribution`）；侧边栏顶栏与主区标题栏对齐（64px 同高），折叠按钮移入侧边栏顶栏右侧（展开态）/居中（收起态），不再悬浮在边框上；画布库卡片节点数徽标固定右上角避免与中央预览重叠
- [x] 画布库与全屏画布：项目下支持多个独立画布（`canvases_list` / `canvas_create` / `canvas_rename` / `canvas_delete`，节点、连线、视口按画布隔离，数据库迁移 `0006_canvas_library.sql` 自动为旧项目创建默认画布）；打开项目先进入「画布库」主页，新建或选择画布后进入全屏画布（隐藏顶部标题栏与多余边框）；左侧边栏宽度由 248px 收窄到 216px，右上角新增折叠按钮（⌘/Ctrl+B），折叠后为 56px 图标栏并持久化偏好
- [x] UI 精调：自定义下拉选择器（`Select`，支持键盘 / 首字母定位 / Portal 弹层）全面替换系统原生 `select`；统一 `Field` / `FieldLabel` 表单标签、`.meta-text` 元数据排版与 `.chip` 行内标签；表单控件边框对比度 ≥ 3:1、浅色主题主色与语义色加深至 ≥ 4.5:1；统一键盘 `:focus-visible` 焦点环、`prefers-reduced-motion`、对话框高度约束与 `overscroll-behavior: contain`；修复 9px 过小文字与省略号排版；补充 `aria-label` / `aria-pressed` / `aria-current` / `role="alert"` 等无障碍语义
- [x] 工程化：前端按 React Flow / React 生态 / Tauri API 分包（主包约 199kB，消除 >500kB 警告）；设置页新增「运行环境诊断」（FFmpeg / ffprobe 可用性与版本）；`pnpm verify` 覆盖类型检查、Oxlint、Rust 格式与测试、Clippy、浏览器端到端测试及前端和桌面构建
- [x] 端到端测试：Playwright（浏览器 Mock 后端）+ Rust IPC / 全流程测试
- [ ] 阶段 6：扩展（第二批服务商、插件接口、团队共享等）

## 快捷操作与剪辑

- 在项目库或工作区按 **⌘/Ctrl + K** 打开命令面板。可输入页面名、画布名或操作名称，用 ↑/↓ 选择，Enter 执行，Esc 关闭。在时间线输入「添加字幕」可以直接在播放头处添加字幕。
- 画布按 **M** 切换框选，按 **S** 切换吸附。拖动节点会显示边缘或中心辅助线，按住 **Alt** 暂时关闭吸附。大图全景只显示部分节点时，请先放大到目标区域再框选。
- 选中节点后点击「保存为工作流」。模板保留节点内容、生成参数、分组和选区内部连线。素材引用、任务、历史和生成结果不会带入新项目。可在「工作流模板库」中插入到当前画布，或从画布库直接创建独立画布。
- 在批量生成页或画布视频生成器打开「参数预设」，保存或套用服务商、模型、时长和画幅。应用时保留现有提示词。工作流和预设保存在本机当前应用的本地存储中，跨项目共用，不会自动提交任务。
- 在任务中心筛选并勾选任务，可统一确认重试或取消。更改筛选条件会清除选择。重试可能再次计费，请先核对远端状态待确认的任务。
- 时间线按 **空格** 播放或暂停。聚焦标尺后，左右方向键移动 0.1 秒，加 Shift 移动 1 秒，加 Alt 逐帧定位。移动或裁切时可吸附播放头和其他片段边缘，按住 Alt 临时关闭。
- 选中视频或音频片段，定位播放头，调节属性滑块即可添加关键帧。轨道上的菱形可左右调整时间、上下调整数值。音量和视频不透明度各支持每片段 64 个关键帧，帧间线性插值，裁切和分割会保留切点处的数值。视频以黑色为底，字幕独立叠加。

## 功能模块

| 模块 | 说明 |
| --- | --- |
| 项目 | 新建时输入名称，可选择项目位置。画幅沿用「设置」中的默认值。「编辑项目」可查看路径、修改名称和画幅，改名不会移动文件夹。 |
| 画布 | 10 种节点：文本、图片、视频、角色、场景、镜头、图片生成、视频生成、AI 文本、分组；双击/右键空白处快捷创建节点、拖入文件生成节点、右键节点复制/副本（保留连线）/删除、图片与视频节点显示真实缩略图；右上角搜索定位节点；底部生成器支持图片生成回填与视频任务入队，视频任务完成后结果自动回填到对应节点；节点颜色标签、生成历史缩略图切换、快捷键面板；多选后支持编组 / 取消编组、网格排列与左齐 / 顶齐对齐；AI 文本节点保留生成历史并可点击回看；可拖动连线表达参考关系；右侧 Inspector 编辑属性；⌘Z/⇧⌘Z 撤销重做，Delete 删除，⌘C/⌘V 复制粘贴；自动保存；大图模式支持 10 万级节点 |
| 分镜 | 场景与镜头表，内联勾选批量提交；支持 CSV / JSON 导入与导出（按 `scene` 列自动匹配/创建场景） |
| 批量生成 | 多行提示词 × 生成份数展开预览、模型/时长/画幅选择、每批最大任务数与花费上限、批次进度条、取消与重试 |
| 任务中心 | 状态筛选、实时进度、暂停派发、取消、重试、尝试记录与错误详情；任务持久化在 SQLite，启动时「提交中」任务标为待确认避免重复扣费 |
| 素材库 | 系统文件选择导入、SHA-256 哈希、ffprobe 媒体信息、FFmpeg 缩略图（列表按需懒加载）、标签编辑、视频/图片/音频预览、一键加入时间线 |
| 时间线 | 视频、音频与字幕连续预览，音频波形、磁吸裁切、播放头分割、淡入、音量和不透明度关键帧、自动保存 |
| 导出 | FFmpeg 按时间线 `start_time` 排版并应用关键帧。视频空隙补黑场，重叠时先开始的片段优先，后一个片段跳过被遮住的部分。音频轨按起始时间 `adelay` 混音、字幕/文字片段栅格化为 PNG 后 overlay 烧录，输出到项目 `exports/` 并登记为素材，`export-progress` 事件回报进度 |
| 设置 | 外观（自动/日间/夜间）、默认画幅、应用数据目录、模型连接（Tokon Base URL / Key / 四类模型 / 调用测试） |

### 模型连接：Tokon 中转站

桌面应用不内置虚拟/演示服务商。所有生成均通过「设置 → 模型连接 · Tokon 中转站」配置的真实服务商调用：

- 填写 **Base URL**（默认 `https://tokon.tech`，会自动规范化并处理末尾 `/v1`）与 **API Key**；
- API Key 存放在操作系统钥匙串（macOS Keychain / Windows Credential Manager），不会写入 SQLite、项目目录或日志；
- 分别选择 **OpenAI 文本模型**、**Anthropic 文本模型**、**生图模型**、**生视频模型**，可从服务端 `GET /v1/models` 自动获取候选列表；
- 设置页提供四类能力的调用测试：OpenAI 文本（`POST {base}/v1/chat/completions`）、Anthropic 文本（`POST {base}/v1/messages`，`x-api-key` + `anthropic-version`）、异步生图（`POST {base}/v1/images/generations/tasks` → 轮询 → 下载 → 入选材库）、生视频（通过批次/队列调用 `POST {base}/api/v3/contents/generations/tasks`，模型名以 `happywan` 开头时自动使用 HappyWan 的百炼兼容接口）；
- 视频任务按服务商建议的间隔（4 秒）轮询，可重试错误（网络/限流）指数退避，状态更新带条件守卫避免取消竞态。
- 模型输入框使用自定义可搜索下拉（`Combobox`，替换原生 `datalist`），候选模型按类型标注，同时保留直接输入任意模型名的能力；
- 调用测试即时反馈：文本测试在按钮下方内联展示结果或错误；生图测试通过 `gateway-image-progress` 事件实时显示「提交 → 模型生成 → 下载（已下载字节 / 百分比）→ 保存到素材库」阶段与耗时，完成后直接预览结果；
- 生成结果下载改为流式读取：慢速大文件不受整体超时限制，仅在连续 60 秒无数据时判定超时，避免中转站已生成成功但客户端无反馈或重复下载。

其他 OpenAI / Anthropic 兼容中转站只需填写对应 Base URL 与模型名即可使用。

## 开发

环境要求：Node.js + pnpm、Rust 工具链（stable）、macOS 需安装 Xcode Command Line Tools；完整使用素材与导出功能需要本机安装 FFmpeg / ffprobe。

```bash
pnpm install --frozen-lockfile
pnpm exec playwright install chromium --only-shell  # 首次运行浏览器测试前安装
pnpm tauri dev      # 启动桌面应用（开发模式）
pnpm build          # 前端类型检查 + 构建
pnpm typecheck      # 仅 TypeScript 类型检查
pnpm lint           # Oxlint 检查前端、E2E 与 Vite、Playwright 配置，警告也会失败
pnpm fmt:check      # 只检查 Rust 格式，不写文件
pnpm test:rust      # Rust 单元测试、IPC 与全流程集成测试
pnpm clippy         # 检查全部 Rust 目标，警告视为错误
pnpm e2e            # Playwright 无头 Chromium + 浏览器 Mock 后端
PLAYWRIGHT_CHANNEL=chrome pnpm e2e  # 可选用系统 Chrome
pnpm build:desktop  # Tauri 调用 pnpm build，随后打包当前平台的桌面应用
pnpm verify         # 运行全部门禁，任何一步失败即停止
```

Rust stable 需安装 `rustfmt` 与 `clippy`，缺少时运行 `rustup component add rustfmt clippy`。`pnpm verify` 会检查 `ffmpeg` 和 `ffprobe`，避免媒体测试因工具缺失而跳过。Playwright 在 1422 端口单独启动当前工作区的 Vite，不复用 1420 上的开发服务。

桌面构建默认输出到 `src-tauri/target/release/bundle/`。发布前请在目标系统实际启动应用，并按 [AGENTS.md](AGENTS.md) 核对版本、安装包和 Tag。

浏览器开发模式可在当前页面会话内预览实际导入的音视频。刷新后只保留项目记录和模拟封面，媒体需要重新导入。浏览器通过 Web Audio 分析音频，超过 96 MiB 时跳过波形。桌面端通过 FFmpeg 流式提取波形，每秒 100 个峰值。旧数据库会自动迁移，原有片段默认没有关键帧。

### 测试覆盖

- 各领域模块的单元测试（项目、设置、画布、分镜、批次、队列状态机、素材、时间线、FFmpeg 导出）；
- `src-tauri/tests/ipc.rs`：通过 Tauri MockRuntime 走真实 IPC 序列化路径验证命令名、参数名与 camelCase DTO；
- `src-tauri/tests/pipeline.rs`：端到端链路「分镜 → 批次 → 队列（测试用 Mock 服务商）→ 素材 → 时间线 → FFmpeg 导出」（Mock 仅在测试中注册，桌面运行时不包含）；
- `tests/e2e/*.spec.ts`：Playwright 在浏览器中跑通「项目 → 画布 → 分镜 → 批次 → 任务 → 素材 → 时间线 → 导出」与「设置页 Tokon 网关四类能力测试」；浏览器开发模式（`pnpm dev`）下由 `src/shared/bridge/browserMock.ts` 提供内存 IPC 模拟；
- 画布 10 万节点性能测试（R-Tree 视口查询在 debug 构建下约 0.55ms）；
- 画布 10 万节点 + 20 万连线视口查询测试（局部视口约 12ms，全景采样约 0.42s，均为 debug 构建；Rust 侧物化 CTE 驱动连线索引）；
- 删除保护测试：活动任务阻止删除项目、被时间线引用的素材不允许删除、中断导出恢复为失败；
- 时间线导出保真测试：空隙黑场、重叠裁切、输出帧亮度、音量包络、音频延迟混音、字幕烧录与 `ffprobe` 时长校验；
- 项目内安装 UI 设计技能（`.claude/skills/`，仅本项目生效）：`ui-ux-pro-max`（设计智能检索）、`frontend-design`（Anthropic 官方）、`web-design-guidelines`（Vercel Web Interface Guidelines）、`emil-design-eng` / `improve-animations`（Emil Kowalski 动效）、`make-interfaces-feel-better`（界面手感）、`scenes-gathered-zine-v1-3` / `scene-distillation-zine-v1-3`（拾景纸刊，个人非商用授权，仅用于海报类视觉，不用于信息密集的软件界面）
- 浏览器专项覆盖命令面板、框选和吸附、工作流与预设复用、10 万节点画布、混合任务状态、空字幕草稿、WebM 连续播放、WAV 波形和关键帧编辑。
- 依赖 FFmpeg 的测试在缺少 FFmpeg 时会自动跳过。

## 目录结构

```text
src/
  app/              应用外壳、全局状态（zustand）、分区定义、主题同步
  features/
    projects/       项目列表与新建/编辑/删除对话框
    canvas/         React Flow 无限画布、节点渲染与 Inspector
    storyboard/     分镜与镜头表（CSV/JSON 导入导出、批量提交）
    batch/          批量视频生成与批次记录
    jobs/           任务中心与任务详情
    assets/         素材库（导入、预览、标签、加入时间线）
    timeline/       多轨时间线与 FFmpeg 导出
    settings/       设置页
  shared/
    bridge/         前后端通信边界（按领域拆分的类型 + invoke 封装）
    ui/             通用界面组件、状态徽标与图标
src-tauri/
  src/
    commands/       Tauri 命令层（只做参数校验、状态获取、服务调用）
    project/        项目、设置与项目目录
    storyboard/     场景与镜头表
    canvas/         画布、节点、连线、视口查询与撤销历史
    batch/          批次、变量提示词展开与花费上限
    providers/      Tokon 网关适配器、服务商注册表与测试用 Mock
    queue/          持久任务队列、轮询、重试与启动恢复
    assets/         素材导入、SHA-256 哈希、ffprobe 信息与缩略图
    timeline/       多轨时间线与导出记录
    media/          FFmpeg / ffprobe 封装与字幕文字栅格化
    storage/        SQLite 封装与迁移（PRAGMA user_version）
    security/       系统钥匙串与密钥脱敏
  migrations/       按编号顺序执行的 SQLite 迁移脚本
  tests/            IPC 与全流程集成测试
```

## 本地数据

- 数据库位于 `<app_data_dir>/motion.db`，macOS 下通常为 `~/Library/Application Support/com.motionrust.app/motion.db`。当前配置下，`pnpm tauri dev` 与桌面安装版共用本机项目库，重启会保留已有项目和设置。
- API Key：系统钥匙串（service `com.motionrust.app`，account `tokon.apiKey`）
- 项目目录默认为 `<app_data_dir>/projects/<project-id>/`，可在「设置」中查看默认位置。桌面端新建项目时可另选位置，应用会在所选位置新建与项目同名的文件夹。如已存在，请更换名称或位置。
- 项目目录内的 `assets/` 保存导入和生成的素材及缩略图，`exports/` 保存导出成片。请保留自选目录中的隐藏标识文件 `.motion-rust-<project-id>`，应用靠它确认目录归属。项目记录和画布仍保存在本机 SQLite 数据库中。迁移项目请使用「备份项目」和「从备份恢复」。
- 删除项目会删除项目记录和画布。自选位置的项目文件夹会保留，默认位置的项目文件夹会一起删除。

## 外观主题

- 提供夜间（暗房）与日间（白天工作台）两套 OKLCH 色板，写入 `src/styles/globals.css`；React Flow 画布同样跟随 `data-theme`。
- 默认「自动」模式按系统本地时间切换：06:00–18:00 使用日间模式，其余时间使用夜间模式；应用运行期间定时检查并自动切换。
- 「设置 → 外观」可手动选择 自动 / 日间 / 夜间，偏好保存在 SQLite 的 `app_settings`（键 `theme`），并镜像到 localStorage 以避免启动首帧闪烁。
- 原生窗口标题栏、窗口底色与圆角外缘同步应用主题（启动时由 Rust 读取设置，主题切换时由前端调用窗口 API），避免系统深色模式与日间界面混搭时出现黑色标题栏或黑边。

# Motion Rust 协作指南

适用于整个仓库。Motion Rust 是本地优先的 AI 视频制作桌面应用。改动时优先保护用户的项目、素材和密钥，避免重复提交付费任务。默认用中文沟通，代码标识符和提交标题沿用仓库习惯。

## 开始工作

1. 先看 `git status --short --branch` 和目标文件的差异。保留已有的暂存、未暂存及未跟踪内容。多人编辑同一文件时，写入前重读相关段落。不要用全局回退、清理或格式化覆盖他人的工作。
2. 明确用户可观察的结果和验证方式。修复缺陷时先找复现路径，跨层改动先追踪一次从界面到持久化再回到界面的完整调用。只改完成任务所需的文件。
3. [README](README.md) 介绍开发环境和产品流程，[产品架构](docs/product-architecture.md) 与 [画布研究](docs/canvas-ux-research.md) 解释设计意图。核实当前行为时以实际配置、实现和可复现测试为准。发现相关说明过期时同步修订。
4. 按授权范围操作。提交、创建 Tag、推送和发布是独立动作。普通开发任务不自动执行发布操作。测试默认使用临时目录、测试数据库和模拟服务商，未经授权不调用付费接口、不上传用户素材。

## 开发入口

从仓库根目录执行命令。使用 Node.js、pnpm、Rust stable（edition 2024）和目标平台的 Tauri 2 开发环境。macOS 需要 Xcode Command Line Tools。媒体处理需要能从 PATH 找到 `ffmpeg` 和 `ffprobe`。

| 目的 | 命令 | 注意事项 |
| --- | --- | --- |
| 按锁文件安装前端依赖 | `pnpm install --frozen-lockfile` | 保留现有锁定版本，安装失败先核对清单与锁文件 |
| 浏览器开发 | `pnpm dev` | Vite 使用 1420 端口，浏览器走内存 Mock |
| 桌面开发 | `pnpm tauri dev` | 自动启动 Vite，走真实 IPC、本地数据和系统能力。启动前留意队列会恢复派发 |
| 构建前端 | `pnpm build` | TypeScript 与 Vite 输出到 `dist/` |
| 构建桌面包 | `pnpm build:desktop` | 调用 `tauri build --ci`，按 [Tauri 配置](src-tauri/tauri.conf.json) 先构建前端，再打包当前平台的应用 |

依赖变更要说明用途与打包影响，随清单提交对应的 `pnpm-lock.yaml` 或 `src-tauri/Cargo.lock`，避免顺带升级无关依赖。不要手改或提交 `node_modules/`、`dist/`、`src-tauri/target/`、`src-tauri/gen/schemas/`、`test-results/` 和 `playwright-report/`。

## 代码边界

| 位置 | 改动约定 |
| --- | --- |
| `src/app/`、`src/features/<领域>/` | React 19 + 严格 TypeScript。应用外壳、导航与跨页 Zustand 状态放在 app，页面交互和局部状态留在对应功能内。清理事件订阅、定时器和媒体资源，防止旧项目的异步结果回写当前页面。 |
| `src/shared/ui/`、`src/styles/globals.css` | 复用 Dialog、Field、Select、Combobox、图标和主题变量。检查日夜主题、键盘导航、焦点恢复、无障碍名称与减弱动效。覆盖无数据、加载、失败和重试状态。 |
| `src/shared/bridge/` | 组件调用分领域的类型化接口。由 [runtime.ts](src/shared/bridge/runtime.ts) 分流 Tauri 和浏览器 Mock。业务组件不要直接拼装 IPC 请求。 |
| `src-tauri/src/commands/`、`src-tauri/src/lib.rs` | 命令层负责入参校验、状态获取与服务调用。新增命令在 `configure` 的 `generate_handler!` 中注册，正式应用与 IPC 测试共用入口。 |
| `src-tauri/src/<领域>/` | `model.rs` 定义数据，`service.rs` 编排业务，`repository.rs` 处理参数化 SQL。用 `AppResult` 和 `AppError` 传递可处理的错误。外部输入、网络和文件失败不得触发 panic。 |

改动 IPC 时逐项核对命令名、参数包装、Serde 与 TypeScript 的 camelCase 字段、可空值、错误和事件载荷。同步修改调用方、[browserMock.ts](src/shared/bridge/browserMock.ts) 与 [IPC 测试](src-tauri/tests/ipc.rs)。新增事件要验证切换项目或卸载后不再收到旧回调。

## 高风险改动

### 任务队列与计费

- 在派发前持久化输入快照、服务商、模型和素材引用。后续画布编辑不能改变已提交任务。批量入口校验任务数与费用限制，价格未知时明确提示，不能把未知价格承诺为免费。
- 提交响应丢失或无法确认是否受理时，保留尝试记录并进入 `unknown`，等待核对。只有确认未受理且错误可重试，才能自动退避重提。已有 `remote_task_id` 时沿用原任务查询或下载，禁止清空标识重新提交。
- 区分恢复、核对和重新生成。重新生成会创建新任务，需提示可能再次计费。暂停只影响后续派发，本地取消不能证明远端停止计费。
- 修改 [队列服务](src-tauri/src/queue/service.rs) 时保留按服务商限并发和带状态条件的更新。验证取消与回调并发、重启恢复、重复回调和下载后中断，断言远端提交次数与素材入库次数。

### 数据、文件与凭据

- 异步命令通过 [Db::call](src-tauri/src/storage/db.rs) 访问 SQLite。关联写入使用短事务。释放连接锁后再等待网络、执行 FFmpeg 或处理大文件。
- 在 `src-tauri/migrations/` 追加下一个四位编号的 SQL 文件，按相同顺序追加到 [MIGRATIONS](src-tauri/src/storage/migrations.rs)。数组下标加一决定 `PRAGMA user_version`。不得改写、插入或重排已发布迁移。用临时库验证全新初始化、旧库升级、再次打开和失败回滚。
- 访问项目文件先校验归属和规范化后的路径边界，拒绝越界和符号链接逃逸。恢复备份参考 [project/transfer.rs](src-tauri/src/project/transfer.rs)。删除项目前检查活动任务，删除素材前检查画布和时间线引用。不得用真实项目试验迁移、恢复或删除。
- API Key 只通过 [系统钥匙串](src-tauri/src/security/mod.rs) 持久化。数据库、浏览器存储、备份、日志、截图、错误和 IPC 返回值不得含明文密钥。诊断信息还要移除认证头和带签名的 URL。新增 Tauri 权限限定到所需窗口、操作和路径。

### 画布与媒体

- 画布交互同时检查 `CanvasPage.tsx` 和 `LargeCanvas.tsx`。保持多画布隔离、撤销重做与自动保存。大图沿用 R-Tree 视口查询和增量补丁，避免拖动时全图加载或全量写回。性能改动记录相同数据规模下的前后测量。
- 素材列表按需加载缩略图。时间线编辑同时核对预览和实际导出，覆盖受影响的裁切、重叠、空隙、关键帧、音轨或字幕。用 ffprobe 或输出帧验证结果，并检查失败后的临时文件与导出状态。

## 按改动范围验证

开发时先跑最小相关用例，交付前完成下表所有适用检查。修复缺陷应增加能复现原问题的回归测试。不得通过跳过断言、屏蔽警告或只修改 Mock 来掩盖真实失败。

| 范围 | 必做检查 |
| --- | --- |
| 纯文档 | 核对链接、路径、脚本和示例。用 `git diff --check`、`git diff --cached --check` 检查差异，另检查尚未跟踪的新文件。 |
| 前端、样式、交互 | 运行 `pnpm typecheck`、`pnpm lint`、`pnpm build` 和相关 Playwright 用例，例如 `pnpm e2e tests/e2e/production.spec.ts`。 |
| Rust、SQL | `pnpm fmt:check`、`pnpm test:rust` 和 `pnpm clippy`。格式检查只读，修正时限定到相关文件并复核差异。 |
| IPC、队列、导出 | 合并前后端检查。可用 `cargo test --manifest-path src-tauri/Cargo.toml --test ipc` 聚焦契约，全流程集成测试使用 `--test pipeline`。确认 `ffmpeg -version` 和 `ffprobe -version` 可用，部分测试在缺工具时会提前返回。 |
| 跨模块、依赖、构建配置 | 运行 `pnpm verify`。涉及原生窗口、权限、文件对话框、媒体协议或打包时，在目标平台验证桌面流程。发布安装包时还需启动本次构建的产物验证。 |

[Playwright](playwright.config.ts) 在 1422 端口启动独立服务，不复用开发服务器。首次使用先运行 `pnpm exec playwright install chromium --only-shell`。如需系统 Chrome，可设置 `PLAYWRIGHT_CHANNEL=chrome`。用角色和可访问名称定位元素，等待可观察状态，避免固定延时。浏览器 Mock 只验证界面流程。Rust IPC 测试覆盖命令与序列化，原生行为需桌面验证。

## 提交、版本与 Tag

### 按模块提交，按批次发布

- 沿用 Conventional Commits 的 `type(scope): summary`，标题简明说明行为变化。例 `fix(queue): resume polling without resubmitting jobs`、`test(e2e): cover job recovery`。常用类型有 `feat`、`fix`、`refactor`、`perf`、`test`、`docs`、`build`、`chore`。破坏性变更用 `!` 或 `BREAKING CHANGE:` 标明，并写迁移办法。
- 提交按模块拆分，每次聚焦一个可独立验证的变更。按路径或差异块暂存，提交前检查 `git diff --cached`。单个功能批次可包含 shared、services、CLI（如涉及）、UI、docs、E2E 等多个提交。用 commit scope、PR 和 [CHANGELOG](CHANGELOG.md) 追溯模块变化，不用 Tag 索引单个提交。
- Tag 只标记可发布版本边界。一般每 1–3 天或 10–30 个提交评估一次交付，批次末尾只打一个对应版本的 Tag。频率仅供规划，无可发布变化就不打 Tag。hotfix 可随时发 PATCH，仍需通过门禁。同一稳定版本只使用一个 Tag。

### 选定版本，维护变更记录

| 批次内容 | 版本规则 |
| --- | --- |
| 兼容修复或 hotfix | 递增 PATCH，如 `v1.2.3 → v1.2.4` |
| 兼容新功能，可同时含修复 | 递增 MINOR，PATCH 归零，如 `v1.2.3 → v1.3.0` |
| 已稳定的公开契约出现不兼容变化 | 递增 MAJOR，MINOR 和 PATCH 归零。处于 `0.x` 时明确记录兼容性影响，首次 `1.0.0` 需明确发布计划 |
| 能力未完成，或仍为 `manual-review` / `pending` | 只能发 `vX.Y.Z-beta.N` 或 `vX.Y.Z-rc.N`，同阶段递增 N。验收完成且重新通过门禁后才可发稳定版 `vMAJOR.MINOR.PATCH` |

日常将用户可感知的变化写入 `## [Unreleased]`，按需使用 Added、Changed、Deprecated、Removed、Fixed、Security 分组。发布时整理为 `## [X.Y.Z] - YYYY-MM-DD`，预发布保留完整后缀。新版本在前，保留未发布区。记录影响、升级步骤和已知限制，避免粘贴提交列表。

### 打 Tag 前逐项确认

稳定版和预发布版都执行以下检查。任何必需门禁缺失、失败、跳过或无法核实，都停止打 Tag 并报告原因。

1. 在 `main` 或 `release` 分支确认待发布提交、变更范围及验收状态。版本和 CHANGELOG 已纳入该提交，工作区干净，本地与远端均无同名 Tag。记录 `git rev-parse HEAD` 的完整 SHA。
2. 以 `package.json` 的 `version` 为准，核对 `src-tauri/tauri.conf.json` 的 `version`、`src-tauri/Cargo.toml` 的 `package.version` 和 `src-tauri/Cargo.lock` 中的 `motion-rust` 条目。桌面 `app_info` 取自 `CARGO_PKG_VERSION`。检查浏览器 Mock 的展示版本，保留其模拟标识。
3. 在同一提交上至少通过 `pnpm typecheck` 和 `pnpm lint`，按上表补齐测试、格式检查、构建和桌面验收。验证后的提交有变化时重新执行门禁。预发布不得绕过检查。
4. 核对 Tag 为 `v<version>`，CHANGELOG 标题和实际发布产物文件名均包含相同的完整版本号，包括 `-beta.N` 或 `-rc.N`。检查各目标平台、架构和安装包，避免混入旧产物。

[package.json](package.json) 中的 `pnpm verify` 依次执行类型检查、Oxlint、Rust 格式检查、FFmpeg 与 ffprobe 可用性检查、Rust 测试、Clippy、Playwright 和桌面打包。Tauri 的 `beforeBuildCommand` 自动执行 `pnpm build`。任何一步失败都会停止。检查当前平台的输出，手动核实应用启动和版本，其他平台需分别验证。

### 创建与核验

只创建附注标签（annotated tag）。`tag` 取完整标签名，`title` 逐字采用 CHANGELOG 的版本标题并去掉 Markdown 标题前缀，`sha` 取通过门禁的完整提交 SHA。

以下示例假设已核实这三个变量，且发布分支已同步到 `origin`。手动推送分支时也要加 `--no-follow-tags`，避免本机的 `push.followTags` 设置带上无关标签。创建后先检查说明和目标提交，确认推送已获授权再执行第二组命令。

```sh
test "$(git rev-parse HEAD)" = "$sha" &&
  git tag -a "$tag" -m "$title" "$sha" &&
  git show --no-patch "refs/tags/$tag"
```

```sh
git push --no-follow-tags origin "refs/tags/$tag" &&
  git ls-remote --tags origin "refs/tags/$tag" "refs/tags/$tag^{}"
```

核对远端 `^{}` 行的提交 SHA 与已验证提交一致。仅推送本次 Tag，禁止批量推送其他 Tag。已推送的 Tag 不得移动、删除重建或强推覆盖。发现错误时发布新版本并在 CHANGELOG 中说明修正。

## 交付说明

- 在交付说明或 PR 中列出用户可见变化、复现或验收步骤、实际运行的命令与结果、未验证项和剩余风险。界面变化附相关截图或操作路径，注明平台。涉及数据格式或迁移时写清备份、兼容性和恢复步骤。
- 区分已实现、已验证与待人工验收的内容。完成提交或发布后附上对应的提交 SHA、Tag 和产物位置。脚本、架构或发布流程变化时，同步更新本文件中受影响的命令与约定。

规范参考包括 [AGENTS.md](https://agents.md/)、[Conventional Commits](https://www.conventionalcommits.org/zh-hans/v1.0.0/)、[SemVer](https://semver.org/lang/zh-CN/)、[Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 与 [Git Tag](https://git-scm.com/docs/git-tag)。

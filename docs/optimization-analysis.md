# Motion Rust 全面优化分析

分析日期：2026-12-31

**文档状态：历史快照。** 下方保留分析时的原文，其中的代码行号、测试数量、未提交文件数量和“尚未完成”等判断只描述当时状态。当前实现请结合本节核实记录、实际代码与最终发布门禁结果阅读。

## 当前核实状态

本节基于本次提交整理期间的静态核对，区分已有实现与剩余工作。阅读测试源码只能确认存在相应断言，不能证明测试已通过；本文不据此声明桌面验收或发布门禁完成。

| 原分析主题 | 当前核实结果 | 剩余工作或验证边界 |
| --- | --- | --- |
| 任务恢复与重复提交 | [队列服务](../src-tauri/src/queue/service.rs) 已处理 `submission_uncertain`，将不确定的提交保留为 `unknown`；[命令入口](../src-tauri/src/lib.rs) 已注册 `job_regenerate`、`job_reconcile`。[队列仓储](../src-tauri/src/queue/repository.rs) 区分恢复原远端任务与创建新任务，保留远端 ID 和尝试记录。 | 恢复链路、取消竞态、断线后不重提、下载后中断及迁移的回归测试已加入源码；是否通过，以本次最终测试和桌面验收为准。原文“尚未注册”“未读取该标记”等描述已过时。 |
| 未知价格与花费上限 | [批次界面](../src/features/batch/BatchPage.tsx) 对未知估价显示“—”，设置花费上限时提示无法按预估费用限制提交。 | [后端估价](../src-tauri/src/batch/service.rs) 仍将未知估价按 `0.0` 汇总，尚无完整的未知价格预算保护，不能据此保证实际支出。已有界面提示不等于这一问题已解决。 |
| 项目路径安全 | [项目根目录校验](../src-tauri/src/util.rs) 已增加自选目录的规范化路径、归属标识和媒体子目录符号链接检查。 | 同文件中的 `ensure_within`、`resolve_relative` 仍主要依赖 `starts_with` 与绝对路径检查；原文所述通用相对路径 `..` 和子文件符号链接边界仍需加固，不能把根目录校验视为全部路径风险已消除。 |
| lint、格式与验证脚本 | [package.json](../package.json) 已配置 Oxlint、Rust 格式检查，以及串联类型检查、媒体工具检查、Rust 测试、Clippy、Playwright 和桌面打包的 `pnpm verify`。 | 原文“完全没有 lint”“将格式检查加入 verify”已过时；脚本存在不等于当前提交已通过，CI、前端格式工具和前端单元测试仍应分别评估。 |
| README 漂移 | [README](../README.md) 已使用“按编号顺序执行的迁移脚本”，并将 `security/` 描述为系统钥匙串与密钥脱敏；本次另补充自选项目位置及本地数据说明。 | 原文关于“6 个迁移”和“security 预留模块”的指摘已过时。具体目录结构和能力说明仍需随实现维护。 |

尚未在本节逐项复核的建议仍属于历史分析或后续候选工作，不应直接用作当前缺陷清单。历史测试数量和命令结果不替代最终提交上的验证记录。

## 历史分析原文

先说结论：这个项目的工程基础比大多数同类项目扎实——按领域拆分模块、前后端通过 `bridge` 隔离、SQLite 迁移、备份恢复、FFmpeg 导出保真测试、62 个 Rust 测试和 32 个 e2e 测试都做得不错。下一步的重点应从“继续加功能”转向四件事：**费用安全、可靠性、可维护性、交付工程化**，然后再进入阶段 6 的产品扩展。

> 说明：本次分析期间工作区出现了未提交改动（37 个文件，含 `0010_job_recovery.sql`、`JobResolutionDialog.tsx`、图标/logo 等），看起来是另一处正在进行的“任务恢复 / 防重复计费”改造。下文会区分“已在改但未完成”和“仍缺失”的部分。分析时运行的 `cargo test` 为 54 个单测 + 5 个 IPC + 1 个 pipeline 全部通过；`cargo check --tests` 也通过，但部分新测试依赖尚未完成的代码，当前树不一定全绿。

---

## 一、P0：先止血（费用安全与数据可靠性）

### 1. 提交结果不确定时的重复计费风险（正在改，但尚未闭环）

这是当前项目最严重的问题。旧逻辑里，`queue/service.rs:334` 的 `handle_submit_failure` 对所有 `retryable` 失败（包括网络超时、响应中断）都会重新排队并再次调用 `provider.submit`。请求可能已经被服务商受理并计费，重试会创建第二个远端任务，最多重试 3 次。

工作区的未提交改动方向完全正确：

- `ProviderFailure` 新增 `submission_uncertain`（`providers/types.rs:83`）
- `gateway.rs` 新增 `video_submit_failure` / `parse_video_submission`，区分连接建立前失败、明确拒绝和可能已受理
- 新增 `regenerate`（新任务）和 `reconcile`（恢复原任务查询 / 确认未受理）的前端调用与迁移 `0010_job_recovery.sql`

但目前**没有闭环**，需要立即补齐：

1. `queue/service.rs` 的 `handle_submit_failure` 还没有读取 `submission_uncertain`：不确定的提交应直接标为 `unknown`（保留 attempt 和错误信息），绝不能 `requeue_after_failure`。
2. `job_regenerate`、`job_reconcile` 两个命令尚未在 `commands/jobs.rs` 和 `lib.rs` 的 `generate_handler!` 中注册，前端 `jobs.ts:81-83` 调用会在桌面端失败。
3. `queue/repository.rs` 的 `reset_for_retry` 仍然要求 `failed/canceled/unknown` 并清空 `remote_task_id`；新测试 `recovering_a_remote_job_never_queues_another_submission` 期望的是“有远端 ID 的失败任务恢复为 `running` 并继续查询”。`requeue_after_failure` 也需要收紧。
4. 给 `queue/service.rs` 补一个确定性测试：模拟 `submission_uncertain = true` 的失败，断言任务变为 `unknown`、不再进入 `queued`、不产生第二次 `submit`。
5. 0010 迁移里用错误文案 `LIKE 'HTTP 5%'` 推断“是否已受理”比较脆弱；建议迁移只做保守标记（宁可多标 unknown），把判断留给用户核对。

### 2. 花费上限对真实服务商完全失效

`batch/service.rs:65` 的 `estimate_batch_cost` 对 `provider.estimate_cost()` 为 `None` 时按 `0.0` 处理，而真实网关 `gateway.rs:1393` 的 `estimate_cost` 永远返回 `None`。结果：

- 批次“预计花费”永远是 0；
- `check_cost_limit`（`batch/service.rs:97`）对真实服务商形同虚设，用户设置的上限不会拦住任何提交；
- UI 会让用户误以为有预算保护。

建议：增加可配置的价格表（按 provider + model + 时长/分辨率，允许用户自定义单价）；无法估价时明确显示“价格未知”，并禁止依赖上限静默通过——至少要求用户显式确认“价格未知仍要提交”，或者在批次页显示警告。这是比任何性能优化都更值得先做的产品安全项。

### 3. 暂停派发不持久化

`queue_pause`（`commands/jobs.rs:34`）只修改内存中的 `AtomicBool`（`queue/service.rs:29,77`）。用户为了控制费用暂停队列后退出应用，重启后 `paused` 重置为 `false`，所有 `queued` 任务会被立即派发。建议把暂停状态写入 `app_settings`（或独立表），启动时读取并恢复，并在 UI 上明确提示“已暂停（重启后仍保持）”。

### 4. 缺少单实例保护 + SQLite 并发参数

- 没有 `tauri-plugin-single-instance`。用户双开应用会产生两个队列调度器、两个 SQLite 写入者，可能同时轮询/下载/导出同一项目，虽然部分状态转换有条件更新保护，但仍有锁冲突和重复副作用风险。
- `storage/db.rs:35` 只设置了 `foreign_keys` 和 `journal_mode=WAL`，没有 `busy_timeout`、`synchronous=NORMAL`。桌面应用开启 WAL 后使用 `synchronous=NORMAL` 通常足够安全，并能显著降低自动保存和队列状态写入的 fsync 延迟。
- 单连接 `Mutex<Connection>` 会让长事务（画布保存、批量导入、项目恢复）阻塞队列 tick 和所有 UI 查询。WAL 下可以改为“一个写连接 + 多个只读连接”的小连接池（或至少把重 I/O 与数据库锁彻底分离，目前大部分已做到，继续保持）。

### 5. 导出任务不可取消、不持久

`timeline_export`（`commands/timeline.rs:32`）在命令调用期间跑完整个 FFmpeg 流程；UI 在导出中禁用关闭和取消按钮，退出应用则任务直接失败。长视频导出可能持续数分钟。建议：

- 把导出纳入类似生成队列的持久任务（有状态、可取消、启动时恢复为失败或继续）；
- 支持取消时杀掉 FFmpeg 子进程；
- 启动时清理遗留的 `exports/.tmp-*` 目录；
- 进度从“按分段”细化到分段内帧进度。

---

## 二、P1：安全与性能

### 安全

| 位置 | 问题 | 建议 |
| --- | --- | --- |
| `tauri.conf.json:23` | `"csp": null` | 所有网络请求都在 Rust 侧，WebView 不需要联网；配置严格 CSP：`default-src 'self'; img-src 'self' asset: data: blob:; media-src 'self' asset: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'` |
| `tauri.conf.json:26` | `assetProtocol.scope: ["$APPDATA/**"]`，包含 `motion.db` 和所有项目 | 缩小到 `$APPDATA/projects/**`，或按项目动态授权 |
| `gateway.rs:215` | `normalize_base_url` 允许 `http://` | 非 localhost 强制 https，或至少给出明显警告并默认拒绝明文传输 API Key |
| `gateway.rs:854` | `fetch_url_bytes` 把整个文件读入 `Vec<u8>`，视频下载可能几百 MB，且 `std::fs::write` 在 async 上下文阻塞 | 流式写到临时文件，设置大小上限和超时，写盘用 `spawn_blocking`/`tokio::fs`；下载客户端（`download_client`，`gateway.rs:264`）默认跟随重定向，与 `http_client` 禁止重定向不一致，建议统一策略 |
| 结果链接 | 服务商返回的 `video_url` 可以是任意 http(s) 地址（含 `127.0.0.1`/内网） | 至少禁止回环/私有网段，或对非同源 URL 要求用户确认 |
| 密钥展示 | `key_hint` 返回前 4 后 4 位 | 可接受，但建议只显示后 4 位，减少暴露面 |

另外 `util.rs:30-47` 的 `ensure_within` / `resolve_relative` 有真实缺陷：`Path::starts_with` 按组件比较但**不规范化 `..`**，`root.join("../x")` 仍然满足 `starts_with(root)`；同时未处理符号链接。虽然当前 `relative_path` 主要来自内部生成，但这是安全边界函数，应像 `project/transfer.rs:61` 的 `source_file` 一样逐组件拒绝 `ParentDir`/`RootDir` 并校验 canonicalize，并补单元测试。

### 性能与资源

1. **画布普通模式每 700ms 全量保存**（`CanvasPage.tsx:298,321` → `canvas/service.rs:173`）：每次保存都会 `upsert_node` 所有节点并同步 R-Tree，即使只有一个节点变化；1500 节点阈值以下连续输入会反复重写整张图。`canvas_apply_patch` 已经存在，建议普通模式也走差量补丁，或至少在 `save` 中对比现有行、只更新变化节点；文本输入可延长 debounce 或失焦保存。
2. **缩略图缓存无字节预算**（`assets/service.rs:27`）：`HashMap<(path, mtime), String>` 上限 2000 条 base64，最坏可达百 MB 级内存，且满了直接 `clear()`。改为 LRU + 总字节上限。
3. **列表无分页**：`assets_list`、`jobs_list`、`batches_list` 都返回全量；`AssetsPage.tsx` 直接 `visible.map(...)` 渲染所有素材，每个缩略图单独一次 IPC。素材上千后会明显卡顿。建议后端支持 cursor/limit 分页或前端虚拟列表；缩略图批量预取。
4. **队列调度**：500ms 轮询 + 每次查询 active/queued；目前数据量下没问题，但可增加 `(status, next_poll_at)` 复合索引、用 `Notify` 在任务入队/取消时立即唤醒调度器，降低延迟和空转。
5. **大图模式**（`LargeCanvas.tsx`，阈值 1500，最多渲染 600 节点 / 2000 边）设计合理；下一步可把视口查询节流与 React 状态合并，并给 10 万节点场景加 benchmark 回归阈值。

---

## 三、P1：可维护性与工程化

1. **画布有两套实现**：`CanvasPage.tsx`（1604 行）与 `LargeCanvas.tsx`（1075 行）各自实现选择、吸附、快捷键、右键菜单、工作流、Inspector、撤销重做，功能很容易漂移。建议抽共享 hooks/controller（选择模型、吸附、快捷键表、命令分发、节点操作），两个渲染层只负责绘制与事件。
2. **`browserMock.ts` 2682 行手写模拟**：e2e 全部跑在它上面，和 Rust 后端（约 1.2 万行）是两套逻辑，已经出现需要同步改 mock 的情况。建议用契约测试或共享 JSON fixtures 约束命令参数/返回结构，至少让 `tests/ipc.rs` 覆盖所有命令名与关键 DTO；mock 只保留页面需要的子集。
3. **工作流和视频预设存在 `localStorage`**（`workflows.ts:51`、`VideoPresetButton.tsx:25`）：不在项目备份/恢复里、受 WebView 5MB 配额限制、写入未捕获异常、清理 WebView 数据即丢失。README 明确说“跨项目共用”，那就应该存 SQLite（应用级表或 `app_settings`），并支持导出/导入、纳入备份策略。
4. **缺少 React ErrorBoundary**：任一页面渲染异常会导致整个窗口白屏，只剩控制台错误。至少在 `App` 和每个 feature 页面外层加错误边界和恢复按钮。
5. **日志只有 `eprintln!`**：release 从 Finder 启动时 stderr 不可见，队列失败、钥匙串读取失败、迁移问题都无法排查。建议引入 `tracing` + `tauri-plugin-log` 写滚动文件，统一脱敏（密钥、带签名 URL），并在“运行环境诊断”里提供“打开日志目录/导出诊断包”。
6. **文档漂移**：README 仍写“6 个迁移”“`security/` 预留模块”，实际已有 10 个迁移、`providers/media` 等模块；目录结构也缺 `gateway.rs`、`timeline/render.rs` 等。建议把 README 的“当前进度”长清单精简为 CHANGELOG，架构文档只保留稳定说明。
7. **小问题**：`0002_features.sql` 在生产库插入了一条 `provider-mock` 配置行；`catalog.rs` 多处 `RwLock::read().unwrap()` 在锁中毒时会级联 panic（可用 `parking_lot` 或处理 PoisonError）；`ensure_ready` 带 `#[allow(dead_code)]` 可清理。

---

## 四、测试与交付工程化（投入产出比最高）

现状：62 个 Rust 测试、32 个 Playwright 测试，但没有 CI、没有 TS lint/format、没有前端单测。

建议补齐：

1. **CI（GitHub Actions 或本地等价）**：`pnpm typecheck`、`pnpm build`、`cargo fmt --check`、`cargo clippy --all-targets -- -D warnings`、`cargo test`（CI 预装 FFmpeg，避免测试被跳过）、`pnpm e2e`。现在 `pnpm verify` 只是手动脚本。
2. **代码规范工具**：前端加 ESLint 或 Biome + Prettier（目前完全没有 lint），Rust 加 `rustfmt.toml` 并把 `cargo fmt --check` 放进 verify。
3. **前端单元测试（Vitest）**：`timeline/editing.ts`（裁切、吸附、关键帧插值）、`canvas/executionPlan.ts`（依赖解析、循环检测）、`canvas/workflows.ts`、`SnapGuides`、`format.ts` 都是纯逻辑，最适合单测，比 e2e 快且稳定。
4. **真实 Tauri 冒烟测试**：当前 Playwright 跑的是 Chrome + browserMock，测不到 WKWebView/WebView2 的媒体编解码、`convertFileSrc`、文件拖放、系统文件对话框和真实 IPC。建议至少加一条针对打包后应用的冒烟流程（tauri-driver/WebdriverIO，或 macOS runner 上的脚本 + 截图）。
5. **队列与恢复的确定性测试**：用假 provider 和可注入时钟覆盖并发上限、取消竞态、提交超时不确定、下载失败退避、重启恢复、暂停持久化。新加的 `job_regenerate`/`job_reconcile` 也应有 IPC 测试。
6. **性能基准**：把 10 万节点视口查询、概览采样、画布保存做成 `criterion` benchmark，防止后续改动悄悄退化。

---

## 五、产品层面（阶段 6 的方向）

1. **真正的多服务商适配层**：目前所有能力都收在一个 `GatewayProvider` 里，`info()` 里时长固定 `[4,5,8,10]`、画幅固定、`supports_image_to_video` 靠模型名前缀判断（`gateway.rs` 1286 行附近），且取消是 no-op。建议抽象 `ProviderAdapter`（鉴权、创建、查询、取消、下载、能力声明、价格、错误码），每个服务商单独实现；把“能力/价格”做成可更新的目录或用户可配置项；UI 明确“停止跟踪 ≠ 远端取消”。
2. **成本与预算体系**：单任务预估、批次上限（修好第 2 条后才有意义）、项目级用量统计与导出、提交前确认清单（服务商、模型、数量、预估费用、未知价格警告）、持久化的暂停状态。
3. **成片与导出**：持久导出任务（可取消/可恢复）、硬件编码选项（VideoToolbox/NVENC）、预览代理或低清转码、导出历史管理、自动保存冲突检测。
4. **FFmpeg 分发与诊断**：当前依赖 PATH，macOS 只有 Homebrew 兜底，Windows 没有兜底；缺少 FFmpeg 时导入会静默降级（无缩略图/无媒体信息）。建议检测最低版本、给出引导安装或随包附带 sidecar（注意许可证），并在启动时提示。
5. **交付与运维**：`tauri-plugin-updater` + 签名、macOS notarization / Windows 代码签名、opt-in 崩溃上报、首次启动引导、可选 i18n。
6. **画布与素材**：大图模式与普通模式功能对齐；连线类型校验与“从端口拉线新建节点”（`docs/canvas-ux-research.md` 里 P1 未完成项）；工作流模板导出/导入；素材按哈希去重、标签/分组检索与分页。

---

## 六、建议的落地顺序

| 顺序 | 内容 | 理由 |
| --- | --- | --- |
| 0（立即） | 完成工作区中的任务恢复改造：注册 `job_regenerate`/`job_reconcile`、`handle_submit_failure` 消费 `submission_uncertain`、收紧 `reset_for_retry`/`requeue_after_failure`、补测试并让全量测试通过 | 直接关系到重复扣费 |
| 1（1 周） | 修复花费上限、持久化暂停状态、单实例插件、SQLite `busy_timeout` + `synchronous=NORMAL` | 小改动，直接消除费用与并发风险 |
| 2（1–2 周） | 安全加固（CSP、asset scope、https、流式下载、结果 URL 限制、路径校验修复）、日志系统、ErrorBoundary | 降低长期风险，便于排障 |
| 3（2–4 周） | CI + lint/format + Vitest + 真实 Tauri 冒烟；画布差量保存；素材/任务分页与虚拟化；localStorage 迁 SQLite | 提升迭代速度与可维护性 |
| 4 | 阶段 6：多服务商 adapter + 能力/价格、持久导出队列、FFmpeg 分发、更新与签名 | 产品化扩展 |

---

## 七、快速收益清单（改动小、收益大）

- `queue_pause` 状态写入 `app_settings` 并在启动时恢复（约几十行）。
- `Db::prepare` 加 `PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;`。
- 引入 `tauri-plugin-single-instance`。
- `normalize_base_url` 对非 localhost 拒绝 `http://`。
- `assetProtocol.scope` 收窄到 `$APPDATA/projects/**`，并配置基础 CSP。
- `resolve_relative` 增加 `Component::ParentDir` 拒绝和 canonicalize 校验 + 单测。
- 画布 `save()` 只 upsert 有变化的节点（对比 `data`/坐标/尺寸）或前端改走 `canvas_apply_patch`。
- 缩略图缓存加总字节上限或改用 LRU。
- 加 ESLint/Biome 与 CI 工作流；`pnpm verify` 纳入 CI。
- 工作流/预设从 `localStorage` 迁到 SQLite，并纳入备份导出。

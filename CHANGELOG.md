# 更新日志 (Changelog)

本项目遵循 [语义化版本 (SemVer)](https://semver.org/lang/zh-CN/)。

## [1.3.0] - 2026-12-31

### 变更 (Changed)
- **📖 Claude 娘升级为前端主攻（兼二审备选）**：默认模型由 `claude-sonnet-5-5-medium` 升级为 **`claude-opus-5-5-medium`**，新增 `frontend_dev` 路由类型；仍保留 `secondary_review_or_refine`（显式 `read_only`）二审职责。
- **前端受控编辑独立开关**：新增 `allowClaudeFrontendEdit`（默认开启，仅作用于 Claude 娘通道），`delegate_claude` 默认使用 `controlled_edit`（`--mode accept-edits`），并在系统提示中严格限定仅编辑目标前端/UI 文件；大肥鱼与龙娘依然受全局 `allowControlledEdit=false` fail-closed 安全锁保护。
- **控制台卡片与文档同步**：更新侧边栏 Claude 娘卡片状态文案与设置抽屉独立开关，同步更新 `rules/AGENTS.md`、`SKILL.md` 及 `SEC-01/04/08/10` 自检用例。

## [1.2.0] - 2026-12-22

### 新增 (Added)
- **🐉 秘密武器 · 龙娘 Astra 通道（Codex CLI）**：新增 `src/server/adapters/codex-cli.mjs` 与 `delegate_astra` MCP 工具，原生无 shell 注入风险调用本地 `codex exec`，自动跳过桌面端冗余 MCP（`-c mcp_servers={}`）、启用 `--ephemeral` 零落盘会话并复用全局 `allowControlledEdit` 安全锁。规则严格限定仅在极其复杂的开发与科学建模攻关时调用。
- **📖 二次审核备选 · Claude 娘通道（AGY 原生独立额度）**：新增 `src/server/adapters/agy-claude.mjs` 与 `delegate_claude` MCP 工具，调用 Antigravity CLI 内置的 `Claude Sonnet / Opus 5.5` 模型执行只读二次交叉审核与方案细化（默认 `--mode plan`），自动解析 `agy usage` 实时剩余百分比，并在完成后自动清理临时 CLI 对话（`agy conversations clean --yes`）实现零历史污染。
- **侧边栏 4 卡片 Q 版舞台升级**：新增龙娘 Astra 与 Claude 娘的 Q 版大头待命/工作差分透明 WebP 头像与独立互动卡片，升级 5 色任务占比条、过滤 Tab 与全通道并发测活。
- **「奏折与任务分发流」项目/对话隔离与定期缓存清理**：账本记录新增 `workspacePath` / `workspaceKey` / `sessionId` 字段，面板默认仅展示当前项目分发记录（支持一键切换 `当前项目` / `当前对话` / `全部`）；新增 `Store.pruneCache()` 与 `app_prune_cache` 定期维护机制，自动清理超期历史（默认 7 天 / 上限 100 条）、归档超时僵尸 `running` 任务并清扫孤儿 `.tmp` / `.corrupt-*` 文件。

### 优化 (Changed)
- **校准 AGY 最新模型映射**：同步 2026-12 `agy models` 实时目录，将本家小基米奶默认推荐档位升级为 **Gemini Helium (High)**，并区分精确模型 ID 与平台简写别名（`flash_lite` / `pro` / `inherit`）。
- **回归测试扩容**：`tests/security-selfcheck.mjs` 扩充至 12 项自检用例（`SEC-01` ~ `SEC-12`），覆盖龙娘/Claude 娘安全策略、额度解析、作用域隔离与定期缓存回收。

## [1.1.0] - 2026-12-07

### 新增 (Added)
- **开发任务分级路由**：在 `router.mjs` 与 `router_get_status` 中新增 `local_edit_and_test`（局部修改与单测闭环）与 `modular_dev`（独立模块化开发）两类任务类型，支持默认派发带读写权限的小基米奶完成开发与自测，再由主模型终审。
- **跨账号工单联动出口**：当 `modular_dev` / `local_edit_and_test` 遇到本家额度承压或耗尽时，路由自动建议导流至 `agy-handoff` 跨账号工单队列，交由副账号领单开发与回传报告。
- **BYOK 状态感知与回归用例**：`router_get_status` 自动感知本机外部 API Key 配置状态；`tests/security-selfcheck.mjs` 新增 `SEC-08` 路由回归校验。

### 优化 (Changed)
- **积极分级分发策略**：重构 `rules/AGENTS.md` 与 `SKILL.md`，收紧主模型直出白名单（仅纯问答或单文件 `< 30` 行极简改动），跨 ≥ 2 文件调研、长文档/PDF 论文提取与局部改测默认主动分流，并去除非必要的前置路由查询轮次。
- **降低外部并发扇出门槛**：`auto` 模式下只要已配置 BYOK 凭证，≥ 2 路并行只读分析即自动分流给大肥鱼（DeepSeek）并发执行，未配 Key 时平滑回退本家小基米奶。
- **界面与摘要体验改进**（整合自 `v1.0.3` 后的提交）：修复控制面板按钮偶发卡在禁用态的问题，完善本家子智能体回报摘要要求。

## [1.0.3] - 2026-11-30
- 在模型选择器与任务账本中统一使用经验证的准确模型名 `Gemini 4 Hydrogen (High)` 与 `Gemini 4 Hydrogen (XHigh)`。

## [1.0.2] - 2026-11-30
- 新增本家 Gemini 子智能体 4 档模型选择器（Hydrogen / Flash-Lite / Pro / Neon）。
- 强化工作区防目录穿越校验与非本地 HTTPS 强制传输安全策略，优化控制台轮询节流。

## [1.0.1] - 2026-11-30
- 严格执行纯 BYOK 凭证隔离（不读取其他工具本地配置），新增快捷 API 配置按钮与三角色独立互动气泡。

## [1.0.0] - 2026-11-30
- 首个正式版本发布：提供原生 MCP App 实时控制面板、分级调度规则及 DeepSeek（BYOK）只读并发分流能力。

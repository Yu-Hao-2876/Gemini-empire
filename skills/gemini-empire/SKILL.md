---
name: gemini-empire
description: 猫猫帝国（Gemini Empire）积极分级调度与任务分发技能：降低触发门槛，默认将跨 ≥2 文件调研、长文档提取、独立模块开发与局部改测积极分流给本家小基米奶（Gemini 4 档可切）或外部大肥鱼（DeepSeek BYOK 并发扇出），并在主号额度吃紧时支持衔接 agy-handoff 拆单给副账号开发。
---

# 猫猫帝国 · 积极分级调度与任务分发指南 (`gemini-empire`)

本插件以 **「2 秒前置拆判 → 极简小活主模型直出，调研/文档/局部改测/独立模块积极分发 → 小基米奶读写闭环 + 大肥鱼并发只读省额 + agy-handoff 跨号工单兜底 → 基米奶君主终审把关」** 为核心工作流。

## 一、成员与权责分工

| 角色 | 底层模型 / 通道 | 核心职责 | 权限边界 |
| :--- | :--- | :--- | :--- |
| **👑 基米奶君主** | 主智能体 / `invoke_subagent(Model="inherit")` | 架构拆解、高耦合核心改动、单文件极简小活直出与最终验收 | 完整读写权限 |
| **🐾 小基米奶** | 本家 4 档可切（默认 `Gemini 4 Hydrogen High`） | 跨 ≥2 文件调研 / 长 PDF 与论文提取（`research`）+ 独立模块开发、局部 Bug 修复与单测闭环（`self`） | 只读 / 受控改测闭环 |
| **🐋 DS 娘大肥鱼** | `gemini-empire` MCP (`delegate_deepseek` / `delegate_deepseek_batch`) | `auto` 下 ≥2 路并行只读审计、`eco_deepseek` 省额模式与额度减压分流 | **默认严格只读**（面板可解锁受控编辑） |
| **📦 跨号工单队列** | `agy-handoff`（可选联动插件） | 主号额度吃紧或重度独立模块开发时，落盘为标准化跨账号工单交给副账号领单完成 | 文件驱动异步协作 |

## 二、纯 BYOK 凭证配置

本插件**不含任何内置/公共 API 额度**，也不会静默读取 `~/.claude/settings.json` 等其他工具密钥。启用外部 DeepSeek（大肥鱼）分流需自行配置凭证：
1. 调用 `open_router_dashboard({})` 打开右侧控制面板；
2. 点击右上角 **「🔑 配置 API」**，填入用户自己的 DeepSeek API Key（兼容 `https://api.deepseek.com` OpenAI 与 `/anthropic` 端点）；
3. 凭证以 `0600` 权限仅保存在本机插件数据目录 `secrets.json`，**大模型不可见**，面板仅回显脱敏掩码 `sk-****`；也可切换至本地已配好的 `claude-cli` 或 `dsh`。

## 三、高效零阻塞分发流程

1. **前置体量判断**：仅纯问答或单文件 <30 行极简改动由主模型直出；其余跨 ≥2 文件调研、长文档整理、局部改测与独立模块开发默认积极分流，避免主模型一路包揽。
2. **按需查路由（免多余轮次）**：明确场景直接派发；需要动态评估时调用 `router_get_status(taskKind, batchSize, quotaPressure)`（支持 `quick_lookup` / `read_analyze` / `batch_research` / `local_edit_and_test` / `modular_dev` / `code_review_or_edit`）。
3. **派发给本家小基米奶**：
   - 只读调研 / 长文档提取：`invoke_subagent(TypeName="research", Model="flash")`；
   - 局部修改 / 独立模块开发与测试反馈：`invoke_subagent(TypeName="self", Model="flash")`；
   - 同轮并行调用 `record_gemini_subagent` 记账，完成时在 `summary` 中填写 2~5 句核心结论、改动与测试结果。
4. **派发给大肥鱼（DeepSeek）**：
   - 单任务：`delegate_deepseek({ title, prompt, cwd, files })`；
   - ≥2 路并行扇出：`delegate_deepseek_batch({ tasks: [...], cwd, concurrency })`。
5. **跨账号工单分流（可选）**：当 `router_get_status` 返回 `handoff_queue` 或主号额度吃紧时，调用 `agy-handoff` 将独立模块写成工单交给副账号处理。
6. **君主终审与把关**：收到子智能体或副账号的改动与自测报告后，由主智能体复核关键逻辑并完成最终交付。

---
name: gemini-empire
description: 猫猫帝国（Gemini Empire）积极分级调度与任务分发技能：默认将调研、独立模块开发与局部改测分流给本家小基米奶（Gemini Helium/Hydrogen）与大肥鱼（DeepSeek BYOK 并发扇出），由 Claude 娘（AGY 原生 Opus 5.5 额度）主攻高颜值前端设计与受控编辑并保留二审备选，在极其复杂的开发与建模任务中按需调用秘密武器龙娘 Astra（Codex CLI），内置按项目/对话隔离与定期缓存清理的可视化控制台。
---

# 猫猫帝国 · 积极分级调度与任务分发指南 (`gemini-empire` v1.3.0)

本插件以 **「2 秒前置拆判 → 极简小活主模型直出，常规调研/改测派小基米奶与大肥鱼 → 高颜值前端设计与精修派 Claude 娘（兼二审备选） → 极其复杂的硬核开发与建模才请秘密武器龙娘 → 基米奶君主终审把关」** 为核心工作流。

## 一、成员与权责分工

| 角色 | 底层模型 / 通道 | 核心职责 | 权限边界 |
| :--- | :--- | :--- | :--- |
| **👑 基米奶君主** | 主智能体 / `invoke_subagent(Model="inherit")` | 架构拆解、高耦合核心改动、单文件极简小活直出与最终验收 | 完整读写权限 |
| **🐾 小基米奶** | 本家多档可切（默认 `Gemini Helium High`，兼容 `Hydrogen / Carbon / Flash-Lite`） | 跨 ≥2 文件调研 / 长文档提取（`research`）+ 独立模块开发、局部 Bug 修复与单测闭环（`self`） | 只读 / 受控改测闭环 |
| **🐋 DS 娘大肥鱼** | `delegate_deepseek` / `delegate_deepseek_batch`（纯 BYOK） | `auto` 下 ≥2 路并行只读审计、`eco_deepseek` 省额模式与额度减压分流 | **默认严格只读**（可解锁受控编辑） |
| **📖 Claude 娘** | `delegate_claude`（AGY CLI 原生独立额度，默认 **`Claude Opus 5.5`**） | **前端主攻**：高颜值 UI 设计、视觉精修与复杂交互动效；兼保留**二审挑刺备选**（自动清理临时对话） | **默认 `accept-edits` 前端受控编辑**（独立开关）；二审显式传 `read_only` |
| **🐉 龙娘 Astra** | `delegate_astra`（本机 Codex CLI，`--ephemeral` 零落盘） | **压箱底秘密武器**：**仅限极其复杂的重度开发、物理/数学建模与核心算法攻关** | **默认 `read-only` 沙箱**（常规任务严禁调用） |
| **📦 跨号工单队列** | `agy-handoff`（可选联动插件） | 主号额度吃紧或重度独立模块开发时，落盘为跨账号工单交给副账号领单完成 | 文件驱动异步协作 |

## 二、纯 BYOK 与零配置开箱即用

- **大肥鱼（DeepSeek）**：本插件**不含任何内置/公共 API 额度**。通过 `open_router_dashboard` 右上角 **「🔑 配置 API」** 填入您自己的 Key，以 `0600` 权限仅保存在本机插件数据目录 `secrets.json`，大模型不可见。
- **龙娘 Astra（Codex CLI）**：默认完全沿用您本机 `~/.codex/config.toml` 配置的模型与认证（仓库不预置任何第三方中转商或私有配置），执行时自动附加 `--ephemeral` 与 `-c mcp_servers={}` 确保快速无阻塞、零历史残留。
- **Claude 娘（AGY CLI）**：自动调用本机 `agy` CLI 内置的 Claude 独立配额，面板测活可查看实时剩余百分比，单次调用完成后自动调用 `agy conversations clean --yes <id>` 回收临时对话。

## 三、奏折流隔离与定期缓存清理

- **项目/对话隔离**：奏折与任务分发流默认仅显示 **`📁 当前项目`** 的分发记录与统计，避免不同仓库的历史记录混杂；面板支持一键切换 `当前项目` / `当前对话` / `全部`。所有 `record_gemini_subagent` 与 `delegate_*` 调用均建议携带 `cwd`。
- **定期缓存清理**：服务端自动按保留天数（默认 7 天）与上限条数（默认 100 条）清理过期记录，自动回收超时未回写的僵尸 `running` 任务并清除过期 `.corrupt-*` / `.tmp` 残留文件；也可在面板点击 **`🧼 清理缓存`** 手动触发。

## 四、高效零阻塞分发流程

1. **前置体量判断**：仅纯问答或单文件 `< 30` 行极简改动由主模型直出；其余任务按矩阵分流。
2. **本家小基米奶**：调用 `invoke_subagent` 的同轮并行调用 `record_gemini_subagent({ title, model, cwd, status: "running", prompt })`，返回后更新为 `completed` 并填写 2~5 句核心结论。
3. **大肥鱼并发分流**：≥ 2 路只读分析或省额模式下，调用 `delegate_deepseek` / `delegate_deepseek_batch`。
4. **Claude 娘前端主攻（兼二审备选）**：高颜值页面设计、复杂 UI 重构或动效精修时调用 `delegate_claude({ title, prompt, cwd })`（默认 `claude-opus-5-5-medium` + 前端受控编辑）；纯架构/代码二审显式传 `permissionMode: "read_only"`。完成后由君主复核 diff 并目视验收渲染效果。
5. **龙娘 Astra 秘密武器（极高门槛）**：仅在极其复杂的建模、核心算法或超大型硬核开发瓶颈时，才调用 `delegate_astra({ title, prompt, cwd })`。
6. **君主终审**：所有外部或子智能体产出均由主智能体复核后最终落盘交付。

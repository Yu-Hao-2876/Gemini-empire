import { GEMINI_SUBAGENT_TIERS } from './store.mjs';

/**
 * 猫猫帝国 · Gemini 多智能体路由决策器 (v1.3.0)
 *
 * 权责与高效分流原则：
 * 1. 高耦合核心架构/最终安全审阅 (code_review_or_edit) -> 始终锁归基米奶君主或其同级高配模型 (inherit)
 * 2. 极其复杂的重度开发/建模/核心算法攻关 (extreme_dev_or_modeling) -> 仅在极高难度下才解锁秘密武器龙娘 Astra (delegate_astra)
 * 3. 前端设计/精修/复杂 UI 与交互 (frontend_dev) -> 优先派发 Claude 娘 (delegate_claude，默认 Opus 5.5 + 前端受控编辑)；纯二审/细化 (secondary_review_or_refine) 保留 read_only 备选
 * 4. 独立局部改测 (local_edit_and_test) / 独立模块开发 (modular_dev) -> 积极分流给本家小基米奶 (self + Helium/Hydrogen) 闭环开发自测，君主终审；额度吃紧时导流至跨号工单 (agy-handoff)
 * 5. 只读调研与批量分析 (read_analyze / batch_research) -> 已配 BYOK 且 batchSize >= 2 积极动用大肥鱼并发分流，未配 Key 时平滑回退小基米奶
 */

function resolveGeminiTier(config) {
  const tierId = config?.geminiSubagentTier || 'helium';
  return GEMINI_SUBAGENT_TIERS[tierId] || GEMINI_SUBAGENT_TIERS.helium;
}

export function recommendRoute({
  config,
  taskKind = 'read_analyze', // 'quick_lookup' | 'read_analyze' | 'batch_research' | 'local_edit_and_test' | 'modular_dev' | 'code_review_or_edit' | 'extreme_dev_or_modeling' | 'frontend_dev' | 'secondary_review_or_refine'
  batchSize = 1,
  quotaPressure = 'normal', // 'normal' | 'high' | 'exhausted'
  hasByokConfigured = true,
  hasCodexAvailable = true,
  hasClaudeAvailable = true,
}) {
  // 1. 高风险核心修改与终审铁律：任何模式与压力下都归君主同级
  if (taskKind === 'code_review_or_edit') {
    return {
      target: 'monarch_or_peer',
      workerLabel: '基米奶君主 / 同级高配模型 (如 Gemini Neon High)',
      recommendedTool: 'main_agent_or_invoke_subagent(Model="inherit")',
      permissionMode: 'full',
      reason: '最终核心代码修改与高风险审阅由君主本人或同等级模型把关，确保架构与上下文一致性。',
    };
  }

  // 2. 极其复杂的重度开发/科学建模/核心算法攻关：秘密武器龙娘 Astra（严禁常规任务误触）
  if (taskKind === 'extreme_dev_or_modeling') {
    if (hasCodexAvailable) {
      return {
        target: 'astra_dragon',
        workerLabel: '🐉 龙娘 Astra (Codex · 秘密武器)',
        recommendedTool: 'delegate_astra(permissionMode="read_only")',
        permissionMode: 'read_only',
        reason:
          '该任务已显式定级为极其复杂的重度开发/建模攻关，批准动用秘密武器龙娘 Astra（Codex CLI）协助攻坚；日常开发严禁滥用，最终结果仍由君主终审。',
      };
    }
    return {
      target: 'monarch_or_peer',
      workerLabel: '基米奶君主 / 同级高配模型（Codex 不可用自动回退）',
      recommendedTool: 'main_agent_or_invoke_subagent(Model="inherit")',
      permissionMode: 'full',
      reason: '未检测到本地 Codex CLI，已自动回退由基米奶君主或同级高配模型亲自攻坚。',
    };
  }

  // 3. 前端设计、精修与复杂 UI/交互攻坚：Claude 娘主力（AGY 原生独立额度，默认 Opus 5.5）
  if (taskKind === 'frontend_dev') {
    if (hasClaudeAvailable) {
      const claudeModel = config?.claudeModel || 'claude-opus-5-5-medium';
      const allowEdit = config?.allowClaudeFrontendEdit !== false || Boolean(config?.allowControlledEdit);
      const perm = allowEdit ? 'controlled_edit' : 'read_only';
      return {
        target: 'claude_reviewer',
        workerLabel: `📖 Claude 娘 (${claudeModel} · 前端主攻)`,
        recommendedTool: `delegate_claude(model="${claudeModel}", permissionMode="${perm}")`,
        permissionMode: perm,
        reason: allowEdit
          ? '复杂前端 UI 设计、视觉精修与交互动效优先派发 Claude 娘（独立 Claude 额度，已开启前端受控编辑），完成后由君主复核 diff 并目视验收。'
          : '前端受控编辑开关当前关闭，Claude 娘将以 plan 只读模式输出完整前端方案/代码，由君主落盘验收。',
      };
    }
    const fallbackTier = resolveGeminiTier(config);
    return {
      target: 'little_gemini',
      workerLabel: `小基米奶 (${fallbackTier.label} · Claude 通道未就绪回退)`,
      geminiTier: fallbackTier.id,
      recommendedTool: `invoke_subagent(TypeName="self", Model="${fallbackTier.invokeModel}")`,
      permissionMode: 'controlled_edit',
      reason: '本地 AGY CLI (Claude 通道) 未就绪，已回退至本家小基米奶处理前端任务。',
    };
  }

  // 4. 二次审核与方案细化备选：Claude 娘（AGY 原生独立额度，显式 read_only）
  if (taskKind === 'secondary_review_or_refine') {
    if (hasClaudeAvailable) {
      const claudeModel = config?.claudeModel || 'claude-opus-5-5-medium';
      return {
        target: 'claude_reviewer',
        workerLabel: `📖 Claude 娘 (${claudeModel} · 二次审核与细化)`,
        recommendedTool: `delegate_claude(model="${claudeModel}", permissionMode="read_only")`,
        permissionMode: 'read_only',
        reason:
          '二次交叉审核与方案细化可优先调用 Antigravity 内置 Claude 独立额度（锁定 plan 只读并自动清理临时会话），获取异构视角挑刺。',
      };
    }
    return {
      target: 'monarch_or_peer',
      workerLabel: '基米奶君主 / 同级高配模型（Claude 通道未就绪回退）',
      recommendedTool: 'invoke_subagent(TypeName="research", Model="inherit")',
      permissionMode: 'read_only',
      reason: '本地 AGY CLI (Claude 通道) 未就绪，已回退至本家同级高配模型进行二次复核。',
    };
  }

  const mode = config.routingMode || 'auto';
  const geminiTier = resolveGeminiTier(config);
  const canUseFatFish = hasByokConfigured || config.deepseekEngine !== 'deepseek-api';

  // 4. 独立模块开发 (modular_dev)：额度吃紧优先拆跨号工单，常规下派发小基米奶闭环开发
  if (taskKind === 'modular_dev') {
    if (quotaPressure === 'high' || quotaPressure === 'exhausted') {
      return {
        target: 'handoff_queue',
        workerLabel: '跨账号开发工单 (agy-handoff / 副账号)',
        recommendedTool: 'handoff.mjs task-create (拆单交由副账号领单开发与自测)',
        permissionMode: 'handoff',
        reason: '当前本家额度吃紧，独立模块开发建议拆为标准化跨号工单，由副账号在独立会话中满血开发并回传验收报告。',
      };
    }
    if (mode === 'eco_deepseek' && config.allowControlledEdit && canUseFatFish) {
      return {
        target: 'fat_fish',
        workerLabel: '大肥鱼 (DeepSeek 受控编辑)',
        recommendedTool: 'delegate_deepseek(permissionMode="controlled_edit")',
        permissionMode: 'controlled_edit',
        reason: '当前处于省额模式且已解锁受控编辑安全锁，可由大肥鱼在明确文件边界内完成模块草稿，再由君主复核。',
      };
    }
    return {
      target: 'little_gemini',
      workerLabel: `小基米奶 (${geminiTier.label} · 模块开发与自测)`,
      geminiTier: geminiTier.id,
      recommendedTool: `invoke_subagent(TypeName="self", Model="${geminiTier.invokeModel}")`,
      permissionMode: 'controlled_edit',
      reason:
        batchSize >= 2
          ? `检测到 ${batchSize} 个独立开发模块，建议并行派发多个小基米奶 (self + ${geminiTier.invokeModel}) 各自开发自测，再由君主汇总终审。`
          : `边界清晰的独立模块开发优先派发小基米奶 (self + ${geminiTier.invokeModel}) 闭环实现并自测，减少高配主模型消耗。`,
    };
  }

  // 5. 局部代码修改与测试闭环 (local_edit_and_test)
  if (taskKind === 'local_edit_and_test') {
    if (mode === 'eco_deepseek' && config.allowControlledEdit && canUseFatFish) {
      return {
        target: 'fat_fish',
        workerLabel: '大肥鱼 (DeepSeek 受控局部改测)',
        recommendedTool: 'delegate_deepseek(permissionMode="controlled_edit")',
        permissionMode: 'controlled_edit',
        reason: '省额模式下已解锁受控编辑，交由大肥鱼完成局部改写与建议，最终由君主核验。',
      };
    }
    if (quotaPressure === 'exhausted') {
      return {
        target: 'handoff_queue',
        workerLabel: '跨账号开发工单 (agy-handoff)',
        recommendedTool: 'handoff.mjs task-create',
        permissionMode: 'handoff',
        reason: '本家额度已见底，建议将局部改测任务写入黑匣子工单，切号后一键接盘。',
      };
    }
    return {
      target: 'little_gemini',
      workerLabel: `小基米奶 (${geminiTier.label} · 局部改测闭环)`,
      geminiTier: geminiTier.id,
      recommendedTool: `invoke_subagent(TypeName="self", Model="${geminiTier.invokeModel}")`,
      permissionMode: 'controlled_edit',
      reason: `明确边界的局部修复、工具函数或单测编写优先派发小基米奶 (self + ${geminiTier.invokeModel}) 修改并运行测试回报，君主复核把关。`,
    };
  }

  // 6. 省额模式 (eco_deepseek)：所有只读调研与批量分析优先大肥鱼（未配 Key 时回退小基米奶）
  if (mode === 'eco_deepseek') {
    if (canUseFatFish) {
      return {
        target: 'fat_fish',
        workerLabel: '大肥鱼 (DeepSeek 只读分流)',
        recommendedTool: batchSize > 1 ? 'delegate_deepseek_batch' : 'delegate_deepseek',
        permissionMode: 'read_only',
        reason: '当前处于【省额优先大肥鱼 (eco_deepseek)】模式，只读调研与修改建议优先交由大肥鱼处理，节省本家 Gemini 额度。',
      };
    }
    return {
      target: 'little_gemini',
      workerLabel: `小基米奶 (${geminiTier.label} · BYOK 未配置自动回退)`,
      geminiTier: geminiTier.id,
      recommendedTool: `invoke_subagent(TypeName="research", Model="${geminiTier.invokeModel}")`,
      permissionMode: 'read_only',
      reason: '当前处于省额模式但尚未配置外部 DeepSeek BYOK 凭证，已平滑回退至本家小基米奶执行。',
    };
  }

  // 7. 本家优先模式 (gemini_first)
  if (mode === 'gemini_first') {
    if (quotaPressure === 'exhausted' && canUseFatFish) {
      return {
        target: 'fat_fish',
        workerLabel: '大肥鱼 (DeepSeek 兜底)',
        recommendedTool: batchSize > 1 ? 'delegate_deepseek_batch' : 'delegate_deepseek',
        permissionMode: 'read_only',
        reason: '本家额度吃紧/不可用，自动切换大肥鱼执行只读分析兜底。',
      };
    }
    return {
      target: 'little_gemini',
      workerLabel: `小基米奶 (${geminiTier.label})`,
      geminiTier: geminiTier.id,
      recommendedTool: `invoke_subagent(TypeName="research", Model="${geminiTier.invokeModel}")`,
      permissionMode: 'read_only',
      reason: `当前处于【优先本家 (gemini_first)】模式，按您的配置优先派发 ${geminiTier.label} 执行。`,
    };
  }

  // 8. 默认自动均衡模式 (auto)：积极并发分流，避免大肥鱼闲置
  if ((quotaPressure === 'high' || quotaPressure === 'exhausted') && canUseFatFish) {
    return {
      target: 'fat_fish',
      workerLabel: '大肥鱼 (DeepSeek 减压分流)',
      recommendedTool: batchSize > 1 ? 'delegate_deepseek_batch' : 'delegate_deepseek',
      permissionMode: 'read_only',
      reason: '当前感知到本家额度压力较高，按 Auto 策略积极分流给大肥鱼执行只读分析。',
    };
  }

  if (canUseFatFish && (taskKind === 'batch_research' || taskKind === 'read_analyze') && batchSize >= 2) {
    return {
      target: 'fat_fish',
      workerLabel: '大肥鱼 (DeepSeek 并发扇出)',
      recommendedTool: 'delegate_deepseek_batch',
      permissionMode: 'read_only',
      reason: `检测到 ${batchSize} 项并行只读分析且已配置外部 BYOK 通道，按 Auto 积极分流策略交由大肥鱼并发处理，保护本家旗舰额度。`,
    };
  }

  return {
    target: 'little_gemini',
    workerLabel: `小基米奶 (${geminiTier.label})`,
    geminiTier: geminiTier.id,
    recommendedTool: `invoke_subagent(TypeName="research", Model="${geminiTier.invokeModel}")`,
    permissionMode: 'read_only',
    reason: `单路轻量与常规只读调研优先由本家小基米奶（${geminiTier.label}）处理，原生工具联动最佳。`,
  };
}

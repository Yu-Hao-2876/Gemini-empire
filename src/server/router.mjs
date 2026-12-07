import { GEMINI_SUBAGENT_TIERS } from './store.mjs';

/**
 * 猫猫帝国 · Gemini 多智能体路由决策器 (v1.1.0)
 *
 * 权责与高效分流原则：
 * 1. 高耦合核心架构/最终安全审阅 (code_review_or_edit) -> 始终锁归基米奶君主或其同级高配模型 (inherit)
 * 2. 独立局部改测 (local_edit_and_test) / 独立模块开发 (modular_dev) -> 积极分流给本家小基米奶 (self + flash 档) 闭环开发自测，君主终审；额度吃紧时导流至跨号工单 (agy-handoff)
 * 3. 只读调研与批量分析 (read_analyze / batch_research) -> 降低并行门槛 (batchSize >= 2)，已配 BYOK 时积极动用大肥鱼并发分流，未配 Key 时平滑回退小基米奶
 */

function resolveGeminiTier(config) {
  const tierId = config?.geminiSubagentTier || 'hydrogen';
  return GEMINI_SUBAGENT_TIERS[tierId] || GEMINI_SUBAGENT_TIERS.hydrogen;
}

export function recommendRoute({
  config,
  taskKind = 'read_analyze', // 'quick_lookup' | 'read_analyze' | 'batch_research' | 'local_edit_and_test' | 'modular_dev' | 'code_review_or_edit'
  batchSize = 1,
  quotaPressure = 'normal', // 'normal' | 'high' | 'exhausted'
  hasByokConfigured = true,
}) {
  // 1. 高风险核心修改与终审铁律：任何模式与压力下都归君主同级
  if (taskKind === 'code_review_or_edit') {
    return {
      target: 'monarch_or_peer',
      workerLabel: '基米奶君主 / 同级高配模型 (如 Gemini 4 Neon)',
      recommendedTool: 'main_agent_or_invoke_subagent(Model="inherit")',
      permissionMode: 'full',
      reason: '最终核心代码修改与高风险审阅由君主本人或同等级模型把关，确保架构与上下文一致性。',
    };
  }

  const mode = config.routingMode || 'auto';
  const geminiTier = resolveGeminiTier(config);
  const canUseFatFish = hasByokConfigured || config.deepseekEngine !== 'deepseek-api';

  // 2. 独立模块开发 (modular_dev)：额度吃紧优先拆跨号工单，常规下派发小基米奶闭环开发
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

  // 3. 局部代码修改与测试闭环 (local_edit_and_test)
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

  // 4. 省额模式 (eco_deepseek)：所有只读调研与批量分析优先大肥鱼（未配 Key 时回退小基米奶）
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

  // 5. 本家优先模式 (gemini_first)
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

  // 6. 默认自动均衡模式 (auto)：积极并发分流，避免大肥鱼闲置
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

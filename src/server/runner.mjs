import crypto from 'node:crypto';
import { ClaudeCliAdapter } from './adapters/claude-cli.mjs';
import { DeepSeekDirectApiAdapter } from './adapters/deepseek-api.mjs';
import { DshAdapter } from './adapters/dsh-cli.mjs';
import { CodexCliAdapter, readCodexPublicMeta } from './adapters/codex-cli.mjs';
import { AgyClaudeAdapter } from './adapters/agy-claude.mjs';

function makePreview(text, maxLen = 1600) {
  const s = String(text || '').trim();
  if (s.length <= maxLen) return s;
  return `${s.slice(0, maxLen)}\n...（结果已截断，完整长度 ${s.length} 字符）`;
}

function makeSummary(text, maxLen = 180) {
  const oneLine = String(text || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (oneLine.length <= maxLen) return oneLine;
  return `${oneLine.slice(0, maxLen)}…`;
}

export class TaskRunner {
  constructor(store) {
    this.store = store;
    this.activeControllers = new Map();
    this.adapters = {
      'deepseek-api': DeepSeekDirectApiAdapter,
      'claude-cli': ClaudeCliAdapter,
      dsh: DshAdapter,
      'codex-cli': CodexCliAdapter,
      'agy-claude': AgyClaudeAdapter,
    };
  }

  getAdapter(engineName) {
    const cfg = this.store.getConfig();
    const key = engineName || cfg.deepseekEngine || 'deepseek-api';
    return this.adapters[key] || DeepSeekDirectApiAdapter;
  }

  getActiveTaskIds() {
    return Array.from(this.activeControllers.keys());
  }

  cancelTask(taskId) {
    const entry = this.activeControllers.get(taskId);
    if (!entry) {
      return { ok: false, message: `未找到运行中的任务 ${taskId}` };
    }
    entry.controller.abort();
    return { ok: true, taskId, message: `已发送取消信号给任务 ${taskId}` };
  }

  async checkHealth(engineName) {
    const adapter = this.getAdapter(engineName);
    return adapter.checkHealth(this.store);
  }

  async checkAllHealth() {
    const [deepseek, astra, claude] = await Promise.all([
      this.checkHealth(),
      CodexCliAdapter.checkHealth(this.store),
      AgyClaudeAdapter.checkHealth(this.store),
    ]);
    return { deepseek, astra, claude };
  }

  async runDeepSeekTask({
    title,
    prompt,
    cwd,
    workspacePath,
    sessionId = '',
    files = [],
    permissionMode,
    maxTurns,
    timeoutMs,
    batchId = null,
    engine,
  }) {
    const cfg = this.store.getConfig();
    const requestedMode = permissionMode || cfg.defaultPermissionMode || 'read_only';

    if (requestedMode === 'controlled_edit' && !cfg.allowControlledEdit) {
      throw new Error(
        '安全策略限制：当前未开启【受控编辑模式】。大肥鱼默认仅做只读分析与建议，最终修改请交由基米奶君主或同等级高配模型执行；如确需放行，请在控制面板或 router_set_policy 中显式开启 allowControlledEdit。'
      );
    }

    const adapter = this.getAdapter(engine);
    const engineId =
      adapter.id === 'dsh'
        ? 'deepseek_dsh'
        : adapter.id === 'deepseek-api'
          ? 'deepseek_direct_api'
          : 'deepseek_claude_cli';

    const record = this.store.createTaskRecord({
      batchId,
      engine: engineId,
      workerType: 'fat_fish',
      model: cfg.deepseekModelOverride || 'deepseek-chat',
      title: title || makeSummary(prompt, 40) || '大肥鱼只读分析任务',
      prompt,
      cwd: cwd || '',
      workspacePath: workspacePath || cwd || '',
      sessionId,
      permissionMode: requestedMode,
      status: 'running',
    });

    const controller = new AbortController();
    this.activeControllers.set(record.id, {
      controller,
      startedAt: Date.now(),
      title: record.title,
    });

    try {
      const result = await adapter.execute({
        store: this.store,
        prompt,
        cwd,
        files,
        permissionMode: requestedMode,
        maxTurns: maxTurns || cfg.maxTurns || 6,
        timeoutMs: timeoutMs || cfg.taskTimeoutMs || 120000,
        modelOverride: cfg.deepseekModelOverride || '',
        signal: controller.signal,
      });

      const updated = this.store.updateTaskRecord(record.id, {
        status: 'completed',
        completedAt: new Date().toISOString(),
        model: result.model || record.model,
        durationMs: result.durationMs,
        usage: result.usage,
        summary: makeSummary(result.text),
        resultPreview: makePreview(result.text),
        diffSummary: result.diffSummary || '',
      });

      return {
        ok: true,
        taskId: record.id,
        record: updated,
        text: result.text,
        model: result.model,
        usage: result.usage,
        durationMs: result.durationMs,
        diffSummary: result.diffSummary || '',
        permissionDenials: result.permissionDenials || [],
      };
    } catch (err) {
      const isCancelled = err?.code === 'CANCELLED';
      const updated = this.store.updateTaskRecord(record.id, {
        status: isCancelled ? 'cancelled' : 'failed',
        completedAt: new Date().toISOString(),
        durationMs: err?.durationMs ?? Date.now() - new Date(record.createdAt).getTime(),
        model: err?.model || record.model,
        usage: err?.usage || null,
        error: err?.message || String(err),
        summary: isCancelled ? '已手动取消' : `执行失败: ${makeSummary(err?.message || String(err), 120)}`,
      });

      return {
        ok: false,
        taskId: record.id,
        cancelled: isCancelled,
        record: updated,
        error: err?.message || String(err),
      };
    } finally {
      this.activeControllers.delete(record.id);
    }
  }

  async runDeepSeekBatch({
    tasks,
    cwd,
    workspacePath,
    sessionId = '',
    permissionMode,
    concurrency,
    timeoutMs,
    maxTurns,
    engine,
  }) {
    const cfg = this.store.getConfig();
    const limit = Math.max(1, Math.min(8, Number(concurrency) || cfg.maxConcurrency || 3));
    const batchId = `bat_${crypto.randomBytes(3).toString('hex')}`;
    const results = new Array(tasks.length);
    let nextIndex = 0;

    const workerLoop = async () => {
      while (true) {
        const idx = nextIndex++;
        if (idx >= tasks.length) return;
        const item = tasks[idx];
        try {
          results[idx] = await this.runDeepSeekTask({
            title: item.title || `批量任务 #${idx + 1}`,
            prompt: item.prompt,
            cwd: item.cwd || cwd,
            workspacePath: item.workspacePath || workspacePath || item.cwd || cwd,
            sessionId,
            files: item.files || [],
            permissionMode: item.permissionMode || permissionMode || 'read_only',
            maxTurns: item.maxTurns || maxTurns,
            timeoutMs: item.timeoutMs || timeoutMs,
            engine: item.engine || engine,
            batchId,
          });
        } catch (err) {
          results[idx] = {
            ok: false,
            title: item.title || `批量任务 #${idx + 1}`,
            error: err?.message || String(err),
          };
        }
      }
    };

    const workers = [];
    const workerCount = Math.min(limit, tasks.length);
    for (let i = 0; i < workerCount; i++) {
      workers.push(workerLoop());
    }
    await Promise.all(workers);

    const succeeded = results.filter((r) => r && r.ok).length;
    const failed = results.length - succeeded;

    return {
      batchId,
      total: results.length,
      succeeded,
      failed,
      concurrencyUsed: workerCount,
      results,
    };
  }

  /**
   * 🐉 龙娘 Astra（Codex CLI · 秘密武器）重度任务执行器
   */
  async runAstraTask({
    title,
    prompt,
    cwd,
    workspacePath,
    sessionId = '',
    permissionMode = 'read_only',
    modelOverride = '',
    reasoningEffort = '',
    timeoutMs,
  }) {
    const cfg = this.store.getConfig();
    const requestedMode = permissionMode || 'read_only';

    if (requestedMode === 'controlled_edit' && !cfg.allowControlledEdit) {
      throw new Error(
        '安全策略限制：当前未开启【受控编辑模式】。龙娘 Astra 默认运行在 read-only 只读沙箱；如确需放行 workspace-write，请先在控制面板或 router_set_policy 中开启 allowControlledEdit。'
      );
    }

    const codexMeta = readCodexPublicMeta();
    const initialModel =
      String(modelOverride || cfg.astraModelOverride || codexMeta.model || 'codex-default').trim();

    const record = this.store.createTaskRecord({
      engine: 'codex_cli',
      workerType: 'astra_dragon',
      model: initialModel,
      title: title || makeSummary(prompt, 40) || '龙娘高难度攻坚任务',
      prompt,
      cwd: cwd || '',
      workspacePath: workspacePath || cwd || '',
      sessionId,
      permissionMode: requestedMode,
      status: 'running',
    });

    const controller = new AbortController();
    this.activeControllers.set(record.id, {
      controller,
      startedAt: Date.now(),
      title: record.title,
    });

    try {
      const result = await CodexCliAdapter.execute({
        store: this.store,
        prompt,
        cwd,
        permissionMode: requestedMode,
        modelOverride: modelOverride || cfg.astraModelOverride || '',
        reasoningEffort: reasoningEffort || cfg.astraReasoningEffort || '',
        timeoutMs: timeoutMs || cfg.astraTimeoutMs || 300000,
        signal: controller.signal,
      });

      const updated = this.store.updateTaskRecord(record.id, {
        status: 'completed',
        completedAt: new Date().toISOString(),
        model: result.model || record.model,
        durationMs: result.durationMs,
        usage: result.usage,
        summary: makeSummary(result.text),
        resultPreview: makePreview(result.text),
        diffSummary: result.diffSummary || '',
      });

      return {
        ok: true,
        taskId: record.id,
        record: updated,
        text: result.text,
        model: result.model,
        usage: result.usage,
        durationMs: result.durationMs,
        diffSummary: result.diffSummary || '',
      };
    } catch (err) {
      const isCancelled = err?.code === 'CANCELLED';
      const updated = this.store.updateTaskRecord(record.id, {
        status: isCancelled ? 'cancelled' : 'failed',
        completedAt: new Date().toISOString(),
        durationMs: err?.durationMs ?? Date.now() - new Date(record.createdAt).getTime(),
        model: err?.model || record.model,
        usage: err?.usage || null,
        error: err?.message || String(err),
        summary: isCancelled ? '已手动取消' : `执行失败: ${makeSummary(err?.message || String(err), 120)}`,
      });

      return {
        ok: false,
        taskId: record.id,
        cancelled: isCancelled,
        record: updated,
        error: err?.message || String(err),
      };
    } finally {
      this.activeControllers.delete(record.id);
    }
  }

  /**
   * 📖 Claude 娘（AGY 原生通道 · 前端主攻设计与精修 + 二次审核备选）任务执行器
   */
  async runClaudeTask({
    title,
    prompt,
    cwd,
    workspacePath,
    sessionId = '',
    permissionMode = 'controlled_edit',
    modelOverride = '',
    timeoutMs,
  }) {
    const cfg = this.store.getConfig();
    const requestedMode = permissionMode || 'controlled_edit';
    const canClaudeEdit = cfg.allowClaudeFrontendEdit !== false || Boolean(cfg.allowControlledEdit);

    if (requestedMode === 'controlled_edit' && !canClaudeEdit) {
      throw new Error(
        '安全策略限制：当前已关闭【Claude 娘前端受控编辑】与全局【受控编辑模式】。如确需放行 accept-edits，请在控制面板或 router_set_policy 中开启 allowClaudeFrontendEdit。'
      );
    }

    const effectiveModel = String(modelOverride || cfg.claudeModel || 'claude-opus-5-5-medium').trim();

    const record = this.store.createTaskRecord({
      engine: 'agy_claude',
      workerType: 'claude_reviewer',
      model: effectiveModel,
      title: title || makeSummary(prompt, 40) || 'Claude 娘前端/审核任务',
      prompt,
      cwd: cwd || '',
      workspacePath: workspacePath || cwd || '',
      sessionId,
      permissionMode: requestedMode,
      status: 'running',
    });

    const controller = new AbortController();
    this.activeControllers.set(record.id, {
      controller,
      startedAt: Date.now(),
      title: record.title,
    });

    try {
      const result = await AgyClaudeAdapter.execute({
        store: this.store,
        prompt,
        cwd,
        permissionMode: requestedMode,
        modelOverride: effectiveModel,
        timeoutMs: timeoutMs || cfg.claudeTimeoutMs || 180000,
        signal: controller.signal,
      });

      const updated = this.store.updateTaskRecord(record.id, {
        status: 'completed',
        completedAt: new Date().toISOString(),
        model: result.model || record.model,
        durationMs: result.durationMs,
        usage: result.usage,
        summary: makeSummary(result.text),
        resultPreview: makePreview(result.text),
        diffSummary: result.diffSummary || '',
      });

      return {
        ok: true,
        taskId: record.id,
        record: updated,
        text: result.text,
        model: result.model,
        usage: result.usage,
        durationMs: result.durationMs,
        diffSummary: result.diffSummary || '',
        sessionCleaned: Boolean(result.sessionCleaned),
      };
    } catch (err) {
      const isCancelled = err?.code === 'CANCELLED';
      const updated = this.store.updateTaskRecord(record.id, {
        status: isCancelled ? 'cancelled' : 'failed',
        completedAt: new Date().toISOString(),
        durationMs: err?.durationMs ?? Date.now() - new Date(record.createdAt).getTime(),
        model: err?.model || record.model,
        usage: err?.usage || null,
        error: err?.message || String(err),
        summary: isCancelled ? '已手动取消' : `执行失败: ${makeSummary(err?.message || String(err), 120)}`,
      });

      return {
        ok: false,
        taskId: record.id,
        cancelled: isCancelled,
        record: updated,
        error: err?.message || String(err),
      };
    } finally {
      this.activeControllers.delete(record.id);
    }
  }
}

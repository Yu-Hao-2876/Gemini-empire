import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { ALLOWED_AGY_CLAUDE_MODELS } from './adapters/agy-claude.mjs';

const DEFAULT_DATA_DIR =
  process.env.GEMINI_EMPIRE_PLUGIN_DATA ||
  path.join(os.homedir(), '.gemini', 'config', 'plugin-data', 'gemini-empire');

/**
 * 本家 Gemini 子智能体档位表（已对照 2026-12 `agy models` 实时目录校准）
 */
export const GEMINI_SUBAGENT_TIERS = {
  helium: {
    id: 'helium',
    label: 'Gemini Helium (High)',
    invokeModel: 'Gemini Helium (High)',
    cliModelId: 'gemini-helium-high',
    desc: '最新极速高效执行与并发子智能体主力（512K，推荐默认）',
  },
  hydrogen: {
    id: 'hydrogen',
    label: 'Gemini Hydrogen (High)',
    invokeModel: 'Gemini Hydrogen (High)',
    cliModelId: 'gemini-4-hydrogen-high',
    desc: '全套餐稳定轻量主力（支持常规调研与局部改测）',
  },
  flash_lite: {
    id: 'flash_lite',
    label: 'Flash-Lite（平台极速轻量别名）',
    invokeModel: 'flash_lite',
    cliModelId: 'gemini-helium-low',
    desc: '平台最轻最快路由别名（极简高频检索）',
  },
  carbon: {
    id: 'carbon',
    label: 'Gemini Carbon (High)',
    invokeModel: 'Gemini Carbon (High)',
    cliModelId: 'gemini-4-carbon-high',
    desc: '前沿高配推理模型（复杂分析与设计辅助）',
  },
  pro: {
    id: 'pro',
    label: 'Pro（平台高配大模型别名）',
    invokeModel: 'pro',
    cliModelId: 'gemini-4-carbon-high',
    desc: '平台复杂任务高配路由别名',
  },
  monarch_inherit: {
    id: 'monarch_inherit',
    label: '同主模型等阶（如 Gemini Neon High）',
    invokeModel: 'inherit',
    cliModelId: 'gemini-4-neon-high',
    desc: '继承当前主模型等阶，质量最高',
  },
};

export const DEFAULT_CONFIG = {
  routingMode: 'auto', // 'auto' | 'gemini_first' | 'eco_deepseek'
  geminiSubagentTier: 'helium', // 'helium' | 'hydrogen' | 'flash_lite' | 'carbon' | 'pro' | 'monarch_inherit'
  defaultPermissionMode: 'read_only', // 'read_only' | 'controlled_edit'
  allowControlledEdit: false, // 安全锁：默认关闭，最终修改与审阅归主智能体/同级高配模型
  maxConcurrency: 3,
  taskTimeoutMs: 120000,
  maxTurns: 6,
  deepseekEngine: 'deepseek-api', // 'deepseek-api' (推荐零依赖 BYOK) | 'claude-cli' | 'dsh'
  deepseekModelOverride: '',
  // 龙娘 Astra（Codex CLI · 秘密武器）初始空白配置：留空自动读取用户本机 ~/.codex/config.toml
  astraModelOverride: '',
  astraReasoningEffort: 'high', // 'low' | 'medium' | 'high' | 'xhigh'
  astraTimeoutMs: 300000,
  // Claude 娘（AGY CLI 原生额度 · 前端主攻设计/精修 + 二次审核备选）
  claudeModel: 'claude-opus-5-5-medium',
  claudeTimeoutMs: 180000,
  claudeAutoCleanSession: true,
  allowClaudeFrontendEdit: true, // 独立开关：默认放行 Claude 娘前端受控编辑（accept-edits），不影响大肥鱼/龙娘安全锁
  // 奏折流隔离与定期缓存清理
  defaultStreamScope: 'workspace', // 'workspace' | 'session' | 'all'
  ledgerRetentionDays: 7, // 自动清理超过 N 天的已结束记录
  maxLedgerEntries: 100, // 账本上限条数
  monarchLabel: '基米奶君主 (Gemini)',
  quotaPolicy: {
    enabled: false,
    switchToDeepSeekBelowPct: 30,
    maxGeminiSubagentsPerSession: 0,
    note: '额度自动联动策略预留位，后续按需求配置具体阈值',
  },
};

export function normalizeWorkspacePath(rawPath) {
  const s = String(rawPath || '').trim();
  if (!s) return { workspacePath: '', workspaceKey: '', workspaceName: '' };
  let resolved = s;
  try {
    resolved = path.resolve(s);
  } catch {
    resolved = s;
  }
  const trimmed = resolved.replace(/[\\/]+$/, '') || resolved;
  const key =
    process.platform === 'win32'
      ? trimmed.replace(/\\/g, '/').toLowerCase()
      : trimmed.replace(/\\/g, '/');
  const baseName = path.basename(trimmed) || trimmed;
  return {
    workspacePath: trimmed,
    workspaceKey: key,
    workspaceName: baseName,
  };
}

function ensureDir(dir) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function atomicWriteJson(filePath, data, mode) {
  ensureDir(path.dirname(filePath));
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { encoding: 'utf8', mode });
  fs.renameSync(tmpPath, filePath);
  if (mode) {
    try {
      fs.chmodSync(filePath, mode);
    } catch {
      // Windows 忽略 POSIX chmod
    }
  }
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch (err) {
    try {
      if (fs.existsSync(filePath)) {
        const backupPath = `${filePath}.corrupt-${Date.now()}`;
        fs.renameSync(filePath, backupPath);
        console.error(`[gemini-empire] 检测到损坏的 JSON，已备份至 ${backupPath}: ${err?.message || err}`);
      }
    } catch {
      // ignore backup error
    }
    return fallback;
  }
}

function normalizeConfig(raw, base = DEFAULT_CONFIG) {
  const merged = {
    ...base,
    ...(raw && typeof raw === 'object' ? raw : {}),
    quotaPolicy: {
      ...base.quotaPolicy,
      ...(raw && typeof raw.quotaPolicy === 'object' && raw.quotaPolicy ? raw.quotaPolicy : {}),
    },
  };

  if (!['auto', 'gemini_first', 'eco_deepseek'].includes(merged.routingMode)) {
    merged.routingMode = base.routingMode || 'auto';
  }
  if (!Object.prototype.hasOwnProperty.call(GEMINI_SUBAGENT_TIERS, merged.geminiSubagentTier)) {
    merged.geminiSubagentTier = base.geminiSubagentTier || 'helium';
  }
  if (!['read_only', 'controlled_edit'].includes(merged.defaultPermissionMode)) {
    merged.defaultPermissionMode = 'read_only';
  }
  if (!['deepseek-api', 'claude-cli', 'dsh'].includes(merged.deepseekEngine)) {
    merged.deepseekEngine = 'deepseek-api';
  }
  if (!['low', 'medium', 'high', 'xhigh'].includes(String(merged.astraReasoningEffort || '').toLowerCase())) {
    merged.astraReasoningEffort = base.astraReasoningEffort || 'high';
  } else {
    merged.astraReasoningEffort = String(merged.astraReasoningEffort).toLowerCase();
  }
  merged.astraModelOverride = String(merged.astraModelOverride || '').trim();
  merged.astraTimeoutMs = Math.max(30000, Math.min(600000, Math.round(Number(merged.astraTimeoutMs) || 300000)));

  if (!ALLOWED_AGY_CLAUDE_MODELS.includes(merged.claudeModel)) {
    merged.claudeModel = base.claudeModel || 'claude-opus-5-5-medium';
  }
  merged.claudeTimeoutMs = Math.max(30000, Math.min(600000, Math.round(Number(merged.claudeTimeoutMs) || 180000)));
  merged.claudeAutoCleanSession = merged.claudeAutoCleanSession !== false;
  merged.allowClaudeFrontendEdit = merged.allowClaudeFrontendEdit !== false;

  if (!['workspace', 'session', 'all'].includes(merged.defaultStreamScope)) {
    merged.defaultStreamScope = base.defaultStreamScope || 'workspace';
  }
  merged.ledgerRetentionDays = Math.max(1, Math.min(90, Math.round(Number(merged.ledgerRetentionDays) || 7)));
  merged.maxLedgerEntries = Math.max(20, Math.min(500, Math.round(Number(merged.maxLedgerEntries) || 100)));

  merged.allowControlledEdit = Boolean(merged.allowControlledEdit);
  merged.maxConcurrency = Math.max(1, Math.min(8, Math.round(Number(merged.maxConcurrency) || 3)));
  merged.taskTimeoutMs = Math.max(15000, Math.min(600000, Math.round(Number(merged.taskTimeoutMs) || 120000)));
  merged.maxTurns = Math.max(1, Math.min(20, Math.round(Number(merged.maxTurns) || 6)));
  merged.quotaPolicy.enabled = Boolean(merged.quotaPolicy.enabled);
  merged.quotaPolicy.switchToDeepSeekBelowPct = Math.max(
    0,
    Math.min(100, Number(merged.quotaPolicy.switchToDeepSeekBelowPct ?? 30))
  );

  return merged;
}

export function maskSecretKey(key) {
  const s = String(key || '').trim();
  if (!s) return '';
  if (s.length <= 8) return `${s.slice(0, 2)}****`;
  return `${s.slice(0, 4)}****${s.slice(-4)}`;
}

function hydrateTaskWorkspace(t) {
  if (!t || typeof t !== 'object') return t;
  if (t.workspaceKey) return t;
  if (t.workspacePath || t.cwd) {
    const ws = normalizeWorkspacePath(t.workspacePath || t.cwd);
    return {
      ...t,
      workspacePath: ws.workspacePath,
      workspaceKey: ws.workspaceKey,
      workspaceName: ws.workspaceName,
    };
  }
  return {
    ...t,
    workspacePath: '',
    workspaceKey: '',
    workspaceName: '',
  };
}

export class Store {
  constructor(dataDir = DEFAULT_DATA_DIR) {
    this.dataDir = dataDir;
    this.configPath = path.join(dataDir, 'config.json');
    this.ledgerPath = path.join(dataDir, 'ledger.json');
    this.secretsPath = path.join(dataDir, 'secrets.json');
    this.lastPruneAt = 0;
    this.lastPruneSummary = null;
    ensureDir(this.dataDir);
    this.config = this.loadConfig();
    this.ledger = this.loadLedger();
    // 启动时静默执行一次轻量过期缓存清理
    this.pruneCache({ activeTaskIds: [], force: true });
  }

  loadConfig() {
    const saved = readJsonSafe(this.configPath, {});
    return normalizeConfig(saved, DEFAULT_CONFIG);
  }

  getConfig() {
    this.config = this.loadConfig();
    return this.config;
  }

  updateConfig(patch) {
    const current = this.getConfig();
    this.config = normalizeConfig(patch, current);
    atomicWriteJson(this.configPath, this.config);
    return this.config;
  }

  // ===== 本机 BYOK API 凭证管理（仅存本机 PLUGIN_DATA/secrets.json，绝不进仓库、绝不回传明文给模型） =====

  loadSecrets() {
    const saved = readJsonSafe(this.secretsPath, {});
    return {
      apiKey: typeof saved.apiKey === 'string' ? saved.apiKey.trim() : '',
      baseUrl: typeof saved.baseUrl === 'string' ? saved.baseUrl.trim() : '',
      model: typeof saved.model === 'string' ? saved.model.trim() : '',
      updatedAt: saved.updatedAt || null,
    };
  }

  saveSecrets({ apiKey, baseUrl, model }) {
    const prev = this.loadSecrets();
    const next = {
      apiKey: typeof apiKey === 'string' && apiKey.trim() ? apiKey.trim() : prev.apiKey,
      baseUrl: typeof baseUrl === 'string' ? baseUrl.trim() : prev.baseUrl,
      model: typeof model === 'string' ? model.trim() : prev.model,
      updatedAt: new Date().toISOString(),
    };
    atomicWriteJson(this.secretsPath, next, 0o600);
    return this.getSafeSecretsSummary();
  }

  clearSecrets() {
    try {
      if (fs.existsSync(this.secretsPath)) {
        fs.unlinkSync(this.secretsPath);
      }
    } catch {
      // ignore
    }
    return this.getSafeSecretsSummary();
  }

  getSafeSecretsSummary() {
    const s = this.loadSecrets();
    return {
      hasSavedKey: Boolean(s.apiKey),
      maskedKey: maskSecretKey(s.apiKey),
      baseUrl: s.baseUrl,
      model: s.model,
      updatedAt: s.updatedAt,
    };
  }

  // ===== 任务账本与定期缓存维护 =====

  loadLedger() {
    const saved = readJsonSafe(this.ledgerPath, { tasks: [] });
    if (!Array.isArray(saved.tasks)) return { tasks: [] };
    return {
      tasks: saved.tasks.map(hydrateTaskWorkspace),
    };
  }

  saveLedger() {
    const maxEntries = this.config.maxLedgerEntries || 100;
    if (this.ledger.tasks.length > maxEntries) {
      this.ledger.tasks = this.ledger.tasks.slice(0, maxEntries);
    }
    atomicWriteJson(this.ledgerPath, this.ledger);
  }

  /**
   * 定期缓存清理（默认 10 分钟节流，force=true 时立即执行）：
   * 1) 回收超时未回写的僵尸 running 记录
   * 2) 清理超过 ledgerRetentionDays 天的已结束记录
   * 3) 裁剪超出 maxLedgerEntries 的旧记录
   * 4) 清理超过 3 天的 .corrupt-* 备份与超过 1 小时的孤儿 .tmp 文件
   */
  pruneCache({ activeTaskIds = [], force = false, nowMs = Date.now() } = {}) {
    const PRUNE_INTERVAL_MS = 10 * 60 * 1000;
    if (!force && nowMs - this.lastPruneAt < PRUNE_INTERVAL_MS) {
      return this.lastPruneSummary || {
        prunedExpired: 0,
        archivedStaleRunning: 0,
        trimmedOverflow: 0,
        removedFiles: 0,
        remaining: this.ledger?.tasks?.length || 0,
      };
    }

    this.lastPruneAt = nowMs;
    const cfg = this.getConfig();
    this.ledger = this.loadLedger();

    const activeSet = new Set(Array.isArray(activeTaskIds) ? activeTaskIds : []);
    const staleThresholdMs = Math.max((cfg.taskTimeoutMs || 120000) * 2, 15 * 60 * 1000);
    const retentionMs = (cfg.ledgerRetentionDays || 7) * 24 * 60 * 60 * 1000;
    const maxEntries = cfg.maxLedgerEntries || 100;

    let archivedStaleRunning = 0;
    let prunedExpired = 0;
    let dirty = false;

    const nextTasks = [];
    for (const rawTask of this.ledger.tasks) {
      let task = rawTask;
      const tsMs = Date.parse(task.updatedAt || task.createdAt || '') || nowMs;
      const ageMs = Math.max(0, nowMs - tsMs);

      // 1) 僵尸 running 自动归档
      if (task.status === 'running' && !activeSet.has(task.id) && ageMs > staleThresholdMs) {
        task = {
          ...task,
          status: 'cancelled',
          completedAt: new Date(nowMs).toISOString(),
          updatedAt: new Date(nowMs).toISOString(),
          summary: task.summary || '超时未回写，已由定期缓存清理自动归档',
          error: task.error || '任务进程已退出或未收到完成回写',
        };
        archivedStaleRunning++;
        dirty = true;
      }

      // 2) TTL 过期清理（仅清理已结束记录）
      if (task.status !== 'running' && ageMs > retentionMs) {
        prunedExpired++;
        dirty = true;
        continue;
      }

      nextTasks.push(task);
    }

    // 3) 上限裁剪
    let trimmedOverflow = 0;
    if (nextTasks.length > maxEntries) {
      trimmedOverflow = nextTasks.length - maxEntries;
      nextTasks.length = maxEntries;
      dirty = true;
    }

    if (dirty) {
      this.ledger.tasks = nextTasks;
      atomicWriteJson(this.ledgerPath, this.ledger);
    }

    // 4) 磁盘残留临时/损坏文件清理
    let removedFiles = 0;
    try {
      if (fs.existsSync(this.dataDir)) {
        const files = fs.readdirSync(this.dataDir);
        const corruptMaxAge = 3 * 24 * 60 * 60 * 1000;
        const tmpMaxAge = 60 * 60 * 1000;
        for (const f of files) {
          const isCorrupt = f.includes('.corrupt-');
          const isTmp = f.endsWith('.tmp');
          if (!isCorrupt && !isTmp) continue;
          const full = path.join(this.dataDir, f);
          try {
            const st = fs.statSync(full);
            const fAge = nowMs - st.mtimeMs;
            if ((isCorrupt && fAge > corruptMaxAge) || (isTmp && fAge > tmpMaxAge)) {
              fs.unlinkSync(full);
              removedFiles++;
            }
          } catch {
            // ignore single file errors
          }
        }
      }
    } catch {
      // ignore dir scan errors
    }

    this.lastPruneSummary = {
      prunedAt: new Date(nowMs).toISOString(),
      prunedExpired,
      archivedStaleRunning,
      trimmedOverflow,
      removedFiles,
      remaining: this.ledger.tasks.length,
    };
    return this.lastPruneSummary;
  }

  createTaskRecord(entry) {
    const ws = normalizeWorkspacePath(entry.workspacePath || entry.cwd || '');
    const record = {
      id: entry.id || `tsk_${crypto.randomBytes(4).toString('hex')}`,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      completedAt: null,
      batchId: entry.batchId || null,
      engine: entry.engine,
      workerType: entry.workerType, // 'little_gemini' | 'fat_fish' | 'monarch_peer' | 'astra_dragon' | 'claude_reviewer'
      model: entry.model || 'unknown',
      title: entry.title || '未命名任务',
      prompt: String(entry.prompt || '').slice(0, 2000),
      cwd: entry.cwd || ws.workspacePath || '',
      workspacePath: ws.workspacePath,
      workspaceKey: ws.workspaceKey,
      workspaceName: ws.workspaceName,
      sessionId: String(entry.sessionId || '').trim(),
      permissionMode: entry.permissionMode || 'read_only',
      status: entry.status || 'running',
      durationMs: entry.durationMs ?? null,
      usage: entry.usage || null,
      summary: entry.summary || '',
      resultPreview: entry.resultPreview || '',
      diffSummary: entry.diffSummary || '',
      error: entry.error || '',
    };

    this.ledger = this.loadLedger();
    this.ledger.tasks.unshift(record);
    this.saveLedger();
    return record;
  }

  updateTaskRecord(id, patch) {
    this.ledger = this.loadLedger();
    const idx = this.ledger.tasks.findIndex((t) => t.id === id);
    if (idx === -1) return null;
    const prev = this.ledger.tasks[idx];
    const nextPatch = { ...patch };
    if (patch.workspacePath || patch.cwd) {
      const ws = normalizeWorkspacePath(patch.workspacePath || patch.cwd);
      if (ws.workspaceKey) {
        nextPatch.workspacePath = ws.workspacePath;
        nextPatch.workspaceKey = ws.workspaceKey;
        nextPatch.workspaceName = ws.workspaceName;
      }
    }
    const next = {
      ...prev,
      ...nextPatch,
      updatedAt: new Date().toISOString(),
    };
    this.ledger.tasks[idx] = next;
    this.saveLedger();
    return next;
  }

  filterTasksByScope(tasks, { scope = 'all', workspaceKey = '', sessionId = '' } = {}) {
    if (scope === 'session' && sessionId) {
      return tasks.filter((t) => t.sessionId === sessionId);
    }
    if (scope === 'workspace' && workspaceKey) {
      return tasks.filter((t) => t.workspaceKey === workspaceKey);
    }
    return tasks;
  }

  listTasks({
    limit = 50,
    engine = 'all',
    status = 'all',
    scope = 'all',
    workspaceKey = '',
    sessionId = '',
  } = {}) {
    this.ledger = this.loadLedger();
    let tasks = this.filterTasksByScope(this.ledger.tasks, { scope, workspaceKey, sessionId });
    if (engine && engine !== 'all') {
      tasks = tasks.filter((t) => t.engine === engine || t.workerType === engine);
    }
    if (status && status !== 'all') {
      tasks = tasks.filter((t) => t.status === status);
    }
    return tasks.slice(0, limit);
  }

  listWorkspaces() {
    this.ledger = this.loadLedger();
    const map = new Map();
    for (const t of this.ledger.tasks) {
      if (!t.workspaceKey) continue;
      const existing = map.get(t.workspaceKey);
      if (!existing) {
        map.set(t.workspaceKey, {
          workspaceKey: t.workspaceKey,
          workspacePath: t.workspacePath,
          workspaceName: t.workspaceName || path.basename(t.workspacePath),
          count: 1,
          latestAt: t.updatedAt || t.createdAt,
        });
      } else {
        existing.count += 1;
      }
    }
    return Array.from(map.values());
  }

  clearHistory({ keepRunning = true, scope = 'all', workspaceKey = '', sessionId = '' } = {}) {
    this.ledger = this.loadLedger();
    const inTargetScope = (t) => {
      if (scope === 'session' && sessionId) return t.sessionId === sessionId;
      if (scope === 'workspace' && workspaceKey) return t.workspaceKey === workspaceKey;
      return true;
    };

    let removed = 0;
    this.ledger.tasks = this.ledger.tasks.filter((t) => {
      if (!inTargetScope(t)) return true;
      if (keepRunning && t.status === 'running') return true;
      removed++;
      return false;
    });
    this.saveLedger();
    return { removed, remaining: this.ledger.tasks.length };
  }

  getStats({ scope = 'all', workspaceKey = '', sessionId = '' } = {}) {
    this.ledger = this.loadLedger();
    const tasks = this.filterTasksByScope(this.ledger.tasks, { scope, workspaceKey, sessionId });
    const total = tasks.length;
    const running = tasks.filter((t) => t.status === 'running').length;
    const completed = tasks.filter((t) => t.status === 'completed').length;
    const failed = tasks.filter((t) => t.status === 'failed').length;
    const cancelled = tasks.filter((t) => t.status === 'cancelled').length;

    const geminiCount = tasks.filter(
      (t) => t.workerType === 'little_gemini' || (t.engine === 'gemini_native' && t.workerType !== 'monarch_peer')
    ).length;
    const deepseekCount = tasks.filter(
      (t) => t.workerType === 'fat_fish' || t.engine?.startsWith('deepseek')
    ).length;
    const monarchPeerCount = tasks.filter((t) => t.workerType === 'monarch_peer').length;
    const astraCount = tasks.filter(
      (t) => t.workerType === 'astra_dragon' || t.engine === 'codex_cli'
    ).length;
    const claudeCount = tasks.filter(
      (t) => t.workerType === 'claude_reviewer' || t.engine === 'agy_claude'
    ).length;

    const finished = tasks.filter((t) => t.status === 'completed' || t.status === 'failed');
    const successRate = finished.length > 0 ? Math.round((completed / finished.length) * 100) : 100;

    const timed = tasks.filter((t) => typeof t.durationMs === 'number' && t.durationMs > 0);
    const avgDurationMs =
      timed.length > 0
        ? Math.round(timed.reduce((sum, t) => sum + t.durationMs, 0) / timed.length)
        : 0;

    const sumTokens = (predicate) =>
      tasks
        .filter((t) => predicate(t) && t.usage)
        .reduce(
          (acc, t) => {
            acc.input += Number(t.usage.inputTokens || 0);
            acc.output += Number(t.usage.outputTokens || 0);
            acc.thinking += Number(t.usage.thinkingTokens || 0);
            acc.cacheRead += Number(t.usage.cacheReadTokens || 0);
            return acc;
          },
          { input: 0, output: 0, thinking: 0, cacheRead: 0 }
        );

    const deepseekTokens = sumTokens((t) => t.workerType === 'fat_fish');
    const astraTokens = sumTokens((t) => t.workerType === 'astra_dragon');
    const claudeTokens = sumTokens((t) => t.workerType === 'claude_reviewer');

    return {
      total,
      running,
      completed,
      failed,
      cancelled,
      successRate,
      avgDurationMs,
      byWorker: {
        little_gemini: geminiCount,
        fat_fish: deepseekCount,
        monarch_peer: monarchPeerCount,
        astra_dragon: astraCount,
        claude_reviewer: claudeCount,
      },
      deepseekTokens,
      astraTokens,
      claudeTokens,
    };
  }
}

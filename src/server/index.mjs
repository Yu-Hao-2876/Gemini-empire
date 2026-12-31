import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { Store, GEMINI_SUBAGENT_TIERS, normalizeWorkspacePath } from './store.mjs';
import { recommendRoute } from './router.mjs';
import { TaskRunner } from './runner.mjs';
import { resolveDeepSeekApiConfig } from './adapters/deepseek-api.mjs';
import { ALLOWED_AGY_CLAUDE_MODELS } from './adapters/agy-claude.mjs';
import { readCodexPublicMeta, listCodexAvailableModels } from './adapters/codex-cli.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// 兼容源码直跑 (src/server/index.mjs) 与打包产物直跑 (server/mcp-server.mjs)
const PLUGIN_ROOT =
  process.env.GEMINI_EMPIRE_PLUGIN_ROOT ||
  (fs.existsSync(path.resolve(__dirname, '..', 'plugin.json'))
    ? path.resolve(__dirname, '..')
    : path.resolve(__dirname, '..', '..'));

const DASHBOARD_URI = 'ui://gemini-empire/dashboard.html';
const SERVER_SESSION_ID = `ses_${crypto.randomBytes(4).toString('hex')}`;

const store = new Store();
const runner = new TaskRunner(store);

let cachedHealth = null; // deepseek 健康状态（兼容旧字段）
let cachedChannelsHealth = { deepseek: null, astra: null, claude: null };
const EMPTY_WORKSPACE = { workspacePath: '', workspaceKey: '', workspaceName: '' };
const PLUGIN_ROOT_KEY = normalizeWorkspacePath(PLUGIN_ROOT).workspaceKey;

function resolveInitialWorkspace() {
  const cwdWs = normalizeWorkspacePath(process.cwd());
  // 宿主拉起全局 MCP Server 时 cwd 常指向插件自身目录，不将其误判为用户的活跃项目
  if (cwdWs.workspaceKey && cwdWs.workspaceKey !== PLUGIN_ROOT_KEY) {
    return cwdWs;
  }
  const knownWorkspaces = store.listWorkspaces();
  if (knownWorkspaces.length > 0) {
    const latest = [...knownWorkspaces].sort(
      (a, b) => Date.parse(b.latestAt || '') - Date.parse(a.latestAt || '')
    )[0];
    if (latest?.workspaceKey) {
      return {
        workspacePath: latest.workspacePath || '',
        workspaceKey: latest.workspaceKey,
        workspaceName: latest.workspaceName || '',
      };
    }
  }
  return { ...EMPTY_WORKSPACE };
}

let activeWorkspace = resolveInitialWorkspace();
let activeSessionId = SERVER_SESSION_ID;

function touchScopeContext({ cwd, workspacePath, sessionId } = {}) {
  const candidateWs = workspacePath || cwd;
  if (candidateWs && String(candidateWs).trim()) {
    const ws = normalizeWorkspacePath(candidateWs);
    if (ws.workspaceKey && ws.workspaceKey !== PLUGIN_ROOT_KEY) {
      activeWorkspace = ws;
    }
  }
  if (sessionId && String(sessionId).trim()) {
    activeSessionId = String(sessionId).trim();
  }
  return {
    workspacePath: activeWorkspace.workspacePath,
    workspaceKey: activeWorkspace.workspaceKey,
    workspaceName: activeWorkspace.workspaceName,
    sessionId: activeSessionId,
  };
}

function buildDashboardState({ limit = 60, scope, workspaceKey } = {}) {
  const config = store.getConfig();
  const activeTaskIds = runner.getActiveTaskIds();
  // 定期轻量维护（内部自带 10 分钟节流，零常驻定时器）
  const cacheSummary = store.pruneCache({ activeTaskIds });
  const workspaces = store.listWorkspaces();

  const requestedScope = ['workspace', 'session', 'all'].includes(scope)
    ? scope
    : config.defaultStreamScope || 'workspace';

  let selectedWsObj = activeWorkspace;
  if (workspaceKey) {
    const matched = workspaces.find((w) => w.workspaceKey === workspaceKey);
    if (matched) {
      selectedWsObj = {
        workspacePath: matched.workspacePath,
        workspaceKey: matched.workspaceKey,
        workspaceName: matched.workspaceName,
      };
    } else {
      selectedWsObj = {
        workspacePath: activeWorkspace.workspaceKey === workspaceKey ? activeWorkspace.workspacePath : '',
        workspaceKey,
        workspaceName: activeWorkspace.workspaceKey === workspaceKey ? activeWorkspace.workspaceName : workspaceKey,
      };
    }
  }

  const effectiveWorkspaceKey = selectedWsObj.workspaceKey || '';
  const workspaceFallbackToAll = requestedScope === 'workspace' && !effectiveWorkspaceKey;
  const queryScope = workspaceFallbackToAll ? 'all' : requestedScope;

  const stats = store.getStats({
    scope: queryScope,
    workspaceKey: effectiveWorkspaceKey,
    sessionId: activeSessionId,
  });
  const globalStats = store.getStats({ scope: 'all' });
  const tasks = store.listTasks({
    limit,
    scope: queryScope,
    workspaceKey: effectiveWorkspaceKey,
    sessionId: activeSessionId,
  });
  const apiResolved = resolveDeepSeekApiConfig(store);
  const secretsSummary = store.getSafeSecretsSummary();
  const astraMeta = readCodexPublicMeta();
  const astraModels = listCodexAvailableModels();

  const latestTaskSig = tasks[0] ? `${tasks[0].id}:${tasks[0].status}:${tasks[0].updatedAt}` : 'empty';
  const astraSig = cachedChannelsHealth.astra
    ? `${cachedChannelsHealth.astra.ok ? 1 : 0}:${cachedChannelsHealth.astra.model || ''}:${cachedChannelsHealth.astra.reasoningEffort || ''}`
    : 'none';
  const claudeSig = cachedChannelsHealth.claude
    ? `${cachedChannelsHealth.claude.ok ? 1 : 0}:${cachedChannelsHealth.claude.quota?.claudeWeeklyPct ?? ''}`
    : 'none';

  const revision = [
    config.routingMode,
    config.geminiSubagentTier,
    config.deepseekEngine,
    config.allowControlledEdit ? 1 : 0,
    config.maxConcurrency,
    config.taskTimeoutMs,
    config.maxTurns,
    config.deepseekModelOverride || '',
    config.astraModelOverride || '',
    config.astraReasoningEffort || '',
    config.claudeModel || '',
    config.claudeAutoCleanSession ? 1 : 0,
    config.allowClaudeFrontendEdit !== false ? 1 : 0,
    config.defaultStreamScope || 'workspace',
    config.ledgerRetentionDays || 7,
    config.maxLedgerEntries || 100,
    requestedScope,
    queryScope,
    effectiveWorkspaceKey,
    workspaces.length,
    activeSessionId,
    stats.total,
    stats.running,
    stats.completed,
    stats.failed,
    globalStats.total,
    activeTaskIds.join(','),
    latestTaskSig,
    apiResolved.source,
    apiResolved.maskedKey,
    cachedHealth ? `${cachedHealth.ok ? 1 : 0}:${cachedHealth.version || ''}` : 'none',
    astraMeta.model || '',
    astraModels.join(','),
    astraSig,
    claudeSig,
  ].join('|');

  return {
    generatedAt: new Date().toISOString(),
    revision,
    config,
    geminiTiers: Object.values(GEMINI_SUBAGENT_TIERS),
    claudeModels: ALLOWED_AGY_CLAUDE_MODELS,
    astraMeta,
    astraModels,
    scopeInfo: {
      scope: requestedScope,
      queryScope,
      workspaceFallbackToAll,
      workspaceKey: effectiveWorkspaceKey,
      workspacePath: selectedWsObj.workspacePath,
      workspaceName: selectedWsObj.workspaceName,
      activeWorkspaceKey: activeWorkspace.workspaceKey,
      activeWorkspaceName: activeWorkspace.workspaceName,
      sessionId: activeSessionId,
      workspaces,
    },
    stats,
    globalTotal: globalStats.total,
    cacheSummary,
    activeTaskIds,
    health: cachedHealth,
    channelsHealth: cachedChannelsHealth,
    apiCredentials: {
      configured: apiResolved.configured,
      source: apiResolved.source,
      maskedKey: apiResolved.maskedKey,
      effectiveBaseUrl: apiResolved.baseUrl,
      effectiveModel: apiResolved.defaultModel,
      savedInPanel: secretsSummary.hasSavedKey,
      savedBaseUrl: secretsSummary.baseUrl,
      savedModel: secretsSummary.model,
    },
    tasks,
  };
}

function loadDashboardHtml() {
  const htmlPath =
    process.env.GEMINI_EMPIRE_DASHBOARD_HTML ||
    path.join(PLUGIN_ROOT, 'ui', 'dist', 'dashboard.html');
  if (fs.existsSync(htmlPath)) {
    return fs.readFileSync(htmlPath, 'utf8');
  }
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>猫猫帝国控制台</title></head><body style="font-family:system-ui;padding:24px;"><h3>猫猫帝国控制台尚未构建</h3><p>请运行 <code>npm run build</code> 生成 <code>ui/dist/dashboard.html</code>。</p></body></html>`;
}

function formatDuration(ms) {
  if (!ms || ms <= 0) return '—';
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatWorkerTaskResultText(res, title, { icon, label, heading }) {
  if (!res.ok) {
    return `❌ ${label}任务执行失败（${title}）\n- 任务 ID: ${res.taskId || 'N/A'}\n- 错误原因: ${res.error}`;
  }
  const u = res.usage || {};
  const tokenInfo = res.usage
    ? `Input ${u.inputTokens || 0} / Output ${u.outputTokens || 0} / Thinking ${u.thinkingTokens || 0}`
    : 'N/A';

  const lines = [
    `${icon} ${label}已完成任务：${title}`,
    `- 任务 ID: ${res.taskId} | 模型: ${res.model} | 耗时: ${formatDuration(res.durationMs)} | Tokens: ${tokenInfo}`,
  ];

  if (res.sessionCleaned) {
    lines.push('- 临时会话清理: ✅ 已自动清理临时 CLI 对话记录');
  }
  if (res.permissionDenials && res.permissionDenials.length > 0) {
    lines.push(`- 沙箱拦截写操作次数: ${res.permissionDenials.length}（已按只读策略拦截）`);
  }

  lines.push('', `### ${heading}`, res.text || '（无输出内容）');

  if (res.diffSummary) {
    lines.push('', '### 受控编辑变更摘要（请君主复核）', '```text', res.diffSummary, '```');
  }

  return lines.join('\n');
}

const server = new McpServer({
  name: 'gemini-empire',
  version: '1.3.0',
});

// 1. 注册可视化控制台 UI 资源
server.registerResource(
  'gemini-empire-dashboard',
  DASHBOARD_URI,
  {
    title: '猫猫帝国 · Gemini 多智能体控制台',
    description:
      '实时查看基米奶君主、小基米奶（Gemini）、大肥鱼（DeepSeek）、龙娘 Astra（Codex 秘密武器）与 Claude 娘（AGY 前端主攻/二审）任务分发状态与缓存清理',
    mimeType: 'text/html;profile=mcp-app',
    _meta: {
      ui: {
        prefersBorder: false,
      },
    },
  },
  async () => ({
    contents: [
      {
        uri: DASHBOARD_URI,
        mimeType: 'text/html;profile=mcp-app',
        text: loadDashboardHtml(),
      },
    ],
  })
);

// 2. 打开/刷新可视化控制台
server.registerTool(
  'open_router_dashboard',
  {
    title: '猫猫帝国控制台',
    description:
      '打开或刷新猫猫帝国（Gemini Empire）多智能体可视化控制面板，展示基米奶君主、小基米奶、大肥鱼、龙娘 Astra 与 Claude 娘的任务分发状态、实时队列、项目隔离视图与路由开关。',
    inputSchema: {
      limit: z.number().int().min(10).max(200).optional().describe('加载的历史任务条数，默认 60'),
      cwd: z.string().optional().describe('可选：当前工作区目录路径，用于锁定“当前项目”奏折视图'),
    },
    _meta: {
      ui: {
        resourceUri: DASHBOARD_URI,
      },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: '猫猫帝国控制台' },
          { type: 'global', title: '猫猫帝国' },
        ],
      },
    },
  },
  async ({ limit, cwd } = {}) => {
    if (cwd) touchScopeContext({ cwd });
    cachedChannelsHealth = await runner.checkAllHealth();
    cachedHealth = cachedChannelsHealth.deepseek;
    const state = buildDashboardState({ limit: limit || 60 });
    const s = state.stats;
    const astraH = cachedChannelsHealth.astra;
    const claudeH = cachedChannelsHealth.claude;
    const claudeQuotaTxt =
      claudeH?.quota?.claudeWeeklyPct != null
        ? ` (周余 ${claudeH.quota.claudeWeeklyPct}% / 5h余 ${claudeH.quota.claudeFiveHourPct ?? '?'}%)`
        : '';

    const summary = [
      `👑 猫猫帝国控制台已就绪（视图: ${state.scopeInfo.scope} · 项目: ${state.scopeInfo.workspaceName || '全部'}）`,
      `- 当前路由模式: ${state.config.routingMode} | 本家档位: ${state.config.geminiSubagentTier} | 并发上限: ${state.config.maxConcurrency}`,
      `- 当前视图战绩: 总计 ${s.total}（运行中 ${s.running} / 成功率 ${s.successRate}%）`,
      `- 成员计数: 小基米奶 ${s.byWorker.little_gemini} | 大肥鱼 ${s.byWorker.fat_fish} | 龙娘 ${s.byWorker.astra_dragon} | Claude娘 ${s.byWorker.claude_reviewer} | 同级复核 ${s.byWorker.monarch_peer}`,
      `- 大肥鱼 (${state.config.deepseekEngine}): ${cachedHealth?.ok ? `✅ 在线 (${cachedHealth.version})` : `⚠️ ${cachedHealth?.message || '尚未配置 API 凭证'}`}`,
      `- 龙娘 Astra (Codex · 秘密武器): ${astraH?.ok ? `✅ 就绪 (${astraH.model || astraH.version})` : `⚠️ ${astraH?.message || '未检测到 Codex CLI'}`}`,
      `- Claude 娘 (AGY · 前端主攻/二审): ${claudeH?.ok ? `✅ 就绪 (${claudeH.model})${claudeQuotaTxt}` : `⚠️ ${claudeH?.message || '未检测到 AGY CLI'}`}`,
    ].join('\n');

    return {
      content: [{ type: 'text', text: summary }],
      structuredContent: state,
    };
  }
);

// 3. 查询当前路由状态与建议
server.registerTool(
  'router_get_status',
  {
    title: '获取多智能体路由状态与建议',
    description:
      '查询猫猫帝国当前路由模式、统计数据，并针对指定任务类型给出最优派发目标建议（小基米奶 Gemini / 大肥鱼 DeepSeek / Claude 娘前端主攻与二审 / 龙娘 Astra 秘密武器 / 君主同级）。',
    inputSchema: {
      taskKind: z
        .enum([
          'quick_lookup',
          'read_analyze',
          'batch_research',
          'local_edit_and_test',
          'modular_dev',
          'code_review_or_edit',
          'extreme_dev_or_modeling',
          'frontend_dev',
          'secondary_review_or_refine',
        ])
        .optional()
        .describe('即将执行的任务类型'),
      batchSize: z.number().int().min(1).max(50).optional().describe('子任务数量，默认为 1'),
      quotaPressure: z
        .enum(['normal', 'high', 'exhausted'])
        .optional()
        .describe('当前感知到的本家额度压力（normal/high/exhausted）'),
    },
  },
  async ({ taskKind = 'read_analyze', batchSize = 1, quotaPressure = 'normal' } = {}) => {
    const config = store.getConfig();
    const stats = store.getStats({
      scope: config.defaultStreamScope || 'workspace',
      workspaceKey: activeWorkspace.workspaceKey,
      sessionId: activeSessionId,
    });
    const apiResolved = resolveDeepSeekApiConfig(store);
    const recommendation = recommendRoute({
      config,
      taskKind,
      batchSize,
      quotaPressure,
      hasByokConfigured: apiResolved.configured,
      hasCodexAvailable: cachedChannelsHealth.astra ? cachedChannelsHealth.astra.ok : true,
      hasClaudeAvailable: cachedChannelsHealth.claude ? cachedChannelsHealth.claude.ok : true,
    });
    const payload = { config, stats, recommendation };

    const text = [
      `🧭 路由建议：${recommendation.workerLabel}`,
      `- 推荐方式: ${recommendation.recommendedTool}`,
      `- 权限边界: ${recommendation.permissionMode}`,
      `- 决策依据: ${recommendation.reason}`,
      `- 当前模式: ${config.routingMode} | 当前项目分发 ${stats.total} 次（小基米奶 ${stats.byWorker.little_gemini} / 大肥鱼 ${stats.byWorker.fat_fish} / 龙娘 ${stats.byWorker.astra_dragon} / Claude娘 ${stats.byWorker.claude_reviewer}）`,
    ].join('\n');

    return {
      content: [{ type: 'text', text }],
      structuredContent: payload,
    };
  }
);

// 4. 更新路由策略配置
server.registerTool(
  'router_set_policy',
  {
    title: '调整多智能体路由策略',
    description:
      '修改猫猫帝国路由模式、本家档位、大肥鱼/龙娘/Claude 娘参数、安全锁、默认视图作用域或缓存保留天数。',
    inputSchema: {
      routingMode: z.enum(['auto', 'gemini_first', 'eco_deepseek']).optional(),
      geminiSubagentTier: z
        .enum(['helium', 'hydrogen', 'flash_lite', 'carbon', 'pro', 'monarch_inherit'])
        .optional(),
      defaultPermissionMode: z.enum(['read_only', 'controlled_edit']).optional(),
      allowControlledEdit: z.boolean().optional(),
      maxConcurrency: z.number().int().min(1).max(8).optional(),
      taskTimeoutMs: z.number().int().min(15000).max(600000).optional(),
      maxTurns: z.number().int().min(1).max(20).optional(),
      deepseekEngine: z.enum(['deepseek-api', 'claude-cli', 'dsh']).optional(),
      deepseekModelOverride: z.string().optional(),
      astraModelOverride: z.string().optional(),
      astraReasoningEffort: z.enum(['low', 'medium', 'high', 'xhigh']).optional(),
      astraTimeoutMs: z.number().int().min(30000).max(600000).optional(),
      claudeModel: z.enum(ALLOWED_AGY_CLAUDE_MODELS).optional(),
      claudeTimeoutMs: z.number().int().min(30000).max(600000).optional(),
      claudeAutoCleanSession: z.boolean().optional(),
      allowClaudeFrontendEdit: z.boolean().optional(),
      defaultStreamScope: z.enum(['workspace', 'session', 'all']).optional(),
      ledgerRetentionDays: z.number().int().min(1).max(90).optional(),
      maxLedgerEntries: z.number().int().min(20).max(500).optional(),
      quotaPolicy: z
        .object({
          enabled: z.boolean().optional(),
          switchToDeepSeekBelowPct: z.number().min(0).max(100).optional(),
          maxGeminiSubagentsPerSession: z.number().int().min(0).max(500).optional(),
        })
        .optional(),
    },
  },
  async (args = {}) => {
    const updated = store.updateConfig(args);
    if (
      cachedChannelsHealth.astra &&
      (Object.prototype.hasOwnProperty.call(args, 'astraModelOverride') ||
        Object.prototype.hasOwnProperty.call(args, 'astraReasoningEffort'))
    ) {
      const meta = readCodexPublicMeta();
      cachedChannelsHealth.astra = {
        ...cachedChannelsHealth.astra,
        model: updated.astraModelOverride || meta.model || 'codex-default',
        reasoningEffort: updated.astraReasoningEffort || meta.reasoningEffort || 'high',
      };
    }
    const effectiveAstraLabel = updated.astraModelOverride || `跟随Codex(${readCodexPublicMeta().model || '默认'})`;
    return {
      content: [
        {
          type: 'text',
          text: `✅ 猫猫帝国律法已更新：模式=${updated.routingMode}，本家档位=${updated.geminiSubagentTier}，龙娘模型=${effectiveAstraLabel}，Claude模型=${updated.claudeModel}（前端编辑=${updated.allowClaudeFrontendEdit !== false ? '已放行' : '仅只读'}），全局受控编辑锁=${updated.allowControlledEdit ? '已放行' : '已锁定(仅只读)'}，奏折默认视图=${updated.defaultStreamScope}（保留 ${updated.ledgerRetentionDays} 天 / ${updated.maxLedgerEntries} 条）。`,
        },
      ],
      structuredContent: { config: updated },
    };
  }
);

// 5. 派发单个任务给大肥鱼
server.registerTool(
  'delegate_deepseek',
  {
    title: '派发任务给大肥鱼 (DeepSeek)',
    description:
      '将单个独立的阅读、代码检索、推理分析或修改建议任务派发给大肥鱼（DeepSeek，使用用户自配 API Key / Claude CLI / dsh）。默认严格运行在只读沙箱（read_only）下，只返回分析与修改建议，由主智能体或同级高配模型最终审阅改写。',
    inputSchema: {
      title: z.string().min(1).max(120).describe('简短任务标题'),
      prompt: z.string().min(1).describe('明确的任务描述、需要阅读的文件/目录与期望输出格式'),
      cwd: z.string().optional().describe('工作区目录绝对路径'),
      sessionId: z.string().optional().describe('可选：当前对话/会话标识'),
      files: z
        .array(z.string())
        .max(10)
        .optional()
        .describe('可选：使用 deepseek-api 直连通道时安全只读附带的相对或绝对文件路径'),
      engine: z
        .enum(['deepseek-api', 'claude-cli', 'dsh'])
        .optional()
        .describe('可选：单次覆盖大肥鱼引擎'),
      permissionMode: z
        .enum(['read_only', 'controlled_edit'])
        .optional()
        .describe('默认 read_only（严禁写文件）'),
      maxTurns: z.number().int().min(1).max(20).optional().describe('最大思考/工具轮次，默认 6'),
      timeoutMs: z.number().int().min(15000).max(600000).optional().describe('超时时间（毫秒）'),
    },
  },
  async ({ title, prompt, cwd, sessionId, files, engine, permissionMode, maxTurns, timeoutMs }) => {
    const scopeCtx = touchScopeContext({ cwd, sessionId });
    try {
      const res = await runner.runDeepSeekTask({
        title,
        prompt,
        cwd: cwd || scopeCtx.workspacePath,
        workspacePath: scopeCtx.workspacePath,
        sessionId: scopeCtx.sessionId,
        files,
        engine,
        permissionMode,
        maxTurns,
        timeoutMs,
      });
      return {
        content: [
          {
            type: 'text',
            text: formatWorkerTaskResultText(res, title, {
              icon: '🐋',
              label: '大肥鱼',
              heading: '大肥鱼回报（分析与修改建议）',
            }),
          },
        ],
        structuredContent: res,
        isError: !res.ok,
      };
    } catch (err) {
      return {
        content: [{ type: 'text', text: `⚠️ 派发被策略拦截：${err.message}` }],
        isError: true,
      };
    }
  }
);

// 6. 并行扇出批处理
server.registerTool(
  'delegate_deepseek_batch',
  {
    title: '并行扇出批量派发给大肥鱼 (DeepSeek Batch)',
    description:
      '一次将多个独立的只读阅读/分析/审查任务并行扇出给大肥鱼执行（带并发控制与失败隔离），完成后统一汇总各子任务的修改建议，供主智能体审阅落盘。',
    inputSchema: {
      tasks: z
        .array(
          z.object({
            title: z.string().min(1).max(120).describe('子任务标题'),
            prompt: z.string().min(1).describe('子任务指令'),
            cwd: z.string().optional().describe('可选，覆盖默认工作区路径'),
            files: z.array(z.string()).max(10).optional().describe('可选，deepseek-api 附带只读文件'),
          })
        )
        .min(1)
        .max(12)
        .describe('要并行执行的子任务列表（1~12 项）'),
      cwd: z.string().optional().describe('默认工作区绝对路径'),
      sessionId: z.string().optional().describe('可选：当前对话/会话标识'),
      engine: z.enum(['deepseek-api', 'claude-cli', 'dsh']).optional().describe('可选，覆盖批次引擎'),
      concurrency: z.number().int().min(1).max(6).optional().describe('并发数上限'),
      timeoutMs: z.number().int().min(15000).max(600000).optional().describe('单个子任务超时（毫秒）'),
      maxTurns: z.number().int().min(1).max(15).optional().describe('单个子任务最大轮次'),
    },
  },
  async ({ tasks, cwd, sessionId, engine, concurrency, timeoutMs, maxTurns }) => {
    const scopeCtx = touchScopeContext({ cwd, sessionId });
    const batch = await runner.runDeepSeekBatch({
      tasks,
      cwd: cwd || scopeCtx.workspacePath,
      workspacePath: scopeCtx.workspacePath,
      sessionId: scopeCtx.sessionId,
      engine,
      permissionMode: 'read_only',
      concurrency,
      timeoutMs,
      maxTurns,
    });

    const lines = [
      `🐋 大肥鱼并行扇出汇总（批次 ${batch.batchId}）`,
      `- 总计 ${batch.total} 项 | 成功 ${batch.succeeded} | 失败 ${batch.failed} | 并发度 ${batch.concurrencyUsed}`,
      '',
    ];

    batch.results.forEach((res, idx) => {
      const tTitle = tasks[idx]?.title || `任务 #${idx + 1}`;
      lines.push(`---`, `#### ${idx + 1}. ${tTitle}`);
      if (res && res.ok) {
        lines.push(
          `- 状态: ✅ 成功 | 模型: ${res.model} | 耗时: ${formatDuration(res.durationMs)}`,
          '',
          res.text || '（无输出）',
          ''
        );
      } else {
        lines.push(`- 状态: ❌ 失败 | 原因: ${res?.error || '未知错误'}`, '');
      }
    });

    return {
      content: [{ type: 'text', text: lines.join('\n') }],
      structuredContent: batch,
      isError: batch.succeeded === 0,
    };
  }
);

// 7. 🐉 秘密武器：召唤龙娘 Astra (Codex CLI)
server.registerTool(
  'delegate_astra',
  {
    title: '召唤龙娘 Astra (Codex · 秘密武器)',
    description:
      '【极其高门槛 · 秘密武器】仅在极其复杂的重度开发、物理/数学建模、核心算法攻关或跨子系统硬核排错时调用本地 Codex CLI（默认沿用 ~/.codex/config.toml 所配模型，跳过冗余桌面 MCP 并启用 --ephemeral 零落盘）。常规开发、普通调研与小修小补严禁调用此工具！',
    inputSchema: {
      title: z.string().min(1).max(120).describe('高难度攻坚任务标题'),
      prompt: z.string().min(1).describe('清晰完整的工程/建模背景、目标边界、输入文件与期望交付物'),
      cwd: z.string().optional().describe('工作区目录绝对路径'),
      sessionId: z.string().optional().describe('可选：当前对话/会话标识'),
      permissionMode: z
        .enum(['read_only', 'controlled_edit'])
        .optional()
        .describe('默认 read_only（只读沙箱）；controlled_edit 需先解锁 allowControlledEdit'),
      model: z.string().optional().describe('可选：单次覆盖 Codex 模型名，留空沿用本机 Codex 配置'),
      reasoningEffort: z
        .enum(['low', 'medium', 'high', 'xhigh'])
        .optional()
        .describe('可选：推理强度（默认沿用配置或 high）'),
      timeoutMs: z
        .number()
        .int()
        .min(30000)
        .max(600000)
        .optional()
        .describe('超时时间（毫秒，默认 300000）'),
    },
  },
  async ({ title, prompt, cwd, sessionId, permissionMode, model, reasoningEffort, timeoutMs }) => {
    const scopeCtx = touchScopeContext({ cwd, sessionId });
    try {
      const res = await runner.runAstraTask({
        title,
        prompt,
        cwd: cwd || scopeCtx.workspacePath,
        workspacePath: scopeCtx.workspacePath,
        sessionId: scopeCtx.sessionId,
        permissionMode: permissionMode || 'read_only',
        modelOverride: model || '',
        reasoningEffort: reasoningEffort || '',
        timeoutMs,
      });
      return {
        content: [
          {
            type: 'text',
            text: formatWorkerTaskResultText(res, title, {
              icon: '🐉',
              label: '龙娘 Astra (Codex)',
              heading: '龙娘 Astra 攻坚回报（请君主终审）',
            }),
          },
        ],
        structuredContent: res,
        isError: !res.ok,
      };
    } catch (err) {
      return {
        content: [{ type: 'text', text: `⚠️ 龙娘召唤被策略拦截：${err.message}` }],
        isError: true,
      };
    }
  }
);

// 8. 📖 前端主攻与二次审核备选：派发任务给 Claude 娘 (AGY CLI 原生额度)
server.registerTool(
  'delegate_claude',
  {
    title: '派发任务给 Claude 娘 (AGY 原生 · 前端主攻/二审)',
    description:
      '调用 Antigravity CLI (agy) 内置的 Claude 5.5 独立额度（默认 claude-opus-5-5-medium），主攻高颜值前端 UI 设计、复杂组件与交互动效精修（默认 controlled_edit 前端受控编辑，完成后自动附带 git diff 摘要供君主验收），同时保留纯方案/代码二次审核（显式传 permissionMode="read_only"）。完成后自动清理临时 CLI 对话。因单次调用带约 40K 全局基线，极小样式微调请优先交给小基米奶。',
    inputSchema: {
      title: z.string().min(1).max(120).describe('前端/审核任务标题'),
      prompt: z.string().min(1).describe('明确的目标页面/组件文件、视觉交互要求或待审核上下文'),
      cwd: z.string().optional().describe('工作区目录绝对路径'),
      sessionId: z.string().optional().describe('可选：当前对话/会话标识'),
      model: z
        .enum(ALLOWED_AGY_CLAUDE_MODELS)
        .optional()
        .describe('可选：指定 Claude 模型（默认 claude-opus-5-5-medium；轻量任务可选 claude-sonnet-5-5-medium）'),
      permissionMode: z
        .enum(['read_only', 'controlled_edit'])
        .optional()
        .describe('默认 controlled_edit（前端受控编辑 accept-edits）；纯二审/挑刺显式传 read_only（plan 只读）'),
      timeoutMs: z
        .number()
        .int()
        .min(30000)
        .max(600000)
        .optional()
        .describe('超时时间（毫秒，默认 180000）'),
    },
  },
  async ({ title, prompt, cwd, sessionId, model, permissionMode, timeoutMs }) => {
    const scopeCtx = touchScopeContext({ cwd, sessionId });
    const effectivePerm = permissionMode || 'controlled_edit';
    try {
      const res = await runner.runClaudeTask({
        title,
        prompt,
        cwd: cwd || scopeCtx.workspacePath,
        workspacePath: scopeCtx.workspacePath,
        sessionId: scopeCtx.sessionId,
        permissionMode: effectivePerm,
        modelOverride: model || '',
        timeoutMs,
      });
      return {
        content: [
          {
            type: 'text',
            text: formatWorkerTaskResultText(res, title, {
              icon: '📖',
              label: 'Claude 娘 (AGY)',
              heading: effectivePerm === 'read_only' ? 'Claude 娘二次审核与细化意见' : 'Claude 娘前端实现汇报（请君主复核并目视验收）',
            }),
          },
        ],
        structuredContent: res,
        isError: !res.ok,
      };
    } catch (err) {
      return {
        content: [{ type: 'text', text: `⚠️ Claude 娘派发被策略拦截：${err.message}` }],
        isError: true,
      };
    }
  }
);

// 9. 记录本家原生子智能体分发
server.registerTool(
  'record_gemini_subagent',
  {
    title: '登记本家 Gemini 子智能体战绩',
    description:
      '当主智能体通过 Antigravity 原生 invoke_subagent 派发任务给本家小基米奶或同级高配复核智能体时，调用此工具同步记入猫猫帝国账本。建议传入 cwd 以便自动归入当前项目奏折流；更新为 completed/failed 时务必在 summary 中填写简明核心结论。',
    inputSchema: {
      title: z.string().min(1).max(120).describe('子任务简短标题'),
      model: z
        .enum(['flash_lite', 'flash', 'inherit', 'pro', 'helium', 'hydrogen', 'carbon', 'neon'])
        .describe('本家原生子智能体所用模型档位'),
      status: z.enum(['running', 'completed', 'failed']).optional().describe('任务状态，默认 completed'),
      cwd: z.string().optional().describe('可选：当前工作区绝对路径（便于按项目隔离奏折流）'),
      sessionId: z.string().optional().describe('可选：当前对话标识'),
      prompt: z.string().max(1000).optional().describe('可选：下达给子智能体的简明任务指令要点'),
      summary: z
        .string()
        .max(1600)
        .optional()
        .describe('完成/失败时请填写 2~5 句简明清晰的核心结论、关键数据或改动/测试结果（切勿只写“已完成”）'),
      durationMs: z.number().int().min(0).optional().describe('大致耗时（毫秒），可选'),
      permissionMode: z.enum(['read_only', 'controlled_edit', 'full']).optional(),
      taskId: z.string().optional().describe('若需更新此前登记为 running 的任务，传入其 taskId'),
    },
  },
  async ({
    title,
    model,
    status = 'completed',
    cwd,
    sessionId,
    prompt = '',
    summary = '',
    durationMs,
    permissionMode = 'read_only',
    taskId,
  }) => {
    const scopeCtx = touchScopeContext({ cwd, sessionId });
    const workerType =
      model === 'inherit' || model === 'pro' || model === 'neon' || model === 'carbon'
        ? 'monarch_peer'
        : 'little_gemini';
    const cleanPrompt = String(prompt || '').trim();
    const cleanSummary = String(summary || '').trim();

    if (taskId) {
      const patch = {
        status,
        completedAt: status !== 'running' ? new Date().toISOString() : null,
        durationMs: durationMs ?? undefined,
      };
      if (cwd) patch.workspacePath = scopeCtx.workspacePath;
      if (cleanPrompt) patch.prompt = cleanPrompt;
      if (cleanSummary) {
        patch.summary = cleanSummary;
        patch.resultPreview = cleanSummary;
      }
      const updated = store.updateTaskRecord(taskId, patch);
      if (updated) {
        return {
          content: [{ type: 'text', text: `🐱 已更新本家子智能体任务记录 (${updated.id} -> ${status})` }],
          structuredContent: { record: updated },
        };
      }
    }

    const modelDisplayMap = {
      helium: 'Gemini Helium (High)',
      hydrogen: 'Gemini Hydrogen (High)',
      flash: 'Gemini Helium / Flash',
      flash_lite: 'Flash-Lite (极速轻量)',
      carbon: 'Gemini Carbon (High)',
      pro: 'Pro (平台高配)',
      neon: 'Gemini Neon (High)',
      inherit: '同主模型等阶 (Neon)',
    };
    const record = store.createTaskRecord({
      engine: 'gemini_native',
      workerType,
      model: modelDisplayMap[model] || `gemini-${model}`,
      title,
      prompt: cleanPrompt,
      cwd: scopeCtx.workspacePath,
      workspacePath: scopeCtx.workspacePath,
      sessionId: scopeCtx.sessionId,
      permissionMode,
      status,
      durationMs: durationMs ?? null,
      summary: cleanSummary,
      resultPreview: cleanSummary,
    });

    if (status !== 'running') {
      store.updateTaskRecord(record.id, { completedAt: new Date().toISOString() });
    }

    return {
      content: [
        {
          type: 'text',
          text: `🐱 已登记本家战绩：${workerType === 'monarch_peer' ? '👑 同级高配复核' : '🐾 小基米奶'} (${model}) - ${title} [${record.id}]`,
        },
      ],
      structuredContent: { record },
    };
  }
);

// 10. App 专用工具（仅可视化面板可见，不向大模型暴露敏感凭证接口）
const APP_ONLY_META = { ui: { visibility: ['app'] } };

server.registerTool(
  'app_get_dashboard_state',
  {
    title: '拉取面板实时状态',
    description: '供控制面板按作用域刷新实时配置、脱敏凭证状态、统计数据与任务流。',
    inputSchema: {
      limit: z.number().int().min(10).max(200).optional(),
      scope: z.enum(['workspace', 'session', 'all']).optional(),
      workspaceKey: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ limit, scope, workspaceKey } = {}) => {
    const state = buildDashboardState({ limit: limit || 60, scope, workspaceKey });
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: state,
    };
  }
);

server.registerTool(
  'app_check_health',
  {
    title: '检测全部外部通道健康度',
    description: '在控制面板中一键并行检测大肥鱼、龙娘 Astra (Codex) 与 Claude 娘 (AGY) 通道状态及配额。',
    inputSchema: {
      scope: z.enum(['workspace', 'session', 'all']).optional(),
      workspaceKey: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ scope, workspaceKey } = {}) => {
    cachedChannelsHealth = await runner.checkAllHealth();
    cachedHealth = cachedChannelsHealth.deepseek;
    const state = buildDashboardState({ limit: 60, scope, workspaceKey });
    return {
      content: [{ type: 'text', text: cachedHealth.ok ? 'online' : 'offline' }],
      structuredContent: {
        health: cachedHealth,
        channelsHealth: cachedChannelsHealth,
        state,
      },
    };
  }
);

server.registerTool(
  'app_save_api_secret',
  {
    title: '保存用户本机 DeepSeek API 凭证 (BYOK)',
    description: '仅限控制面板写入用户本机 secrets.json (0600)，模型不可见，绝不回传明文。',
    inputSchema: {
      apiKey: z.string().optional().describe('用户自己的 DeepSeek API Key（留空表示不修改已存 Key）'),
      baseUrl: z.string().optional().describe('API Base URL，默认 https://api.deepseek.com'),
      model: z.string().optional().describe('默认模型名，如 deepseek-chat / deepseek-reasoner / deepseek-flash'),
    },
    _meta: APP_ONLY_META,
  },
  async ({ apiKey, baseUrl, model } = {}) => {
    store.saveSecrets({ apiKey, baseUrl, model });
    cachedHealth = await runner.checkHealth();
    cachedChannelsHealth.deepseek = cachedHealth;
    return {
      content: [{ type: 'text', text: 'saved' }],
      structuredContent: { state: buildDashboardState({ limit: 60 }) },
    };
  }
);

server.registerTool(
  'app_clear_api_secret',
  {
    title: '清除面板中保存的本机 API 凭证',
    description: '删除本机 secrets.json。',
    inputSchema: {},
    _meta: APP_ONLY_META,
  },
  async () => {
    store.clearSecrets();
    cachedHealth = await runner.checkHealth();
    cachedChannelsHealth.deepseek = cachedHealth;
    return {
      content: [{ type: 'text', text: 'cleared' }],
      structuredContent: { state: buildDashboardState({ limit: 60 }) },
    };
  }
);

server.registerTool(
  'app_cancel_task',
  {
    title: '取消运行中的子任务',
    description: '终止正在运行的外部子进程（大肥鱼 / 龙娘 / Claude 娘）。',
    inputSchema: {
      taskId: z.string().min(1),
    },
    _meta: APP_ONLY_META,
  },
  async ({ taskId }) => {
    const res = runner.cancelTask(taskId);
    return {
      content: [{ type: 'text', text: res.message }],
      structuredContent: { ...res, state: buildDashboardState({ limit: 60 }) },
    };
  }
);

server.registerTool(
  'app_clear_history',
  {
    title: '清空当前作用域或全部历史战绩记录',
    description: '清空已结束的任务账本（保留当前运行中的任务），支持仅清理当前项目/对话或全量清理。',
    inputSchema: {
      scope: z.enum(['workspace', 'session', 'all']).optional(),
      workspaceKey: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ scope = 'workspace', workspaceKey } = {}) => {
    const res = store.clearHistory({
      keepRunning: true,
      scope,
      workspaceKey: workspaceKey || activeWorkspace.workspaceKey,
      sessionId: activeSessionId,
    });
    return {
      content: [
        {
          type: 'text',
          text: `已清理 ${res.removed} 条历史记录，保留 ${res.remaining} 条记录。`,
        },
      ],
      structuredContent: { ...res, state: buildDashboardState({ limit: 60, scope, workspaceKey }) },
    };
  }
);

server.registerTool(
  'app_prune_cache',
  {
    title: '立即执行定期缓存与僵尸任务清理',
    description: '立即回收超时未回写的僵尸 running 记录、清理超过保留期的旧奏折及孤儿临时/损坏文件。',
    inputSchema: {
      scope: z.enum(['workspace', 'session', 'all']).optional(),
      workspaceKey: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ scope, workspaceKey } = {}) => {
    const summary = store.pruneCache({ activeTaskIds: runner.getActiveTaskIds(), force: true });
    return {
      content: [
        {
          type: 'text',
          text: `缓存清理完成：清除过期 ${summary.prunedExpired} 条、归档僵尸任务 ${summary.archivedStaleRunning} 条、清理残留文件 ${summary.removedFiles} 个。`,
        },
      ],
      structuredContent: {
        cacheSummary: summary,
        state: buildDashboardState({ limit: 60, scope, workspaceKey }),
      },
    };
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('[gemini-empire] MCP server fatal error:', err);
  process.exit(1);
});

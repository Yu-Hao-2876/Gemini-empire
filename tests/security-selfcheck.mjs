/**
 * Gemini Empire 插件 · 安全性、BYOK 隔离、新引擎与缓存维护自检测试套件 (v1.2.0)
 * 任何用户下载仓库后可直接运行：node tests/security-selfcheck.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const SANDBOX_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-empire-test-'));

const { Store, maskSecretKey, GEMINI_SUBAGENT_TIERS, normalizeWorkspacePath } = await import(
  `file:///${path.join(REPO_ROOT, 'src', 'server', 'store.mjs').replace(/\\/g, '/')}`
);
const { recommendRoute } = await import(
  `file:///${path.join(REPO_ROOT, 'src', 'server', 'router.mjs').replace(/\\/g, '/')}`
);
const { TaskRunner } = await import(
  `file:///${path.join(REPO_ROOT, 'src', 'server', 'runner.mjs').replace(/\\/g, '/')}`
);
const { buildContextWithFiles, validateApiBaseUrl } = await import(
  `file:///${path.join(REPO_ROOT, 'src', 'server', 'adapters', 'deepseek-api.mjs').replace(/\\/g, '/')}`
);
const { buildCodexExecArgs, parseCodexJsonlOutput, parseCodexCatalogModels } = await import(
  `file:///${path.join(REPO_ROOT, 'src', 'server', 'adapters', 'codex-cli.mjs').replace(/\\/g, '/')}`
);
const { buildAgyClaudeArgs, parseAgyUsageQuota, parseAgyJsonOutput } = await import(
  `file:///${path.join(REPO_ROOT, 'src', 'server', 'adapters', 'agy-claude.mjs').replace(/\\/g, '/')}`
);

const results = [];

async function runCase(id, title, fn) {
  const t0 = Date.now();
  try {
    const detail = await fn();
    results.push({ id, title, passed: true, durationMs: Date.now() - t0, detail });
    console.log(`✅ [${id}] ${title} (${Date.now() - t0}ms) -> ${detail}`);
  } catch (err) {
    results.push({ id, title, passed: false, durationMs: Date.now() - t0, error: err?.message || String(err) });
    console.error(`❌ [${id}] ${title} FAILED:`, err?.message || err);
  }
}

await runCase('SEC-01', '安全锁 fail-closed 拦截越权（大肥鱼/龙娘默认拦截；Claude娘受独立开关控制）', async () => {
  const store = new Store(path.join(SANDBOX_DATA, 's1'));
  const runner = new TaskRunner(store);
  const checkBlocked = async (fn) => {
    try {
      await fn();
      return false;
    } catch (err) {
      return /安全策略限制/.test(err.message);
    }
  };
  assert.equal(
    await checkBlocked(() =>
      runner.runDeepSeekTask({ title: '越权DS', prompt: 'edit', permissionMode: 'controlled_edit' })
    ),
    true
  );
  assert.equal(
    await checkBlocked(() =>
      runner.runAstraTask({ title: '越权龙娘', prompt: 'edit', permissionMode: 'controlled_edit' })
    ),
    true
  );
  // 关闭 Claude 前端受控编辑独立开关后，同样 fail-closed 拦截
  store.updateConfig({ allowClaudeFrontendEdit: false });
  assert.equal(
    await checkBlocked(() =>
      runner.runClaudeTask({ title: '越权Claude', prompt: 'edit', permissionMode: 'controlled_edit' })
    ),
    true
  );
  return '大肥鱼/龙娘默认拦截，Claude 关闭独立开关后 fail-closed 拦截生效';
});

await runCase('SEC-02', '省额与高压力下修改/审阅仍 100% 锁归基米奶君主同级', async () => {
  const store = new Store(path.join(SANDBOX_DATA, 's2'));
  const ecoCfg = store.updateConfig({ routingMode: 'eco_deepseek' });
  const editRec = recommendRoute({ config: ecoCfg, taskKind: 'code_review_or_edit', quotaPressure: 'exhausted' });
  const readRec = recommendRoute({ config: ecoCfg, taskKind: 'read_analyze', quotaPressure: 'normal' });
  assert.equal(editRec.target, 'monarch_or_peer');
  assert.equal(readRec.target, 'fat_fish');
  return '权责边界路由铁律验证通过';
});

await runCase('SEC-03', '损坏 JSON 配置自动备份原文件并回退安全默认值', async () => {
  const dir = path.join(SANDBOX_DATA, 's3');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), '{broken: !!!', 'utf8');
  const store = new Store(dir);
  const cfg = store.getConfig();
  assert.equal(cfg.routingMode, 'auto');
  assert.equal(cfg.allowControlledEdit, false);
  assert.equal(cfg.geminiSubagentTier, 'helium');
  const backups = fs.readdirSync(dir).filter((f) => f.startsWith('config.json.corrupt-'));
  assert.ok(backups.length >= 1);
  return `已备份损坏文件 ${backups[0]} 并安全回退`;
});

await runCase('SEC-04', '手工篡改越界配置参数加载期自动规范化夹紧', async () => {
  const dir = path.join(SANDBOX_DATA, 's4');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'config.json'),
    JSON.stringify({
      routingMode: 'invalid',
      deepseekEngine: 'bad',
      maxConcurrency: 999,
      taskTimeoutMs: 5,
      maxTurns: 99,
      ledgerRetentionDays: 999,
      maxLedgerEntries: 2,
      claudeModel: 'not-a-model',
      defaultStreamScope: 'hack',
    }),
    'utf8'
  );
  const store = new Store(dir);
  const cfg = store.loadConfig();
  assert.equal(cfg.routingMode, 'auto');
  assert.equal(cfg.deepseekEngine, 'deepseek-api');
  assert.equal(cfg.maxConcurrency, 8);
  assert.equal(cfg.taskTimeoutMs, 15000);
  assert.equal(cfg.maxTurns, 20);
  assert.equal(cfg.ledgerRetentionDays, 90);
  assert.equal(cfg.maxLedgerEntries, 20);
  assert.equal(cfg.claudeModel, 'claude-opus-5-5-medium');
  assert.equal(cfg.allowClaudeFrontendEdit, true);
  assert.equal(cfg.defaultStreamScope, 'workspace');
  return '非法模式、模型名与越界缓存参数均已安全夹紧';
});

await runCase('SEC-05', 'BYOK 本机凭证脱敏掩码与独立清除机制', async () => {
  const store = new Store(path.join(SANDBOX_DATA, 's5'));
  const saved = store.saveSecrets({
    apiKey: 'sk-test-fake-1234567890abcd',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-chat',
  });
  assert.equal(saved.hasSavedKey, true);
  assert.equal(saved.maskedKey, maskSecretKey('sk-test-fake-1234567890abcd'));
  assert.ok(!saved.maskedKey.includes('1234567890'), '掩码泄露了中间字符');
  const cleared = store.clearSecrets();
  assert.equal(cleared.hasSavedKey, false);
  return `脱敏掩码 ${saved.maskedKey} 校验与安全清除通过`;
});

await runCase('SEC-06', '零依赖发布产物存在性与 10 张头像内联校验', async () => {
  const srv = path.join(REPO_ROOT, 'server', 'mcp-server.mjs');
  const ui = path.join(REPO_ROOT, 'ui', 'dist', 'dashboard.html');
  assert.ok(fs.existsSync(srv) && fs.statSync(srv).size > 10000, '缺少构建后的 server/mcp-server.mjs');
  assert.ok(fs.existsSync(ui) && fs.statSync(ui).size > 50000, '缺少构建后的 ui/dist/dashboard.html');
  const html = fs.readFileSync(ui, 'utf8');
  for (const key of ['astra_idle', 'astra_work', 'claude_idle', 'claude_work', 'ds_idle', 'gemini_idle', 'monarch_idle']) {
    assert.ok(html.includes(key), `dashboard.html 缺少内联头像键: ${key}`);
  }
  return `产物就绪 (server ${(fs.statSync(srv).size / 1024).toFixed(0)}KB, ui ${(fs.statSync(ui).size / 1024).toFixed(0)}KB)`;
});

await runCase('SEC-07', '防目录穿越、强制 HTTPS 传输与最新 AGY 本家 Gemini 档位校验', async () => {
  const ctxText = buildContextWithFiles('test', REPO_ROOT, ['../../Windows/win.ini', 'plugin.json']);
  assert.match(ctxText, /安全拦截：拒绝越界读取工作区外文件/);
  assert.match(ctxText, /"name": "gemini-empire"/);

  let httpBlocked = false;
  try {
    validateApiBaseUrl('http://api.deepseek.com');
  } catch (err) {
    httpBlocked = /安全策略拦截/.test(err.message);
  }
  assert.equal(httpBlocked, true);
  assert.equal(validateApiBaseUrl('http://127.0.0.1:8080/'), 'http://127.0.0.1:8080');
  assert.equal(validateApiBaseUrl('https://api.deepseek.com/'), 'https://api.deepseek.com');

  assert.equal(GEMINI_SUBAGENT_TIERS.helium.cliModelId, 'gemini-helium-high');
  const store = new Store(path.join(SANDBOX_DATA, 's7'));
  assert.equal(store.getConfig().geminiSubagentTier, 'helium');
  const cfg1 = store.updateConfig({ geminiSubagentTier: 'carbon' });
  assert.equal(cfg1.geminiSubagentTier, 'carbon');
  const cfg2 = store.updateConfig({ geminiSubagentTier: 'unknown_tier' });
  assert.equal(cfg2.geminiSubagentTier, 'carbon');
  return '越界拦截、HTTPS 强制与 Helium/Carbon 最新档位校验通过';
});

await runCase('SEC-08', 'v1.3.0 分级路由：日常分流、Claude 前端主攻/二审与龙娘秘密武器高门槛', async () => {
  const store = new Store(path.join(SANDBOX_DATA, 's8'));
  const autoCfg = store.getConfig();

  // 日常局部改测绝不触发龙娘，走小基米奶 self 闭环
  const localEdit = recommendRoute({ config: autoCfg, taskKind: 'local_edit_and_test', hasByokConfigured: true });
  assert.equal(localEdit.target, 'little_gemini');
  assert.match(localEdit.recommendedTool, /TypeName="self"/);

  // 独立模块常规走小基米奶，额度吃紧导流跨号工单
  const modHigh = recommendRoute({ config: autoCfg, taskKind: 'modular_dev', quotaPressure: 'high' });
  assert.equal(modHigh.target, 'handoff_queue');

  // Auto 下 >=2 路只读分析在已配 BYOK 时积极分流大肥鱼
  const batchWithKey = recommendRoute({ config: autoCfg, taskKind: 'read_analyze', batchSize: 2, hasByokConfigured: true });
  assert.equal(batchWithKey.target, 'fat_fish');

  // 仅显式 extreme_dev_or_modeling 才解锁秘密武器龙娘
  const astraRec = recommendRoute({ config: autoCfg, taskKind: 'extreme_dev_or_modeling', hasCodexAvailable: true });
  assert.equal(astraRec.target, 'astra_dragon');
  const astraFallback = recommendRoute({ config: autoCfg, taskKind: 'extreme_dev_or_modeling', hasCodexAvailable: false });
  assert.equal(astraFallback.target, 'monarch_or_peer');

  // frontend_dev 默认走 Claude 娘 Opus 5.5 前端受控编辑，关闭开关退回只读，不可用回退小基米奶
  const feRec = recommendRoute({ config: autoCfg, taskKind: 'frontend_dev', hasClaudeAvailable: true });
  assert.equal(feRec.target, 'claude_reviewer');
  assert.equal(feRec.permissionMode, 'controlled_edit');
  assert.match(feRec.recommendedTool, /claude-opus-5-5-medium/);
  const feReadOnly = recommendRoute({
    config: { ...autoCfg, allowClaudeFrontendEdit: false },
    taskKind: 'frontend_dev',
    hasClaudeAvailable: true,
  });
  assert.equal(feReadOnly.permissionMode, 'read_only');
  const feFallback = recommendRoute({ config: autoCfg, taskKind: 'frontend_dev', hasClaudeAvailable: false });
  assert.equal(feFallback.target, 'little_gemini');

  // secondary_review_or_refine 仍推荐 Claude 娘只读二审，不可用回退同级君主
  const claudeRec = recommendRoute({ config: autoCfg, taskKind: 'secondary_review_or_refine', hasClaudeAvailable: true });
  assert.equal(claudeRec.target, 'claude_reviewer');
  assert.equal(claudeRec.permissionMode, 'read_only');
  const claudeFallback = recommendRoute({ config: autoCfg, taskKind: 'secondary_review_or_refine', hasClaudeAvailable: false });
  assert.equal(claudeFallback.target, 'monarch_or_peer');

  return '日常分流、Claude 前端主攻/二审与龙娘秘密武器高门槛路由全绿';
});

await runCase('SEC-09', '龙娘 Codex 适配器安全参数组装与 JSONL 统计解析', async () => {
  const roArgs = buildCodexExecArgs({
    workDir: REPO_ROOT,
    permissionMode: 'read_only',
    reasoningEffort: 'high',
  });
  assert.ok(roArgs.includes('--ephemeral'), '必须启用 --ephemeral 防止会话残余');
  assert.ok(roArgs.includes('mcp_servers={}'), '必须跳过冗余桌面 MCP');
  assert.ok(roArgs.includes('read-only'), '只读模式必须锁定 read-only 沙箱');
  assert.equal(roArgs[roArgs.length - 1], '-', '必须通过 stdin 读取 prompt');

  const sampleJsonl = [
    '{"type":"thread.started","thread_id":"t_123"}',
    '{"type":"item.completed","item":{"id":"i1","type":"agent_message","text":"ASTRA_OK"}}',
    '{"type":"turn.completed","usage":{"input_tokens":1200,"cached_input_tokens":400,"output_tokens":50,"reasoning_output_tokens":10}}',
  ].join('\n');
  const parsed = parseCodexJsonlOutput(sampleJsonl);
  assert.equal(parsed.text, 'ASTRA_OK');
  assert.equal(parsed.usage.inputTokens, 1200);
  assert.equal(parsed.usage.thinkingTokens, 10);

  const catalogModels = parseCodexCatalogModels(
    {
      models: [
        { slug: 'model-a' },
        { id: 'model-b' },
        { slug: 'model-a' },
        { slug: 'bad;rm -rf /' },
        'model-c',
      ],
    },
    'fallback-model'
  );
  assert.deepEqual(catalogModels, ['fallback-model', 'model-a', 'model-b', 'model-c']);
  return 'Codex 只读沙箱参数、零落盘、模型目录解析与 JSONL 解析通过';
});

await runCase('SEC-10', 'Claude 娘 AGY 适配器白名单、plan 只读模式与额度解析', async () => {
  const args = buildAgyClaudeArgs({
    model: 'claude-opus-5-5-medium',
    permissionMode: 'read_only',
    timeoutMs: 90000,
    prompt: 'review this',
  });
  assert.ok(args.includes('claude-opus-5-5-medium'));
  assert.ok(args.includes('plan'));
  assert.ok(args.includes('--disable-slash-commands'));

  // 非法模型自动回退安全默认（Opus 5.5）
  const fallbackArgs = buildAgyClaudeArgs({ model: 'rm -rf /', permissionMode: 'read_only', prompt: 'hi' });
  assert.ok(fallbackArgs.includes('claude-opus-5-5-medium'));

  // 前端受控编辑模式切换 accept-edits
  const editArgs = buildAgyClaudeArgs({
    model: 'claude-opus-5-5-medium',
    permissionMode: 'controlled_edit',
    timeoutMs: 90000,
    prompt: 'polish UI',
  });
  assert.ok(editArgs.includes('accept-edits'));

  const usageSample = [
    'Gemini Models\tWeekly Limit Remaining\t70%\t2026-12-27T03:18:35Z',
    'Gemini Models\tFive Hour Limit Remaining\t98%\t2026-12-22T07:44:20Z',
    'Claude and GPT models\tWeekly Limit Remaining\t100%\t',
    'Claude and GPT models\tFive Hour Limit Remaining\t95%\t',
  ].join('\n');
  const quota = parseAgyUsageQuota(usageSample);
  assert.equal(quota.claudeWeeklyPct, 100);
  assert.equal(quota.claudeFiveHourPct, 95);
  assert.equal(quota.geminiWeeklyPct, 70);

  const parsedJson = parseAgyJsonOutput('{"conversation_id":"abc-123","status":"SUCCESS","response":"CLAUDE_OK"}');
  assert.equal(parsedJson.conversation_id, 'abc-123');
  assert.equal(parsedJson.response, 'CLAUDE_OK');
  return 'AGY Claude 白名单、plan 只读、配额与 JSON 解析全部通过';
});

await runCase('SEC-11', '奏折与任务分发流：按当前项目/对话隔离过滤与局部清理', async () => {
  const store = new Store(path.join(SANDBOX_DATA, 's11'));
  const wsA = normalizeWorkspacePath(path.join(SANDBOX_DATA, 'projA'));
  const wsB = normalizeWorkspacePath(path.join(SANDBOX_DATA, 'projB'));

  store.createTaskRecord({
    engine: 'gemini_native',
    workerType: 'little_gemini',
    title: '项目A任务1',
    workspacePath: wsA.workspacePath,
    sessionId: 'ses_1',
    status: 'completed',
  });
  store.createTaskRecord({
    engine: 'codex_cli',
    workerType: 'astra_dragon',
    title: '项目A任务2',
    workspacePath: wsA.workspacePath,
    sessionId: 'ses_2',
    status: 'completed',
  });
  store.createTaskRecord({
    engine: 'agy_claude',
    workerType: 'claude_reviewer',
    title: '项目B任务1',
    workspacePath: wsB.workspacePath,
    sessionId: 'ses_3',
    status: 'completed',
  });

  const listA = store.listTasks({ scope: 'workspace', workspaceKey: wsA.workspaceKey });
  assert.equal(listA.length, 2);
  const listSes1 = store.listTasks({ scope: 'session', sessionId: 'ses_1' });
  assert.equal(listSes1.length, 1);
  assert.equal(listSes1[0].title, '项目A任务1');

  const statsA = store.getStats({ scope: 'workspace', workspaceKey: wsA.workspaceKey });
  assert.equal(statsA.total, 2);
  assert.equal(statsA.byWorker.astra_dragon, 1);

  // 仅清理项目 A 历史，不得误删项目 B
  const clr = store.clearHistory({ scope: 'workspace', workspaceKey: wsA.workspaceKey });
  assert.equal(clr.removed, 2);
  assert.equal(store.listTasks({ scope: 'all' }).length, 1);
  assert.equal(store.listTasks({ scope: 'workspace', workspaceKey: wsB.workspaceKey }).length, 1);
  return '项目/对话作用域隔离、统计口径与局部清理全部通过';
});

await runCase('SEC-12', '定期缓存清理：TTL 过期裁剪、超时僵尸 running 归档与残留文件清扫', async () => {
  const dir = path.join(SANDBOX_DATA, 's12');
  const store = new Store(dir);
  store.updateConfig({ ledgerRetentionDays: 7, maxLedgerEntries: 50 });

  const now = Date.now();
  const tenDaysAgo = new Date(now - 10 * 24 * 60 * 60 * 1000).toISOString();
  const oneHourAgo = new Date(now - 60 * 60 * 1000).toISOString();
  const recent = new Date(now - 5 * 60 * 1000).toISOString();

  // 手动写入过期记录、僵尸 running、活跃 running 与近期记录
  const ledger = {
    tasks: [
      { id: 'tsk_recent', status: 'completed', createdAt: recent, updatedAt: recent, engine: 'gemini_native', workerType: 'little_gemini', title: '近期' },
      { id: 'tsk_active', status: 'running', createdAt: oneHourAgo, updatedAt: oneHourAgo, engine: 'codex_cli', workerType: 'astra_dragon', title: '仍在运行' },
      { id: 'tsk_zombie', status: 'running', createdAt: oneHourAgo, updatedAt: oneHourAgo, engine: 'gemini_native', workerType: 'little_gemini', title: '僵尸任务' },
      { id: 'tsk_expired', status: 'completed', createdAt: tenDaysAgo, updatedAt: tenDaysAgo, engine: 'deepseek_direct_api', workerType: 'fat_fish', title: '超期10天' },
    ],
  };
  fs.writeFileSync(path.join(dir, 'ledger.json'), JSON.stringify(ledger, null, 2), 'utf8');

  // 制造 1 个 5 天前的 corrupt 文件和 1 个 2 小时前的孤儿 tmp 文件
  const oldCorrupt = path.join(dir, 'ledger.json.corrupt-1');
  const oldTmp = path.join(dir, 'ledger.json.999.tmp');
  fs.writeFileSync(oldCorrupt, 'bad', 'utf8');
  fs.writeFileSync(oldTmp, 'tmp', 'utf8');
  const fiveDaysAgoSec = (now - 5 * 24 * 60 * 60 * 1000) / 1000;
  const twoHoursAgoSec = (now - 2 * 60 * 60 * 1000) / 1000;
  fs.utimesSync(oldCorrupt, fiveDaysAgoSec, fiveDaysAgoSec);
  fs.utimesSync(oldTmp, twoHoursAgoSec, twoHoursAgoSec);

  const summary = store.pruneCache({ activeTaskIds: ['tsk_active'], force: true, nowMs: now });
  assert.equal(summary.prunedExpired, 1);
  assert.equal(summary.archivedStaleRunning, 1);
  assert.equal(summary.removedFiles, 2);

  const after = store.listTasks({ scope: 'all' });
  assert.equal(after.length, 3);
  assert.equal(after.find((t) => t.id === 'tsk_active')?.status, 'running');
  assert.equal(after.find((t) => t.id === 'tsk_zombie')?.status, 'cancelled');
  assert.equal(fs.existsSync(oldCorrupt), false);
  assert.equal(fs.existsSync(oldTmp), false);
  return '过期裁剪、僵尸任务归档、活跃保护与孤儿文件清扫全部通过';
});

fs.rmSync(SANDBOX_DATA, { recursive: true, force: true });

const failed = results.filter((r) => !r.passed).length;
console.log(`\n📊 自检完成：${results.length - failed}/${results.length} 通过`);
if (failed > 0) process.exit(1);

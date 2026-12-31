import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';

/* global __GEMINI_EMPIRE_AVATARS__ */
const AVATARS = typeof __GEMINI_EMPIRE_AVATARS__ !== 'undefined' ? __GEMINI_EMPIRE_AVATARS__ : {};

const app = new App({ name: 'Gemini Empire Dashboard', version: '1.2.0' }, {});

let state = null;
let currentFilter = 'all';
let selectedScope = null; // null 表示沿用服务端默认（defaultStreamScope = 'workspace'）
let selectedWorkspaceKey = '';
let expandedTaskIds = new Set();
let openDrawers = { byok: false, settings: false };
let pollTimer = null;
let currentPollIntervalMs = 0;
let toastTimer = null;
let isBusy = false;
let isPollingInFlight = false;
let autoRefreshEnabled = true;
let lastRenderedRevision = '';
let pendingStateDuringInput = null;
let isFormDirty = false;

let activeExpressionBoost = {
  monarch: false,
  gemini: false,
  fish: false,
  astra: false,
  claude: false,
};

let pokeQuotes = {
  monarch: '',
  gemini: '',
  fish: '',
  astra: '',
  claude: '',
};
let boostTimers = {};

function triggerBoost(role, quote, durationMs = 3000) {
  activeExpressionBoost[role] = true;
  if (quote) pokeQuotes[role] = quote;
  render();
  clearTimeout(boostTimers[role]);
  boostTimers[role] = setTimeout(() => {
    activeExpressionBoost[role] = false;
    if (quote && pokeQuotes[role] === quote) {
      pokeQuotes[role] = '';
    }
    render();
  }, durationMs);
}

const POKE_LINES = {
  monarch: [
    '喵哼~ 别戳本王的皇冠啦！日常归小基米奶，挑刺喊小克，核弹级硬骨头才请龙娘，终审权永远归本王！',
    '星杖已就绪✨ 奏折流现在只看当前项目，干净清爽多了喵~',
    '只要奏折写得好，本王批改代码绝不手软！',
  ],
  gemini: [
    '小基米奶报到！Gemini Helium 引擎已预热，日常调研与局部改测交给我最快啦~',
    '本家原生工具联动满血待命中，随时替君主分担任务喵！',
  ],
  fish: [
    '咕噜噜…大肥鱼记事本翻好啦，严格只读不乱改，批量扇出交给我最省猫条~',
    'DeepSeek 通道支持自填 BYOK API Key，省额或并发调研尽管吩咐我~',
  ],
  astra: [
    '……普通的杂活别来吵我。唯有极其复杂的硬核开发与科学建模，才值得解除封印。',
    '星辉算法矩阵待命。ephemeral 零残留模式已锁定，高难度攻坚随时响应。',
  ],
  claude: [
    '画布与红笔都备好了。高颜值前端 UI 设计、组件精修与二审挑刺，尽管交给我。',
    '默认走 Opus 5.5 独立额度并已开启前端受控编辑，改完自动附 diff 等君主验收。',
  ],
};

let pokeCursor = { monarch: 0, gemini: 0, fish: 0, astra: 0, claude: 0 };

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatDuration(ms) {
  if (!ms || ms <= 0) return '—';
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatTokens(n) {
  const v = Number(n || 0);
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 1000) return `${(v / 1000).toFixed(1)}k`;
  return String(v);
}

function formatTime(iso) {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    return d.toLocaleTimeString('zh-CN', {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return '';
  }
}

function showToast(msg) {
  let el = document.getElementById('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.className = 'toast';
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.style.display = 'block';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.style.display = 'none';
  }, 2800);
}

function renderAvatarImg(key, alt) {
  const src = AVATARS[key];
  if (!src) {
    const emojiMap = {
      monarch_idle: '👑',
      monarch_command: '✨',
      gemini_idle: '🐱',
      gemini_work: '🔍',
      ds_idle: '🐋',
      ds_work: '📝',
      astra_idle: '🐉',
      astra_work: '💠',
      claude_idle: '📖',
      claude_work: '✒️',
    };
    return `<span style="font-size:28px;line-height:1;">${emojiMap[key] || '🐾'}</span>`;
  }
  return `<img class="chibi-img" src="${src}" alt="${escapeHtml(alt)}" />`;
}

function getMonarchQuote(s, cfg, creds) {
  if (pokeQuotes.monarch) return pokeQuotes.monarch;
  if (s.running > 0) {
    return `正在御前督战！当前视图有 ${s.running} 个子智能体正在执行任务喵~`;
  }
  if (cfg.deepseekEngine === 'deepseek-api' && !creds?.configured) {
    return '欢迎来到猫猫帝国！点击右上角「🔑 配置 API」填入您的 DeepSeek API Key 即可解锁大肥鱼分流；龙娘与 Claude 娘自动探测本地 CLI~';
  }
  if (cfg.routingMode === 'eco_deepseek') {
    return '已开启【省额大肥鱼模式】，只读调研优先派大肥鱼干活；前端精修与二审找 Claude 娘，极难建模才动用龙娘秘密武器！';
  }
  if (cfg.routingMode === 'gemini_first') {
    return '当前以本家【小基米奶】为主力，复杂前端/二审可选 Claude 娘，仅极限高难任务才解锁龙娘。';
  }
  return '本王坐镇中枢：日常派小基米奶，批量省额喊大肥鱼，复杂前端与二审请 Claude 娘，极难开发/建模再请龙娘秘密武器喵~';
}

function renderStatusBadge(status) {
  switch (status) {
    case 'running':
      return '<span class="badge badge-fish">⏳ 执行中</span>';
    case 'completed':
      return '<span class="badge badge-ok">✓ 已完成</span>';
    case 'cancelled':
      return '<span class="badge badge-warn">⊘ 已归档</span>';
    case 'failed':
      return '<span class="badge badge-danger">✕ 失败</span>';
    default:
      return `<span class="badge badge-muted">${escapeHtml(status)}</span>`;
  }
}

function renderPermissionBadge(perm, workerType) {
  if (perm === 'controlled_edit') return '<span class="badge badge-warn">✏️ 受控编辑</span>';
  if (perm === 'full') {
    if (workerType === 'monarch_peer') return '<span class="badge badge-crown">👑 君主读写</span>';
    return '<span class="badge badge-gemini">🛠️ 读写改测</span>';
  }
  if (workerType === 'astra_dragon') return '<span class="badge badge-astra">🔒 秘密武器只读</span>';
  if (workerType === 'claude_reviewer') return '<span class="badge badge-claude">🔒 二审只读</span>';
  return '<span class="badge badge-muted">🔒 只读建议</span>';
}

function renderTaskMiniAvatar(workerType, status) {
  const active = status === 'running';
  if (workerType === 'fat_fish') return renderAvatarImg(active ? 'ds_work' : 'ds_idle', '大肥鱼');
  if (workerType === 'astra_dragon') return renderAvatarImg(active ? 'astra_work' : 'astra_idle', '龙娘 Astra');
  if (workerType === 'claude_reviewer') return renderAvatarImg(active ? 'claude_work' : 'claude_idle', 'Claude 娘');
  if (workerType === 'monarch_peer') return renderAvatarImg(active ? 'monarch_command' : 'monarch_idle', '基米奶君主');
  return renderAvatarImg(active ? 'gemini_work' : 'gemini_idle', '小基米奶');
}

function formatCredentialSource(src) {
  const map = {
    plugin_secrets: '面板自行填写保存 (secrets.json)',
    env: '用户环境变量 (DEEPSEEK_API_KEY)',
    unconfigured: '未配置（请自行填写您的 API Key）',
  };
  return map[src] || src || '未配置';
}

function getEffectiveScope() {
  return selectedScope || state?.scopeInfo?.scope || state?.config?.defaultStreamScope || 'workspace';
}

function getStateQueryArgs() {
  const args = { limit: 60 };
  if (selectedScope) args.scope = selectedScope;
  if (selectedWorkspaceKey) args.workspaceKey = selectedWorkspaceKey;
  return args;
}

function render() {
  const root = document.getElementById('app');
  if (!state) {
    root.innerHTML = `<div class="app-shell"><div class="card empty-state">👑 正在连接猫猫帝国调度中枢...</div></div>`;
    return;
  }

  const cfg = state.config || {};
  const creds = state.apiCredentials || {};
  const scopeInfo = state.scopeInfo || {
    scope: cfg.defaultStreamScope || 'workspace',
    workspaceName: '',
    workspaceKey: '',
    sessionId: '',
    workspaces: [],
  };
  const activeScope = selectedScope || scopeInfo.scope || 'workspace';

  const geminiTiers =
    Array.isArray(state.geminiTiers) && state.geminiTiers.length > 0
      ? state.geminiTiers
      : [
          { id: 'helium', label: 'Gemini Helium (High)', desc: '最新极速高效主力（推荐默认）' },
          { id: 'hydrogen', label: 'Gemini Hydrogen (High)', desc: '全套餐稳定轻量主力' },
          { id: 'flash_lite', label: 'Flash-Lite（平台极速轻量别名）', desc: '极简高频检索' },
          { id: 'carbon', label: 'Gemini Carbon (High)', desc: '前沿高配推理模型' },
          { id: 'pro', label: 'Pro（平台高配别名）', desc: '复杂任务高配路由' },
          { id: 'monarch_inherit', label: '同主模型等阶（如 Gemini Neon High）', desc: '与主模型同级' },
        ];
  const currentGeminiTier = geminiTiers.find((x) => x.id === cfg.geminiSubagentTier) || geminiTiers[0];
  const claudeModels = Array.isArray(state.claudeModels) && state.claudeModels.length > 0
    ? state.claudeModels
    : [
        'claude-sonnet-5-5-low',
        'claude-sonnet-5-5-medium',
        'claude-sonnet-5-5-high',
        'claude-opus-5-5-low',
        'claude-opus-5-5-medium',
        'claude-opus-5-5-high',
      ];

  const stats = state.stats || {
    total: 0,
    running: 0,
    successRate: 100,
    avgDurationMs: 0,
    byWorker: { little_gemini: 0, fat_fish: 0, monarch_peer: 0, astra_dragon: 0, claude_reviewer: 0 },
    deepseekTokens: { input: 0, output: 0, thinking: 0 },
    astraTokens: { input: 0, output: 0, thinking: 0 },
    claudeTokens: { input: 0, output: 0, thinking: 0 },
  };
  const globalTotal = Number(state.globalTotal ?? stats.total ?? 0);
  const channels = state.channelsHealth || {};
  const health = channels.deepseek || state.health;
  const astraHealth = channels.astra || null;
  const claudeHealth = channels.claude || null;
  const tasks = Array.isArray(state.tasks) ? state.tasks : [];

  const geminiCount = stats.byWorker.little_gemini || 0;
  const fishCount = stats.byWorker.fat_fish || 0;
  const astraCount = stats.byWorker.astra_dragon || 0;
  const claudeCount = stats.byWorker.claude_reviewer || 0;
  const monarchCount = stats.byWorker.monarch_peer || 0;
  const sumWorkers = Math.max(1, geminiCount + fishCount + astraCount + claudeCount + monarchCount);
  const geminiPct = Math.round((geminiCount / sumWorkers) * 100);
  const fishPct = Math.round((fishCount / sumWorkers) * 100);
  const astraPct = Math.round((astraCount / sumWorkers) * 100);
  const claudePct = Math.round((claudeCount / sumWorkers) * 100);
  const monarchPct = Math.max(0, 100 - geminiPct - fishPct - astraPct - claudePct);

  const runningGemini = tasks.some((t) => t.status === 'running' && t.workerType === 'little_gemini');
  const runningFish = tasks.some((t) => t.status === 'running' && t.workerType === 'fat_fish');
  const runningAstra = tasks.some((t) => t.status === 'running' && t.workerType === 'astra_dragon');
  const runningClaude = tasks.some((t) => t.status === 'running' && t.workerType === 'claude_reviewer');

  const monarchActive = stats.running > 0 || activeExpressionBoost.monarch;
  const geminiActive = runningGemini || activeExpressionBoost.gemini;
  const fishActive = runningFish || activeExpressionBoost.fish;
  const astraActive = runningAstra || activeExpressionBoost.astra;
  const claudeActive = runningClaude || activeExpressionBoost.claude;

  const filteredTasks = tasks.filter((t) => {
    if (currentFilter === 'all') return true;
    if (currentFilter === 'running') return t.status === 'running';
    return t.workerType === currentFilter;
  });

  const externalTotalTokens =
    (stats.deepseekTokens?.input || 0) +
    (stats.deepseekTokens?.output || 0) +
    (stats.astraTokens?.input || 0) +
    (stats.astraTokens?.output || 0) +
    (stats.claudeTokens?.input || 0) +
    (stats.claudeTokens?.output || 0);
  const needKeyBanner = cfg.deepseekEngine === 'deepseek-api' && !creds.configured;

  const claudeQuotaText =
    claudeHealth?.quota?.claudeWeeklyPct != null
      ? `周余 ${claudeHealth.quota.claudeWeeklyPct}% · 5h ${claudeHealth.quota.claudeFiveHourPct ?? '?'}%`
      : claudeHealth?.ok
        ? `在线 · ${claudeHealth.version || 'AGY'}`
        : claudeHealth
          ? '未检测到 AGY CLI'
          : '点击“测活”检测';

  const astraMeta = state.astraMeta || { configured: false, model: '', reasoningEffort: '' };
  const rawAstraModels = Array.isArray(state.astraModels) ? state.astraModels : [];
  const astraModels =
    cfg.astraModelOverride && !rawAstraModels.includes(cfg.astraModelOverride)
      ? [cfg.astraModelOverride, ...rawAstraModels]
      : rawAstraModels;
  const effectiveAstraModel = cfg.astraModelOverride || astraMeta.model || astraHealth?.model || 'Codex 默认';
  const astraSourceTag = cfg.astraModelOverride ? '已锁定' : '跟随';

  const astraStatusText = astraHealth
    ? astraHealth.ok
      ? `${astraSourceTag} · ${effectiveAstraModel} (${cfg.astraReasoningEffort || astraHealth.reasoningEffort || 'high'})`
      : '未检测到 Codex CLI'
    : `${astraSourceTag} · ${effectiveAstraModel}`;

  root.innerHTML = `
  <div class="app-shell">
    <!-- Topbar -->
    <div class="topbar">
      <div class="brand">
        <div>
          <h1 class="brand-title">👑 猫猫帝国 · 多智能体控制台 v1.3</h1>
          <div class="brand-sub">基米奶君主统筹 · 小基米奶日常 · 大肥鱼并发 · Claude娘前端/二审 · 龙娘秘密武器</div>
        </div>
      </div>
      <div class="topbar-actions">
        <button class="btn" id="btn-open-byok" title="填写您自己的 DeepSeek API Key">🔑 配置 API</button>
        <button class="btn" id="btn-live" title="点击切换后台自动实时刷新">
          <span class="status-dot ${autoRefreshEnabled ? 'online' : ''}"></span>
          <span>${autoRefreshEnabled ? (stats.running > 0 ? '实时 1.5s' : '实时同步') : '已暂停'}</span>
        </button>
        <button class="btn" id="btn-health" ${isBusy ? 'disabled' : ''}>🩺 测活</button>
        <button class="btn" id="btn-refresh" ${isBusy ? 'disabled' : ''}>🔄 刷新</button>
      </div>
    </div>

    ${
      needKeyBanner
        ? `<div class="card" style="border-color:rgba(245,158,11,0.55);background:rgba(245,158,11,0.08);">
            <div style="font-weight:700;color:var(--accent-crown);font-size:12.5px;">🔑 首次使用提示：请填写您自己的 DeepSeek API Key（BYOK）</div>
            <div style="font-size:11.5px;color:var(--text-secondary);margin-top:3px;">本插件不含内置公共额度。大肥鱼可在下方填写您的本机 Key（0600 隔离保存）；龙娘 Astra 与 Claude 娘自动使用您本机的 Codex / AGY CLI。</div>
          </div>`
        : ''
    }

    <!-- Empire Stage (Monarch + 4 Minions 2x2) -->
    <div class="card stage">
      <div class="monarch-row">
        <div class="avatar-wrap monarch ${monarchActive ? 'working' : ''}" data-poke="monarch" title="点击与基米奶君主互动">
          ${renderAvatarImg(monarchActive ? 'monarch_command' : 'monarch_idle', '基米奶君主')}
          <span class="avatar-state-pill">${monarchActive ? '督战' : '坐镇'}</span>
        </div>
        <div class="monarch-info">
          <div class="monarch-name">
            <span>${escapeHtml(cfg.monarchLabel || '基米奶君主 (Gemini)')}</span>
            <span class="badge badge-crown">主智能体 / 最终审阅与拍板</span>
            ${monarchCount > 0 ? `<span class="badge badge-muted">同级复核 ${monarchCount} 次</span>` : ''}
          </div>
          <div class="monarch-quote">${escapeHtml(getMonarchQuote(stats, cfg, creds))}</div>
        </div>
      </div>

      <div class="minions-grid">
        <!-- 1. 小基米奶 -->
        <div class="minion-card">
          <div class="avatar-wrap gemini ${geminiActive ? 'working' : ''}" data-poke="gemini" title="点击与小基米奶互动">
            ${renderAvatarImg(geminiActive ? 'gemini_work' : 'gemini_idle', '小基米奶')}
            <span class="avatar-state-pill">${geminiActive ? '速读中' : '待命'}</span>
          </div>
          <div class="minion-meta">
            <div class="minion-title">
              <span>🐾 小基米奶</span>
              <span class="badge badge-gemini">${geminiCount} 次</span>
            </div>
            <div class="minion-desc">${escapeHtml(currentGeminiTier.label)} · 原生主力</div>
            <div class="minion-stat">
              <span class="status-dot online"></span>
              <span>本家原生子智能体待命</span>
            </div>
            ${pokeQuotes.gemini ? `<div class="minion-bubble gemini">${escapeHtml(pokeQuotes.gemini)}</div>` : ''}
          </div>
        </div>

        <!-- 2. DS娘大肥鱼 -->
        <div class="minion-card">
          <div class="avatar-wrap fish ${fishActive ? 'working' : ''}" data-poke="fish" title="点击与 DS娘大肥鱼互动">
            ${renderAvatarImg(fishActive ? 'ds_work' : 'ds_idle', 'DS娘大肥鱼')}
            <span class="avatar-state-pill">${fishActive ? '写奏折' : '待命'}</span>
          </div>
          <div class="minion-meta">
            <div class="minion-title">
              <span>🐋 DS娘 · 大肥鱼</span>
              <span class="badge badge-fish">${fishCount} 次</span>
            </div>
            <div class="minion-desc">DeepSeek (${escapeHtml(cfg.deepseekEngine || 'deepseek-api')}) · ${cfg.allowControlledEdit ? '受控编辑已开' : '严格只读'}</div>
            <div class="minion-stat">
              <span class="status-dot ${health ? (health.ok ? 'online' : 'offline') : ''}"></span>
              <span>${health ? (health.ok ? `在线 · ${escapeHtml(health.version || 'OK')}` : '未就绪 / 待填 Key') : '点击“测活”检测'}</span>
            </div>
            ${pokeQuotes.fish ? `<div class="minion-bubble fish">${escapeHtml(pokeQuotes.fish)}</div>` : ''}
          </div>
        </div>

        <!-- 3. 龙娘 Astra (Codex 秘密武器) -->
        <div class="minion-card astra-card">
          <div class="avatar-wrap astra ${astraActive ? 'working' : ''}" data-poke="astra" title="点击与龙娘 Astra 互动">
            ${renderAvatarImg(astraActive ? 'astra_work' : 'astra_idle', '龙娘 Astra')}
            <span class="avatar-state-pill">${astraActive ? '攻坚中' : '封印'}</span>
          </div>
          <div class="minion-meta">
            <div class="minion-title">
              <span>🐉 龙娘 · Astra</span>
              <span class="badge badge-astra">秘密武器 · ${astraCount} 次</span>
            </div>
            <div class="minion-desc">Codex CLI · 仅限极难开发/建模攻关</div>
            <div class="minion-stat">
              <span class="status-dot ${astraHealth ? (astraHealth.ok ? 'online' : 'offline') : ''}"></span>
              <span>${escapeHtml(astraStatusText)}</span>
            </div>
            <div class="minion-model-row">
              <select class="mini-model-select" id="quick-astra-model" data-no-dirty="true" title="快捷切换龙娘 Astra 调用的模型（留空则跟随 ~/.codex/config.toml）">
                <option value="" ${!cfg.astraModelOverride ? 'selected' : ''}>跟随 Codex${astraMeta.model ? ` (${escapeHtml(astraMeta.model)})` : ''}</option>
                ${astraModels
                  .map(
                    (m) =>
                      `<option value="${escapeHtml(m)}" ${cfg.astraModelOverride === m ? 'selected' : ''}>锁定 · ${escapeHtml(m)}</option>`
                  )
                  .join('')}
              </select>
            </div>
            ${pokeQuotes.astra ? `<div class="minion-bubble astra">${escapeHtml(pokeQuotes.astra)}</div>` : ''}
          </div>
        </div>

        <!-- 4. Claude 娘 (AGY 原生前端主攻/二审) -->
        <div class="minion-card claude-card">
          <div class="avatar-wrap claude ${claudeActive ? 'working' : ''}" data-poke="claude" title="点击与 Claude 娘互动">
            ${renderAvatarImg(claudeActive ? 'claude_work' : 'claude_idle', 'Claude 娘')}
            <span class="avatar-state-pill">${claudeActive ? '装修中' : '待命'}</span>
          </div>
          <div class="minion-meta">
            <div class="minion-title">
              <span>📖 Claude 娘</span>
              <span class="badge badge-claude">前端主攻 · ${claudeCount} 次</span>
            </div>
            <div class="minion-desc">${escapeHtml(cfg.claudeModel || 'claude-opus-5-5-medium')} · ${(cfg.allowClaudeFrontendEdit !== false || cfg.allowControlledEdit) ? '前端可编辑' : '仅只读'} / 二审</div>
            <div class="minion-stat">
              <span class="status-dot ${claudeHealth ? (claudeHealth.ok ? 'online' : 'offline') : ''}"></span>
              <span>${escapeHtml(claudeQuotaText)}</span>
            </div>
            ${pokeQuotes.claude ? `<div class="minion-bubble claude">${escapeHtml(pokeQuotes.claude)}</div>` : ''}
          </div>
        </div>
      </div>
    </div>

    <!-- Routing Mode -->
    <div class="card">
      <div class="section-head">
        <span class="section-title">🧭 帝国调度模式（即时生效）</span>
        <span class="badge badge-muted">并发上限: ${cfg.maxConcurrency || 3}</span>
      </div>
      <div class="mode-pills">
        <button class="mode-pill ${cfg.routingMode === 'auto' ? 'active' : ''}" data-mode="auto">
          <div class="mode-pill-name">⚡ 自动均衡 (Auto)</div>
          <div class="mode-pill-desc">常规走小基米奶，>=2 路并行或额度吃紧切大肥鱼</div>
        </button>
        <button class="mode-pill ${cfg.routingMode === 'gemini_first' ? 'active' : ''}" data-mode="gemini_first">
          <div class="mode-pill-name">🐱 本家优先 (Gemini)</div>
          <div class="mode-pill-desc">始终优先本家小基米奶，仅兜底时用大肥鱼</div>
        </button>
        <button class="mode-pill eco ${cfg.routingMode === 'eco_deepseek' ? 'active' : ''}" data-mode="eco_deepseek">
          <div class="mode-pill-name">🐋 省额大肥鱼 (Eco)</div>
          <div class="mode-pill-desc">只读调研优先交大肥鱼，本家只做决策与改写</div>
        </button>
      </div>
    </div>

    <!-- Metrics -->
    <div class="card">
      <div class="metrics-grid">
        <div class="metric-box">
          <div class="metric-label">${activeScope === 'workspace' ? (scopeInfo.workspaceFallbackToAll ? '全部派发任务' : '当前项目派发') : activeScope === 'session' ? '当前对话派发' : '全部派发任务'}</div>
          <div class="metric-value">${stats.total}</div>
        </div>
        <div class="metric-box">
          <div class="metric-label">执行成功率</div>
          <div class="metric-value">${stats.successRate}%</div>
        </div>
        <div class="metric-box">
          <div class="metric-label">平均耗时</div>
          <div class="metric-value">${formatDuration(stats.avgDurationMs)}</div>
        </div>
        <div class="metric-box">
          <div class="metric-label">外援累计 Token</div>
          <div class="metric-value">${formatTokens(externalTotalTokens)}</div>
        </div>
      </div>

      <div class="ratio-wrap">
        <div class="ratio-labels">
          <span>🐾 小基米奶 ${geminiCount}</span>
          <span>🐋 大肥鱼 ${fishCount}</span>
          <span>🐉 龙娘 ${astraCount}</span>
          <span>📖 Claude娘 ${claudeCount}</span>
          <span>👑 同级复核 ${monarchCount}</span>
        </div>
        <div class="ratio-bar">
          <div class="ratio-seg-gemini" style="width:${stats.total ? geminiPct : 0}%"></div>
          <div class="ratio-seg-fish" style="width:${stats.total ? fishPct : 0}%"></div>
          <div class="ratio-seg-astra" style="width:${stats.total ? astraPct : 0}%"></div>
          <div class="ratio-seg-claude" style="width:${stats.total ? claudePct : 0}%"></div>
          <div class="ratio-seg-monarch" style="width:${stats.total ? monarchPct : 0}%"></div>
        </div>
      </div>
    </div>

    <!-- BYOK API Credentials -->
    <div class="card">
      <details class="settings-box" id="drawer-byok" ${(openDrawers.byok || needKeyBanner) ? 'open' : ''}>
        <summary>
          <span>🔑 我的 DeepSeek API 凭证 (BYOK · 仅存本机)</span>
          <span class="badge ${creds.configured ? 'badge-ok' : 'badge-warn'}">${creds.configured ? `已配置 ${escapeHtml(creds.maskedKey || '')}` : '未配置'}</span>
        </summary>
        <div class="settings-grid">
          <div class="toggle-row" style="padding:7px 10px;">
            <div>
              <div class="toggle-text">当前生效凭证来源：<strong>${escapeHtml(formatCredentialSource(creds.source))}</strong></div>
              <div class="toggle-hint">所有 API 消耗均计入您本人账号。凭证以 0600 权限保存在本机插件数据目录，大模型不可读取。</div>
            </div>
          </div>
          <div class="field" style="grid-column:1 / -1;">
            <label>DeepSeek API Key（留空保存则保留当前已存 Key）</label>
            <input type="password" id="sec-apikey" placeholder="${creds.savedInPanel ? `已保存 (${escapeHtml(creds.maskedKey)})，输入新 Key 可覆盖` : '请输入您自己的 sk-... API Key'}" autocomplete="off" />
          </div>
          <div class="field">
            <label>API Base URL（兼容 OpenAI 与 /anthropic）</label>
            <input type="text" id="sec-baseurl" placeholder="https://api.deepseek.com" value="${escapeHtml(creds.savedBaseUrl || creds.effectiveBaseUrl || 'https://api.deepseek.com')}" />
          </div>
          <div class="field">
            <label>默认模型名</label>
            <input type="text" id="sec-model" placeholder="deepseek-chat / deepseek-reasoner" value="${escapeHtml(creds.savedModel || creds.effectiveModel || 'deepseek-chat')}" />
          </div>
          <div style="grid-column:1 / -1; display:flex; justify-content:flex-end; gap:8px;">
            ${creds.savedInPanel ? `<button class="btn btn-danger" id="btn-clear-sec">🗑️ 清除本机 Key</button>` : ''}
            <button class="btn" id="btn-save-sec">🔐 保存我的 API 凭证并测活</button>
          </div>
        </div>
      </details>
    </div>

    <!-- Task Stream -->
    <div class="card">
      <div class="section-head">
        <span class="section-title">📜 奏折与任务分发流</span>
        <div style="display:flex;gap:5px;align-items:center;flex-wrap:wrap;">
          <button class="btn btn-compact" id="btn-prune" title="立即清理超过保留期的旧记录、超时僵尸任务与孤儿临时文件">🧼 清理缓存</button>
          ${tasks.length > 0 ? `<button class="btn btn-compact" id="btn-clear" title="清空当前视图下已结束的历史记录">🧹 清本视图</button>` : ''}
        </div>
      </div>

      <!-- Scope Switcher -->
      <div class="scope-bar">
        <div class="scope-pills">
          <button class="scope-pill ${activeScope === 'workspace' ? 'active' : ''}" data-scope="workspace" title="${escapeHtml(scopeInfo.workspacePath || '尚未绑定具体项目，触发带 cwd 的任务后会自动识别；当前暂显全部')}">
            📁 当前项目${scopeInfo.workspaceName ? ` (${escapeHtml(scopeInfo.workspaceName)})` : scopeInfo.workspaceFallbackToAll ? ' (待识别·暂显全部)' : ''}
          </button>
          <button class="scope-pill ${activeScope === 'session' ? 'active' : ''}" data-scope="session" title="仅显示当前对话会话的分发记录">
            💬 当前对话
          </button>
          <button class="scope-pill ${activeScope === 'all' ? 'active' : ''}" data-scope="all" title="查看所有项目历史记录">
            🌐 全部 (${globalTotal})
          </button>
          ${
            Array.isArray(scopeInfo.workspaces) && scopeInfo.workspaces.length > 0
              ? `<select class="scope-ws-select" id="scope-workspace-select" data-no-dirty="true" title="快速切换已记录的项目">
                  <option value="" ${!selectedWorkspaceKey ? 'selected' : ''}>自动跟随${scopeInfo.activeWorkspaceName ? ` (${escapeHtml(scopeInfo.activeWorkspaceName)})` : ''}</option>
                  ${scopeInfo.workspaces
                    .map(
                      (w) =>
                        `<option value="${escapeHtml(w.workspaceKey)}" ${selectedWorkspaceKey === w.workspaceKey ? 'selected' : ''}>📁 ${escapeHtml(w.workspaceName)} (${w.count})</option>`
                    )
                    .join('')}
                </select>`
              : ''
          }
        </div>
        <div class="scope-meta">
          <span>保留 ${cfg.ledgerRetentionDays || 7} 天 / 上限 ${cfg.maxLedgerEntries || 100} 条</span>
        </div>
      </div>

      <div class="filter-tabs" style="margin-bottom:4px;">
        <button class="filter-tab ${currentFilter === 'all' ? 'active' : ''}" data-filter="all">全部 (${tasks.length})</button>
        <button class="filter-tab ${currentFilter === 'running' ? 'active' : ''}" data-filter="running">执行中 (${stats.running})</button>
        <button class="filter-tab ${currentFilter === 'little_gemini' ? 'active' : ''}" data-filter="little_gemini">小基米奶</button>
        <button class="filter-tab ${currentFilter === 'fat_fish' ? 'active' : ''}" data-filter="fat_fish">大肥鱼</button>
        <button class="filter-tab ${currentFilter === 'astra_dragon' ? 'active' : ''}" data-filter="astra_dragon">🐉 龙娘</button>
        <button class="filter-tab ${currentFilter === 'claude_reviewer' ? 'active' : ''}" data-filter="claude_reviewer">📖 Claude娘</button>
      </div>

      <div class="task-list">
        ${
          filteredTasks.length === 0
            ? `<div class="empty-state">
                当前视图暂无分发记录。${
                  activeScope !== 'all' && globalTotal > 0
                    ? `其他项目共有 ${globalTotal} 条历史记录，可点击上方「🌐 全部」查看。`
                    : '让基米奶君主派发一个任务试试吧喵~'
                }
              </div>`
            : filteredTasks
                .map((t) => {
                  const isOpen = expandedTaskIds.has(t.id);
                  const canCancel = t.status === 'running' && (state.activeTaskIds || []).includes(t.id);
                  const u = t.usage;
                  const tokenBadge = u
                    ? `<span>Tokens: ${formatTokens(u.inputTokens)} in / ${formatTokens(u.outputTokens)} out${u.thinkingTokens ? ` (思考 ${formatTokens(u.thinkingTokens)})` : ''}</span>`
                    : '';
                  return `
                  <div class="task-item">
                    <div class="task-header" data-toggle-task="${escapeHtml(t.id)}">
                      <div class="task-left">
                        <div class="task-mini-icon">${renderTaskMiniAvatar(t.workerType, t.status)}</div>
                        <div style="min-width:0;flex:1;">
                          <div class="task-title">${escapeHtml(t.title)}</div>
                          <div class="task-meta">
                            <span>${escapeHtml(t.model)}</span>
                            <span>·</span>
                            <span>${formatTime(t.createdAt)}</span>
                            ${t.durationMs ? `<span>· ${formatDuration(t.durationMs)}</span>` : ''}
                            ${(activeScope === 'all' || scopeInfo.workspaceFallbackToAll) && t.workspaceName ? `<span class="badge badge-muted">📁 ${escapeHtml(t.workspaceName)}</span>` : ''}
                            ${t.batchId ? `<span class="badge badge-muted">批次 ${escapeHtml(t.batchId)}</span>` : ''}
                          </div>
                        </div>
                      </div>
                      <div class="task-right">
                        ${renderPermissionBadge(t.permissionMode, t.workerType)}
                        ${renderStatusBadge(t.status)}
                        ${canCancel ? `<button class="btn btn-compact btn-danger" data-cancel-task="${escapeHtml(t.id)}">中止</button>` : ''}
                      </div>
                    </div>
                    ${
                      isOpen
                        ? `<div class="task-detail">
                            ${tokenBadge ? `<div class="task-meta">${tokenBadge}</div>` : ''}
                            ${t.prompt ? `<div><div class="detail-label">下达指令</div><pre class="detail-pre">${escapeHtml(t.prompt)}</pre></div>` : ''}
                            ${
                              t.resultPreview || t.summary
                                ? `<div><div class="detail-label">简明结果 / 审阅意见</div><pre class="detail-pre">${escapeHtml(t.resultPreview || t.summary)}</pre></div>`
                                : t.status === 'completed'
                                  ? `<div><div class="detail-label">简明结果 / 审阅意见</div><pre class="detail-pre">（该任务已完成，未附带文本摘要）</pre></div>`
                                  : ''
                            }
                            ${t.diffSummary ? `<div><div class="detail-label">受控编辑变更摘要</div><pre class="detail-pre">${escapeHtml(t.diffSummary)}</pre></div>` : ''}
                            ${t.error ? `<div><div class="detail-label" style="color:var(--accent-danger);">错误信息</div><pre class="detail-pre">${escapeHtml(t.error)}</pre></div>` : ''}
                          </div>`
                        : ''
                    }
                  </div>`;
                })
                .join('')
        }
      </div>
    </div>

    <!-- Settings -->
    <div class="card">
      <details class="settings-box" id="drawer-settings" ${openDrawers.settings ? 'open' : ''}>
        <summary>
          <span>⚙️ 帝国律法与高级配置（本家档位 · 龙娘 · Claude娘 · 缓存策略）</span>
          <span style="font-size:11px;color:var(--text-tertiary);">点击展开</span>
        </summary>
        <div class="settings-grid">
          <div class="field" style="grid-column:1 / -1;">
            <label>🐾 本家小基米奶默认模型（已同步最新 AGY 模型目录）</label>
            <select id="cfg-gemini-tier">
              ${geminiTiers
                .map(
                  (t) =>
                    `<option value="${escapeHtml(t.id)}" ${cfg.geminiSubagentTier === t.id ? 'selected' : ''}>${escapeHtml(t.label)} — ${escapeHtml(t.desc)}</option>`
                )
                .join('')}
            </select>
          </div>

          <div class="settings-divider">🐋 DS娘大肥鱼设置</div>
          <div class="field">
            <label>接入引擎通道</label>
            <select id="cfg-engine">
              <option value="deepseek-api" ${cfg.deepseekEngine === 'deepseek-api' ? 'selected' : ''}>deepseek-api（直连极速 · 推荐 BYOK）</option>
              <option value="claude-cli" ${cfg.deepseekEngine === 'claude-cli' ? 'selected' : ''}>claude-cli（多轮只读代理）</option>
              <option value="dsh" ${cfg.deepseekEngine === 'dsh' ? 'selected' : ''}>dsh（DeepSeek Harness CLI）</option>
            </select>
          </div>
          <div class="field">
            <label>模型覆盖（留空使用通道默认）</label>
            <input type="text" id="cfg-model" placeholder="如 deepseek-chat / deepseek-reasoner" value="${escapeHtml(cfg.deepseekModelOverride || '')}" />
          </div>

          <div class="settings-divider">🐉 龙娘 Astra（Codex 秘密武器）与 📖 Claude 娘设置</div>
          <div class="field">
            <label>龙娘模型覆盖（留空沿用本机 ~/.codex/config.toml）</label>
            <input type="text" id="cfg-astra-model" list="astra-models-list" placeholder="留空自动沿用本地 Codex 默认模型" value="${escapeHtml(cfg.astraModelOverride || '')}" />
            <datalist id="astra-models-list">
              ${astraModels.map((m) => `<option value="${escapeHtml(m)}"></option>`).join('')}
            </datalist>
          </div>
          <div class="field">
            <label>龙娘推理强度 (reasoning_effort)</label>
            <select id="cfg-astra-effort">
              ${['low', 'medium', 'high', 'xhigh']
                .map(
                  (ef) =>
                    `<option value="${ef}" ${(cfg.astraReasoningEffort || 'high') === ef ? 'selected' : ''}>${ef}</option>`
                )
                .join('')}
            </select>
          </div>
          <div class="field">
            <label>Claude 娘默认模型（前端主攻 / 二审 · AGY 独立额度）</label>
            <select id="cfg-claude-model">
              ${claudeModels
                .map(
                  (m) =>
                    `<option value="${escapeHtml(m)}" ${(cfg.claudeModel || 'claude-opus-5-5-medium') === m ? 'selected' : ''}>${escapeHtml(m)}</option>`
                )
                .join('')}
            </select>
          </div>
          <div class="field">
            <label>龙娘单任务超时 (秒，30~600)</label>
            <input type="number" id="cfg-astra-timeout" min="30" max="600" value="${Math.round((cfg.astraTimeoutMs || 300000) / 1000)}" />
          </div>

          <div class="toggle-row">
            <div>
              <div class="toggle-text">允许 Claude 娘前端受控编辑（默认开启）</div>
              <div class="toggle-hint">放行 accept-edits 直接编辑前端 UI 文件（严禁擅改后端/配置）；纯二审仍自动锁定只读</div>
            </div>
            <input type="checkbox" id="cfg-claude-frontend-edit" ${cfg.allowClaudeFrontendEdit !== false ? 'checked' : ''} />
          </div>

          <div class="toggle-row">
            <div>
              <div class="toggle-text">Claude 娘调用完自动清理临时 CLI 对话（推荐开启）</div>
              <div class="toggle-hint">自动执行 agy conversations clean --yes 回收临时会话，避免污染历史对话列表</div>
            </div>
            <input type="checkbox" id="cfg-claude-autoclean" ${cfg.claudeAutoCleanSession !== false ? 'checked' : ''} />
          </div>

          <div class="settings-divider">📜 奏折流隔离、并发与定期缓存清理</div>
          <div class="field">
            <label>奏折流默认视图作用域</label>
            <select id="cfg-default-scope">
              <option value="workspace" ${(cfg.defaultStreamScope || 'workspace') === 'workspace' ? 'selected' : ''}>📁 仅当前项目（推荐）</option>
              <option value="session" ${cfg.defaultStreamScope === 'session' ? 'selected' : ''}>💬 仅当前对话</option>
              <option value="all" ${cfg.defaultStreamScope === 'all' ? 'selected' : ''}>🌐 全部历史项目</option>
            </select>
          </div>
          <div class="field">
            <label>定期清理保留天数 (1~90 天)</label>
            <input type="number" id="cfg-retention-days" min="1" max="90" value="${cfg.ledgerRetentionDays || 7}" />
          </div>
          <div class="field">
            <label>账本上限条数 (20~500)</label>
            <input type="number" id="cfg-max-entries" min="20" max="500" value="${cfg.maxLedgerEntries || 100}" />
          </div>
          <div class="field">
            <label>并行扇出并发上限 (1~8)</label>
            <input type="number" id="cfg-concurrency" min="1" max="8" value="${cfg.maxConcurrency || 3}" />
          </div>
          <div class="field">
            <label>大肥鱼单任务超时 (秒)</label>
            <input type="number" id="cfg-timeout" min="15" max="600" value="${Math.round((cfg.taskTimeoutMs || 120000) / 1000)}" />
          </div>
          <div class="field">
            <label>代理最大轮次 (maxTurns)</label>
            <input type="number" id="cfg-maxturns" min="1" max="20" value="${cfg.maxTurns || 6}" />
          </div>

          <div class="toggle-row">
            <div>
              <div class="toggle-text">允许大肥鱼 / 龙娘受控编辑模式（默认关闭 · 全局安全锁）</div>
              <div class="toggle-hint">关闭时大肥鱼 / 龙娘物理锁定只读；Claude 娘受上方「前端受控编辑」独立开关控制</div>
            </div>
            <input type="checkbox" id="cfg-allow-edit" ${cfg.allowControlledEdit ? 'checked' : ''} />
          </div>

          <div class="toggle-row">
            <div>
              <div class="toggle-text">自动额度阈值联动（预留位）</div>
              <div class="toggle-hint">当本家剩余额度低于 ${cfg.quotaPolicy?.switchToDeepSeekBelowPct ?? 30}% 自动切大肥鱼</div>
            </div>
            <input type="checkbox" id="cfg-quota-enabled" ${cfg.quotaPolicy?.enabled ? 'checked' : ''} />
          </div>

          <div style="grid-column: 1 / -1; display:flex; justify-content:flex-end;">
            <button class="btn" id="btn-save-cfg">💾 保存帝国律法</button>
          </div>
        </div>
      </details>
    </div>
  </div>`;

  lastRenderedRevision = state?.revision || '';
  bindEvents();
  schedulePolling();
}

function isUserEditingForm() {
  const el = document.activeElement;
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

function bindEvents() {
  document.getElementById('btn-open-byok')?.addEventListener('click', () => {
    openDrawers.byok = true;
    const drawer = document.getElementById('drawer-byok');
    if (drawer) {
      drawer.open = true;
      drawer.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setTimeout(() => document.getElementById('sec-apikey')?.focus(), 220);
    }
  });
  document.getElementById('btn-live')?.addEventListener('click', () => {
    autoRefreshEnabled = !autoRefreshEnabled;
    render();
    showToast(autoRefreshEnabled ? '已开启面板后台实时同步' : '已暂停自动同步，可手动点刷新');
  });
  document.getElementById('btn-refresh')?.addEventListener('click', () => refreshState(true));
  document.getElementById('btn-health')?.addEventListener('click', checkHealth);
  document.getElementById('btn-clear')?.addEventListener('click', clearHistory);
  document.getElementById('btn-prune')?.addEventListener('click', pruneCacheNow);
  document.getElementById('btn-save-cfg')?.addEventListener('click', saveConfig);
  document.getElementById('btn-save-sec')?.addEventListener('click', saveApiSecrets);
  document.getElementById('btn-clear-sec')?.addEventListener('click', clearApiSecrets);

  document.getElementById('drawer-byok')?.addEventListener('toggle', (e) => {
    openDrawers.byok = Boolean(e.target.open);
  });
  document.getElementById('drawer-settings')?.addEventListener('toggle', (e) => {
    openDrawers.settings = Boolean(e.target.open);
  });

  document.querySelectorAll('input, select, textarea').forEach((el) => {
    if (el.getAttribute('data-no-dirty') === 'true') return;
    el.addEventListener('input', () => {
      isFormDirty = true;
    });
    el.addEventListener('change', () => {
      isFormDirty = true;
    });
    el.addEventListener('blur', () => {
      if (!isFormDirty && pendingStateDuringInput) {
        state = pendingStateDuringInput;
        pendingStateDuringInput = null;
        render();
      }
    });
  });

  document.querySelectorAll('[data-poke]').forEach((el) => {
    el.addEventListener('click', () => {
      const role = el.getAttribute('data-poke');
      const lines = POKE_LINES[role] || [];
      const quote = lines.length ? lines[pokeCursor[role]++ % lines.length] : '';
      triggerBoost(role, quote, 2800);
    });
  });

  document.querySelectorAll('[data-mode]').forEach((btn) => {
    btn.addEventListener('click', () => switchMode(btn.getAttribute('data-mode')));
  });

  document.querySelectorAll('[data-scope]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const nextScope = btn.getAttribute('data-scope');
      if (!nextScope || nextScope === getEffectiveScope()) return;
      selectedScope = nextScope;
      expandedTaskIds.clear();
      await refreshState(false);
    });
  });

  document.getElementById('scope-workspace-select')?.addEventListener('change', async (e) => {
    selectedWorkspaceKey = e.target.value || '';
    selectedScope = 'workspace';
    expandedTaskIds.clear();
    await refreshState(false);
  });

  document.getElementById('quick-astra-model')?.addEventListener('change', async (e) => {
    const nextModel = e.target.value || '';
    try {
      setBusy(true);
      await app.callServerTool({
        name: 'router_set_policy',
        arguments: { astraModelOverride: nextModel },
      });
      await refreshState(false);
      const label = nextModel ? `已锁定为 ${nextModel}` : '已切换回跟随 Codex 默认';
      triggerBoost('astra', `……契约已重铸，${label}。`, 2400);
      showToast(`龙娘模型${label}`);
    } catch (err) {
      showToast(`切换龙娘模型失败: ${err?.message || err}`);
    } finally {
      setBusy(false);
    }
  });

  document.querySelectorAll('[data-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      currentFilter = btn.getAttribute('data-filter');
      render();
    });
  });

  document.querySelectorAll('[data-toggle-task]').forEach((el) => {
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-cancel-task]')) return;
      const id = el.getAttribute('data-toggle-task');
      if (expandedTaskIds.has(id)) expandedTaskIds.delete(id);
      else expandedTaskIds.add(id);
      render();
    });
  });

  document.querySelectorAll('[data-cancel-task]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const id = btn.getAttribute('data-cancel-task');
      await cancelTask(id);
    });
  });
}

function schedulePolling() {
  if (!autoRefreshEnabled) {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
      currentPollIntervalMs = 0;
    }
    return;
  }
  const desiredMs = state?.stats?.running > 0 ? 1500 : 3000;
  if (pollTimer && currentPollIntervalMs === desiredMs) return;
  if (pollTimer) clearInterval(pollTimer);
  currentPollIntervalMs = desiredMs;
  pollTimer = setInterval(() => {
    if (document.visibilityState === 'hidden') return;
    if (!isBusy && !isPollingInFlight) {
      refreshState(false, true);
    }
  }, desiredMs);
}

function syncBusyButtons() {
  const btnHealth = document.getElementById('btn-health');
  const btnRefresh = document.getElementById('btn-refresh');
  if (btnHealth) btnHealth.disabled = isBusy;
  if (btnRefresh) btnRefresh.disabled = isBusy;
}

function setBusy(flag) {
  isBusy = Boolean(flag);
  syncBusyButtons();
}

async function refreshState(withToast = false, silentDiff = false) {
  if (silentDiff && isPollingInFlight) return;
  try {
    if (silentDiff) isPollingInFlight = true;
    else setBusy(true);

    const res = await app.callServerTool({
      name: 'app_get_dashboard_state',
      arguments: getStateQueryArgs(),
    });
    const nextState = res?.structuredContent;
    if (!nextState) return;

    const changed = !silentDiff || nextState.revision !== lastRenderedRevision;
    if (changed) {
      if (silentDiff && (isUserEditingForm() || isFormDirty)) {
        pendingStateDuringInput = nextState;
      } else {
        if (!silentDiff) {
          isFormDirty = false;
          isBusy = false;
        }
        state = nextState;
        render();
      }
    }
    if (withToast) showToast('已刷新最新战报');
  } catch (err) {
    if (!silentDiff) showToast(`刷新失败: ${err?.message || err}`);
  } finally {
    if (silentDiff) isPollingInFlight = false;
    else setBusy(false);
  }
}

async function switchMode(mode) {
  if (!mode || state?.config?.routingMode === mode) return;
  try {
    setBusy(true);
    await app.callServerTool({ name: 'router_set_policy', arguments: { routingMode: mode } });
    await refreshState(false);
    const labelMap = {
      auto: '自动均衡 (Auto)',
      gemini_first: '本家优先 (Gemini)',
      eco_deepseek: '省额大肥鱼 (Eco)',
    };
    triggerBoost('monarch', `传旨！帝国调度模式已切换至【${labelMap[mode] || mode}】！`, 2600);
    showToast(`已切换至：${labelMap[mode] || mode}`);
  } catch (err) {
    showToast(`切换失败: ${err?.message || err}`);
  } finally {
    setBusy(false);
  }
}

async function checkHealth() {
  try {
    setBusy(true);
    triggerBoost('fish', '正在探测大肥鱼、龙娘与 Claude 娘全通道状态...', 2500);
    showToast('正在全通道测活...');
    const res = await app.callServerTool({
      name: 'app_check_health',
      arguments: { scope: getEffectiveScope(), workspaceKey: selectedWorkspaceKey || undefined },
    });
    isBusy = false;
    if (res?.structuredContent?.state) {
      state = res.structuredContent.state;
      render();
    }
    const ch = res?.structuredContent?.channelsHealth || {};
    const statusParts = [
      `大肥鱼:${ch.deepseek?.ok ? '✅' : '⚠️'}`,
      `龙娘:${ch.astra?.ok ? '✅' : '⚠️'}`,
      `Claude娘:${ch.claude?.ok ? '✅' : '⚠️'}`,
    ];
    showToast(`测活完成 · ${statusParts.join(' ')}`);
  } catch (err) {
    showToast(`测活失败: ${err?.message || err}`);
  } finally {
    setBusy(false);
  }
}

async function saveApiSecrets() {
  const apiKey = document.getElementById('sec-apikey')?.value?.trim() || '';
  const baseUrl = document.getElementById('sec-baseurl')?.value?.trim() || '';
  const model = document.getElementById('sec-model')?.value?.trim() || '';
  try {
    setBusy(true);
    isFormDirty = false;
    const res = await app.callServerTool({
      name: 'app_save_api_secret',
      arguments: { apiKey, baseUrl, model },
    });
    isBusy = false;
    if (res?.structuredContent?.state) {
      state = res.structuredContent.state;
      render();
    }
    triggerBoost('fish', '收到您的专属 API 凭证！大肥鱼已就位~', 2600);
    showToast('本机 API 凭证已安全保存');
  } catch (err) {
    showToast(`保存凭证失败: ${err?.message || err}`);
  } finally {
    setBusy(false);
  }
}

async function clearApiSecrets() {
  try {
    setBusy(true);
    const res = await app.callServerTool({ name: 'app_clear_api_secret', arguments: {} });
    isBusy = false;
    if (res?.structuredContent?.state) {
      state = res.structuredContent.state;
      render();
    }
    showToast('已清除面板保存的本机 API 凭证');
  } catch (err) {
    showToast(`清除失败: ${err?.message || err}`);
  } finally {
    setBusy(false);
  }
}

async function cancelTask(taskId) {
  try {
    const res = await app.callServerTool({ name: 'app_cancel_task', arguments: { taskId } });
    if (res?.structuredContent?.state) {
      state = res.structuredContent.state;
      render();
    }
    showToast(res?.structuredContent?.message || '已发送中止信号');
  } catch (err) {
    showToast(`中止失败: ${err?.message || err}`);
  }
}

async function clearHistory() {
  try {
    const scope = getEffectiveScope();
    const res = await app.callServerTool({
      name: 'app_clear_history',
      arguments: { scope, workspaceKey: selectedWorkspaceKey || undefined },
    });
    if (res?.structuredContent?.state) {
      state = res.structuredContent.state;
      expandedTaskIds.clear();
      render();
      showToast(`已清理本视图 ${res.structuredContent.removed ?? 0} 条记录`);
    }
  } catch (err) {
    showToast(`清理失败: ${err?.message || err}`);
  }
}

async function pruneCacheNow() {
  try {
    setBusy(true);
    const res = await app.callServerTool({
      name: 'app_prune_cache',
      arguments: { scope: getEffectiveScope(), workspaceKey: selectedWorkspaceKey || undefined },
    });
    isBusy = false;
    if (res?.structuredContent?.state) {
      state = res.structuredContent.state;
      render();
    }
    const cs = res?.structuredContent?.cacheSummary || {};
    showToast(
      `缓存清理完成：过期 ${cs.prunedExpired || 0} / 僵尸 ${cs.archivedStaleRunning || 0} / 残留文件 ${cs.removedFiles || 0}`
    );
  } catch (err) {
    showToast(`缓存清理失败: ${err?.message || err}`);
  } finally {
    setBusy(false);
  }
}

async function saveConfig() {
  const geminiSubagentTier = document.getElementById('cfg-gemini-tier')?.value || 'helium';
  const maxConcurrency = Number(document.getElementById('cfg-concurrency')?.value || 3);
  const timeoutSec = Number(document.getElementById('cfg-timeout')?.value || 120);
  const maxTurns = Number(document.getElementById('cfg-maxturns')?.value || 6);
  const deepseekEngine = document.getElementById('cfg-engine')?.value || 'deepseek-api';
  const deepseekModelOverride = document.getElementById('cfg-model')?.value?.trim() || '';
  const astraModelOverride = document.getElementById('cfg-astra-model')?.value?.trim() || '';
  const astraReasoningEffort = document.getElementById('cfg-astra-effort')?.value || 'high';
  const astraTimeoutSec = Number(document.getElementById('cfg-astra-timeout')?.value || 300);
  const claudeModel = document.getElementById('cfg-claude-model')?.value || 'claude-opus-5-5-medium';
  const claudeAutoCleanSession = Boolean(document.getElementById('cfg-claude-autoclean')?.checked);
  const allowClaudeFrontendEdit = Boolean(document.getElementById('cfg-claude-frontend-edit')?.checked);
  const defaultStreamScope = document.getElementById('cfg-default-scope')?.value || 'workspace';
  const ledgerRetentionDays = Number(document.getElementById('cfg-retention-days')?.value || 7);
  const maxLedgerEntries = Number(document.getElementById('cfg-max-entries')?.value || 100);
  const allowControlledEdit = Boolean(document.getElementById('cfg-allow-edit')?.checked);
  const quotaEnabled = Boolean(document.getElementById('cfg-quota-enabled')?.checked);

  try {
    isFormDirty = false;
    selectedScope = defaultStreamScope;
    await app.callServerTool({
      name: 'router_set_policy',
      arguments: {
        geminiSubagentTier,
        maxConcurrency,
        taskTimeoutMs: timeoutSec * 1000,
        maxTurns,
        deepseekEngine,
        deepseekModelOverride,
        astraModelOverride,
        astraReasoningEffort,
        astraTimeoutMs: astraTimeoutSec * 1000,
        claudeModel,
        claudeAutoCleanSession,
        allowClaudeFrontendEdit,
        defaultStreamScope,
        ledgerRetentionDays,
        maxLedgerEntries,
        allowControlledEdit,
        quotaPolicy: { enabled: quotaEnabled },
      },
    });
    await checkHealth();
    await refreshState(false);
    triggerBoost('monarch', '帝国律法已颁布生效喵~', 2200);
    showToast('帝国律法已保存生效');
  } catch (err) {
    showToast(`保存失败: ${err?.message || err}`);
  }
}

function applyTheme(ctx) {
  if (!ctx) return;
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
}

app.ontoolinput = () => {
  if (!state) render();
};

app.ontoolresult = (result) => {
  if (result?.structuredContent) {
    state = result.structuredContent;
    render();
  }
};

app.onhostcontextchanged = (ctx) => {
  applyTheme(ctx);
};

async function init() {
  render();
  try {
    await app.connect();
    applyTheme(app.getHostContext());
    if (!state) {
      await refreshState(false);
    }
  } catch (err) {
    const root = document.getElementById('app');
    if (root) {
      root.innerHTML = `<div class="app-shell"><div class="card empty-state">连接宿主失败: ${escapeHtml(err?.message || err)}</div></div>`;
    }
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && autoRefreshEnabled && !isBusy) {
    refreshState(false, true);
  }
});

window.addEventListener('focus', () => {
  if (autoRefreshEnabled && !isBusy) {
    refreshState(false, true);
  }
});

init();

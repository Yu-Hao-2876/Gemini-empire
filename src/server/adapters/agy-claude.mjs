import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const ALLOWED_AGY_CLAUDE_MODELS = [
  'claude-sonnet-5-5-low',
  'claude-sonnet-5-5-medium',
  'claude-sonnet-5-5-high',
  'claude-opus-5-5-low',
  'claude-opus-5-5-medium',
  'claude-opus-5-5-high',
];

const CLAUDE_REVIEW_PREAMBLE = [
  '【角色指令】你是猫猫帝国特邀的前端主攻与二次审核顾问【Claude 娘（AGY 原生通道）】。',
  '职责：以审慎、结构化、挑刺视角对既有方案、代码改动、UI/交互设计或边界条件执行二次交叉审核与细化，指出隐藏风险、逻辑漏洞与可落地改进点。',
  '约束：当前为只读审阅模式（plan），不要修改任何文件；直接输出高密度审核结论与细化清单，避免客套寒暄。',
].join('\n');

const CLAUDE_EDIT_PREAMBLE = [
  '【角色指令】你是猫猫帝国特邀的前端主攻工程师【Claude 娘（AGY 原生通道）】，当前已获主智能体授权进入前端受控编辑模式（accept-edits）。',
  '职责：专注页面/组件视觉设计、布局排版、CSS 主题（注意暗色模式高对比度防黑字）、交互动效与前端代码精修。',
  '安全边界：仅修改任务明确指出的前端/UI 文件（如 HTML/CSS/JS/TS/TSX/Vue/SVG 等），严禁擅自改动后端逻辑、全局配置、凭证或无关脚本。',
  '完成后请简明列出已修改的文件清单、视觉/交互改动要点，以及需要主智能体目视验收的风险点。',
].join('\n');

function scrubEnv() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

export function resolveAgyBinary() {
  if (process.env.GEMINI_EMPIRE_AGY_BIN && fs.existsSync(process.env.GEMINI_EMPIRE_AGY_BIN)) {
    return { command: process.env.GEMINI_EMPIRE_AGY_BIN, ok: true };
  }

  if (process.platform === 'win32') {
    const candidates = [];
    if (process.env.LOCALAPPDATA) {
      candidates.push(path.join(process.env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe'));
    }
    const pathEntries = (process.env.PATH || '').split(';').filter(Boolean);
    for (const dir of pathEntries) {
      candidates.push(path.join(dir, 'agy.exe'));
    }
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return { command: candidate, ok: true };
      }
    }
    return { command: 'agy.exe', ok: false };
  }

  return { command: 'agy', ok: true };
}

/**
 * 解析 `agy usage` 文本，仅提取配额剩余百分比，不采集任何账号/邮件/组织信息
 */
export function parseAgyUsageQuota(stdout) {
  const lines = String(stdout || '').split(/\r?\n/);
  const result = {
    claudeWeeklyPct: null,
    claudeFiveHourPct: null,
    geminiWeeklyPct: null,
    geminiFiveHourPct: null,
  };

  for (const line of lines) {
    const pctMatch = line.match(/(\d{1,3})%/);
    if (!pctMatch) continue;
    const pct = Math.max(0, Math.min(100, Number(pctMatch[1])));
    const lower = line.toLowerCase();
    if (lower.includes('claude')) {
      if (lower.includes('weekly')) result.claudeWeeklyPct = pct;
      else if (lower.includes('five hour') || lower.includes('5 hour')) result.claudeFiveHourPct = pct;
    } else if (lower.includes('gemini')) {
      if (lower.includes('weekly')) result.geminiWeeklyPct = pct;
      else if (lower.includes('five hour') || lower.includes('5 hour')) result.geminiFiveHourPct = pct;
    }
  }

  return result;
}

export function parseAgyJsonOutput(stdout) {
  const raw = String(stdout || '').trim();
  if (!raw) return null;

  // 优先整体解析
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') return parsed;
  } catch {
    // fallback to line scan
  }

  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line.startsWith('{') || !line.endsWith('}')) continue;
    try {
      const obj = JSON.parse(line);
      if (obj && (typeof obj.response === 'string' || typeof obj.status === 'string')) {
        return obj;
      }
    } catch {
      // ignore
    }
  }
  return null;
}

export function buildAgyClaudeArgs({
  model = 'claude-opus-5-5-medium',
  permissionMode = 'read_only',
  timeoutMs = 180000,
  prompt = '',
}) {
  const safeModel = ALLOWED_AGY_CLAUDE_MODELS.includes(model) ? model : 'claude-opus-5-5-medium';
  const isReadOnly = permissionMode !== 'controlled_edit';
  const timeoutSec = Math.max(20, Math.min(600, Math.round(timeoutMs / 1000)));
  // Windows 命令行参数长度上限约 32KB，保守限制单次内联 prompt 长度
  const safePrompt =
    prompt.length > 22000
      ? `${prompt.slice(0, 22000)}\n\n[提示：输入内容已按 CLI 参数安全上限截断，请优先通过文件读取工具查阅工作区目标文件]`
      : prompt;

  return [
    '--model',
    safeModel,
    '--output-format',
    'json',
    '--disable-slash-commands',
    '--mode',
    isReadOnly ? 'plan' : 'accept-edits',
    '--print-timeout',
    `${timeoutSec}s`,
    `--print=${safePrompt}`,
  ];
}

export async function cleanAgyConversation(command, conversationId) {
  const cleanId = String(conversationId || '').trim();
  if (!cleanId || !/^[a-zA-Z0-9_-]{8,80}$/.test(cleanId)) return false;
  try {
    await execFileAsync(command, ['conversations', 'clean', '--yes', cleanId], {
      shell: false,
      timeout: 10000,
      windowsHide: true,
      env: scrubEnv(),
    });
    return true;
  } catch {
    return false;
  }
}

async function getGitDiffSummary(cwd) {
  if (!cwd || !fs.existsSync(cwd)) return '';
  try {
    const { stdout: statusOut } = await execFileAsync('git', ['status', '--short'], {
      cwd,
      timeout: 5000,
    });
    const { stdout: diffStat } = await execFileAsync('git', ['diff', '--stat'], {
      cwd,
      timeout: 5000,
    });
    const parts = [];
    if (statusOut.trim()) parts.push(`git status:\n${statusOut.trim()}`);
    if (diffStat.trim()) parts.push(`git diff --stat:\n${diffStat.trim()}`);
    return parts.join('\n\n');
  } catch {
    return '';
  }
}

export const AgyClaudeAdapter = {
  id: 'agy-claude',
  label: 'Claude 娘 (AGY 原生通道 · 前端主攻/二审)',

  async checkHealth(store) {
    const bin = resolveAgyBinary();
    const cfg = store ? store.getConfig() : {};
    const defaultModel = ALLOWED_AGY_CLAUDE_MODELS.includes(cfg.claudeModel)
      ? cfg.claudeModel
      : 'claude-opus-5-5-medium';
    const start = Date.now();

    if (!bin.ok && process.platform === 'win32') {
      return {
        ok: false,
        engine: 'agy-claude',
        model: defaultModel,
        quota: null,
        message: '未检测到本地 Antigravity CLI (agy.exe)，请确认已安装 Antigravity CLI',
        checkedInMs: Date.now() - start,
      };
    }

    try {
      const { stdout: verOut } = await execFileAsync(bin.command, ['--version'], {
        shell: false,
        timeout: 8000,
        windowsHide: true,
        env: scrubEnv(),
      });

      let quota = null;
      try {
        const { stdout: usageOut } = await execFileAsync(bin.command, ['usage'], {
          shell: false,
          timeout: 12000,
          windowsHide: true,
          env: scrubEnv(),
        });
        quota = parseAgyUsageQuota(usageOut);
      } catch {
        // agy usage 失败不影响主通道可用判断
      }

      return {
        ok: true,
        engine: 'agy-claude',
        version: `agy ${verOut.trim()}`,
        model: defaultModel,
        quota,
        checkedInMs: Date.now() - start,
      };
    } catch (err) {
      return {
        ok: false,
        engine: 'agy-claude',
        model: defaultModel,
        quota: null,
        message: `AGY CLI 检测失败: ${err?.message || String(err)}`,
        checkedInMs: Date.now() - start,
      };
    }
  },

  async execute({
    store,
    prompt,
    cwd,
    permissionMode = 'read_only',
    modelOverride = '',
    timeoutMs = 180000,
    signal,
    onSpawn,
  }) {
    const bin = resolveAgyBinary();
    if (!bin.ok && process.platform === 'win32') {
      throw new Error(
        '未检测到本地 Antigravity CLI (agy.exe)。请先安装或配置环境变量 GEMINI_EMPIRE_AGY_BIN。'
      );
    }

    const cfg = store ? store.getConfig() : {};
    const requestedModel = String(modelOverride || cfg.claudeModel || 'claude-opus-5-5-medium').trim();
    if (!ALLOWED_AGY_CLAUDE_MODELS.includes(requestedModel)) {
      throw new Error(
        `安全策略拦截：不支持的 Claude 模型 "${requestedModel}"。允许列表：${ALLOWED_AGY_CLAUDE_MODELS.join(', ')}`
      );
    }

    const workDir = cwd && fs.existsSync(cwd) ? cwd : process.cwd();
    const isReadOnly = permissionMode !== 'controlled_edit';
    const preamble = isReadOnly ? CLAUDE_REVIEW_PREAMBLE : CLAUDE_EDIT_PREAMBLE;
    const finalPrompt = `${preamble}\n\n---\n\n${String(prompt || '').trim()}`;

    const args = buildAgyClaudeArgs({
      model: requestedModel,
      permissionMode,
      timeoutMs,
      prompt: finalPrompt,
    });

    const autoClean = cfg.claudeAutoCleanSession !== false;
    const startedAt = Date.now();

    return new Promise((resolve, reject) => {
      const child = spawn(bin.command, args, {
        cwd: workDir,
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        env: scrubEnv(),
      });

      if (typeof onSpawn === 'function') {
        onSpawn(child);
      }

      let stdout = '';
      let stderr = '';
      let settled = false;
      let timedOut = false;
      let cancelled = false;

      const killChild = () => {
        try {
          if (child && child.exitCode === null) {
            child.kill('SIGTERM');
            setTimeout(() => {
              try {
                if (child.exitCode === null) child.kill('SIGKILL');
              } catch {
                // ignore
              }
            }, 1500).unref();
          }
        } catch {
          // ignore
        }
      };

      // 给 CLI 自身的 --print-timeout 留出 10 秒缓冲
      const timer = setTimeout(() => {
        timedOut = true;
        killChild();
      }, timeoutMs + 10000);

      const onAbort = () => {
        cancelled = true;
        killChild();
      };

      if (signal) {
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      }

      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString('utf8');
      });

      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString('utf8');
      });

      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
        reject(new Error(`启动 AGY CLI 失败: ${err.message}`));
      });

      child.on('close', async (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);

        const wallDurationMs = Date.now() - startedAt;
        const parsed = parseAgyJsonOutput(stdout);

        // 无论成功或失败，尽量自动清理临时 headless 会话，保持用户对话列表干净
        let sessionCleaned = false;
        if (autoClean && parsed?.conversation_id) {
          sessionCleaned = await cleanAgyConversation(bin.command, parsed.conversation_id);
        }

        if (cancelled) {
          const err = new Error('Claude 娘审核任务已被手动取消');
          err.code = 'CANCELLED';
          err.durationMs = wallDurationMs;
          reject(err);
          return;
        }

        if (timedOut) {
          const err = new Error(`Claude 娘任务执行超时（超过 ${Math.round(timeoutMs / 1000)} 秒）`);
          err.code = 'TIMEOUT';
          err.durationMs = wallDurationMs;
          reject(err);
          return;
        }

        const u = parsed?.usage || {};
        const usage = parsed?.usage
          ? {
              inputTokens: Number(u.input_tokens || 0),
              outputTokens: Number(u.output_tokens || 0),
              cacheReadTokens: Number(u.cache_read_tokens || 0),
              thinkingTokens: Number(u.thinking_tokens || 0),
              numTurns: Number(parsed.num_turns || 1),
            }
          : null;

        if (code === 0 && parsed && String(parsed.status || '').toUpperCase() === 'SUCCESS') {
          const diffSummary = isReadOnly ? '' : await getGitDiffSummary(workDir);
          resolve({
            text: String(parsed.response || '').trim(),
            model: requestedModel,
            usage,
            durationMs: parsed.duration_seconds ? Math.round(parsed.duration_seconds * 1000) : wallDurationMs,
            diffSummary,
            sessionCleaned,
          });
          return;
        }

        const errorMsg =
          parsed?.error ||
          stderr.trim().slice(-500) ||
          stdout.trim().slice(-500) ||
          `AGY CLI (Claude) 异常退出 (exit code ${code})`;
        const err = new Error(errorMsg);
        err.durationMs = wallDurationMs;
        err.model = requestedModel;
        err.usage = usage;
        reject(err);
      });
    });
  },
};

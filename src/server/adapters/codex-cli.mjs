import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const ASTRA_READ_ONLY_PREAMBLE = [
  '【角色指令】你是猫猫帝国特邀的重装秘密武器【龙娘 Astra（Codex）】，当前以严格只读沙箱模式协助攻克高难度开发、架构或科学建模难题。',
  '要求：严禁修改任何文件；直击本质给出严谨推导、根因定位、算法/建模设计或精确补丁方案，回复精炼结构化，供基米奶君主终审落盘。',
].join('\n');

const ASTRA_CONTROLLED_EDIT_PREAMBLE = [
  '【角色指令】你是猫猫帝国特邀的重装秘密武器【龙娘 Astra（Codex）】，当前已获主智能体授权进入受控编辑模式（workspace-write）。',
  '要求：仅在任务指定的目标文件与目录边界内完成高难度实现与必要自测；完成后简明列出修改文件清单、核心算法/实现要点、验证结果以及需君主终审的风险点。',
].join('\n');

function scrubEnv() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

function getCodexHomeDir() {
  return process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
}

/**
 * 仅读取 ~/.codex/config.toml 中顶层非敏感公开配置（model / model_reasoning_effort）
 * 严禁读取或回传任何 API Key、Token、Provider URL 或个人路径
 */
export function readCodexPublicMeta() {
  try {
    const cfgPath = path.join(getCodexHomeDir(), 'config.toml');
    if (!fs.existsSync(cfgPath)) {
      return { configured: false, model: '', reasoningEffort: '' };
    }
    const raw = fs.readFileSync(cfgPath, 'utf8');
    // 仅扫描第一个 [table] 节之前的顶层键值，避免误匹配子节
    const topSection = raw.split(/\r?\n\s*\[/)[0] || '';
    const modelMatch = topSection.match(/^\s*model\s*=\s*["']([^"']+)["']/m);
    const effortMatch = topSection.match(/^\s*model_reasoning_effort\s*=\s*["']([^"']+)["']/m);
    return {
      configured: true,
      model: modelMatch ? modelMatch[1].trim() : '',
      reasoningEffort: effortMatch ? effortMatch[1].trim() : '',
    };
  } catch {
    return { configured: false, model: '', reasoningEffort: '' };
  }
}

const SAFE_MODEL_ID_RE = /^[a-zA-Z0-9._:/-]+$/;

/**
 * 从 Codex 模型目录 JSON 提取合法模型 ID（纯函数，过滤非法字符并去重）
 */
export function parseCodexCatalogModels(catalogObj, fallbackModel = '') {
  const out = [];
  const seen = new Set();
  const add = (val) => {
    const s = String(val || '').trim();
    if (!s || !SAFE_MODEL_ID_RE.test(s) || seen.has(s)) return;
    seen.add(s);
    out.push(s);
  };

  if (fallbackModel) add(fallbackModel);

  const list = Array.isArray(catalogObj)
    ? catalogObj
    : catalogObj && Array.isArray(catalogObj.models)
      ? catalogObj.models
      : [];

  for (const item of list) {
    if (typeof item === 'string') {
      add(item);
    } else if (item && typeof item === 'object') {
      add(item.slug || item.id || item.model || '');
    }
  }
  return out;
}

/**
 * 安全读取用户本机 Codex 可用模型列表（仅提取公开模型 ID，不暴露路径或任何凭证）
 */
export function listCodexAvailableModels() {
  const meta = readCodexPublicMeta();
  let catalogObj = null;
  try {
    const cfgPath = path.join(getCodexHomeDir(), 'config.toml');
    if (fs.existsSync(cfgPath)) {
      const raw = fs.readFileSync(cfgPath, 'utf8');
      const topSection = raw.split(/\r?\n\s*\[/)[0] || '';
      const catMatch = topSection.match(/^\s*model_catalog_json\s*=\s*["']([^"']+)["']/m);
      if (catMatch) {
        const catPath = catMatch[1].trim();
        if (catPath && fs.existsSync(catPath)) {
          catalogObj = JSON.parse(fs.readFileSync(catPath, 'utf8'));
        }
      }
    }
  } catch {
    catalogObj = null;
  }
  return parseCodexCatalogModels(catalogObj, meta.model);
}

export function resolveCodexBinary() {
  if (process.env.GEMINI_EMPIRE_CODEX_BIN && fs.existsSync(process.env.GEMINI_EMPIRE_CODEX_BIN)) {
    return { command: process.env.GEMINI_EMPIRE_CODEX_BIN, prefixArgs: [], ok: true };
  }

  if (process.platform === 'win32') {
    const candidates = [];

    // 1. npm 全局安装的 @openai/codex 原生 Rust 二进制
    if (process.env.APPDATA) {
      const npmCodexRoot = path.join(process.env.APPDATA, 'npm', 'node_modules', '@openai', 'codex');
      candidates.push(
        path.join(
          npmCodexRoot,
          'node_modules',
          '@openai',
          'codex-win32-x64',
          'vendor',
          'x86_64-pc-windows-msvc',
          'bin',
          'codex.exe'
        ),
        path.join(
          npmCodexRoot,
          'node_modules',
          '@openai',
          'codex-win32-arm64',
          'vendor',
          'aarch64-pc-windows-msvc',
          'bin',
          'codex.exe'
        )
      );
    }

    // 2. Codex Desktop 内置二进制（动态扫描最新版本号目录，不硬编码版本 hash）
    if (process.env.LOCALAPPDATA) {
      const desktopBinRoot = path.join(process.env.LOCALAPPDATA, 'OpenAI', 'Codex', 'bin');
      if (fs.existsSync(desktopBinRoot)) {
        try {
          const entries = fs
            .readdirSync(desktopBinRoot, { withFileTypes: true })
            .filter((d) => d.isDirectory())
            .map((d) => ({
              exe: path.join(desktopBinRoot, d.name, 'codex.exe'),
              mtime: (() => {
                try {
                  return fs.statSync(path.join(desktopBinRoot, d.name, 'codex.exe')).mtimeMs;
                } catch {
                  return 0;
                }
              })(),
            }))
            .filter((x) => x.mtime > 0)
            .sort((a, b) => b.mtime - a.mtime);
          for (const item of entries) {
            candidates.push(item.exe);
          }
        } catch {
          // ignore
        }
      }
    }

    // 3. PATH 下的原生 codex.exe
    const pathEntries = (process.env.PATH || '').split(';').filter(Boolean);
    for (const dir of pathEntries) {
      candidates.push(path.join(dir, 'codex.exe'));
    }

    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return { command: candidate, prefixArgs: [], ok: true };
      }
    }

    // 4. 兜底：通过当前 Node 可执行文件直接运行 npm codex.js（同样保持 shell: false 零注入风险）
    if (process.env.APPDATA) {
      const jsEntry = path.join(
        process.env.APPDATA,
        'npm',
        'node_modules',
        '@openai',
        'codex',
        'bin',
        'codex.js'
      );
      if (fs.existsSync(jsEntry)) {
        return { command: process.execPath, prefixArgs: [jsEntry], ok: true };
      }
    }

    return { command: 'codex.exe', prefixArgs: [], ok: false };
  }

  return { command: 'codex', prefixArgs: [], ok: true };
}

export function parseCodexJsonlOutput(stdout) {
  const lines = String(stdout || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let threadId = '';
  const messages = [];
  let usage = null;
  let errorMsg = '';

  for (const line of lines) {
    if (!line.startsWith('{') || !line.endsWith('}')) continue;
    try {
      const ev = JSON.parse(line);
      if (ev.type === 'thread.started' && ev.thread_id) {
        threadId = String(ev.thread_id);
      } else if (ev.type === 'item.completed' && ev.item) {
        if (ev.item.type === 'agent_message' && typeof ev.item.text === 'string') {
          messages.push(ev.item.text);
        }
      } else if (ev.type === 'turn.completed' && ev.usage) {
        usage = {
          inputTokens: Number(ev.usage.input_tokens || 0),
          cacheReadTokens: Number(ev.usage.cached_input_tokens || 0),
          outputTokens: Number(ev.usage.output_tokens || 0),
          thinkingTokens: Number(ev.usage.reasoning_output_tokens || 0),
        };
      } else if (ev.type === 'error' || ev.type === 'turn.failed') {
        errorMsg = ev.message || ev.error?.message || JSON.stringify(ev);
      }
    } catch {
      // ignore non-JSON lines
    }
  }

  return {
    threadId,
    text: messages.length > 0 ? messages[messages.length - 1].trim() : '',
    allMessages: messages,
    usage,
    errorMsg,
  };
}

export function buildCodexExecArgs({
  prefixArgs = [],
  workDir,
  permissionMode = 'read_only',
  modelOverride = '',
  reasoningEffort = '',
}) {
  const isReadOnly = permissionMode !== 'controlled_edit';
  const args = [
    ...prefixArgs,
    'exec',
    '--ephemeral',
    '--skip-git-repo-check',
    '--color',
    'never',
    '--json',
    '-c',
    'mcp_servers={}',
    '-s',
    isReadOnly ? 'read-only' : 'workspace-write',
    '-C',
    workDir,
  ];

  const cleanModel = String(modelOverride || '').trim();
  if (cleanModel && /^[a-zA-Z0-9._:/-]+$/.test(cleanModel)) {
    args.push('-m', cleanModel);
  }

  const cleanEffort = String(reasoningEffort || '').trim().toLowerCase();
  if (['low', 'medium', 'high', 'xhigh'].includes(cleanEffort)) {
    args.push('-c', `model_reasoning_effort="${cleanEffort}"`);
  }

  // '-' 表示从 stdin 读取完整任务提示词，彻底规避命令行长度与转义问题
  args.push('-');
  return args;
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

export const CodexCliAdapter = {
  id: 'codex-cli',
  label: '龙娘 Astra (Codex CLI · 秘密武器)',

  async checkHealth(store) {
    const bin = resolveCodexBinary();
    const meta = readCodexPublicMeta();
    const cfg = store ? store.getConfig() : {};
    const effectiveModel = cfg.astraModelOverride || meta.model || 'codex-default';
    const effectiveEffort = cfg.astraReasoningEffort || meta.reasoningEffort || 'high';
    const start = Date.now();

    if (!bin.ok && process.platform === 'win32') {
      return {
        ok: false,
        engine: 'codex-cli',
        model: effectiveModel,
        reasoningEffort: effectiveEffort,
        message: '未检测到本地 Codex CLI（请先安装 @openai/codex 或配置 GEMINI_EMPIRE_CODEX_BIN）',
        checkedInMs: Date.now() - start,
      };
    }

    try {
      const { stdout } = await execFileAsync(bin.command, [...bin.prefixArgs, '--version'], {
        shell: false,
        timeout: 8000,
        windowsHide: true,
        env: scrubEnv(),
      });
      return {
        ok: true,
        engine: 'codex-cli',
        version: stdout.trim(),
        model: effectiveModel,
        reasoningEffort: effectiveEffort,
        checkedInMs: Date.now() - start,
      };
    } catch (err) {
      return {
        ok: false,
        engine: 'codex-cli',
        model: effectiveModel,
        reasoningEffort: effectiveEffort,
        message: `Codex CLI 检测失败: ${err?.message || String(err)}`,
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
    reasoningEffort = '',
    timeoutMs = 300000,
    signal,
    onSpawn,
  }) {
    const bin = resolveCodexBinary();
    if (!bin.ok && process.platform === 'win32') {
      throw new Error(
        '未检测到本地 Codex CLI 原生可执行文件。请确认已安装 Codex CLI，或通过环境变量 GEMINI_EMPIRE_CODEX_BIN 指定路径。'
      );
    }

    const workDir = cwd && fs.existsSync(cwd) ? cwd : process.cwd();
    const isReadOnly = permissionMode !== 'controlled_edit';
    const cfg = store ? store.getConfig() : {};
    const meta = readCodexPublicMeta();
    const effectiveModel = String(modelOverride || cfg.astraModelOverride || '').trim();
    const effectiveEffort = String(reasoningEffort || cfg.astraReasoningEffort || '').trim();
    const displayModel = effectiveModel || meta.model || 'codex-default';

    const args = buildCodexExecArgs({
      prefixArgs: bin.prefixArgs,
      workDir,
      permissionMode,
      modelOverride: effectiveModel,
      reasoningEffort: effectiveEffort,
    });

    const preamble = isReadOnly ? ASTRA_READ_ONLY_PREAMBLE : ASTRA_CONTROLLED_EDIT_PREAMBLE;
    const finalPrompt = `${preamble}\n\n---\n\n${String(prompt || '').trim()}\n`;

    const startedAt = Date.now();

    return new Promise((resolve, reject) => {
      const child = spawn(bin.command, args, {
        cwd: workDir,
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe'],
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

      const timer = setTimeout(() => {
        timedOut = true;
        killChild();
      }, timeoutMs);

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
        reject(new Error(`启动 Codex CLI 失败: ${err.message}`));
      });

      child.on('close', async (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);

        const wallDurationMs = Date.now() - startedAt;

        if (cancelled) {
          const err = new Error('龙娘任务已被手动取消');
          err.code = 'CANCELLED';
          err.durationMs = wallDurationMs;
          reject(err);
          return;
        }

        if (timedOut) {
          const err = new Error(`龙娘任务执行超时（超过 ${Math.round(timeoutMs / 1000)} 秒）`);
          err.code = 'TIMEOUT';
          err.durationMs = wallDurationMs;
          reject(err);
          return;
        }

        const parsed = parseCodexJsonlOutput(stdout);

        if (code === 0 && parsed.text) {
          const diffSummary = isReadOnly ? '' : await getGitDiffSummary(workDir);
          resolve({
            text: parsed.text,
            model: displayModel,
            usage: parsed.usage,
            durationMs: wallDurationMs,
            diffSummary,
          });
          return;
        }

        const errorMsg =
          parsed.errorMsg ||
          stderr.trim().slice(-500) ||
          stdout.trim().slice(-500) ||
          `Codex CLI 异常退出 (exit code ${code})`;
        const err = new Error(errorMsg);
        err.durationMs = wallDurationMs;
        err.model = displayModel;
        err.usage = parsed.usage;
        reject(err);
      });

      // 写入完整提示词并立即关闭 stdin，防止 codex exec 挂起等待输入
      try {
        child.stdin.end(finalPrompt, 'utf8');
      } catch {
        // ignore if already closed
      }
    });
  },
};

#!/usr/bin/env node
/**
 * LynkCoHelper Web 服务（方案一本地运行的 HTTP 封装）
 *
 * - 使用 express 提供 HTTP 接口，配置按字符串 key 存储在 server/user.json。
 * - 首次请求传 env.json 内容，后续只需传 key。
 * - 每次执行前将对应 key 的配置写入 server/env.json，执行 lynkco_daily_tasks.py，
 *   执行后把刷新得到的 token / refreshToken / tokenExpireAt 回写 user.json。
 * - nativeAppKey / nativeAppSecret 缺失时，优先从已有存储中取；
 *   都没有时通过本机 gh 触发 extract-appsecret 工作流，解析一次性链接并回填存储。
 * - 所有运行产出（user.json、env.json、logs/）均保存在 server 目录下；日志同时输出到终端与文件。
 *
 * 环境变量（均可选）：
 *   PORT                        监听端口，默认 3000
 *   HOST                        监听地址，默认 0.0.0.0
 *   CORS_ORIGIN                 允许跨域的来源，默认 *
 *   LYNKCO_PYTHON               python 命令，默认 python3（Windows 为 python）
 *   LYNKCO_REPO                 GitHub 仓库 owner/repo，默认自动探测当前仓库
 *   LYNKCO_WORKFLOW_REF         工作流分支，默认 main
 *   LYNKCO_RUN_TIMEOUT_MS       执行每日任务超时，默认 600000
 *   LYNKCO_EXTRACT_TIMEOUT_MS   等待密钥提取工作流超时，默认 3900000
 *   LYNKCO_LOG_FILE             日志文件路径，默认 server/logs/server.log
 *
 * 启动：node server/index.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const express = require('express');
const { execFile, spawn } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

const SERVER_DIR = __dirname;
const REPO_ROOT = path.resolve(__dirname, '..');
const HELPER_DIR = path.join(REPO_ROOT, 'LynkCoHelper');
const ENV_FILE = path.join(SERVER_DIR, 'env.json');
const USER_FILE = path.join(SERVER_DIR, 'user.json');
const LOG_DIR = path.join(SERVER_DIR, 'logs');
const LOG_FILE = process.env.LYNKCO_LOG_FILE
  ? path.resolve(process.env.LYNKCO_LOG_FILE)
  : path.join(LOG_DIR, 'server.log');
const PYTHON_TASK = 'lynkco_daily_tasks.py';

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';
const PYTHON_BIN = process.env.LYNKCO_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const WORKFLOW_FILE = 'extract-appsecret.yml';
const WORKFLOW_REF = process.env.LYNKCO_WORKFLOW_REF || 'main';
const RUN_TIMEOUT_MS = Number(process.env.LYNKCO_RUN_TIMEOUT_MS || 10 * 60 * 1000);
const EXTRACT_TIMEOUT_MS = Number(process.env.LYNKCO_EXTRACT_TIMEOUT_MS || 65 * 60 * 1000);

const SECTION_DEFAULTS = {
  user: {
    username: '',
    password: '',
    token: '',
    refreshToken: '',
    deviceId: '',
    tokenExpireAt: '',
  },
  secrets: {
    nativeAppKey: '',
    nativeAppSecret: '',
    nativeAppCode: '',
    loginAppCode: '',
  },
  notify: {
    barkKey: '',
    feiShuWebhook: '',
    dingTalkWebhook: '',
    weComWebhook: '',
  },
  ai: {
    provider: 'chatanywhere',
    model: 'gpt-4o-mini',
    apiKey: '',
  },
};

const SECTIONS = Object.keys(SECTION_DEFAULTS);
const FLAT_ALIASES = {
  username: 'user',
  password: 'user',
  token: 'user',
  refreshToken: 'user',
  deviceId: 'user',
  tokenExpireAt: 'user',
  nativeAppKey: 'secrets',
  nativeAppSecret: 'secrets',
  nativeAppCode: 'secrets',
  loginAppCode: 'secrets',
  barkKey: 'notify',
  feiShuWebhook: 'notify',
  dingTalkWebhook: 'notify',
  weComWebhook: 'notify',
  provider: 'ai',
  model: 'ai',
  apiKey: 'ai',
};

function ensureParentDir(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
}

const LOG_MAX_BYTES = Number(process.env.LYNKCO_LOG_MAX_BYTES || 10 * 1024 * 1024);
const LOG_RETENTION_MS = Number(process.env.LYNKCO_LOG_RETENTION_DAYS || 10) * 24 * 60 * 60 * 1000;
let nextLogCleanupAt = 0;
let currentLogDate = '';
let currentLogFile = '';

function logDateKey(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getDailyLogFile(date) {
  const dateKey = logDateKey(date);
  if (dateKey !== currentLogDate || !currentLogFile) {
    currentLogDate = dateKey;
    const ext = path.extname(LOG_FILE);
    const base = ext ? LOG_FILE.slice(0, -ext.length) : LOG_FILE;
    currentLogFile = `${base}-${dateKey}${ext || '.log'}`;
  }
  return currentLogFile;
}

function pruneExpiredLogs(now) {
  if (now < nextLogCleanupAt) return;
  nextLogCleanupAt = now + 10 * 60 * 1000;
  const dir = path.dirname(LOG_FILE);
  const ext = path.extname(LOG_FILE);
  const baseName = path.basename(LOG_FILE, ext);
  const prefix = `${baseName}-`;
  let entries;
  try {
    entries = fs.readdirSync(dir);
  } catch (_) {
    return;
  }
  for (const name of entries) {
    if (!name.startsWith(prefix) || !/^\d{4}-\d{2}-\d{2}/.test(name.slice(prefix.length))) continue;
    const filePath = path.join(dir, name);
    try {
      const stat = fs.statSync(filePath);
      if (stat.isFile() && now - stat.mtimeMs > LOG_RETENTION_MS) {
        fs.unlinkSync(filePath);
      }
    } catch (_) {
      // 忽略并发清理/删除导致的错误
    }
  }
}

function rotateLogIfNeeded(filePath, incomingBytes) {
  let size = 0;
  try {
    size = fs.statSync(filePath).size;
  } catch (_) {
    return filePath;
  }
  if (size === 0 || size + incomingBytes <= LOG_MAX_BYTES) return filePath;
  let rotated = `${filePath}.1`;
  let counter = 2;
  while (fs.existsSync(rotated)) rotated = `${filePath}.${counter++}`;
  try {
    fs.renameSync(filePath, rotated);
  } catch (error) {
    console.error(`[warn] 无法轮转日志文件 ${filePath}: ${error.message}`);
  }
  return filePath;
}

let logStreamAvailable = true;

function writeLogLine(level, message) {
  const timestamp = new Date().toISOString();
  const line = `[${timestamp}] [${level}] ${message}`;
  if (level === 'ERROR') {
    console.error(line);
  } else if (level === 'WARN') {
    console.warn(line);
  } else {
    console.log(line);
  }
  if (!logStreamAvailable) return;
  try {
    ensureParentDir(LOG_FILE);
    const now = new Date();
    const content = line + '\n';
    const dailyFile = getDailyLogFile(now);
    rotateLogIfNeeded(dailyFile, Buffer.byteLength(content, 'utf8'));
    pruneExpiredLogs(now.getTime());
    fs.appendFileSync(dailyFile, content, 'utf8');
  } catch (error) {
    logStreamAvailable = false;
    console.error(`[warn] 无法写入日志文件 ${LOG_FILE}: ${error.message}`);
  }
}

function logInfo(message) {
  writeLogLine('INFO', message);
}

function logWarn(message) {
  writeLogLine('WARN', message);
}

function logError(message) {
  writeLogLine('ERROR', message);
}

function logMultiline(level, prefix, text) {
  if (!text) return;
  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (line) writeLogLine(level, `${prefix} ${line}`);
  }
}

let operationChain = Promise.resolve();

function withLock(task) {
  const run = operationChain.then(task, task);
  operationChain = run.then(() => {}, () => {});
  return run;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeKey(rawKey) {
  if (typeof rawKey === 'string') {
    const trimmed = rawKey.trim();
    return trimmed || null;
  }
  return null;
}

function loadStorage() {
  if (!fs.existsSync(USER_FILE)) return {};
  const raw = fs.readFileSync(USER_FILE, 'utf8').trim();
  if (!raw) return {};
  const data = JSON.parse(raw);
  if (!isPlainObject(data)) {
    throw new Error('user.json 格式错误：顶层应为以字符串 key 为键的对象');
  }
  return data;
}

function atomicWriteJson(filePath, data) {
  ensureParentDir(filePath);
  const content = JSON.stringify(data, null, 2) + '\n';
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
  try {
    fs.renameSync(tmpPath, filePath);
  } catch (error) {
    // 文件被 bind mount 为单个文件时 rename 会失败（EBUSY），退化为直接覆盖写入
    if (error.code === 'EBUSY' || error.code === 'EXDEV' || error.code === 'EPERM') {
      fs.writeFileSync(filePath, content, { encoding: 'utf8', mode: 0o600 });
      try {
        fs.unlinkSync(tmpPath);
      } catch (_) {
        // ignore
      }
      return;
    }
    throw error;
  }
}

function saveStorage(storage) {
  atomicWriteJson(USER_FILE, storage);
}

function extractIncomingConfig(body) {
  const incoming = {};
  const source = isPlainObject(body.env) ? body.env : body;
  for (const section of SECTIONS) {
    if (isPlainObject(source[section])) {
      incoming[section] = { ...source[section] };
    }
  }
  for (const [field, section] of Object.entries(FLAT_ALIASES)) {
    if (body[field] !== undefined && !(incoming[section] && incoming[section][field] !== undefined)) {
      incoming[section] = { ...(incoming[section] || {}), [field]: body[field] };
    }
  }
  return incoming;
}

function mergeEntry(entry, incoming) {
  const merged = { ...entry };
  for (const section of SECTIONS) {
    if (!incoming[section]) continue;
    merged[section] = { ...(isPlainObject(merged[section]) ? merged[section] : {}), ...incoming[section] };
  }
  return merged;
}

function hasAnyConfig(incoming) {
  return SECTIONS.some((section) => incoming[section] && Object.keys(incoming[section]).length > 0);
}

function hasValue(value) {
  return typeof value === 'string' ? value.trim() !== '' : value !== undefined && value !== null && value !== '';
}

function hasCompleteSecrets(secrets) {
  return Boolean(secrets && hasValue(secrets.nativeAppKey) && hasValue(secrets.nativeAppSecret));
}

function fillSecretsFromStorage(entry, storage) {
  if (hasCompleteSecrets(entry.secrets)) return entry;

  const candidate = Object.values(storage).find(
    (item) => isPlainObject(item) && hasCompleteSecrets(item.secrets)
  );
  if (candidate) {
    entry.secrets = {
      ...(isPlainObject(entry.secrets) ? entry.secrets : {}),
      nativeAppKey: entry.secrets && hasValue(entry.secrets.nativeAppKey)
        ? entry.secrets.nativeAppKey
        : candidate.secrets.nativeAppKey,
      nativeAppSecret: entry.secrets && hasValue(entry.secrets.nativeAppSecret)
        ? entry.secrets.nativeAppSecret
        : candidate.secrets.nativeAppSecret,
    };
  }
  return entry;
}

async function resolveRepoSlug() {
  if (process.env.LYNKCO_REPO) return process.env.LYNKCO_REPO.trim();
  try {
    const { stdout } = await execFileAsync('gh', ['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner'], {
      cwd: REPO_ROOT,
      timeout: 30000,
      maxBuffer: 1024 * 1024,
    });
    const slug = stdout.trim();
    if (slug) return slug;
  } catch (_) {
    // fall through to git remote
  }
  try {
    const { stdout } = await execFileAsync('git', ['remote', 'get-url', 'origin'], {
      cwd: REPO_ROOT,
      timeout: 30000,
      maxBuffer: 1024 * 1024,
    });
    const match = stdout.trim().match(/github\.com[:/]([^/]+\/[^/.]+?)(?:\.git)?$/i);
    if (match) return match[1];
  } catch (_) {
    // ignore
  }
  throw new Error('无法确定 GitHub 仓库，请设置环境变量 LYNKCO_REPO=owner/repo');
}

async function gh(args, options = {}) {
  try {
    return await execFileAsync('gh', args, {
      cwd: REPO_ROOT,
      timeout: options.timeout || 120000,
      maxBuffer: options.maxBuffer || 50 * 1024 * 1024,
      env: process.env,
    });
  } catch (error) {
    const stderr = (error.stderr || '').toString().trim();
    const stdout = (error.stdout || '').toString().trim();
    const detail = stderr || stdout || error.message;
    throw new Error(`gh ${args.slice(0, 3).join(' ')} 执行失败: ${detail}`);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function listWorkflowRuns(repoSlug) {
  const { stdout } = await gh([
    'run', 'list',
    '-R', repoSlug,
    '--workflow', WORKFLOW_FILE,
    '--limit', '20',
    '--json', 'databaseId,createdAt,status,conclusion',
  ]);
  const parsed = JSON.parse(stdout.trim() || '[]');
  return Array.isArray(parsed) ? parsed : [];
}

function extractDispatchLink(logText) {
  const clean = logText.replace(/\x1b\[[0-9;]*m/g, '');
  const directLinks = [...clean.matchAll(/https?:\/\/[^\s"'<>]*\/burn\/[A-Za-z0-9_-]+/g)]
    .map((match) => match[0].replace(/[),.;]+$/, ''));
  if (directLinks.length > 0) return directLinks[directLinks.length - 1];

  const lines = clean.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    if (!lines[i].includes('[+] 一次性取件链接')) continue;
    for (let j = i; j < Math.min(i + 4, lines.length); j += 1) {
      const match = lines[j].match(/https?:\/\/[^\s"'<>]+/);
      if (match) return match[0].replace(/[),.;]+$/, '');
    }
  }
  throw new Error('未在 extract-appsecret 运行日志中找到一次性取件链接');
}

function matchSecretsInText(text) {
  const keyMatch = text.match(/nativeAppKey["']?\s*[:=]\s*["']?([^\s"',}<\\]+)/i);
  const secretMatch = text.match(/nativeAppSecret["']?\s*[:=]\s*["']?([^\s"',}<\\]+)/i);
  const nativeAppKey = keyMatch ? keyMatch[1].trim() : '';
  const nativeAppSecret = secretMatch ? secretMatch[1].trim() : '';
  if (!nativeAppKey || !nativeAppSecret) return null;
  return { nativeAppKey, nativeAppSecret };
}

function parseExtractedSecrets(text) {
  const candidates = [];
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch (_) {
    // 非 JSON 响应直接按文本解析
  }

  if (parsed !== null) {
    const strings = [];
    const collect = (value) => {
      if (typeof value === 'string') {
        strings.push(value);
      } else if (Array.isArray(value)) {
        value.forEach(collect);
      } else if (isPlainObject(value)) {
        Object.values(value).forEach(collect);
      }
    };
    collect(parsed);
    candidates.push(...strings);
    if (isPlainObject(parsed) && parsed.expired) {
      throw new Error('取件链接已过期或已被使用');
    }
  }
  candidates.push(text);

  for (const candidate of candidates) {
    const matched = matchSecretsInText(candidate);
    if (matched) return matched;
  }
  throw new Error('取件链接内容中未解析到 nativeAppKey / nativeAppSecret');
}

async function fetchSecretsFromLink(link) {
  const response = await fetch(link, {
    redirect: 'follow',
    headers: {
      'User-Agent': 'LynkCoHelper-server/1.0',
      Accept: 'application/json, text/plain, text/html;q=0.9',
    },
  });
  if (!response.ok) {
    throw new Error(`打开一次性取件链接失败: HTTP ${response.status}`);
  }
  const text = await response.text();
  return parseExtractedSecrets(text);
}

async function fetchSecretsViaGh() {
  const repoSlug = await resolveRepoSlug();
  const beforeRuns = await listWorkflowRuns(repoSlug);
  const beforeIds = new Set(beforeRuns.map((run) => String(run.databaseId)));
  const triggerTime = Date.now();

  await gh(['workflow', 'run', WORKFLOW_FILE, '-R', repoSlug, '--ref', WORKFLOW_REF]);
  logInfo(`[secrets] 已触发 ${WORKFLOW_FILE}（${repoSlug}@${WORKFLOW_REF}），等待运行记录...`);

  let runId = null;
  const discoverDeadline = Date.now() + 2 * 60 * 1000;
  while (Date.now() < discoverDeadline) {
    await sleep(5000);
    const runs = await listWorkflowRuns(repoSlug);
    const newRuns = runs.filter((run) => !beforeIds.has(String(run.databaseId)));
    if (newRuns.length > 0) {
      newRuns.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
      const picked = newRuns[0];
      if (new Date(picked.createdAt).getTime() >= triggerTime - 60000) {
        runId = picked.databaseId;
        break;
      }
    }
  }
  if (!runId) {
    throw new Error('触发 extract-appsecret 后未找到新的运行记录，请检查 gh 权限或 workflow 是否在默认分支');
  }
  logInfo(`[secrets] 已找到运行记录 id=${runId}，等待提取完成（可能耗时较久）...`);

  const deadline = Date.now() + EXTRACT_TIMEOUT_MS;
  let conclusion = '';
  while (Date.now() < deadline) {
    await sleep(10000);
    const { stdout } = await gh([
      'run', 'view', String(runId),
      '-R', repoSlug,
      '--json', 'status,conclusion',
    ]);
    const info = JSON.parse(stdout.trim() || '{}');
    if (info.status === 'completed') {
      conclusion = info.conclusion || '';
      break;
    }
  }
  if (conclusion !== 'success') {
    throw new Error(
      conclusion
        ? `extract-appsecret 运行结束但未成功: conclusion=${conclusion}`
        : '等待 extract-appsecret 运行超时'
    );
  }

  const { stdout: logText } = await gh([
    'run', 'view', String(runId),
    '-R', repoSlug,
    '--log',
  ], { maxBuffer: 100 * 1024 * 1024 });
  const link = extractDispatchLink(logText);
  const secrets = await fetchSecretsFromLink(link);
  logInfo('[secrets] 已通过一次性取件链接获取 nativeAppKey / nativeAppSecret');
  return secrets;
}

function buildEnvJson(entry) {
  const result = {};
  for (const section of SECTIONS) {
    result[section] = {
      ...SECTION_DEFAULTS[section],
      ...(isPlainObject(entry[section]) ? entry[section] : {}),
    };
  }
  // 测试模式：不缓存复用旧 token，每次运行前清空，强制脚本用 refreshToken 重新续期。
  result.user.token = '';
  result.user.tokenExpireAt = '';
  return result;
}

function syncRefreshedUserToEntry(entry) {
  try {
    if (!fs.existsSync(ENV_FILE)) return;
    const current = JSON.parse(fs.readFileSync(ENV_FILE, 'utf8'));
    if (!isPlainObject(current) || !isPlainObject(current.user)) return;
    entry.user = {
      ...(isPlainObject(entry.user) ? entry.user : {}),
      ...current.user,
    };
  } catch (error) {
    logWarn(`[warn] 执行后回读 env.json 失败: ${error.message}`);
  }
}

function runPythonTask() {
  return new Promise((resolve, reject) => {
    const child = spawn(PYTHON_BIN, [PYTHON_TASK], {
      cwd: HELPER_DIR,
      env: {
        ...process.env,
        PYTHONUTF8: '1',
        PYTHONIOENCODING: 'utf-8',
        LYNKCO_ENV_FILE: ENV_FILE,
      },
      windowsHide: true,
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 5000).unref();
    }, RUN_TIMEOUT_MS);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(new Error(`启动 Python 任务失败: ${error.message}`));
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(new Error(`执行 ${PYTHON_TASK} 超时（${RUN_TIMEOUT_MS}ms）`));
        return;
      }
      resolve({ code, signal, stdout, stderr });
    });
  });
}

async function executeForKey(rawKey, body) {
  const key = normalizeKey(rawKey);
  if (!key) {
    const error = new Error('key 必须为非空字符串，例如 {"key": "qwz"}');
    error.statusCode = 400;
    throw error;
  }

  return withLock(async () => {
    const storage = loadStorage();
    const incoming = extractIncomingConfig(body || {});
    const exists = Boolean(storage[key]);
    if (!exists && !hasAnyConfig(incoming)) {
      const error = new Error(`user.json 中不存在 key=${key}，首次请求需同时传入 env.json 配置参数`);
      error.statusCode = 400;
      throw error;
    }

    const entry = mergeEntry(
      exists && isPlainObject(storage[key]) ? storage[key] : {},
      incoming
    );

    fillSecretsFromStorage(entry, storage);
    if (!hasCompleteSecrets(entry.secrets)) {
      const fetched = await fetchSecretsViaGh();
      entry.secrets = {
        ...(isPlainObject(entry.secrets) ? entry.secrets : {}),
        nativeAppKey: fetched.nativeAppKey,
        nativeAppSecret: fetched.nativeAppSecret,
      };
    }

    storage[key] = entry;
    saveStorage(storage);
    atomicWriteJson(ENV_FILE, buildEnvJson(entry));

    logInfo(`[run] key=${key} 开始执行 ${PYTHON_TASK}`);
    const taskResult = await runPythonTask();
    logMultiline('INFO', `[python][key=${key}][stdout]`, taskResult.stdout);
    logMultiline('ERROR', `[python][key=${key}][stderr]`, taskResult.stderr);

    const latestStorage = loadStorage();
    const latestEntry = isPlainObject(latestStorage[key]) ? latestStorage[key] : entry;
    syncRefreshedUserToEntry(latestEntry);
    latestStorage[key] = latestEntry;
    saveStorage(latestStorage);

    const ok = taskResult.code === 0;
    logInfo(`[run] key=${key} 执行结束 code=${taskResult.code}`);
    return {
      ok,
      key,
      exitCode: taskResult.code,
      signal: taskResult.signal,
      stdout: taskResult.stdout,
      stderr: taskResult.stderr,
    };
  });
}

const app = express();

app.use((req, res, next) => {
  const requestOrigin = req.headers.origin;
  const allowOrigin = CORS_ORIGIN === '*' ? (requestOrigin || '*') : CORS_ORIGIN;
  res.setHeader('Access-Control-Allow-Origin', allowOrigin);
  if (allowOrigin !== '*') {
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  const requestedHeaders = req.headers['access-control-request-headers'];
  res.setHeader(
    'Access-Control-Allow-Headers',
    requestedHeaders || 'Content-Type, Authorization, X-Requested-With'
  );
  res.setHeader('Access-Control-Max-Age', '600');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
});

app.use(express.json({ limit: '1mb' }));

app.use((req, res, next) => {
  const startedAt = Date.now();
  res.on('finish', () => {
    logInfo(`[http] ${req.method} ${req.originalUrl} -> ${res.statusCode} (${Date.now() - startedAt}ms)`);
  });
  next();
});

app.get(['/', '/health'], (req, res) => {
  res.json({ ok: true, service: 'LynkCoHelper', endpoint: 'POST /run' });
});

async function handleRun(rawKey, body, res) {
  try {
    const result = await executeForKey(rawKey, body);
    res.status(result.ok ? 200 : 500).json(result);
  } catch (error) {
    const statusCode = error.statusCode || 500;
    logError(`[run] 执行失败: ${error.message}`);
    res.status(statusCode).json({ ok: false, error: error.message });
  }
}

async function deleteKey(rawKey) {
  const key = normalizeKey(rawKey);
  if (!key) {
    const error = new Error('key 必须为非空字符串，例如 /run?key=qwz');
    error.statusCode = 400;
    throw error;
  }
  return withLock(() => {
    const storage = loadStorage();
    if (!Object.prototype.hasOwnProperty.call(storage, key)) {
      const error = new Error(`user.json 中不存在 key=${key}`);
      error.statusCode = 404;
      throw error;
    }
    delete storage[key];
    saveStorage(storage);
    logInfo(`[delete] 已删除 key=${key}`);
    return { ok: true, key, deleted: true };
  });
}

function listKeys() {
  return withLock(() => {
    const storage = loadStorage();
    const keys = Object.keys(storage)
      .filter((key) => normalizeKey(key) !== null)
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    return { ok: true, keys };
  });
}

app.post('/run', async (req, res) => {
  const body = isPlainObject(req.body) ? req.body : {};
  await handleRun(body.key, body, res);
});

app.get('/run', async (req, res) => {
  await handleRun(req.query.key, {}, res);
});

app.delete('/run', async (req, res) => {
  try {
    const result = await deleteKey(req.query.key);
    res.json(result);
  } catch (error) {
    const statusCode = error.statusCode || 500;
    logError(`[delete] 删除失败: ${error.message}`);
    res.status(statusCode).json({ ok: false, error: error.message });
  }
});

app.get('/keys', async (req, res) => {
  try {
    res.json(await listKeys());
  } catch (error) {
    const statusCode = error.statusCode || 500;
    logError(`[keys] 获取失败: ${error.message}`);
    res.status(statusCode).json({ ok: false, error: error.message });
  }
});

app.use((req, res) => {
  res.status(404).json({
    ok: false,
    error: 'Not Found，可用接口：GET /health、POST /run、GET /run?key=qwz、DELETE /run?key=qwz、GET /keys',
  });
});

app.use((error, req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }
  if (error.type === 'entity.parse.failed') {
    res.status(400).json({ ok: false, error: '请求体不是合法的 JSON' });
    return;
  }
  if (error.type === 'entity.too.large') {
    res.status(413).json({ ok: false, error: '请求体过大' });
    return;
  }
  logError(`[server] 未处理异常: ${error.message}`);
  res.status(error.statusCode || error.status || 500).json({ ok: false, error: error.message });
});

ensureParentDir(LOG_FILE);

const server = app.listen(PORT, HOST, () => {
  logInfo(`LynkCoHelper server listening on http://${HOST}:${PORT}`);
  logInfo(`storage: ${USER_FILE}`);
  logInfo(`env: ${ENV_FILE}`);
  logInfo(`log: ${LOG_FILE}`);
});

// service/main.ts
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { isAbsolute } from "node:path";

// service/opencode-command.ts
import { accessSync, constants, statSync } from "node:fs";
import { homedir as osHomedir } from "node:os";
import * as nodePath from "node:path";
function envValue(env, name) {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === wanted && typeof value === "string")
      return value;
  }
  return "";
}
function stripQuotes(value) {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && (trimmed.startsWith('"') && trimmed.endsWith('"') || trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}
function expandHome(value, home, platform) {
  if (!value.startsWith("~"))
    return value;
  if (value === "~")
    return home;
  if (value.startsWith("~/") || value.startsWith("~\\")) {
    const rest = value.slice(2);
    return platform === "win32" ? nodePath.win32.join(home, rest) : nodePath.posix.join(home, rest);
  }
  return value;
}
function defaultIsExecutable(candidate, platform) {
  try {
    const stat = statSync(candidate);
    if (!stat.isFile())
      return false;
    if (platform === "win32") {
      const ext = nodePath.win32.extname(candidate).toLowerCase();
      return ext === "" || [".exe", ".cmd", ".bat", ".com"].includes(ext);
    }
    accessSync(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
function windowsExtensions(env) {
  const raw = envValue(env, "PATHEXT") || envValue(env, "PathExt") || ".COM;.EXE;.BAT;.CMD";
  const fromEnv = raw.split(";").map((value) => value.trim().toLowerCase()).filter(Boolean);
  const preferred = [".exe", ".cmd", ".bat", ".com"];
  const rest = fromEnv.filter((ext) => !preferred.includes(ext) && ext.startsWith("."));
  return [...preferred, ...rest];
}
function pathFor(platform) {
  return platform === "win32" ? nodePath.win32 : nodePath.posix;
}
function resolveOpenCodeCandidates(options = {}) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const pathImpl = pathFor(platform);
  const isExecutable = options.isExecutable ?? defaultIsExecutable;
  const home = options.home ?? (platform === "win32" ? envValue(env, "USERPROFILE") || envValue(env, "HOME") || osHomedir() : envValue(env, "HOME") || osHomedir());
  const candidates = [];
  const seen = new Set;
  const push = (candidate) => {
    const trimmed = candidate.trim();
    if (!trimmed)
      return;
    const key = platform === "win32" ? trimmed.toLowerCase() : trimmed;
    if (seen.has(key) || !isExecutable(trimmed, platform))
      return;
    seen.add(key);
    candidates.push(trimmed);
  };
  const pushWithWindowsExtensions = (candidate) => {
    if (platform === "win32" && pathImpl.extname(candidate) === "") {
      for (const ext of windowsExtensions(env))
        push(`${candidate}${ext}`);
    }
    push(candidate);
  };
  for (const name of ["OPENCODE_BINARY", "OPENCODE_PATH", "OPENCHAMBER_OPENCODE_PATH", "OPENCHAMBER_OPENCODE_BIN"]) {
    const raw = stripQuotes(envValue(env, name));
    if (!raw)
      continue;
    const expanded = expandHome(raw, home, platform);
    const looksLikePath = pathImpl.isAbsolute(expanded) || /[\\/]/.test(expanded);
    if (looksLikePath) {
      const resolved = pathImpl.isAbsolute(expanded) ? expanded : pathImpl.resolve(expanded);
      pushWithWindowsExtensions(resolved);
      const names = platform === "win32" ? ["opencode.exe", "opencode.cmd", "opencode.bat"] : ["opencode"];
      for (const binaryName of names)
        push(pathImpl.join(resolved, binaryName));
    } else {
      pushWithWindowsExtensions(expanded);
    }
  }
  const pathValue = envValue(env, "PATH");
  const segments = pathValue.split(platform === "win32" ? ";" : ":").map((segment) => stripQuotes(segment)).filter(Boolean);
  const pathNames = platform === "win32" ? [...windowsExtensions(env).map((ext) => `opencode${ext}`), "opencode"] : ["opencode"];
  for (const dir of segments) {
    for (const name of pathNames)
      push(pathImpl.join(dir, name));
  }
  const fallbacks = platform === "win32" ? (() => {
    const userProfile = envValue(env, "USERPROFILE") || home;
    const appData = envValue(env, "APPDATA") || pathImpl.join(userProfile, "AppData", "Roaming");
    const localAppData = envValue(env, "LOCALAPPDATA") || pathImpl.join(userProfile, "AppData", "Local");
    const programData = envValue(env, "PROGRAMDATA") || "C:\\ProgramData";
    const programFiles = envValue(env, "PROGRAMFILES") || "C:\\Program Files";
    const programFilesX86 = envValue(env, "PROGRAMFILES(X86)") || "C:\\Program Files (x86)";
    return [
      pathImpl.join(userProfile, ".opencode", "bin", "opencode.exe"),
      pathImpl.join(userProfile, ".opencode", "bin", "opencode.cmd"),
      pathImpl.join(appData, "npm", "opencode.cmd"),
      pathImpl.join(appData, "npm", "opencode.exe"),
      pathImpl.join(programFiles, "nodejs", "opencode.cmd"),
      pathImpl.join(programFiles, "nodejs", "opencode.exe"),
      pathImpl.join(programFilesX86, "nodejs", "opencode.cmd"),
      pathImpl.join(programFilesX86, "nodejs", "opencode.exe"),
      pathImpl.join(userProfile, "scoop", "shims", "opencode.exe"),
      pathImpl.join(userProfile, "scoop", "shims", "opencode.cmd"),
      pathImpl.join(programData, "chocolatey", "bin", "opencode.exe"),
      pathImpl.join(programData, "chocolatey", "bin", "opencode.cmd"),
      pathImpl.join(userProfile, ".bun", "bin", "opencode.exe"),
      pathImpl.join(userProfile, ".bun", "bin", "opencode.cmd"),
      pathImpl.join(localAppData, "Programs", "opencode", "opencode.exe"),
      pathImpl.join(localAppData, "Programs", "opencode", "bin", "opencode.exe"),
      pathImpl.join(localAppData, "Microsoft", "WinGet", "Links", "opencode.exe"),
      pathImpl.join(localAppData, "Microsoft", "WindowsApps", "opencode.exe")
    ];
  })() : [
    pathImpl.join(home, ".opencode", "bin", "opencode"),
    pathImpl.join(home, ".opencode", "bin", "opencode2"),
    pathImpl.join(home, ".bun", "bin", "opencode"),
    pathImpl.join(home, ".local", "bin", "opencode"),
    pathImpl.join(home, "bin", "opencode"),
    "/opt/homebrew/bin/opencode",
    "/usr/local/bin/opencode",
    "/home/linuxbrew/.linuxbrew/bin/opencode",
    "/usr/bin/opencode",
    "/bin/opencode"
  ];
  for (const candidate of fallbacks)
    push(candidate);
  return candidates;
}
function buildOpenCodeLaunch(binary, options = {}) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  if (platform !== "win32")
    return { command: binary, prefixArgs: [] };
  const ext = nodePath.win32.extname(binary).toLowerCase();
  if (ext === ".cmd" || ext === ".bat" || ext === ".com") {
    return {
      command: envValue(env, "COMSPEC") || "cmd.exe",
      prefixArgs: ["/d", "/s", "/c", "call", binary]
    };
  }
  return { command: binary, prefixArgs: [] };
}

// service/catalog.ts
var OCEANUS_AGENT_NAMES = [
  "oceanus",
  "sisyphus",
  "prometheus",
  "explorer",
  "librarian",
  "oracle",
  "designer",
  "fixer",
  "observer"
];
function parseCatalog(stdout) {
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new Error("OpenCode 模型列表返回了无法解析的内容");
  }
  const rows = parsed?.data;
  if (!Array.isArray(rows))
    throw new Error("OpenCode 模型列表格式不符合预期");
  const catalog = {};
  for (const row of rows) {
    if (!row || typeof row !== "object")
      continue;
    const entry = row;
    if (typeof entry.providerID !== "string" || typeof entry.modelID !== "string")
      continue;
    const key = `${entry.providerID}/${entry.modelID}`;
    const seen = new Set;
    for (const item of Array.isArray(entry.variants) ? entry.variants : []) {
      const id = typeof item === "string" ? item : item && typeof item === "object" && typeof item.id === "string" ? item.id : "";
      if (id.trim())
        seen.add(id.trim());
    }
    catalog[key] = [...seen];
  }
  return catalog;
}
function variantsFor(catalog, model) {
  const normalized = model.split("#")[0];
  if (!Object.hasOwn(catalog, normalized))
    return { found: false, variants: [] };
  return { found: true, variants: catalog[normalized] };
}
function parseAgentPrompts(stdout) {
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new Error("OpenCode Agent 列表返回了无法解析的内容");
  }
  const rows = parsed?.data;
  if (!Array.isArray(rows))
    throw new Error("OpenCode Agent 列表格式不符合预期");
  const prompts = {};
  for (const row of rows) {
    if (!row || typeof row !== "object")
      continue;
    const entry = row;
    const name = typeof entry.id === "string" ? entry.id : typeof entry.name === "string" ? entry.name : "";
    if (!OCEANUS_AGENT_NAMES.includes(name))
      continue;
    if (typeof entry.system !== "string")
      continue;
    prompts[name] = entry.system;
  }
  return prompts;
}

// service/main.ts
var port = Number(process.env.OPENCHAMBER_SERVICE_PORT);
var token = process.env.OPENCHAMBER_SERVICE_TOKEN ?? "";
var modelCache = new Map;
var promptCache = new Map;
var CACHE_MS = 3000;
var resolvedLaunch;
function runOpenCode(launch, operation, directory) {
  const args = [...launch.prefixArgs, "api"];
  if (directory)
    args.push("--param", `location[directory]=${directory}`);
  args.push(operation);
  return new Promise((resolve, reject) => {
    execFile(launch.command, args, {
      ...directory && existsSync(directory) ? { cwd: directory } : {},
      timeout: 15000,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
      env: process.env
    }, (error, stdout, stderr) => {
      if (!error)
        return resolve(stdout);
      const message = (stderr || error.message || "").trim().slice(0, 500);
      const wrapped = new Error(message || `${launch.command} 执行失败`);
      wrapped.code = typeof error.code === "string" ? error.code : undefined;
      wrapped.killed = error.killed;
      reject(wrapped);
    });
  });
}
async function runApi(operation, directory) {
  if (resolvedLaunch) {
    try {
      return await runOpenCode(resolvedLaunch, operation, directory);
    } catch (error) {
      const code = error.code;
      if (code === "ENOENT" || code === "EACCES" || code === "EINVAL" || code === "ENOEXEC") {
        resolvedLaunch = undefined;
      } else {
        throw error;
      }
    }
  }
  const candidates = resolveOpenCodeCandidates();
  if (candidates.length === 0) {
    const error = new Error("未找到 opencode 命令。请确认 OpenCode CLI 已安装且可在 PATH 中执行，或安装到用户目录下的 .opencode/bin（Windows 为 opencode.exe）。");
    error.code = "ENOENT";
    throw error;
  }
  let lastError;
  for (const candidate of candidates) {
    const launch = buildOpenCodeLaunch(candidate);
    try {
      const output = await runOpenCode(launch, operation, directory);
      resolvedLaunch = launch;
      return output;
    } catch (error) {
      lastError = error;
      const code = error.code;
      if (code === "ENOENT" || code === "EACCES" || code === "EINVAL" || code === "ENOEXEC")
        continue;
      throw error;
    }
  }
  throw lastError ?? new Error("无法执行 opencode 命令");
}
async function loadModels(directory, fresh) {
  const key = directory ?? "";
  const cached = modelCache.get(key);
  if (!fresh && cached && Date.now() - cached.at < CACHE_MS)
    return cached.models;
  const models = parseCatalog(await runApi("model.list", directory));
  modelCache.set(key, { at: Date.now(), models });
  return models;
}
async function loadPrompts(directory, fresh) {
  const key = directory ?? "";
  const cached = promptCache.get(key);
  if (!fresh && cached && Date.now() - cached.at < CACHE_MS)
    return cached.prompts;
  const prompts = parseAgentPrompts(await runApi("agent.list", directory));
  promptCache.set(key, { at: Date.now(), prompts });
  return prompts;
}
function send(res, status, body) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(JSON.stringify(body));
}
async function handle(req, res) {
  if (req.method !== "GET")
    return send(res, 405, { error: "仅支持 GET" });
  if (!token || req.headers.authorization !== `Bearer ${token}`)
    return send(res, 401, { error: "未授权" });
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (url.pathname === "/health")
    return send(res, 200, { ok: true });
  if (url.pathname !== "/variants" && url.pathname !== "/prompts")
    return send(res, 404, { error: "未知接口" });
  const directory = url.searchParams.get("directory")?.trim() || undefined;
  if (directory && (directory.length > 4096 || directory.includes("\x00") || !isAbsolute(directory))) {
    return send(res, 400, { error: "无效的项目目录" });
  }
  const fresh = url.searchParams.get("fresh") === "1";
  try {
    if (url.pathname === "/prompts") {
      return send(res, 200, { prompts: await loadPrompts(directory, fresh) });
    }
    const model = url.searchParams.get("model")?.trim() || "";
    if (!model || model.length > 512 || model.includes("\x00") || !model.includes("/")) {
      return send(res, 400, { error: "需要 provider/model" });
    }
    const models = await loadModels(directory, fresh);
    return send(res, 200, { model, ...variantsFor(models, model) });
  } catch (error) {
    const err = error;
    const status = err.killed ? 504 : err.code === "ENOENT" ? 503 : 502;
    return send(res, status, { error: err.message || String(error) });
  }
}
if (!Number.isInteger(port) || port <= 0) {
  console.error("[openchamber-oceanus] 缺少 OPENCHAMBER_SERVICE_PORT");
  process.exit(1);
}
var server = createServer((req, res) => {
  handle(req, res).catch((error) => {
    if (!res.headersSent)
      send(res, 500, { error: error instanceof Error ? error.message : String(error) });
    else
      res.end();
  });
});
server.listen(port, "127.0.0.1");
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => server.close(() => process.exit(0)));
}

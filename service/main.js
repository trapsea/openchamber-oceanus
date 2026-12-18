// service/main.ts
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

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
function runOpenCode(binary, operation, directory) {
  const args = ["api"];
  if (directory)
    args.push("--param", `location[directory]=${directory}`);
  args.push(operation);
  return new Promise((resolve, reject) => {
    execFile(binary, args, {
      ...directory && existsSync(directory) ? { cwd: directory } : {},
      timeout: 15000,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
      env: process.env
    }, (error, stdout, stderr) => {
      if (!error)
        return resolve(stdout);
      const message = (stderr || error.message || "").trim().slice(0, 500);
      const wrapped = new Error(message || `${binary} 执行失败`);
      wrapped.code = typeof error.code === "string" ? error.code : undefined;
      wrapped.killed = error.killed;
      reject(wrapped);
    });
  });
}
async function runApi(operation, directory) {
  try {
    return await runOpenCode("opencode", operation, directory);
  } catch (error) {
    if (error.code !== "ENOENT")
      throw error;
    const fallback = join(homedir(), ".opencode", "bin", "opencode");
    if (!existsSync(fallback))
      throw new Error("未找到 opencode 命令，无法读取实时信息");
    return await runOpenCode(fallback, operation, directory);
  }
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

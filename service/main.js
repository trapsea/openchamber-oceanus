// service/main.ts
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

// service/catalog.ts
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

// service/main.ts
var port = Number(process.env.OPENCHAMBER_SERVICE_PORT);
var token = process.env.OPENCHAMBER_SERVICE_TOKEN ?? "";
var catalogCache = new Map;
var CACHE_MS = 3000;
function runOpenCode(binary, directory) {
  const args = ["api"];
  if (directory)
    args.push("--param", `location[directory]=${directory}`);
  args.push("model.list");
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
async function loadCatalog(directory, fresh) {
  const key = directory ?? "";
  const cached = catalogCache.get(key);
  if (!fresh && cached && Date.now() - cached.at < CACHE_MS)
    return cached.models;
  let output;
  try {
    output = await runOpenCode("opencode", directory);
  } catch (error) {
    if (error.code !== "ENOENT")
      throw error;
    const fallback = join(homedir(), ".opencode", "bin", "opencode");
    if (!existsSync(fallback))
      throw new Error("未找到 opencode 命令，无法读取实时模型列表");
    output = await runOpenCode(fallback, directory);
  }
  const models = parseCatalog(output);
  catalogCache.set(key, { at: Date.now(), models });
  return models;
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
  if (url.pathname !== "/variants")
    return send(res, 404, { error: "未知接口" });
  const directory = url.searchParams.get("directory")?.trim() || undefined;
  const model = url.searchParams.get("model")?.trim() || "";
  if (directory && (directory.length > 4096 || directory.includes("\x00") || !isAbsolute(directory))) {
    return send(res, 400, { error: "无效的项目目录" });
  }
  if (!model || model.length > 512 || model.includes("\x00") || !model.includes("/")) {
    return send(res, 400, { error: "需要 provider/model" });
  }
  try {
    const fresh = url.searchParams.get("fresh") === "1";
    const catalog = await loadCatalog(directory, fresh);
    return send(res, 200, { model, ...variantsFor(catalog, model) });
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

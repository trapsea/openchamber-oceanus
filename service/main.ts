import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { buildOpenCodeLaunch, resolveOpenCodeCandidates, type LaunchSpec } from './opencode-command'
import { parseAgentPrompts, parseCatalog, variantsFor, type ModelCatalog } from './catalog'

const port = Number(process.env.OPENCHAMBER_SERVICE_PORT)
const token = process.env.OPENCHAMBER_SERVICE_TOKEN ?? ''
const modelCache = new Map<string, { at: number; models: ModelCatalog }>()
const promptCache = new Map<string, { at: number; prompts: Record<string, string> }>()
const CACHE_MS = 3000

type RunError = Error & { code?: string; killed?: boolean }
let resolvedLaunch: LaunchSpec | undefined

function runOpenCode(launch: LaunchSpec, operation: string, directory: string | undefined): Promise<string> {
  const args = [...launch.prefixArgs, 'api']
  if (directory) args.push('--param', `location[directory]=${directory}`)
  args.push(operation)
  return new Promise((resolve, reject) => {
    execFile(
      launch.command,
      args,
      {
        ...(directory && existsSync(directory) ? { cwd: directory } : {}),
        timeout: 15000,
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
        env: process.env,
      },
      (error, stdout, stderr) => {
        if (!error) return resolve(stdout)
        const message = (stderr || error.message || '').trim().slice(0, 500)
        const wrapped = new Error(message || `${launch.command} 执行失败`) as RunError
        wrapped.code = typeof error.code === 'string' ? error.code : undefined
        wrapped.killed = error.killed
        reject(wrapped)
      },
    )
  })
}

async function runApi(operation: string, directory: string | undefined): Promise<string> {
  if (resolvedLaunch) {
    try {
      return await runOpenCode(resolvedLaunch, operation, directory)
    } catch (error) {
      const code = (error as RunError).code
      if (code === 'ENOENT' || code === 'EACCES' || code === 'EINVAL' || code === 'ENOEXEC') {
        resolvedLaunch = undefined
      } else {
        throw error
      }
    }
  }
  const candidates = resolveOpenCodeCandidates()
  if (candidates.length === 0) {
    const error = new Error('未找到 opencode 命令。请确认 OpenCode CLI 已安装且可在 PATH 中执行，或安装到用户目录下的 .opencode/bin（Windows 为 opencode.exe）。') as RunError
    error.code = 'ENOENT'
    throw error
  }
  let lastError: unknown
  for (const candidate of candidates) {
    const launch = buildOpenCodeLaunch(candidate)
    try {
      const output = await runOpenCode(launch, operation, directory)
      resolvedLaunch = launch
      return output
    } catch (error) {
      lastError = error
      const code = (error as RunError).code
      if (code === 'ENOENT' || code === 'EACCES' || code === 'EINVAL' || code === 'ENOEXEC') continue
      throw error
    }
  }
  throw lastError ?? new Error('无法执行 opencode 命令')
}

async function loadModels(directory: string | undefined, fresh: boolean) {
  const key = directory ?? ''
  const cached = modelCache.get(key)
  if (!fresh && cached && Date.now() - cached.at < CACHE_MS) return cached.models
  const models = parseCatalog(await runApi('model.list', directory))
  modelCache.set(key, { at: Date.now(), models })
  return models
}

async function loadPrompts(directory: string | undefined, fresh: boolean) {
  const key = directory ?? ''
  const cached = promptCache.get(key)
  if (!fresh && cached && Date.now() - cached.at < CACHE_MS) return cached.prompts
  const prompts = parseAgentPrompts(await runApi('agent.list', directory))
  promptCache.set(key, { at: Date.now(), prompts })
  return prompts
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  res.end(JSON.stringify(body))
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  if (req.method !== 'GET') return send(res, 405, { error: '仅支持 GET' })
  if (!token || req.headers.authorization !== `Bearer ${token}`) return send(res, 401, { error: '未授权' })
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  if (url.pathname === '/health') return send(res, 200, { ok: true })
  if (url.pathname !== '/variants' && url.pathname !== '/prompts') return send(res, 404, { error: '未知接口' })
  const directory = url.searchParams.get('directory')?.trim() || undefined
  if (directory && (directory.length > 4096 || directory.includes('\0') || !isAbsolute(directory))) {
    return send(res, 400, { error: '无效的项目目录' })
  }
  const fresh = url.searchParams.get('fresh') === '1'
  try {
    if (url.pathname === '/prompts') {
      return send(res, 200, { prompts: await loadPrompts(directory, fresh) })
    }
    const model = url.searchParams.get('model')?.trim() || ''
    if (!model || model.length > 512 || model.includes('\0') || !model.includes('/')) {
      return send(res, 400, { error: '需要 provider/model' })
    }
    const models = await loadModels(directory, fresh)
    return send(res, 200, { model, ...variantsFor(models, model) })
  } catch (error) {
    const err = error as RunError
    const status = err.killed ? 504 : err.code === 'ENOENT' ? 503 : 502
    return send(res, status, { error: err.message || String(error) })
  }
}

if (!Number.isInteger(port) || port <= 0) {
  console.error('[openchamber-oceanus] 缺少 OPENCHAMBER_SERVICE_PORT')
  process.exit(1)
}

const server = createServer((req, res) => {
  void handle(req, res).catch(error => {
    if (!res.headersSent) send(res, 500, { error: error instanceof Error ? error.message : String(error) })
    else res.end()
  })
})

server.listen(port, '127.0.0.1')
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => server.close(() => process.exit(0)))
}

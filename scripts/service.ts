import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

async function freePort() {
  const server = createServer()
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  await new Promise<void>(resolve => server.close(() => resolve()))
  return port
}

const workspace = mkdtempSync(join(tmpdir(), 'oceanus-service-'))
const fakeBin = join(workspace, 'bin')
const project = join(workspace, 'project')
mkdirSync(fakeBin)
mkdirSync(project)
const token = 'service-test-token'
const port = await freePort()
let child: ReturnType<typeof spawn> | undefined
try {
  const fakeScript = `#!/bin/sh
case "$*" in
  *agent.list*)
    printf '%s' '{"location":{"directory":"/repo"},"data":[
      {"id":"oceanus","system":"OCEANUS PROMPT"},
      {"id":"oracle","system":"ORACLE PROMPT"},
      {"id":"general","system":"IGNORED PROMPT"}
    ]}'
    ;;
  *)
    printf '%s' '{"location":{"directory":"/repo"},"data":[
      {"providerID":"example","modelID":"test","variants":[{"id":"low"},{"id":"high"},{"id":"low"}]},
      {"providerID":"example","modelID":"plain","variants":[]}
    ]}'
    ;;
esac
`
  writeFileSync(join(fakeBin, 'opencode'), fakeScript)
  chmodSync(join(fakeBin, 'opencode'), 0o755)
  child = spawn(process.execPath, ['service/main.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PATH: `${fakeBin}:${process.env.PATH ?? ''}`,
      OPENCHAMBER_SERVICE_PORT: String(port),
      OPENCHAMBER_SERVICE_TOKEN: token,
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  let stderr = ''
  child.stderr?.on('data', chunk => { stderr += String(chunk) })
  const base = `http://127.0.0.1:${port}`
  let ready = false
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      const res = await fetch(`${base}/health`, { headers: { Authorization: `Bearer ${token}` } })
      if (res.status === 200) { ready = true; break }
    } catch { /* 等待服务绑定端口 */ }
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  assert.equal(ready, true, `service did not become ready: ${stderr}`)

  const unauthorized = await fetch(`${base}/health`)
  assert.equal(unauthorized.status, 401)

  const ok = await fetch(`${base}/variants?directory=${encodeURIComponent(project)}&model=${encodeURIComponent('example/test')}`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  assert.equal(ok.status, 200)
  assert.deepEqual(await ok.json(), { model: 'example/test', found: true, variants: ['low', 'high'] })

  const plain = await fetch(`${base}/variants?directory=${encodeURIComponent(project)}&model=example/plain`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  assert.equal(plain.status, 200)
  assert.deepEqual(await plain.json(), { model: 'example/plain', found: true, variants: [] })

  const missing = await fetch(`${base}/variants?model=example/missing`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  assert.equal(missing.status, 200)
  assert.deepEqual(await missing.json(), { model: 'example/missing', found: false, variants: [] })

  const badDirectory = await fetch(`${base}/variants?directory=relative&model=example/test`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  assert.equal(badDirectory.status, 400)

  const badModel = await fetch(`${base}/variants?model=invalid`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  assert.equal(badModel.status, 400)

  const prompts = await fetch(`${base}/prompts?directory=${encodeURIComponent(project)}`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  assert.equal(prompts.status, 200)
  assert.deepEqual(await prompts.json(), {
    prompts: { oceanus: 'OCEANUS PROMPT', oracle: 'ORACLE PROMPT' },
  })

  console.log('扩展服务：健康检查、鉴权、模型变体与运行时提示词读取通过')
} finally {
  if (child && child.exitCode === null) {
    child.kill('SIGTERM')
    await new Promise<void>(resolve => child!.once('exit', () => resolve()))
  }
  rmSync(workspace, { recursive: true, force: true })
}

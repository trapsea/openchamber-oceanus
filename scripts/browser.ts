import { chromium } from 'playwright-core'
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { build } from 'bun'

const bundle = await build({ entrypoints: ['panel/app.ts'], target: 'browser' })
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox'] })
try {
  const page = await browser.newPage({ viewport: { width: 340, height: 720 } })
  page.setDefaultTimeout(3000)
  page.on('pageerror', error => console.error('PAGEERROR:', error))
  page.on('console', msg => { if (msg.type() === 'error') console.error('CONSOLE:', msg.text()) })
  await page.setContent(readFileSync('panel/index.html', 'utf8').replace('<script src="main.js"></script>', ''))
  const script = `${await bundle.outputs[0].text()}
    window.files = {}
    window.variantCatalog = {
      'example/test': ['low', 'high'],
      'example/other': ['none', 'max'],
      'example/review': ['low', 'high'],
      'example/light': ['minimal', 'medium', 'high']
    }
    window.variantFail = false
    window.agentPrompts = {
      oceanus: 'OCEANUS RUNTIME PROMPT',
      oracle: 'ORACLE RUNTIME PROMPT'
    }
    window.clipboard = ''
    window.ready = mount({
      readFile: async path => { if (!(path in files)) throw { code: 'NOT_FOUND' }; return { content: files[path] } },
      writeFile: async (path, data) => { files[path] = data; return { written: true } },
      pickModel: async () => ({ providerID: 'example', modelID: 'test' }),
      writeClipboard: async value => { window.clipboard = value },
      serviceRequest: async ({ path, query }) => {
        if (path === '/prompts') {
          return { status: 200, body: JSON.stringify({ prompts: window.agentPrompts }) }
        }
        if (path !== '/variants') return { status: 404, body: '{}' }
        if (variantFail) return { status: 503, body: JSON.stringify({ error: 'opencode unavailable' }) }
        const model = query.model
        return {
          status: 200,
          body: JSON.stringify({
            model,
            found: Object.prototype.hasOwnProperty.call(variantCatalog, model),
            variants: variantCatalog[model] || []
          })
        }
      }
    })
    ready('/repo', true)`
  await page.addScriptTag({ type: 'module', content: script })

  await page.waitForSelector('#target:enabled')
  assert.equal(await page.getAttribute('#user', 'aria-pressed'), 'true')
  assert.equal(await page.innerText('#project'), '添加当前项目配置')
  await page.click('#project')
  await page.locator('.agent-card').first().locator('summary').first().click()
  await page.locator('.choose-model').first().click()
  await page.waitForSelector('#oceanus-variant option[value="high"]', { state: 'attached' })
  assert.deepEqual(
    await page.locator('#oceanus-variant option').evaluateAll(options => options.map(option => option.value)),
    ['', 'low', 'high'],
  )
  await page.selectOption('#oceanus-variant', 'high')
  assert.equal(await page.locator('#agent-back').count(), 0)
  assert.equal(await page.locator('.agent-card').first().evaluate(node => node.open), true)

  // 切换项目后草稿隔离，返回原项目时恢复，不再跳转独立页面。
  await page.evaluate(`ready('/other', true)`)
  await page.waitForSelector('#target:enabled')
  assert.equal(await page.getAttribute('#user', 'aria-pressed'), 'true')
  assert.equal(await page.inputValue('#oceanus-model'), '')
  await page.evaluate(`ready('/repo', true)`)
  await page.locator('.agent-card').first().locator('summary').first().click()
  await page.waitForSelector('#oceanus-model')
  assert.equal(await page.inputValue('#oceanus-model'), 'example/test')
  assert.equal(await page.inputValue('#oceanus-variant'), 'high')
  await page.click('#review')
  await page.click('#preview button')
  await page.waitForSelector('#status.ok')
  assert.deepEqual(await page.evaluate(`JSON.parse(files['.opencode/opencode-oceanus.jsonc'])`),
    { agents: { oceanus: { model: 'example/test', variant: 'high' } } })
  const project = () => page.evaluate(`JSON.parse(files['.opencode/opencode-oceanus.jsonc'])`)

  // 提示词标签：读取运行时提示词、复制、编辑覆盖、保存与恢复继承。
  await page.locator('.agent-card').first().locator('summary').first().click()
  await page.locator('.agent-card').first().locator('.agent-tab[data-tab="prompt"]').click()
  await page.waitForFunction(() => (document.querySelector('#oceanus-prompt') as HTMLTextAreaElement)?.value === 'OCEANUS RUNTIME PROMPT')
  assert.match(await page.locator('.agent-card').first().locator('.prompt-status').innerText(), /当前运行时提示词/)
  assert.match(await page.locator('.agent-card').first().locator('.prompt-pre').textContent(), /OCEANUS RUNTIME PROMPT/)
  await page.locator('.agent-card').first().locator('.copy-prompt').click()
  await page.waitForFunction(() => window.clipboard === 'OCEANUS RUNTIME PROMPT')
  await page.fill('#oceanus-prompt', 'CUSTOM OCEANUS PROMPT')
  assert.match(await page.locator('.agent-card').first().locator('.prompt-source').innerText(), /本层覆盖/)
  await page.click('#review')
  assert.match(await page.innerText('#preview'), /新增覆盖/)
  await page.click('#preview button')
  await page.waitForSelector('#status.ok')
  assert.deepEqual(await project(), {
    agents: { oceanus: { model: 'example/test', variant: 'high', prompt: 'CUSTOM OCEANUS PROMPT' } }
  })
  await page.locator('.agent-card').first().locator('summary').first().click()
  await page.locator('.agent-card').first().locator('.agent-tab[data-tab="prompt"]').click()
  assert.equal(await page.inputValue('#oceanus-prompt'), 'CUSTOM OCEANUS PROMPT')
  assert.equal(await page.locator('.agent-card').first().locator('.reset-prompt').innerText(), '恢复默认提示词')
  await page.locator('.agent-card').first().locator('.reset-prompt').click()
  assert.match(await page.locator('.agent-card').first().locator('.prompt-source').innerText(), /恢复默认/)
  await page.click('#review')
  assert.match(await page.innerText('#preview'), /恢复默认（清除本层覆盖）/)
  assert.match(await page.innerText('#preview'), /保存并重新加载 Oceanus \/ OpenCode 后恢复默认系统提示词/)
  await page.click('#preview button')
  await page.waitForSelector('#status.ok')
  assert.deepEqual(await project(), {
    agents: { oceanus: { model: 'example/test', variant: 'high' } }
  })

  await page.click('#user')
  await page.locator('.agent-card').first().locator('summary').first().click()
  await page.fill('#oceanus-model', 'test/other')
  await page.click('#review')
  await page.evaluate(`files['~/.config/opencode/opencode-oceanus.jsonc'] = '{}'`)
  await page.click('#preview button')
  await page.waitForSelector('#preview .error')
  assert.equal(await page.evaluate(`files['~/.config/opencode/opencode-oceanus.jsonc']`), '{}')
  await page.click('#discard')

  // 已有预设：切换、编辑、激活与继承。
  await page.evaluate(`files['~/.config/opencode/opencode-oceanus.jsonc'] = JSON.stringify({
    preset: 'fast',
    presets: { fast: {}, strong: { oracle: { model: 'example/review' } } }
  })`)
  await page.click('#reload')
  await page.waitForSelector('#target option[value="preset:strong"]', { state: 'attached' })
  await page.click('#project')
  assert.equal(await page.inputValue('#target'), 'preset:fast')
  await page.selectOption('#target', 'preset:strong')
  assert.equal(await page.isDisabled('#review'), true)
  assert.match(await page.innerText('#preset'), /fast/)
  assert.match(await page.innerText('#agents'), /example\/review/)
  await page.locator('.agent-card').filter({ hasText: 'oracle' }).first().locator('summary').first().click()
  await page.waitForSelector('#oracle-variant option[value="high"]', { state: 'attached' })
  await page.selectOption('#oracle-variant', 'high')
  await page.click('#activate')
  await page.click('#review')
  await page.click('#preview button')
  await page.waitForSelector('#status.ok')
  assert.deepEqual(await project(), {
    agents: { oceanus: { model: 'example/test', variant: 'high' } },
    preset: 'strong',
    presets: { strong: { oracle: { variant: 'high' } } }
  })
  await page.click('#inherit')
  await page.evaluate(`ready('/other', true)`)
  await page.waitForSelector('#target:enabled')
  await page.evaluate(`ready('/repo', true)`)
  assert.equal(await page.isEnabled('#review'), true)
  await page.click('#review')
  await page.click('#preview button')
  await page.waitForSelector('#status.ok')
  assert.match(await page.innerText('#preset'), /fast/)
  assert.equal(await page.inputValue('#target'), 'preset:fast')

  // 新建预设后直接在当前页配置，实时思考级别随模型变化。
  await page.click('#user')
  await page.selectOption('#target', 'new')
  assert.equal(await page.isVisible('#name'), true)
  await page.click('#review')
  assert.match(await page.innerText('#status'), /有效的预设名称/)
  await page.fill('#name', 'fast')
  await page.click('#review')
  assert.match(await page.innerText('#status'), /预设已存在/)
  await page.fill('#name', '轻量')
  assert.equal(await page.inputValue('#target'), 'new')
  assert.deepEqual(await page.evaluate(`JSON.parse(files['~/.config/opencode/opencode-oceanus.jsonc'])`), {
    preset: 'fast',
    presets: { fast: {}, strong: { oracle: { model: 'example/review' } } }
  })
  await page.locator('.agent-card').first().locator('summary').first().click()
  await page.fill('#oceanus-model', 'example/light')
  await page.waitForSelector('#oceanus-variant option[value="high"]', { state: 'attached' })
  await page.selectOption('#oceanus-variant', 'high')
  await page.evaluate(`ready('/other', true)`)
  await page.waitForSelector('#target:enabled')
  await page.evaluate(`ready('/repo', true)`)
  await page.locator('.agent-card').first().locator('summary').first().click()
  await page.waitForSelector('#oceanus-model')
  assert.equal(await page.inputValue('#name'), '轻量')
  assert.equal(await page.inputValue('#oceanus-model'), 'example/light')
  assert.equal(await page.inputValue('#oceanus-variant'), 'high')
  await page.click('#activate')
  await page.click('#review')
  assert.match(await page.innerText('#preview'), /新建预设：轻量/)
  await page.click('#preview button')
  await page.waitForSelector('#status.ok')
  assert.deepEqual(await page.evaluate(`JSON.parse(files['~/.config/opencode/opencode-oceanus.jsonc'])`), {
    preset: '轻量',
    presets: {
      fast: {},
      strong: { oracle: { model: 'example/review' } },
      轻量: { oceanus: { model: 'example/light', variant: 'high' } }
    }
  })

  // 模型换到不提供 high 的模型时，实时列表会标记旧值不匹配。
  await page.locator('.agent-card').first().locator('summary').first().click()
  await page.fill('#oceanus-model', 'example/other')
  await page.waitForSelector('#oceanus-variant option[value="none"]', { state: 'attached' })
  assert.match(await page.locator('.agent-card').first().locator('.variant-status').innerText(), /不在该模型的实时变体中/)
  assert.match(await page.locator('#oceanus-variant option:checked').innerText(), /当前模型未列出/)
  await page.click('#discard')

  // 扩展服务不可用时不回退为固定预设列表。
  await page.locator('.agent-card').first().locator('summary').first().click()
  await page.evaluate(`variantFail = true`)
  await page.fill('#oceanus-model', 'example/test')
  await page.locator('.variant-refresh').first().click()
  await page.waitForFunction(() => document.querySelector('.variant-status')?.textContent?.includes('无法读取'))
  assert.deepEqual(
    await page.locator('#oceanus-variant option').evaluateAll(options => options.map(option => option.value)),
    ['', 'high'],
  )
  await page.evaluate(`variantFail = false; ready('/repo', true);`)
  await page.click('#discard')

  await page.click('#delete')
  assert.match(await page.innerText('#pending'), /待删除/)
  await page.click('#delete')
  assert.equal(await page.isDisabled('#review'), true)
  await page.click('#delete')
  await page.click('#review')
  assert.match(await page.innerText('#preview'), /确认删除用户配置/)
  assert.match(await page.innerText('#preview'), /本层当前预设选择也将清除/)
  await page.click('#preview button')
  await page.waitForSelector('#status.ok')
  assert.deepEqual(await page.evaluate(`JSON.parse(files['~/.config/opencode/opencode-oceanus.jsonc'])`), {
    presets: { fast: {}, strong: { oracle: { model: 'example/review' } } }
  })
  await page.click('#project')
  await page.selectOption('#target', 'preset:strong')
  await page.click('#delete')
  await page.click('#review')
  assert.match(await page.innerText('#preview'), /用户级同名预设仍然保留/)
  await page.click('#preview button')
  await page.waitForSelector('#status.ok')
  assert.equal(await page.locator('#delete').isVisible(), false)
  assert.equal(await page.locator('.agent-card').first().locator('summary').first().getAttribute('role'), null)
  assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth))
  console.log('浏览器模拟宿主：内联编辑、实时思考级别、提示词读取/复制/覆盖/恢复、草稿隔离、冲突、预设新建/切换/继承/删除与窄屏检查通过')
} finally {
  await browser.close()
}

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
  await page.waitForSelector('.empty-state')
  assert.equal(await page.locator('.agent-card').count(), 0)
  assert.equal(await page.locator('.effective-row').count(), 10)

  // 独立覆盖独立成页：新增、编辑、模型/思考级别、提示词和整体删除。
  await page.click('#view-overrides')
  await page.waitForSelector('#override-toolbar:not([hidden])')
  await page.selectOption('#override-target', 'oceanus')
  await page.click('#override-add')
  const oceanus = page.locator('.agent-card[data-agent="oceanus"]')
  await oceanus.locator('.choose-model').click()
  await page.waitForSelector('#oceanus-variant option[value="high"]', { state: 'attached' })
  assert.deepEqual(
    await page.locator('#oceanus-variant option').evaluateAll(options => options.map(option => option.value)),
    ['', 'low', 'high'],
  )
  await page.selectOption('#oceanus-variant', 'high')
  await page.click('#view-presets')
  assert.match(await page.innerText('#status'), /先预览保存或撤销/)
  assert.equal(await page.locator('#view-overrides').getAttribute('aria-pressed'), 'true')

  // 切换项目时草稿隔离，返回时恢复独立覆盖草稿。
  await page.evaluate(`ready('/other', true)`)
  await page.waitForSelector('#target:enabled')
  assert.equal(await page.getAttribute('#user', 'aria-pressed'), 'true')
  await page.evaluate(`ready('/repo', true)`)
  await page.locator('.agent-card[data-agent="oceanus"]').locator('summary').first().click()
  await page.waitForSelector('.agent-card[data-agent="oceanus"] #oceanus-model')
  assert.equal(await page.inputValue('#oceanus-model'), 'example/test')
  assert.equal(await page.inputValue('#oceanus-variant'), 'high')
  await page.click('#review')
  await page.click('#preview button')
  await page.waitForSelector('#status.ok')
  const project = () => page.evaluate(`JSON.parse(files['.opencode/opencode-oceanus.jsonc'])`)
  assert.deepEqual(await project(), { agents: { oceanus: { model: 'example/test', variant: 'high' } } })
  assert.match(await page.locator('#effective-body').textContent(), /项目覆盖/)
  assert.match(await page.locator('#override-count').innerText(), /1 个已保存/)

  // 提示词：读取运行时、复制、覆盖、恢复默认。
  await page.locator('.agent-card[data-agent="oceanus"]').locator('summary').first().click()
  await page.locator('.agent-card[data-agent="oceanus"]').locator('.agent-tab[data-tab="prompt"]').click()
  await page.waitForFunction(() => (document.querySelector('#oceanus-prompt') as HTMLTextAreaElement)?.value === 'OCEANUS RUNTIME PROMPT')
  assert.match(await page.locator('.agent-card[data-agent="oceanus"]').locator('.prompt-status').innerText(), /当前运行时提示词/)
  await page.locator('.agent-card[data-agent="oceanus"]').locator('.copy-prompt').click()
  await page.waitForFunction(() => window.clipboard === 'OCEANUS RUNTIME PROMPT')
  await page.fill('#oceanus-prompt', 'CUSTOM OCEANUS PROMPT')
  assert.match(await page.locator('.agent-card[data-agent="oceanus"]').locator('.prompt-source').innerText(), /本层覆盖/)
  await page.click('#review')
  assert.match(await page.innerText('#preview'), /新增覆盖/)
  await page.click('#preview button')
  await page.waitForSelector('#status.ok')
  assert.deepEqual(await project(), {
    agents: { oceanus: { model: 'example/test', variant: 'high', prompt: 'CUSTOM OCEANUS PROMPT' } }
  })
  assert.match(await page.locator('#effective-body').textContent(), /提示词：项目覆盖/)

  await page.locator('.agent-card[data-agent="oceanus"]').locator('summary').first().click()
  await page.locator('.agent-card[data-agent="oceanus"]').locator('.agent-tab[data-tab="prompt"]').click()
  assert.equal(await page.inputValue('#oceanus-prompt'), 'CUSTOM OCEANUS PROMPT')
  const resetPrompt = page.locator('.agent-card[data-agent="oceanus"]').locator('.reset-prompt')
  assert.equal(await resetPrompt.innerText(), '恢复默认提示词')
  await resetPrompt.click()
  assert.match(await page.locator('.agent-card[data-agent="oceanus"]').locator('.prompt-source').innerText(), /恢复默认/)
  await page.click('#review')
  assert.match(await page.innerText('#preview'), /恢复默认（清除本层覆盖）/)
  assert.match(await page.innerText('#preview'), /保存并重新加载 Oceanus \/ OpenCode 后恢复默认系统提示词/)
  await page.click('#preview button')
  await page.waitForSelector('#status.ok')
  assert.deepEqual(await project(), {
    agents: { oceanus: { model: 'example/test', variant: 'high' } }
  })

  // 删除整个独立 Agent 覆盖，恢复继承。
  await page.locator('.agent-card[data-agent="oceanus"]').locator('summary').first().click()
  await page.locator('.agent-card[data-agent="oceanus"]').locator('.delete-override').click()
  await page.waitForSelector('.override-removed')
  assert.match(await page.locator('#override-count').innerText(), /1 个已保存/)
  await page.click('#review')
  assert.match(await page.innerText('#preview'), /删除独立覆盖：oceanus/)
  await page.click('#preview button')
  await page.waitForSelector('#status.ok')
  assert.deepEqual(await project(), {})
  assert.equal(await page.locator('.agent-card').count(), 0)
  assert.equal(await page.locator('#override-count').innerText(), '0 个已保存')

  // 工作流配置页：三态特性开关、移除内置阶段、插入自定义阶段与预览保存。
  await page.click('#user')
  await page.click('#view-workflow')
  await page.waitForSelector('#workflow-editor:not([hidden])')
  assert.equal(await page.locator('.wf-stage').count(), 6)
  for (const feature of ['sdd', 'tdd', 'review_loop', 'browser_verify']) {
    await page.selectOption(`.wf-policy[data-feature="${feature}"]`, 'off')
  }
  assert.match(await page.locator('#count').innerText(), /1 项待保存/)
  await page.locator('.wf-stage[data-stage="review"] button.danger').click()
  assert.equal(await page.locator('.wf-stage').count(), 5)
  await page.fill('.wf-new-id', 'security-review')
  await page.fill('.wf-new-name', '安全评审')
  await page.fill('.wf-new-description', '检查权限边界')
  await page.fill('.wf-new-instructions', '输出威胁模型与缓解措施。')
  await page.fill('.wf-new-output', 'security_review_report')
  await page.click('.wf-add-custom')
  assert.equal(await page.locator('.wf-stage').count(), 6)
  for (let i = 0; i < 3; i++) {
    await page.locator('.wf-stage[data-stage="security-review"] .wf-stage-actions button').first().click()
  }
  assert.deepEqual(
    await page.locator('.wf-stage').evaluateAll(nodes => nodes.map(node => (node as HTMLElement).dataset.stage)),
    ['intake', 'discuss', 'security-review', 'plan', 'execute', 'finish'],
  )
  await page.click('#review')
  const workflowPreview = await page.innerText('#preview')
  assert.match(workflowPreview, /阶段顺序：之前 Intake → Discuss → Plan → Execute → Review → Finish；之后 Intake → Discuss → 安全评审 → Plan → Execute → Finish/)
  assert.match(workflowPreview, /移除阶段：Review/)
  assert.match(workflowPreview, /已移除 Review 阶段/)
  assert.match(workflowPreview, /新增自定义阶段 安全评审/)
  await page.click('#preview button')
  await page.waitForSelector('#status.ok')
  assert.deepEqual(await page.evaluate(`JSON.parse(files['~/.config/opencode/opencode-oceanus.jsonc'])`), {
    workflow: {
      features: { sdd: 'off', tdd: 'off', review_loop: 'off', browser_verify: 'off' },
      stages: [
        'intake', 'discuss',
        { id: 'security-review', name: '安全评审', description: '检查权限边界', instructions: '输出威胁模型与缓解措施。', output: 'security_review_report' },
        'plan', 'execute', 'finish',
      ],
    },
  })
  assert.match(await page.locator('#effective-body').textContent() ?? '', /SDD：关闭/)
  assert.match(await page.locator('#effective-body').textContent() ?? '', /安全评审/)
  assert.match(await page.locator('#effective-body').textContent() ?? '', /Review 循环：关闭（无 Review 阶段）/)

  // 已有预设：切换、编辑、激活与继承。
  await page.evaluate(`files['~/.config/opencode/opencode-oceanus.jsonc'] = JSON.stringify({
    preset: 'fast',
    presets: { fast: {}, strong: { oracle: { model: 'example/review' } } }
  })`)
  await page.click('#reload')
  await page.waitForSelector('#target option[value="preset:strong"]', { state: 'attached' })
  await page.click('#project')
  await page.waitForSelector('#target:enabled')
  assert.equal(await page.inputValue('#target'), 'preset:fast')
  await page.selectOption('#target', 'preset:strong')
  assert.equal(await page.isDisabled('#review'), true)
  assert.match(await page.innerText('#preset'), /fast/)
  assert.match(await page.innerText('#agents'), /example\/review/)
  const oracle = page.locator('.agent-card[data-agent="oracle"]')
  await oracle.locator('summary').first().click()
  await page.waitForSelector('#oracle-variant option[value="high"]', { state: 'attached' })
  await page.selectOption('#oracle-variant', 'high')
  await page.click('#activate')
  await page.click('#review')
  const previewText = await page.innerText('#preview')
  assert.match(previewText, /example\/review · high（用户预设 \/ 项目预设）/)
  assert.match(previewText, /提示词：默认/)
  await page.click('#preview button')
  await page.waitForSelector('#status.ok')
  assert.deepEqual(await project(), {
    preset: 'strong',
    presets: { strong: { oracle: { variant: 'high' } } }
  })
  const effectiveText = await page.locator('#effective-body').textContent() ?? ''
  assert.match(effectiveText, /example\/review/)
  assert.match(effectiveText, /项目预设/)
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
  await page.waitForSelector('#target:enabled')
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
  await page.locator('.agent-card[data-agent="oceanus"]').locator('summary').first().click()
  await page.fill('#oceanus-model', 'example/light')
  await page.waitForSelector('#oceanus-variant option[value="high"]', { state: 'attached' })
  await page.selectOption('#oceanus-variant', 'high')
  await page.evaluate(`ready('/other', true)`)
  await page.waitForSelector('#target:enabled')
  await page.evaluate(`ready('/repo', true)`)
  await page.locator('.agent-card[data-agent="oceanus"]').locator('summary').first().click()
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
  await page.locator('.agent-card[data-agent="oceanus"]').locator('summary').first().click()
  await page.fill('#oceanus-model', 'example/other')
  await page.waitForSelector('#oceanus-variant option[value="none"]', { state: 'attached' })
  assert.match(await page.locator('.agent-card[data-agent="oceanus"]').locator('.variant-status').innerText(), /不在该模型的实时变体中/)
  assert.match(await page.locator('#oceanus-variant option:checked').innerText(), /当前模型未列出/)
  await page.click('#discard')

  // 扩展服务不可用时不回退为固定预设列表。
  await page.locator('.agent-card[data-agent="oceanus"]').locator('summary').first().click()
  await page.evaluate(`variantFail = true`)
  await page.fill('#oceanus-model', 'example/test')
  await page.locator('.variant-refresh').first().click()
  await page.waitForFunction(() => document.querySelector('.variant-status')?.textContent?.includes('无法读取'))
  assert.deepEqual(
    await page.locator('#oceanus-variant option').evaluateAll(options => options.map(option => option.value)),
    ['', 'high'],
  )
  await page.evaluate(`variantFail = false`)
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
  await page.waitForSelector('#target:enabled')
  await page.selectOption('#target', 'preset:strong')
  await page.click('#delete')
  await page.click('#review')
  assert.match(await page.innerText('#preview'), /用户级同名预设仍然保留/)
  await page.click('#preview button')
  await page.waitForSelector('#status.ok')
  assert.equal(await page.locator('#delete').isVisible(), false)
  assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth))
  console.log('浏览器模拟宿主：预设/独立覆盖分离、独立覆盖新增删除、最终生效概览、提示词、实时思考级别与窄屏检查通过')
} finally {
  await browser.close()
}

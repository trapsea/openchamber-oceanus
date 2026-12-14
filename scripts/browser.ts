import { chromium } from 'playwright-core'
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { build } from 'bun'

const bundle = await build({entrypoints:['panel/app.ts'],target:'browser'})
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args:['--no-sandbox'] })
try {
  const page = await browser.newPage({viewport:{width:340,height:720}})
  page.setDefaultTimeout(3000)
  await page.setContent(readFileSync('panel/index.html','utf8').replace('<script src="main.js"></script>',''))
  await page.addScriptTag({type:'module',content:`${await bundle.outputs[0].text()}
    window.files = {}
    window.ready = mount({
      readFile:async path=>{if(!(path in files))throw {code:'NOT_FOUND'};return {content:files[path]}},
      writeFile:async (path,data)=>{files[path]=data;return {written:true}},
      pickModel:async ()=>({providerID:'example',modelID:'test'})
    })
    ready('/repo',true)`})
  await page.locator('summary').first().click()
  await page.getByText('选择',{exact:true}).first().click()
  await page.locator('select').first().selectOption('high')
  await page.evaluate(`ready('/other', true)`)
  await page.waitForSelector('#oceanus-model',{state:'attached'})
  assert.equal(await page.inputValue('#oceanus-model'),'')
  await page.evaluate(`ready('/repo', true)`)
  await page.click('#review')
  await page.click('#preview button')
  await page.waitForSelector('#status.ok')
  assert.deepEqual(await page.evaluate(`JSON.parse(files['.opencode/opencode-oceanus.jsonc'])`),
    {agents:{oceanus:{model:'example/test',variant:'high'}}})
  await page.click('#user')
  await page.locator('summary').first().click()
  await page.fill('#oceanus-model','test/other')
  await page.click('#review')
  await page.evaluate(`files['~/.config/opencode/opencode-oceanus.jsonc']='{}'`)
  await page.click('#preview button')
  await page.waitForSelector('#preview .error')
  assert.equal(await page.evaluate(`files['~/.config/opencode/opencode-oceanus.jsonc']`),'{}')
  assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth))
  console.log('浏览器模拟宿主：模型选择、草稿隔离、保存、冲突与窄屏检查通过')
} finally { await browser.close() }

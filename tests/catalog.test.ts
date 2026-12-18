import { test, expect } from 'bun:test'
import { parseAgentPrompts, parseCatalog, variantsFor } from '../service/catalog'

test('解析实时模型列表并按模型提取变体', () => {
  const catalog = parseCatalog(JSON.stringify({
    location: { directory: '/repo' },
    data: [
      { providerID: 'example', modelID: 'test', variants: [{ id: 'low' }, 'high', { id: 'low' }, { id: ' ' }] },
      { providerID: 'example', modelID: 'plain', variants: [] },
      { providerID: 'example', modelID: 'bad' },
      { providerID: 'no-model' },
      { providerID: 'a', modelID: 'b/c', variants: [{ id: 'max' }] },
    ],
  }))
  expect(variantsFor(catalog, 'example/test')).toEqual({ found: true, variants: ['low', 'high'] })
  expect(variantsFor(catalog, 'example/test#legacy')).toEqual({ found: true, variants: ['low', 'high'] })
  expect(variantsFor(catalog, 'example/plain')).toEqual({ found: true, variants: [] })
  expect(variantsFor(catalog, 'example/bad')).toEqual({ found: true, variants: [] })
  expect(variantsFor(catalog, 'a/b/c')).toEqual({ found: true, variants: ['max'] })
  expect(variantsFor(catalog, 'example/missing')).toEqual({ found: false, variants: [] })
  expect(() => parseCatalog('not json')).toThrow()
  expect(() => parseCatalog('{}')).toThrow()
})

test('只提取 Oceanus 的九个 Agent 运行时提示词', () => {
  const prompts = parseAgentPrompts(JSON.stringify({
    data: [
      { id: 'oceanus', system: 'oceanus prompt' },
      { id: 'oracle', system: 'oracle prompt' },
      { id: 'explorer', system: 'explorer prompt' },
      { id: 'general', system: 'ignored' },
      { id: 'fixer', system: 42 },
    ],
  }))
  expect(prompts).toEqual({ oceanus: 'oceanus prompt', oracle: 'oracle prompt', explorer: 'explorer prompt' })
  expect(() => parseAgentPrompts('bad json')).toThrow()
  expect(() => parseAgentPrompts('{}')).toThrow()
})

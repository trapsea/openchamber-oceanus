import { test, expect } from 'bun:test'
import { load, resolve, patch, assertFresh, decode } from '../panel/config'

const missing = () => { throw { code: 'NOT_FOUND' } }
test('显式用户模型优先于项目预设，项目单独覆盖变体', async () => {
  const files = await load(async path => ({ content: path.startsWith('~')
    ? '{"preset":"fast","agents":{"oracle":{"model":"a/b#low"}}}'
    : '{"disabled_agents":["oceanus","observer"],"presets":{"fast":{"oracle":{"model":"c/d"}}},"agents":{"oracle":{"variant":"high"}}}' }), '/repo')
  expect(resolve(files, 'oceanus').disabled).toBeFalse()
  expect(resolve(files, 'observer').disabled).toBeTrue()
  expect(resolve(files, 'oracle')).toMatchObject({model:'a/b',variant:'high',variantSource:'项目覆盖'})
  files.project = patch(files.project, [{agent:'oracle',field:'variant'}])
  expect(resolve(files, 'oracle').variant).toBe('low')
})

test('优先 JSONC，保留旁注与数组，拒绝外部变化', async () => {
  const files = await load(async path => path.startsWith('~') ? missing() : {content:
    '{\n // 保留\n "agents":{"fixer":{"model":[{"id":"a/b"},"c/d"],"temperature":0.1}},\n}'}, '/repo')
  expect(files.project.path.endsWith('.jsonc')).toBeTrue()
  const result = patch(files.project,[{agent:'fixer',field:'variant',value:'high'}])
  expect(result.text).toContain('// 保留')
  expect(result.config.agents?.fixer).toEqual({model:[{id:'a/b'},'c/d'],temperature:0.1,variant:'high'})
  expect(() => assertFresh(files,{...files,project:result})).toThrow()
})

test('不存在时选 JSONC，已有 JSON 则原位更新；错误文件不能替换', async () => {
  const files = await load(async path => path.endsWith('.json') && path.startsWith('~') ? {content:'{}'} : missing(), '/repo')
  expect(files.user.path.endsWith('.json')).toBeTrue()
  expect(files.project.text).toBeNull()
  expect(() => decode('{"agents":{}, "agents":{}}')).toThrow()
  expect(() => decode('{"agents":')).toThrow()
  expect(() => patch(files.project,[{agent:'oracle',field:'model',value:'no-provider'}])).toThrow()
  await expect(load(async () => {throw Error('拒绝访问')}, null)).rejects.toThrow('拒绝访问')
})

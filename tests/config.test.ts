import { test, expect } from 'bun:test'
import { load, resolve, applyEdit, assertFresh, decode, presetNames, selected, configuredPrompt, normalizeWorkflow, toWorkflowConfig, mergeWorkflowConfigs, type Change, type Files, type WorkflowConfig } from '../panel/config'

const missing = () => { throw { code: 'NOT_FOUND' } }
const patch = (project: Files['project'], changes: Change[]) =>
  applyEdit({ project, user: {path:'',text:null,config:{}} }, {scope:'project', changes})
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

test('合并两层同名预设，编辑未激活预设时不受独立覆盖影响', async () => {
  const files = await load(async path => ({content:path.startsWith('~')
    ? '{"preset":"A","presets":{"A":{},"B":{"oracle":{"model":"b/model","variant":"low"}}},"agents":{"oracle":{"model":"user/model"}}}'
    : '{\n // 保留\n "presets":{"B":{"oracle":{"variant":"high","temperature":0.2}},"C":{}},\n "agents":{"oracle":{"variant":"max"}}\n}'}), '/repo')
  expect(presetNames(files,'user')).toEqual(['A','B'])
  expect(presetNames(files,'project')).toEqual(['A','B','C'])
  const edit = {scope:'project',target:'B',changes:[]} as const
  expect(resolve(files,'oracle',{...edit,changes:[]})).toMatchObject({model:'b/model',variant:'high'})
  expect(resolve(files,'oracle',{...edit,scope:'user',changes:[]})).toMatchObject({model:'b/model',variant:'low'})
  files.project = applyEdit(files,{...edit,changes:[{agent:'oracle',field:'model',value:'new/model'}]})
  expect(files.project.text).toContain('// 保留')
  expect(files.project.config.presets?.B.oracle).toEqual({variant:'high',temperature:0.2,model:'new/model'})
  expect(selected(files,'project')).toBe('A')
  const before = files.project.config
  files.project = applyEdit(files,{scope:'project',active:'B',changes:[]})
  expect(files.project.config).toEqual({...before,preset:'B'})
  expect(resolve(files,'oracle')).toMatchObject({model:'user/model',variant:'max',preset:'B'})
  files.project = applyEdit(files,{scope:'project',active:null,changes:[]})
  expect(files.project.config).toEqual(before)
  expect(selected(files,'project')).toBe('A')
  expect(() => applyEdit(files,{scope:'user',active:'C',changes:[]})).toThrow()
})

test('新建预设可同时激活，名称按单一键处理，禁止重名与未知选择', async () => {
  const files = await load(missing,'/repo')
  const name = '自定义.1'
  const edit = {scope:'user' as const,target:name,create:true,active:name,changes:[]}
  files.user = applyEdit(files,{...edit,changes:[{agent:'oracle',field:'model',value:'a/b'}]})
  expect(files.user.config).toEqual({preset:name,presets:{[name]:{oracle:{model:'a/b'}}}})
  for (const target of [' ',name,'__proto__']) expect(() => applyEdit(files,{...edit,target})).toThrow()
  expect(() => applyEdit(files,{scope:'project',active:'不存在',changes:[]})).toThrow()
  files.project = applyEdit(files,{scope:'project',target:name,changes:[{agent:'oracle',field:'variant',value:'high'}]})
  expect(files.project.config).toEqual({presets:{[name]:{oracle:{variant:'high'}}}})
  expect(resolve(files,'oracle')).toMatchObject({model:'a/b',variant:'high'})
})

test('仅删除本层定义并保护项目引用', async () => {
  const files = await load(async path => ({content:path.startsWith('~')
    ? '{"preset":"shared","presets":{"shared":{"oracle":{"model":"a/b"}},"other":{}},"agents":{"fixer":{"model":"x/y"}}}'
    : '{"preset":"shared","presets":{"shared":{"oracle":{"variant":"high"}}},"otherSetting":true}'}), '/repo')
  const userBefore = files.user.text
  files.project = applyEdit(files,{scope:'project',target:'shared',remove:true,changes:[]})
  expect(files.user.text).toBe(userBefore)
  expect(files.project.config.preset).toBe('shared')
  expect(resolve(files,'oracle')).toMatchObject({model:'a/b',variant:''})
  expect(() => applyEdit(files,{scope:'project',target:'shared',remove:true,changes:[]})).toThrow()
  expect(() => applyEdit(files,{scope:'user',target:'shared',remove:true,changes:[]})).toThrow('当前项目固定')
  files.project = applyEdit(files,{scope:'project',active:null,changes:[]})
  files.user = applyEdit(files,{scope:'user',target:'shared',remove:true,changes:[]})
  expect(files.user.config.preset).toBeUndefined()
  expect(files.user.config.presets).toEqual({other:{}})
  expect(files.user.config.agents).toEqual({fixer:{model:'x/y'}})
  expect(() => applyEdit(files,{scope:'user',target:'other',remove:true,changes:[{agent:'oracle',field:'model',value:'a/b'}]})).toThrow()
})

test('模型编辑保留 Oceanus 文件中已有的提示词字段', async () => {
  const files = await load(async path => path.startsWith('~') ? {content:
    '{"presets":{"自定义":{"oracle":{"model":"a/b","prompt":"保留提示词","orchestratorPrompt":"附加"}}}}'} : missing(), '/repo')
  files.user = applyEdit(files,{scope:'user',target:'自定义',changes:[{agent:'oracle',field:'variant',value:'high'}]})
  const oracle = files.user.config.presets?.自定义.oracle as Record<string, unknown>
  expect(oracle).toEqual({model:'a/b',variant:'high',prompt:'保留提示词',orchestratorPrompt:'附加'})
})

test('提示词覆盖按原文保存、清除，并按层级解析继承值', async () => {
  const files = await load(async path => path.startsWith('~') ? {content:
    '{"presets":{"base":{"oracle":{"prompt":"用户预设提示词","orchestratorPrompt":"用户附加"}}}}'} : missing(), '/repo')
  const edit = {scope:'project' as const,target:'base',changes:[]}
  expect(configuredPrompt(files,'oracle','prompt',edit)).toEqual({value:'用户预设提示词',source:'用户预设'})
  expect(configuredPrompt(files,'oracle','orchestratorPrompt',edit)).toEqual({value:'用户附加',source:'用户预设'})
  files.project = applyEdit(files,{scope:'project',target:'base',changes:[
    {agent:'oracle',field:'prompt',value:'第一行\n  第二行'},
    {agent:'oracle',field:'orchestratorPrompt',value:'项目附加'},
  ]})
  expect(files.project.config.presets?.base.oracle).toEqual({prompt:'第一行\n  第二行',orchestratorPrompt:'项目附加'})
  expect(configuredPrompt(files,'oracle','prompt',edit)).toEqual({value:'第一行\n  第二行',source:'项目预设'})
  files.project = applyEdit(files,{scope:'project',target:'base',changes:[
    {agent:'oracle',field:'prompt'},
    {agent:'oracle',field:'orchestratorPrompt'},
  ]})
  expect(files.project.config.presets?.base.oracle).toBeUndefined()
  expect(configuredPrompt(files,'oracle','prompt',edit).value).toBe('用户预设提示词')
  expect(() => applyEdit(files,{scope:'project',target:'base',changes:[{agent:'oracle',field:'prompt',value:'   '}]})).toThrow()
})

test('独立 Agent 覆盖可整体删除，且不影响预设和模型字段', async () => {
  const files = await load(async path => path.startsWith('~') ? missing() : {content:
    '{"preset":"A","agents":{"oracle":{"model":"a/b","prompt":"自定义"}},"presets":{"A":{"oracle":{"model":"c/d"}}}}'}, '/repo')
  expect(files.project.config.agents?.oracle).toEqual({model:'a/b',prompt:'自定义'})
  files.project = applyEdit(files,{scope:'project',removeAgents:['oracle'],changes:[]})
  expect(files.project.config.agents).toBeUndefined()
  expect(files.project.config.presets?.A.oracle).toEqual({model:'c/d'})
  expect(resolve(files,'oracle')).toMatchObject({model:'c/d'})
  expect(() => applyEdit(files,{scope:'project',removeAgents:['oracle'],changes:[{agent:'oracle',field:'model',value:'x/y'}]})).toThrow()
  expect(() => applyEdit(files,{scope:'project',target:'A',removeAgents:['oracle'],changes:[]})).toThrow()
  files.project = applyEdit(files,{scope:'project',changes:[{agent:'fixer',field:'model',value:'x/y'}]})
  files.project = applyEdit(files,{scope:'project',changes:[{agent:'fixer',field:'model'}]})
  expect(files.project.config.agents).toBeUndefined()
})

test('workflow 顶层配置可校验、JSONC 局部保存与移除', async () => {
  const files = await load(async path => path.startsWith('~') ? {content:
    '{\n  // 保留注释\n  "preset": "A"\n}\n'} : missing(), '/repo')
  const workflow: WorkflowConfig = {
    features: { sdd: 'off', tdd: 'on', review_loop: 'ask', browser_verify: 'off' },
    stages: ['intake', 'discuss', { id: 'security-review', name: '安全评审', instructions: '检查威胁模型并输出报告。' }, 'plan', 'execute', 'finish'],
  }
  files.user = applyEdit(files, { scope: 'user', changes: [], workflow })
  expect(files.user.config.workflow).toEqual(workflow)
  expect(files.user.text).toContain('// 保留注释')
  expect(files.user.config.preset).toBe('A')
  expect(() => applyEdit(files, { scope: 'user', changes: [], workflow: { stages: [] } })).toThrow()
  expect(() => applyEdit(files, { scope: 'user', changes: [], workflow: { stages: ['plan', 'plan'] } })).toThrow()
  expect(() => applyEdit(files, { scope: 'user', changes: [], workflow: { stages: ['Bad_Id'] } })).toThrow()
  expect(() => applyEdit(files, { scope: 'user', changes: [{ agent: 'oracle', field: 'model', value: 'a/b' }], workflow })).toThrow()
  files.user = applyEdit(files, { scope: 'user', changes: [], workflow: null })
  expect(files.user.config.workflow).toBeUndefined()
  expect(files.user.config.preset).toBe('A')
  expect(files.user.text).toContain('// 保留注释')
})

test('workflow 规范化、默认裁剪与用户项目合并', () => {
  const defaults = normalizeWorkflow(undefined)
  expect(defaults.features).toEqual({ sdd: 'ask', tdd: 'ask', review_loop: 'ask', browser_verify: 'ask' })
  expect(defaults.stages).toEqual(['intake', 'discuss', 'plan', 'execute', 'review', 'finish'])
  expect(toWorkflowConfig(defaults)).toBeNull()
  const draft = normalizeWorkflow({ features: { sdd: 'off' }, stages: ['intake', 'execute'] })
  expect(toWorkflowConfig(draft)).toEqual({ features: { sdd: 'off' }, stages: ['intake', 'execute'] })
  const merged = mergeWorkflowConfigs(
    { features: { sdd: 'on', tdd: 'off' }, stages: ['intake', 'finish'] },
    { features: { sdd: 'off' } },
  )
  expect(merged.features).toEqual({ sdd: 'off', tdd: 'off', review_loop: 'ask', browser_verify: 'ask' })
  expect(merged.stages).toEqual(['intake', 'finish'])
})

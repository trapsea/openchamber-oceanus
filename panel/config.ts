import { applyEdits, modify, parseTree, getNodeValue, type Node, type ParseError } from 'jsonc-parser'

export const roles = {
  oceanus: '任务编排', sisyphus: '六阶段工作流', prometheus: '研究规划',
  explorer: '代码探索', librarian: '资料研究', oracle: '审查分析',
  observer: '视觉分析', designer: '界面设计', fixer: '代码修复'
}
export type Scope = 'project' | 'user'
export type Field = 'model' | 'variant' | 'prompt' | 'orchestratorPrompt'
export const fields: Field[] = ['model', 'variant', 'prompt', 'orchestratorPrompt']
type Model = string | (string | { id: string; variant?: string })[]
type Override = { model?: Model; variant?: string; prompt?: string; orchestratorPrompt?: string }
type Agents = Record<string, Override>
type Config = { agents?: Agents; preset?: string; presets?: Record<string, Agents>; disabled_agents?: string[] }
export type Files = Record<Scope, { path: string; text: string | null; config: Config }>
export type Change = { agent: string; field: Field; value?: string }
export type Edit = {
  scope: Scope
  target?: string // 不指定预设时编辑独立的 agents 覆盖
  create?: boolean
  remove?: boolean
  removeAgents?: string[]
  active?: string | null // 未指定保持不变，null 删除本层选择
  changes: Change[]
}

function checkKeys(node: Node) {
  const keys = new Set<string>()
  for (const child of node.children ?? []) {
    if (child.type === 'property') {
      const key = child.children![0].value
      if (keys.has(key)) throw Error(`存在重复字段：${key}`)
      keys.add(key)
    }
    checkKeys(child)
  }
}

const object = (x: unknown) => typeof x === 'object' && x !== null && !Array.isArray(x)
function validAgents(agents: Agents) {
  return object(agents) && Object.values(agents).every(a =>
    object(a) && (a.variant === undefined || typeof a.variant === 'string') &&
    (a.prompt === undefined || typeof a.prompt === 'string') &&
    (a.orchestratorPrompt === undefined || typeof a.orchestratorPrompt === 'string') &&
    (a.model === undefined || typeof a.model === 'string' ||
      (Array.isArray(a.model) && a.model.length && a.model.every(m =>
        typeof m === 'string' || (object(m) && typeof m.id === 'string')))))
}

export function decode(text: string): Config {
  const errors: ParseError[] = []
  const tree = parseTree(text, errors, { allowTrailingComma: true })
  if (errors.length || tree?.type !== 'object') throw Error(`JSONC 格式错误，位置 ${errors[0]?.offset ?? 0}`)
  checkKeys(tree)
  const c: Config = getNodeValue(tree)
  if ((c.agents !== undefined && !validAgents(c.agents)) ||
      (c.presets !== undefined && (!object(c.presets) || !Object.values(c.presets).every(validAgents))) ||
      (c.preset !== undefined && typeof c.preset !== 'string') ||
      (c.disabled_agents !== undefined && (!Array.isArray(c.disabled_agents) || !c.disabled_agents.every(x => typeof x === 'string'))))
    throw Error('配置结构错误，请检查 agents、presets、preset 和 disabled_agents')
  return c
}

type Read = (path: string) => Promise<{ content: string }>
export async function load(read: Read, directory: string | null): Promise<Files> {
  async function file(base: string, skip = false) {
    for (const ext of ['jsonc', 'json']) {
      if (skip) break
      const path = `${base}/opencode-oceanus.${ext}`
      try {
        const { content } = await read(path)
        return { path, text: content, config: decode(content) }
      } catch (err) {
        if ((err as { code?: string }).code !== 'NOT_FOUND') throw Error(`${path}：${String(err)}`)
      }
    }
    return { path: `${base}/opencode-oceanus.jsonc`, text: null, config: {} }
  }
  const [user, project] = await Promise.all([file('~/.config/opencode'), file('.opencode', !directory)])
  return { user, project }
}

export function presetNames(files: Files, scope: Scope) {
  const names = new Set(Object.keys(files.user.config.presets ?? {}))
  if (scope === 'project') {
    for (const name of Object.keys(files.project.config.presets ?? {})) names.add(name)
  }
  return [...names].filter(name => name.trim()).sort((a, b) => a.localeCompare(b))
}

export function selected(files: Files, scope: Scope) {
  return (scope === 'project' ? files.project.config.preset : undefined) ?? files.user.config.preset
}

export function localAgent(files: Files, {scope, target, create}: Edit, agent: string) {
  if (create) return undefined
  const config = files[scope].config
  return target ? config.presets?.[target]?.[agent] : config.agents?.[agent]
}

// 编辑预设时展示该预设本身，不能让独立的 agents 覆盖或其他预设污染预览。
export function resolve(files: Files, agent: string, edit?: Edit) {
  const u = files.user.config, p = files.project.config
  const preset = edit?.create ? edit.target : edit?.target ?? selected(files, 'project')
  const layers = [
    ['项目覆盖', edit?.target || edit?.create ? undefined : p.agents?.[agent]],
    ['用户覆盖', edit?.target || edit?.create ? undefined : u.agents?.[agent]],
    ['项目预设', preset && !edit?.create && !(edit?.target && edit.scope === 'user') ? p.presets?.[preset]?.[agent] : undefined],
    ['用户预设', preset && !edit?.create ? u.presets?.[preset]?.[agent] : undefined]
  ] as const
  const m = layers.find(([, a]) => a?.model !== undefined)
  const v = layers.find(([, a]) => a?.variant !== undefined)
  const raw = m?.[1]?.model
  const first = Array.isArray(raw) ? raw[0] : raw
  const [model, inline] = (typeof first === 'string' ? first : first?.id ?? '').split('#')
  return {
    model, variant: model ? v?.[1]?.variant ?? inline ?? '' : '',
    modelSource: m?.[0] ?? '跟随会话', variantSource: !model ? '跟随会话' : v?.[0] ?? (inline ? m?.[0] : '模型默认'),
    disabled: agent !== 'oceanus' && (p.disabled_agents ?? u.disabled_agents ?? []).includes(agent),
    array: Array.isArray(raw), preset
  }
}

export function configuredPrompt(files: Files, agent: string, field: 'prompt' | 'orchestratorPrompt', edit: Edit, includeLocal = true) {
  const u = files.user.config, p = files.project.config
  const preset = edit.create ? undefined : edit.target ?? selected(files, 'project')
  const layers = edit.target || edit.create
    ? [['项目预设', edit.scope === 'project' && preset ? p.presets?.[preset]?.[agent] : undefined],
       ['用户预设', preset ? u.presets?.[preset]?.[agent] : undefined]] as const
    : [['项目覆盖', p.agents?.[agent]], ['用户覆盖', u.agents?.[agent]],
       ['项目预设', preset ? p.presets?.[preset]?.[agent] : undefined],
       ['用户预设', preset ? u.presets?.[preset]?.[agent] : undefined]] as const
  const localSource = edit.target || edit.create
    ? (edit.scope === 'project' ? '项目预设' : '用户预设')
    : (edit.scope === 'project' ? '项目覆盖' : '用户覆盖')
  const found = layers.find(([source, value]) => (includeLocal || source !== localSource) && value?.[field] !== undefined)
  return { value: found?.[1]?.[field] ?? '', source: found?.[0] ?? '默认/未配置' }
}

export function applyEdit(files: Files, edit: Edit) {
  const { scope, target, create, remove, removeAgents, active, changes } = edit
  const file = files[scope]
  const names = presetNames(files, scope)
  if (removeAgents?.length) {
    if (target || create || remove) throw Error('只能删除独立 Agent 覆盖')
    for (const agent of removeAgents) {
      if (!Object.hasOwn(roles, agent)) throw Error('未知配置项')
    }
    if (changes.some(change => removeAgents.includes(change.agent)))
      throw Error('不能同时修改和删除同一 Agent 覆盖')
  }
  if (remove && (!target || create || active !== undefined || changes.length ||
      !Object.hasOwn(file.config.presets ?? {}, target)))
    throw Error('只能删除当前作用域中已保存的预设，且不能与其他修改同时进行')
  if (remove && scope === 'user' && files.project.config.preset === target &&
      !Object.hasOwn(files.project.config.presets ?? {}, target!))
    throw Error('当前项目固定使用此用户预设，请先切换项目预设或添加项目级同名预设')
  if (create) {
    if (!target || !target.trim() || target !== target.trim() || Object.hasOwn(Object.prototype, target))
      throw Error('请输入有效的预设名称')
    if (names.includes(target)) throw Error('预设已存在，请直接选择编辑')
  } else if (target !== undefined && !names.includes(target)) {
    throw Error('找不到要编辑的预设')
  }
  if (typeof active === 'string' && !(create && active === target) && !names.includes(active))
    throw Error('当前作用域没有该预设')
  let text = file.text ?? '{}\n'
  const indent = text.match(/\n([ \t]+)"/)?.[1] ?? '  '
  const formattingOptions = { insertSpaces: !indent.includes('\t'), tabSize: indent.length, eol: text.includes('\r\n') ? '\r\n' : '\n' }
  const write = (path: string[], value: unknown) => {
    text = applyEdits(text, modify(text, path, value, { formattingOptions }))
  }
  const prefix = target ? ['presets', target] : ['agents']
  if (remove) {
    write(prefix, undefined)
    if (file.config.preset === target && !(scope === 'project' && Object.hasOwn(files.user.config.presets ?? {}, target!)))
      write(['preset'], undefined)
    return { ...file, text, config: decode(text) }
  }
  if (create) write(prefix, {})
  for (const { agent, field, value } of changes) {
    if (!Object.hasOwn(roles, agent) || !fields.includes(field)) throw Error('未知配置项')
    if (field === 'model' && Array.isArray(localAgent(files, edit, agent)?.model)) throw Error('模型数组只读')
    if (value !== undefined && (field === 'model' || field === 'variant') &&
        !(field === 'model' ? /^[^\s/#]+\/[^\s#]+(#[^\s#]+)?$/ : /^[^\s#]+$/).test(value))
      throw Error(`${agent}：${field === 'model' ? '请输入 provider/model 或 provider/model#variant' : '变体不能包含空格或 #'}`)
    if (value !== undefined && (field === 'prompt' || field === 'orchestratorPrompt') && !value.trim())
      throw Error(`${agent}：提示词不能为空`)
    write([...prefix, agent, field], value)
  }
  for (const agent of removeAgents ?? []) write(['agents', agent], undefined)
  // 删除覆盖字段后若整个 agent 对象已为空，则一并移除该条目，避免残留空配置。
  const touchedAgents = new Set(changes.map(change => change.agent))
  let current = decode(text)
  for (const agent of touchedAgents) {
    if (removeAgents?.includes(agent)) continue
    const container = target ? current.presets?.[target] : current.agents
    const value = container?.[agent]
    if (value !== undefined && Object.keys(value).length === 0) {
      write([...prefix, agent], undefined)
      current = decode(text)
    }
  }
  if (!target && current.agents && Object.keys(current.agents).length === 0) {
    write(['agents'], undefined)
  }
  if (active !== undefined) write(['preset'], active ?? undefined)
  return { ...file, text, config: decode(text) }
}

export function assertFresh(before: Files, latest: Files) {
  for (const scope of ['user', 'project'] as const) {
    if (before[scope].path !== latest[scope].path || before[scope].text !== latest[scope].text)
      throw Error('配置已被外部修改，保存已取消。请重新读取后编辑。')
  }
}

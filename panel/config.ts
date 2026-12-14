import { applyEdits, modify, parseTree, getNodeValue, type Node, type ParseError } from 'jsonc-parser'

export const roles = {
  oceanus: '任务编排', sisyphus: '六阶段工作流', prometheus: '研究规划',
  explorer: '代码探索', librarian: '资料研究', oracle: '审查分析',
  observer: '视觉分析', designer: '界面设计', fixer: '代码修复'
}
export type Scope = 'project' | 'user'
export type Field = 'model' | 'variant'
export const fields: Field[] = ['model', 'variant']
type Model = string | (string | { id: string; variant?: string })[]
type Override = { model?: Model; variant?: string }
type Agents = Record<string, Override>
type Config = { agents?: Agents; preset?: string; presets?: Record<string, Agents>; disabled_agents?: string[] }
export type Files = Record<Scope, { path: string; text: string | null; config: Config }>
export type Change = { agent: string; field: Field; value?: string }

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

export function resolve(files: Files, agent: string) {
  const u = files.user.config, p = files.project.config
  const preset = p.preset ?? u.preset
  const layers = [
    ['项目覆盖', p.agents?.[agent]], ['用户覆盖', u.agents?.[agent]],
    ['项目预设', preset ? p.presets?.[preset]?.[agent] : undefined],
    ['用户预设', preset ? u.presets?.[preset]?.[agent] : undefined]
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

export function patch(file: Files[Scope], changes: Change[]) {
  let text = file.text ?? '{}\n'
  const indent = text.match(/\n([ \t]+)"/)?.[1] ?? '  '
  const formattingOptions = { insertSpaces: !indent.includes('\t'), tabSize: indent.length, eol: text.includes('\r\n') ? '\r\n' : '\n' }
  for (const { agent, field, value } of changes) {
    if (!Object.hasOwn(roles, agent) || !fields.includes(field)) throw Error('未知配置项')
    if (value !== undefined && !(field === 'model' ? /^[^\s/#]+\/[^\s#]+(#[^\s#]+)?$/ : /^[^\s#]+$/).test(value))
      throw Error(`${agent}：${field === 'model' ? '请输入 provider/model 或 provider/model#variant' : '变体不能包含空格或 #'}`)
    text = applyEdits(text, modify(text, ['agents', agent, field], value, { formattingOptions }))
  }
  return { ...file, text, config: decode(text) }
}

export function assertFresh(before: Files, latest: Files) {
  for (const scope of ['user', 'project'] as const) {
    if (before[scope].path !== latest[scope].path || before[scope].text !== latest[scope].text)
      throw Error('配置已被外部修改，保存已取消。请重新读取后编辑。')
  }
}

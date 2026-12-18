type ModelEntry = {
  providerID?: unknown
  modelID?: unknown
  variants?: unknown
}

export type ModelCatalog = Record<string, string[]>

export const OCEANUS_AGENT_NAMES = [
  'oceanus', 'sisyphus', 'prometheus', 'explorer', 'librarian',
  'oracle', 'designer', 'fixer', 'observer',
] as const

export function parseCatalog(stdout: string): ModelCatalog {
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch {
    throw new Error('OpenCode 模型列表返回了无法解析的内容')
  }
  const rows = (parsed as { data?: unknown })?.data
  if (!Array.isArray(rows)) throw new Error('OpenCode 模型列表格式不符合预期')
  const catalog: ModelCatalog = {}
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const entry = row as ModelEntry
    if (typeof entry.providerID !== 'string' || typeof entry.modelID !== 'string') continue
    const key = `${entry.providerID}/${entry.modelID}`
    const seen = new Set<string>()
    for (const item of Array.isArray(entry.variants) ? entry.variants : []) {
      const id = typeof item === 'string'
        ? item
        : item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string'
          ? (item as { id: string }).id
          : ''
      if (id.trim()) seen.add(id.trim())
    }
    catalog[key] = [...seen]
  }
  return catalog
}

export function variantsFor(catalog: ModelCatalog, model: string) {
  const normalized = model.split('#')[0]
  if (!Object.hasOwn(catalog, normalized)) return { found: false, variants: [] as string[] }
  return { found: true, variants: catalog[normalized] }
}

export function parseAgentPrompts(stdout: string): Record<string, string> {
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch {
    throw new Error('OpenCode Agent 列表返回了无法解析的内容')
  }
  const rows = (parsed as { data?: unknown })?.data
  if (!Array.isArray(rows)) throw new Error('OpenCode Agent 列表格式不符合预期')
  const prompts: Record<string, string> = {}
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const entry = row as { id?: unknown; name?: unknown; system?: unknown }
    const name = typeof entry.id === 'string' ? entry.id : typeof entry.name === 'string' ? entry.name : ''
    if (!(OCEANUS_AGENT_NAMES as readonly string[]).includes(name)) continue
    if (typeof entry.system !== 'string') continue
    prompts[name] = entry.system
  }
  return prompts
}

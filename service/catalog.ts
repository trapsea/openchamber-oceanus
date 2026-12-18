type ModelEntry = {
  providerID?: unknown
  modelID?: unknown
  variants?: unknown
}

export type ModelCatalog = Record<string, string[]>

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

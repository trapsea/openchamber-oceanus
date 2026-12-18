import type { connectHost } from '@openchamber/sdk'
import { applyEdit, assertFresh, load, localAgent, presetNames, resolve, roles, selected, type Edit, type Files, type Scope } from './config'

type Host = Pick<ReturnType<typeof connectHost>, 'readFile' | 'writeFile' | 'pickModel' | 'serviceRequest'>
const byId = (id: string) => document.getElementById(id)!
const button = (id: string) => byId(id) as HTMLButtonElement
function text(tag: string, content: string, className = '') {
  const el = document.createElement(tag)
  el.textContent = content
  el.className = className
  return el
}

type Draft = Edit & { files: Files }
function start(files: Files, scope: Scope): Draft {
  const active = selected(files, scope)
  const target = active && presetNames(files, scope).includes(active) ? active : undefined
  return { files, scope, changes: [], target }
}
function count(draft: Draft) {
  return draft.changes.length + Number(!!draft.create) + Number(!!draft.remove) + Number(draft.active !== undefined)
}
function itemModel(raw: unknown): string {
  const first = Array.isArray(raw) ? raw[0] : raw
  return typeof first === 'string' ? first : first && typeof first === 'object' && typeof (first as { id?: unknown }).id === 'string'
    ? (first as { id: string }).id : ''
}
export function mount(host: Host) {
  const drafts = new Map<string | null, Draft>()
  let directory: string | null, state: Draft | undefined
  let picker = false, version = 0, busy = false
  const agents = byId('agents'), preview = byId('preview')
  const selector = byId('target') as HTMLSelectElement
  const form = byId('new-preset')
  const name = byId('name') as HTMLInputElement
  function message(value = '', tone = '') {
    byId('status').textContent = value
    byId('status').className = tone
  }
  function controls() {
    const n = state ? count(state) : 0
    byId('count').textContent = n ? `${n} 项待保存` : '无未保存修改'
    button('review').disabled = button('discard').disabled = !n || busy
    button('reload').disabled = !!n || busy
    button('user').disabled = !state || !!n || busy
    button('project').disabled = !directory || !state || !!n || busy
    agents.inert = busy || !!state?.remove
    byId('presets').hidden = !state
    byId('presets').inert = busy
    selector.disabled = !!n || busy
    form.hidden = !state?.create
    if (!state) return
    const { files, scope, active, target } = state
    const local = files[scope].config.preset
    const activate = button('activate'), inherit = button('inherit')
    const remove = button('delete')
    remove.hidden = !target || !!state.create || !Object.hasOwn(files[scope].config.presets ?? {}, target)
    remove.disabled = busy || (!state.remove && n > 0)
    remove.textContent = state.remove ? '取消删除' : '删除本层预设'
    activate.hidden = !target
    activate.disabled = !!state.remove || (local === target && active === undefined)
    activate.textContent = active === target ? '取消切换' : local === target && active === undefined ? '已设为当前预设'
      : scope === 'project' && target === selected(files, scope) ? '固定为项目预设' : '设为当前预设'
    inherit.hidden = local === undefined
    inherit.disabled = !!state.remove
    inherit.textContent = active === null ? '取消清除' : scope === 'project' ? '恢复用户默认' : '清除默认预设'
    byId('pending').textContent = state.remove ? `待删除：${target}（仅${scope === 'user' ? '用户' : '项目'}配置，须预览确认）`
      : active === undefined ? '' : active === null
      ? '待保存：移除本层的预设选择，保留预设内容。' : `待保存：切换到 ${active}`
  }
  async function refresh() {
    const current = ++version
    state = undefined
    busy = true
    render()
    message('正在读取配置…')
    try {
      const files = await load(host.readFile, directory)
      if (current !== version) return
      state = start(files, 'user')
      message()
    } catch (e) {
      if (current === version) message(String(e), 'error')
    } finally {
      if (current === version) { busy = false; render() }
    }
  }
  function target() {
    const { scope, files } = state!
    return (scope === 'project' ? `${directory}/` : '') + files[scope].path
  }
  function render() {
    agents.replaceChildren()
    preview.hidden = true
    byId('path').textContent = byId('preset').textContent = byId('note').textContent = ''
    controls()
    if (!state) return
    const { files, scope, changes, target: editing } = state
    button('project').textContent = files.project.text === null ? '添加当前项目配置' : '当前项目'
    for (const s of ['project', 'user']) button(s).setAttribute('aria-pressed', String(scope === s))
    const preset = selected(files, scope)
    const names = presetNames(files, scope)
    const inherited = scope === 'project' && files.project.config.preset === undefined && preset
    byId('preset').textContent = `${scope === 'user' ? '用户默认预设' : '当前预设'}：${preset || '未设置'}${inherited ? '（继承用户默认）' : ''}`
    selector.replaceChildren(new Option('独立覆盖 · agents', ''))
    for (const id of names) {
      const user = !!files.user.config.presets?.[id]
      const project = scope === 'project' && !!files.project.config.presets?.[id]
      const source = project ? (user ? '项目 + 用户' : '项目') : '用户'
      selector.add(new Option(`${id} · ${source}`, `preset:${id}`))
    }
    selector.add(new Option('＋ 新建预设', 'new'))
    selector.value = state.create ? 'new' : editing ? `preset:${editing}` : ''
    name.value = state.create ? editing ?? '' : ''
    byId('path').textContent = `${files[scope].text === null ? '将新建' : '编辑'} ${target()}`
    byId('note').textContent = (editing || state.create
      ? '摘要仅显示所选预设，不含独立覆盖。选择不会自动激活。'
      : '独立覆盖优先于预设，摘要显示当前项目的合并结果。')
      + (!names.length && !state.create ? ' 暂无预设，可新建。' : '')
      + (scope === 'user' && files.project.config.preset !== undefined ? ` 当前项目已固定预设：${files.project.config.preset}。` : '')
      + (scope === 'user' ? ' 仅支持默认用户目录。' : '')
      + (files.project.text === null && files.user.text === null ? ' 尚未找到配置，请确认已安装 Oceanus。' : '')
      + (preset && !names.includes(preset) ? ' 当前预设不存在。' : '')

    for (const [agent, role] of Object.entries(roles)) {
      const effective = resolve(files, agent, state)
      const local = localAgent(files, state, agent)
      const row = document.createElement('details')
      row.innerHTML = `<summary><div class="identity"><strong></strong><small></small></div><div class="selection"><code></code><small></small></div></summary>
        <div class="editor"><p class="sub"></p>
        <label for="${agent}-model">模型覆盖</label><div class="line"><input id="${agent}-model" spellcheck="false" placeholder="继承 · provider/model"><button type="button" class="choose-model">选择</button></div>
        <label for="${agent}-variant">思考级别 / 模型变体</label>
        <div class="line"><select id="${agent}-variant" aria-label="${agent} 思考级别"></select><button type="button" class="variant-refresh" title="重新读取当前模型的思考级别">刷新</button></div>
        <p class="sub variant-status"></p>
        <p class="sub">思考级别实时读取自 OpenCode 模型列表；留空表示继承，不再手工预设固定选项。</p>
        <div class="controls"><button type="button" class="reset-model">恢复模型继承</button></div></div>`
      agents.append(row)

      const model = row.querySelector(`#${agent}-model`) as HTMLInputElement
      const choose = row.querySelector('.line button') as HTMLButtonElement
      const variant = row.querySelector(`#${agent}-variant`) as HTMLSelectElement
      const refreshVariants = row.querySelector('.variant-refresh') as HTMLButtonElement
      const status = row.querySelector('.variant-status') as HTMLElement
      const reset = row.querySelector('.reset-model') as HTMLButtonElement
      const [desc, level] = row.querySelectorAll('small')
      const title = row.querySelector('strong')!
      const editorInfo = row.querySelector('.editor > p.sub')!

      desc.textContent = role + (effective.disabled ? ' · 已禁用' : '')
      row.querySelector('code')!.textContent = effective.model || '跟随会话'
      level.textContent = (effective.array ? '数组首项 · ' : '') + (effective.variant || '默认')
      editorInfo.textContent = `模型：${effective.modelSource} · 变体：${effective.variantSource}`
      const mark = () => { title.textContent = agent + (changes.some(c => c.agent === agent) ? ' •' : '') }
      mark()

      const localModel = local?.model
      let modelValue = ''
      if (typeof localModel === 'string') modelValue = localModel
      else if (Array.isArray(localModel)) modelValue = itemModel(localModel)
      else {
        const modelChange = changes.find(c => c.agent === agent && c.field === 'model')
        if (modelChange) modelValue = modelChange.value ?? ''
      }
      // 草稿中的模型优先于已保存配置。
      const modelDraft = changes.find(c => c.agent === agent && c.field === 'model')
      if (modelDraft) modelValue = modelDraft.value ?? ''
      model.value = modelValue
      if (Array.isArray(localModel)) {
        row.querySelector('.editor')!.prepend(text('p', `高级模型数组只读：${JSON.stringify(localModel)}`, 'warn'))
        model.disabled = true
        reset.textContent = '清除变体覆盖'
      }

      const getModel = () => {
        const value = model.value.trim().split('#')[0]
        if (value) return value
        if (Array.isArray(localModel)) return itemModel(localModel).split('#')[0]
        const draftModel = changes.find(c => c.agent === agent && c.field === 'model')
        if (draftModel) return (draftModel.value ?? '').split('#')[0]
        return effective.model.split('#')[0]
      }
      const getVariant = () => {
        const draftVariant = changes.find(c => c.agent === agent && c.field === 'variant')
        return draftVariant ? draftVariant.value ?? '' : local?.variant ?? ''
      }
      const setDraft = (field: 'model' | 'variant', value?: string) => {
        const i = changes.findIndex(c => c.agent === agent && c.field === field)
        if (i >= 0) changes.splice(i, 1)
        const original = field === 'model' ? local?.model : local?.variant
        if (value !== undefined && value !== original) changes.push({ agent, field, value })
        mark()
        preview.hidden = true
        message()
        controls()
      }

      let loaded: { found: boolean; variants: string[] } | null = null
      let loadError = ''
      let loading = false
      let loadToken = 0
      let timer: ReturnType<typeof setTimeout> | undefined

      const paintOptions = () => {
        const current = getVariant()
        variant.replaceChildren(new Option('继承', ''))
        if (loaded?.found) {
          for (const id of loaded.variants) variant.add(new Option(id, id))
        }
        if (current && !loaded?.variants.includes(current)) {
          const label = loaded ? `${current}（当前模型未列出）` : `${current}（当前配置）`
          variant.add(new Option(label, current))
        }
        variant.value = current
        const modelId = getModel()
        variant.disabled = loading || !modelId
        refreshVariants.disabled = loading
        status.className = 'sub variant-status'
        if (loading) {
          status.textContent = '正在实时读取 OpenCode 模型列表…'
        } else if (!modelId) {
          status.textContent = '先设置模型，随后会实时加载该模型可用的思考级别。'
        } else if (loadError) {
          status.textContent = `无法读取思考级别：${loadError}`
          status.classList.add('error')
        } else if (loaded) {
          if (!loaded.found) {
            status.textContent = '实时模型列表中没有找到该模型，请检查模型 ID，或点击“刷新”。'
            status.classList.add('warn')
          } else if (loaded.variants.length === 0) {
            status.textContent = '当前模型未声明可切换的思考级别，保持继承即可。'
          } else if (current && !loaded.variants.includes(current)) {
            status.textContent = `当前配置的“${current}”不在该模型的实时变体中，请重新选择。`
            status.classList.add('warn')
          } else {
            status.textContent = `已从 OpenCode 加载 ${loaded.variants.length} 个思考级别。`
          }
        }
      }
      const loadVariants = async (fresh = false) => {
        const modelId = getModel()
        const tokenValue = ++loadToken
        if (timer) { clearTimeout(timer); timer = undefined }
        if (!modelId || !/^[^\s/]+\/.+/.test(modelId)) {
          loaded = null
          loadError = !modelId ? '' : '模型格式应为 provider/model'
          loading = false
          paintOptions()
          return
        }
        loading = true
        loaded = null
        loadError = ''
        paintOptions()
        try {
          const query: Record<string, string> = { model: modelId }
          if (directory) query.directory = directory
          if (fresh) query.fresh = '1'
          const result = await host.serviceRequest({ method: 'GET', path: '/variants', query })
          if (tokenValue !== loadToken || !row.isConnected) return
          let payload: unknown
          try { payload = JSON.parse(result.body) } catch { throw Error('服务返回格式错误') }
          const data = payload as { found?: unknown; variants?: unknown; error?: unknown }
          if (result.status !== 200) throw Error(typeof data?.error === 'string' ? data.error : `服务返回 HTTP ${result.status}`)
          if (!data || typeof data.found !== 'boolean' || !Array.isArray(data.variants))
            throw Error('服务返回格式错误')
          loaded = { found: data.found, variants: data.variants.filter((x): x is string => typeof x === 'string') }
        } catch (e) {
          if (tokenValue === loadToken && row.isConnected) {
            loadError = e instanceof Error ? e.message : String(e)
          }
        } finally {
          if (tokenValue === loadToken && row.isConnected) {
            loading = false
            paintOptions()
          }
        }
      }
      const scheduleLoad = () => {
        if (timer) clearTimeout(timer)
        timer = setTimeout(() => { timer = undefined; void loadVariants(false) }, 350)
      }

      model.oninput = () => {
        setDraft('model', model.value.trim() || undefined)
        scheduleLoad()
      }
      model.onchange = () => { void loadVariants(false) }
      variant.onchange = () => {
        setDraft('variant', variant.value || undefined)
        paintOptions()
      }
      refreshVariants.onclick = () => { void loadVariants(true) }
      choose.hidden = !picker || model.disabled
      choose.onclick = async () => {
        const current = version
        const id = (model.value || getModel()).split('#')[0]
        const slash = id.indexOf('/')
        try {
          const ref = await host.pickModel(slash > 0 ? { current: { providerID: id.slice(0, slash), modelID: id.slice(slash + 1) } } : {})
          if (!ref || version !== current || !row.isConnected || busy) return
          model.value = `${ref.providerID}/${ref.modelID}`
          setDraft('model', model.value)
          await loadVariants(false)
        } catch (e) { if (current === version) message(`选择失败，可手动填写：${e}`, 'error') }
      }
      reset.onclick = () => {
        if (!model.disabled) {
          model.value = ''
          setDraft('model', undefined)
        }
        variant.value = ''
        setDraft('variant', undefined)
        loaded = null
        loadError = ''
        loading = false
        paintOptions()
        scheduleLoad()
      }
      row.addEventListener('toggle', () => { if (row.open) void loadVariants(false) })
      paintOptions()
    }
  }
  selector.onchange = () => {
    if (selector.value === 'new') {
      state = { ...state!, target: undefined, create: true }
      render()
      message('新预设草稿：填写名称后，直接展开下方 Agent 配置模型。')
      name.focus()
      return
    }
    state!.target = selector.value ? selector.value.slice('preset:'.length) : undefined
    message()
    render()
  }
  name.oninput = () => {
    if (!state?.create) return
    const old = state.target
    state.target = name.value.trim() || undefined
    if (state.active === old && old !== undefined) state.active = state.target
    preview.hidden = true
    controls()
  }
  function selectActive(value: string | null) {
    if (!state) return
    state.active = value === state.active || value === state.files[state.scope].config.preset ? undefined : value
    preview.hidden = true
    message()
    controls()
  }
  button('activate').onclick = () => selectActive(state!.target!)
  button('inherit').onclick = () => selectActive(null)
  button('delete').onclick = () => {
    state!.remove = !state!.remove
    preview.hidden = true
    message()
    controls()
  }
  for (const scope of ['project', 'user'] as const) button(scope).onclick = () => {
    state = start(state!.files, scope)
    message()
    render()
  }
  button('reload').onclick = refresh
  button('discard').onclick = () => {
    drafts.delete(directory)
    state = start(state!.files, state!.scope)
    message()
    render()
  }
  button('review').onclick = () => {
    const draft = state!
    const { files, scope, changes, active, target: editing } = draft
    try {
      const updated = applyEdit(files, draft)
      const next = { ...files, [scope]: updated }
      message()
      preview.replaceChildren(text('strong', `保存到 ${target()}`))
      if (draft.remove) {
        preview.append(text('p', `确认删除${scope === 'user' ? '用户' : '项目'}配置中的预设“${editing}”，该预设的全部字段将被移除。`, 'warn'))
        if (scope === 'project' && editing && Object.hasOwn(files.user.config.presets ?? {}, editing))
          preview.append(text('p', '用户级同名预设仍然保留，项目将继承它。', 'warn'))
        if (scope === 'user' && editing && Object.hasOwn(files.project.config.presets ?? {}, editing))
          preview.append(text('p', '当前项目的同名预设仍然保留；其他项目的引用无法检查。', 'warn'))
        if (files[scope].config.preset === editing && updated.config.preset === undefined)
          preview.append(text('p', '本层当前预设选择也将清除。', 'warn'))
        if (scope === 'user')
          preview.append(text('p', '其他项目可能引用此用户预设，本操作无法检查或修改它们。', 'warn'))
      }
      if (draft.create || changes.length)
        preview.append(text('p', editing ? `${draft.create ? '新建' : '编辑'}预设：${editing}` : '编辑独立覆盖'))
      if (active !== undefined) {
        preview.append(text('p', `本层预设：${files[scope].config.preset ?? '未设置'} → ${active ?? '移除选择'}`))
      }
      const nextPreset = selected(next, 'project')
      preview.append(text('p', `保存后当前项目使用：${nextPreset || '无预设'}`))
      if (scope === 'user' && files.project.config.preset !== undefined)
        preview.append(text('p', '项目已固定预设，用户默认选择不会替换项目选择。', 'warn'))
      if (editing && nextPreset !== editing && (changes.length || draft.create))
        preview.append(text('p', '正在编辑的预设在当前项目中未启用。', 'warn'))
      const affected = new Set(changes.map(c => c.agent))
      if (active !== undefined || draft.remove) for (const agent of Object.keys(roles)) affected.add(agent)
      for (const agent of affected) {
        const after = resolve(next, agent)
        const before = resolve(files, agent)
        const lines = changes.filter(c => c.agent === agent).map(c =>
          `${c.field}：${localAgent(files, draft, agent)?.[c.field] ?? '继承'} → ${c.value ?? '继承'}`)
        const info = text('p', [agent, ...lines].join(' · '))
        info.append(document.createElement('br'), text('small', `预计：${after.model || '跟随会话'} · ${after.variant || '默认'}（${after.modelSource} / ${after.variantSource}）`))
        if (before.model !== after.model && after.variant)
          info.append(text('div', `请确认新模型支持 ${after.variant}`, 'warn'))
        if (lines.length && before.model === after.model && before.variant === after.variant && (!editing || nextPreset === editing))
          info.append(text('div', '当前项目推算结果未变化，请检查覆盖优先级。', 'warn'))
        preview.append(info)
      }
      const save = document.createElement('button')
      save.textContent = draft.remove ? '确认删除并保存' : scope === 'user' ? '确认保存用户默认' : '确认保存项目配置'
      save.className = 'primary'
      save.onclick = async () => {
        const current = version, key = directory, path = target()
        busy = save.disabled = true
        controls()
        try {
          const latest = await load(host.readFile, key)
          if (version !== current) return
          assertFresh(files, latest)
          await host.writeFile(updated.path, updated.text)
          drafts.delete(key)
          if (version !== current) return
          state = active === null || draft.remove ? start(next, scope) : { files: next, scope, changes: [], target: editing }
          render()
          message(`已保存：${path}。请重新加载 Oceanus / OpenCode 以确保生效。`, 'ok')
          byId('status').scrollIntoView({ block: 'nearest' })
        } catch (e) {
          if (current === version) {
            preview.append(text('p', String(e), 'error'))
            save.disabled = false
          }
        } finally {
          if (current === version) { busy = false; controls() }
        }
      }
      preview.append(save)
      preview.hidden = false
      preview.scrollIntoView({ block: 'start' })
    } catch (e) {
      message(String(e), 'error')
      if (draft.create) { name.focus(); name.scrollIntoView({ block: 'nearest' }) }
      else byId('status').scrollIntoView()
    }
  }
  return (dir: string | null, canPick: boolean) => {
    picker = canPick
    if (directory === dir) return
    if (state && count(state)) drafts.set(directory, state)
    directory = dir
    const draft = drafts.get(dir)
    if (!draft) { void refresh(); return }
    drafts.delete(dir)
    version++
    busy = false
    state = draft
    render()
    message('已恢复当前目录的草稿，保存前将重新核对文件。', 'warn')
  }
}

import type { connectHost } from '@openchamber/sdk'
import { applyEdit, assertFresh, configuredPrompt, load, localAgent, presetNames, resolve, roles, selected, type Edit, type Files, type Scope } from './config'

type Host = Pick<ReturnType<typeof connectHost>, 'readFile' | 'writeFile' | 'pickModel' | 'serviceRequest'> & {
  writeClipboard?: (text: string) => Promise<void>
}
const byId = (id: string) => document.getElementById(id)!
const button = (id: string) => byId(id) as HTMLButtonElement
function text(tag: string, content: string, className = '') {
  const el = document.createElement(tag)
  el.textContent = content
  el.className = className
  return el
}
function errorMessage(error: unknown) {
  if (error instanceof Error) return error.message
  if (error && typeof error === 'object' && 'message' in error) return String((error as { message: unknown }).message)
  return String(error)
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
  let prompts: Record<string, string> | null = null
  let promptsLoading = false
  let promptsError = ''
  let promptsToken = 0
  const promptListeners = new Set<() => void>()
  const agents = byId('agents'), preview = byId('preview')
  const selector = byId('target') as HTMLSelectElement
  const form = byId('new-preset')
  const name = byId('name') as HTMLInputElement

  function message(value = '', tone = '') {
    byId('status').textContent = value
    byId('status').className = `status-line${tone ? ` ${tone}` : ''}`
  }
  function notifyPromptListeners() {
    for (const listener of promptListeners) listener()
  }
  async function loadPrompts(fresh = false) {
    if (!fresh && prompts && !promptsError) return
    if (promptsLoading && !fresh) return
    const token = ++promptsToken
    promptsLoading = true
    promptsError = ''
    notifyPromptListeners()
    try {
      const query: Record<string, string> = {}
      if (directory) query.directory = directory
      if (fresh) query.fresh = '1'
      const result = await host.serviceRequest({ method: 'GET', path: '/prompts', query })
      let data: unknown
      try { data = JSON.parse(result.body) } catch { throw new Error('服务返回格式错误') }
      if (token !== promptsToken) return
      const payload = data as { prompts?: unknown; error?: unknown }
      if (result.status !== 200 || !payload || typeof payload.prompts !== 'object' || payload.prompts === null || Array.isArray(payload.prompts)) {
        throw new Error(typeof payload?.error === 'string' ? payload.error : `服务返回 HTTP ${result.status}`)
      }
      const clean: Record<string, string> = {}
      for (const [key, value] of Object.entries(payload.prompts as Record<string, unknown>)) {
        if (typeof value === 'string') clean[key] = value
      }
      prompts = clean
      promptsError = ''
    } catch (error) {
      if (token === promptsToken) promptsError = errorMessage(error)
    } finally {
      if (token === promptsToken) {
        promptsLoading = false
        notifyPromptListeners()
      }
    }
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
    } catch (error) {
      if (current === version) message(String(error), 'error')
    } finally {
      if (current === version) { busy = false; render() }
    }
  }
  function target() {
    const { scope, files } = state!
    return (scope === 'project' ? `${directory}/` : '') + files[scope].path
  }

  function render() {
    promptListeners.clear()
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
    byId('preset').textContent = `${scope === 'user' ? '用户默认预设' : '当前预设'}：${preset || '未设置'}${inherited ? ' · 继承' : ''}`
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
      ? '预设摘要仅包含所选预设本身，不含独立覆盖；选择不会自动激活。'
      : '独立覆盖优先于预设，摘要显示当前项目的合并结果。')
      + (!names.length && !state.create ? ' 暂无预设，可新建。' : '')
      + (scope === 'user' && files.project.config.preset !== undefined ? ` 当前项目已固定预设：${files.project.config.preset}。` : '')
      + (files.project.text === null && files.user.text === null ? ' 尚未找到配置文件，请确认已安装 Oceanus。' : '')
      + (preset && !names.includes(preset) ? ' 当前预设不存在。' : '')

    for (const [agent, role] of Object.entries(roles)) {
      const effective = resolve(files, agent, state)
      const local = localAgent(files, state, agent)
      const row = document.createElement('details')
      row.className = 'agent-card'
      row.innerHTML = `<summary>
          <span class="agent-icon" aria-hidden="true"></span>
          <span class="agent-main"><strong class="agent-name"></strong><small class="agent-role"></small></span>
          <span class="agent-meta"><code></code><span class="badge"></span></span>
          <span class="chevron" aria-hidden="true">›</span>
        </summary>
        <div class="agent-body">
          <div class="agent-tabs" role="tablist">
            <button type="button" class="agent-tab" role="tab" aria-selected="true" data-tab="model">模型与思考级别</button>
            <button type="button" class="agent-tab" role="tab" aria-selected="false" data-tab="prompt">提示词</button>
          </div>
          <div class="model-pane">
            <div class="field">
              <label for="${agent}-model">模型覆盖</label>
              <div class="input-row"><input id="${agent}-model" spellcheck="false" placeholder="继承 · provider/model"><button type="button" class="btn choose-model">选择</button></div>
              <p class="hint field-note"></p>
            </div>
            <div class="field">
              <div class="field-head"><label for="${agent}-variant">思考级别</label></div>
              <div class="input-row"><select id="${agent}-variant" aria-label="${agent} 思考级别"></select><button type="button" class="btn ghost small variant-refresh" title="从当前 OpenCode 重新加载">刷新</button></div>
              <p class="hint variant-status"></p>
            </div>
            <p class="hint">思考级别实时读取自 OpenCode 模型列表；留空表示继承，不保存固定预设值。</p>
            <div class="panel-actions"><button type="button" class="btn ghost small reset-model">恢复模型继承</button></div>
          </div>
          <div class="prompt-pane" hidden>
            <div class="prompt-meta">
              <span class="prompt-status"></span>
              <div class="prompt-actions">
                <button type="button" class="btn ghost small copy-prompt">复制运行时</button>
                <button type="button" class="btn ghost small prompt-refresh">刷新</button>
              </div>
            </div>
            <div class="field">
              <div class="field-head"><label for="${agent}-prompt">系统提示词覆盖</label><span class="prompt-source"></span></div>
              <textarea id="${agent}-prompt" class="prompt-input" spellcheck="false" placeholder="留空继承默认或上层提示词"></textarea>
              <p class="hint">保存后完整替换默认系统提示词（不是追加）；可清空或点击“恢复默认提示词”移除本层覆盖（保存并重新加载后恢复继承或默认）。“当前运行时”来自当前项目已注册的 Agent，编辑未启用预设时仅供参考。</p>
            </div>
            <details class="advanced">
              <summary>附加编排提示词（orchestratorPrompt）</summary>
              <div class="field">
                <label for="${agent}-orchestratorPrompt">追加内容</label>
                <textarea id="${agent}-orchestratorPrompt" class="orch-input" spellcheck="false" placeholder="留空继承；注册时追加在系统提示词后"></textarea>
                <p class="hint orch-note"></p>
              </div>
            </details>
            <details class="advanced">
              <summary>当前运行时完整提示词 <span class="runtime-count"></span></summary>
              <pre class="prompt-pre"></pre>
            </details>
            <div class="panel-actions"><button type="button" class="btn ghost small reset-prompt" title="移除本层的 prompt 和 orchestratorPrompt 覆盖">恢复默认提示词</button></div>
          </div>
        </div>`
      agents.append(row)

      const summary = row.querySelector('summary') as HTMLElement
      const agentName = row.querySelector('.agent-name') as HTMLElement
      const agentRole = row.querySelector('.agent-role') as HTMLElement
      const modelSummary = row.querySelector('.agent-meta code') as HTMLElement
      const variantSummary = row.querySelector('.badge') as HTMLElement
      const icon = row.querySelector('.agent-icon') as HTMLElement
      const tabs = row.querySelectorAll<HTMLButtonElement>('.agent-tab')
      const modelPane = row.querySelector('.model-pane') as HTMLElement
      const promptPane = row.querySelector('.prompt-pane') as HTMLElement

      const model = row.querySelector(`#${agent}-model`) as HTMLInputElement
      const choose = row.querySelector('.choose-model') as HTMLButtonElement
      const variant = row.querySelector(`#${agent}-variant`) as HTMLSelectElement
      const refreshVariants = row.querySelector('.variant-refresh') as HTMLButtonElement
      const variantStatus = row.querySelector('.variant-status') as HTMLElement
      const resetModel = row.querySelector('.reset-model') as HTMLButtonElement
      const fieldNote = row.querySelector('.field-note') as HTMLElement
      const promptInput = row.querySelector(`#${agent}-prompt`) as HTMLTextAreaElement
      const orchInput = row.querySelector(`#${agent}-orchestratorPrompt`) as HTMLTextAreaElement
      const promptStatus = row.querySelector('.prompt-status') as HTMLElement
      const promptSource = row.querySelector('.prompt-source') as HTMLElement
      const runtimeCount = row.querySelector('.runtime-count') as HTMLElement
      const runtimePre = row.querySelector('.prompt-pre') as HTMLElement
      const orchNote = row.querySelector('.orch-note') as HTMLElement
      const copyButton = row.querySelector('.copy-prompt') as HTMLButtonElement
      const refreshPrompts = row.querySelector('.prompt-refresh') as HTMLButtonElement
      const resetPrompt = row.querySelector('.reset-prompt') as HTMLButtonElement

      icon.textContent = agent.slice(0, 1).toUpperCase()
      agentRole.textContent = role + (effective.disabled ? ' · 已禁用' : '')
      modelSummary.textContent = effective.model || '跟随会话'
      variantSummary.textContent = (effective.array ? '数组首项 · ' : '') + (effective.variant || '默认')
      fieldNote.textContent = `模型来源：${effective.modelSource} · 变体来源：${effective.variantSource}`
      if (effective.model) model.placeholder = `继承 · ${effective.model}`

      const mark = () => { agentName.textContent = agent + (changes.some(c => c.agent === agent) ? ' •' : '') }
      mark()

      const localModel = local?.model
      let modelValue = ''
      if (typeof localModel === 'string') modelValue = localModel
      else if (Array.isArray(localModel)) modelValue = itemModel(localModel)
      const modelDraft = changes.find(c => c.agent === agent && c.field === 'model')
      if (modelDraft) modelValue = modelDraft.value ?? ''
      model.value = modelValue
      if (Array.isArray(localModel)) {
        modelPane.prepend(text('p', `高级模型数组只读：${JSON.stringify(localModel)}`, 'hint warn'))
        model.disabled = true
        resetModel.textContent = '清除变体覆盖'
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
      const setDraft = (field: 'model' | 'variant' | 'prompt' | 'orchestratorPrompt', value?: string) => {
        const i = changes.findIndex(c => c.agent === agent && c.field === field)
        if (i >= 0) changes.splice(i, 1)
        const original = field === 'model' ? local?.model : field === 'variant' ? local?.variant : field === 'prompt' ? local?.prompt : local?.orchestratorPrompt
        if (value !== original) changes.push({ agent, field, value })
        mark()
        preview.hidden = true
        message()
        controls()
      }

      let loaded: { found: boolean; variants: string[] } | null = null
      let variantError = ''
      let variantLoading = false
      let loadToken = 0
      let timer: ReturnType<typeof setTimeout> | undefined
      const paintVariants = () => {
        const current = getVariant()
        variant.replaceChildren(new Option('继承', ''))
        if (loaded?.found) for (const id of loaded.variants) variant.add(new Option(id, id))
        if (current && !loaded?.variants.includes(current)) {
          const label = loaded ? `${current}（当前模型未列出）` : `${current}（当前配置）`
          variant.add(new Option(label, current))
        }
        variant.value = current
        const modelId = getModel()
        variant.disabled = variantLoading || !modelId
        refreshVariants.disabled = variantLoading
        variantStatus.className = 'hint variant-status'
        if (variantLoading) variantStatus.textContent = '正在实时读取 OpenCode 模型列表…'
        else if (!modelId) variantStatus.textContent = '先设置模型，随后会实时加载该模型可用的思考级别。'
        else if (variantError) {
          variantStatus.textContent = `无法读取思考级别：${variantError}`
          variantStatus.classList.add('error')
        } else if (loaded) {
          if (!loaded.found) {
            variantStatus.textContent = '实时模型列表中没有找到该模型，请检查模型 ID，或点击“刷新”。'
            variantStatus.classList.add('warn')
          } else if (loaded.variants.length === 0) {
            variantStatus.textContent = '当前模型未声明可切换的思考级别，保持继承即可。'
          } else if (current && !loaded.variants.includes(current)) {
            variantStatus.textContent = `当前配置的“${current}”不在该模型的实时变体中，请重新选择。`
            variantStatus.classList.add('warn')
          } else {
            variantStatus.textContent = `已从 OpenCode 加载 ${loaded.variants.length} 个思考级别。`
          }
        }
      }
      const loadVariants = async (fresh = false) => {
        const modelId = getModel()
        const tokenValue = ++loadToken
        if (timer) { clearTimeout(timer); timer = undefined }
        if (!modelId || !/^[^\s/]+\/.+/.test(modelId)) {
          loaded = null
          variantError = !modelId ? '' : '模型格式应为 provider/model'
          variantLoading = false
          paintVariants()
          return
        }
        variantLoading = true
        loaded = null
        variantError = ''
        paintVariants()
        try {
          const query: Record<string, string> = { model: modelId }
          if (directory) query.directory = directory
          if (fresh) query.fresh = '1'
          const result = await host.serviceRequest({ method: 'GET', path: '/variants', query })
          if (tokenValue !== loadToken || !row.isConnected) return
          let data: { found?: boolean; variants?: unknown; error?: unknown }
          try { data = JSON.parse(result.body) } catch { throw Error('服务返回格式错误') }
          if (result.status !== 200) throw Error(typeof data?.error === 'string' ? data.error : `服务返回 HTTP ${result.status}`)
          if (!data || typeof data.found !== 'boolean' || !Array.isArray(data.variants)) throw Error('服务返回格式错误')
          loaded = { found: data.found, variants: data.variants.filter((x): x is string => typeof x === 'string') }
        } catch (error) {
          if (tokenValue === loadToken && row.isConnected) variantError = errorMessage(error)
        } finally {
          if (tokenValue === loadToken && row.isConnected) {
            variantLoading = false
            paintVariants()
          }
        }
      }
      const scheduleVariants = () => {
        if (timer) clearTimeout(timer)
        timer = setTimeout(() => { timer = undefined; void loadVariants(false) }, 350)
      }
      model.oninput = () => {
        setDraft('model', model.value.trim() || undefined)
        scheduleVariants()
      }
      model.onchange = () => { void loadVariants(false) }
      variant.onchange = () => {
        setDraft('variant', variant.value || undefined)
        paintVariants()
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
        } catch (error) { if (current === version) message(`选择失败，可手动填写：${error}`, 'error') }
      }
      resetModel.onclick = () => {
        if (!model.disabled) {
          model.value = ''
          setDraft('model', undefined)
        }
        variant.value = ''
        setDraft('variant', undefined)
        if (!model.disabled) {
          loaded = null
          variantError = ''
          variantLoading = false
          paintVariants()
        } else {
          void loadVariants(false)
        }
      }

      // ---- 提示词标签：读取当前运行时提示词，编辑时写入本层 prompt 覆盖 ----
      const baseRuntimePrompt = () => {
        const runtime = prompts?.[agent]
        if (runtime === undefined) return undefined
        const effectiveOrch = configuredPrompt(files, agent, 'orchestratorPrompt', state!)
        if (effectiveOrch.value && runtime.endsWith(`\n\n${effectiveOrch.value}`)) {
          return runtime.slice(0, -(effectiveOrch.value.length + 2))
        }
        return runtime
      }
      const getLocalField = (field: 'prompt' | 'orchestratorPrompt') => {
        const change = changes.find(c => c.agent === agent && c.field === field)
        if (change) return { hasChange: true, value: change.value }
        return { hasChange: false, value: field === 'prompt' ? local?.prompt : local?.orchestratorPrompt }
      }
      const syncPrompt = () => {
        const runtime = prompts?.[agent]
        const base = baseRuntimePrompt()
        const promptState = getLocalField('prompt')
        const orchState = getLocalField('orchestratorPrompt')
        const inheritedPrompt = configuredPrompt(files, agent, 'prompt', state!, false)
        const clearingSavedPrompt = promptState.hasChange && promptState.value === undefined && local?.prompt !== undefined
        const currentPrompt = promptState.hasChange
          ? promptState.value ?? ''
          : promptState.value !== undefined
            ? promptState.value
            : base ?? ''
        if (promptInput.value !== currentPrompt) promptInput.value = currentPrompt
        promptSource.textContent = promptState.hasChange
          ? (promptState.value === undefined
              ? clearingSavedPrompt
                ? (inheritedPrompt.value ? `将继承${inheritedPrompt.source}覆盖` : '已标记恢复默认（重新加载后生效）')
                : '将恢复默认/继承'
              : '本层覆盖（完整替换）')
          : promptState.value !== undefined
            ? '本层覆盖（完整替换）'
            : base !== undefined
              ? (inheritedPrompt.value ? `继承${inheritedPrompt.source}（运行时）` : '当前运行时（未保存为覆盖）')
              : '继承默认'
        const nextOrch = orchState.value ?? ''
        if (orchInput.value !== nextOrch) orchInput.value = nextOrch
        resetPrompt.disabled = local?.prompt === undefined && local?.orchestratorPrompt === undefined
          && !promptState.hasChange && !orchState.hasChange
        const inheritedOrch = configuredPrompt(files, agent, 'orchestratorPrompt', state!)
        orchNote.textContent = `当前继承值：${inheritedOrch.value ? `${inheritedOrch.source} · ${inheritedOrch.value.length} 字符` : '未配置'}；保存后追加在系统提示词后。`
        orchInput.placeholder = inheritedOrch.value ? `继承 · ${inheritedOrch.value.slice(0, 60)}${inheritedOrch.value.length > 60 ? '…' : ''}` : '留空继承；注册时追加在系统提示词后'
        runtimeCount.textContent = runtime === undefined ? '' : `（${runtime.length} 字符）`
        runtimePre.textContent = runtime ?? '当前 OpenCode Agent 列表中没有找到此 Agent（可能已禁用）。'
        copyButton.disabled = runtime === undefined
        promptStatus.className = 'prompt-status'
        if (promptsLoading && prompts === null) promptStatus.textContent = '正在读取当前运行时提示词…'
        else if (promptsError && prompts === null) {
          promptStatus.textContent = `无法读取运行时提示词：${promptsError}`
          promptStatus.classList.add('error')
        } else if (promptsError) {
          promptStatus.textContent = `刷新失败：${promptsError}`
          promptStatus.classList.add('warn')
        } else if (prompts && runtime === undefined) {
          promptStatus.textContent = '当前 OpenCode 列表中没有找到此 Agent。'
          promptStatus.classList.add('warn')
        } else if (prompts) {
          promptStatus.textContent = `当前运行时提示词：${runtime!.length} 字符`
        } else {
          promptStatus.textContent = '打开“提示词”标签读取当前运行时提示词。'
        }
      }
      promptInput.oninput = () => {
        const value = promptInput.value
        const base = baseRuntimePrompt()
        if (!value.trim()) setDraft('prompt', undefined)
        else if (local?.prompt === undefined && base !== undefined && value === base) setDraft('prompt', undefined)
        else setDraft('prompt', value)
        syncPrompt()
      }
      orchInput.oninput = () => {
        setDraft('orchestratorPrompt', orchInput.value.trim() ? orchInput.value : undefined)
        syncPrompt()
      }
      resetPrompt.onclick = () => {
        setDraft('prompt', undefined)
        setDraft('orchestratorPrompt', undefined)
        syncPrompt()
      }
      copyButton.onclick = async () => {
        const runtime = prompts?.[agent]
        if (runtime === undefined) return
        try {
          if (typeof host.writeClipboard === 'function') await host.writeClipboard(runtime)
          else if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(runtime)
          else throw new Error('剪贴板不可用')
          message(`已复制 ${agent} 的运行时提示词`, 'ok')
        } catch (error) {
          message(`复制失败：${errorMessage(error)}`, 'error')
        }
      }
      refreshPrompts.onclick = () => { void loadPrompts(true) }
      tabs.forEach(tab => {
        tab.onclick = () => {
          const isModel = tab.dataset.tab === 'model'
          tabs.forEach(item => item.setAttribute('aria-selected', String(item === tab)))
          modelPane.hidden = !isModel
          promptPane.hidden = isModel
          if (!isModel) void loadPrompts(false)
        }
      })
      promptListeners.add(syncPrompt)
      syncPrompt()

      row.addEventListener('toggle', () => { if (row.open) void loadVariants(false) })
      paintVariants()
    }
  }

  selector.onchange = () => {
    if (selector.value === 'new') {
      state = { ...state!, target: undefined, create: true }
      render()
      message('新预设草稿：填写名称后，直接展开下方 Agent 配置模型和提示词。')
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
  button('reload').onclick = () => {
    promptsError = ''
    void loadPrompts(true)
    void refresh()
  }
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
      if (active !== undefined) preview.append(text('p', `本层预设：${files[scope].config.preset ?? '未设置'} → ${active ?? '移除选择'}`))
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
        const lines = changes.filter(c => c.agent === agent).map(c => {
          const current = localAgent(files, draft, agent)?.[c.field]
          if (c.field === 'prompt' || c.field === 'orchestratorPrompt') {
            const label = c.field
            if (c.value === undefined) return `${label}：恢复默认（清除本层覆盖）`
            const oldLength = typeof current === 'string' ? current.length : 0
            return `${label}：${current === undefined ? '新增覆盖' : '修改覆盖'}（${oldLength} → ${c.value.length} 字符）`
          }
          return `${c.field}：${current ?? '继承'} → ${c.value ?? '继承'}`
        })
        const info = text('p', [agent, ...lines].join(' · '))
        info.append(document.createElement('br'), text('small', `预计：${after.model || '跟随会话'} · ${after.variant || '默认'}（${after.modelSource} / ${after.variantSource}）`))
        if (before.model !== after.model && after.variant)
          info.append(text('div', `请确认新模型支持 ${after.variant}`, 'warn'))
        const promptChanges = changes.filter(c => c.agent === agent && (c.field === 'prompt' || c.field === 'orchestratorPrompt'))
        for (const change of promptChanges) {
          const beforeValue = localAgent(files, draft, agent)?.[change.field]
          const comparison = document.createElement('details')
          comparison.append(text('summary', `${change.field} 修改前后`))
          comparison.append(text('pre', `之前：\n${typeof beforeValue === 'string' && beforeValue ? beforeValue : '继承（未在本层设置）'}\n\n之后：\n${change.value ?? '继承（清除本层覆盖）'}`))
          info.append(comparison)
        }
        if (promptChanges.some(c => c.field === 'prompt' && c.value !== undefined))
          info.append(text('div', 'prompt 会完整替换默认系统提示词，请确认默认协作约束是否保留。', 'warn'))
        if (promptChanges.some(c => c.field === 'prompt' && c.value === undefined)) {
          const remaining = configuredPrompt(next, agent, 'prompt', draft, false)
          if (remaining.value)
            info.append(text('div', `本层覆盖将清除，但仍继承${remaining.source}的提示词覆盖（${remaining.value.length} 字符），请到对应作用域或预设恢复默认。`, 'warn'))
          else
            info.append(text('div', '保存并重新加载 Oceanus / OpenCode 后恢复默认系统提示词。', 'sub'))
        }
        if (lines.length && before.model === after.model && before.variant === after.variant && (!editing || nextPreset === editing) && !promptChanges.length)
          info.append(text('div', '当前项目推算结果未变化，请检查覆盖优先级。', 'warn'))
        preview.append(info)
      }
      const save = document.createElement('button')
      save.textContent = draft.remove ? '确认删除并保存' : '确认保存'
      save.className = 'btn primary'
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
        } catch (error) {
          if (current === version) {
            preview.append(text('p', String(error), 'error'))
            save.disabled = false
          }
        } finally {
          if (current === version) { busy = false; controls() }
        }
      }
      preview.append(save)
      preview.hidden = false
      preview.scrollIntoView({ block: 'start' })
    } catch (error) {
      message(String(error), 'error')
      if (draft.create) { name.focus(); name.scrollIntoView({ block: 'nearest' }) }
      else byId('status').scrollIntoView()
    }
  }
  return (dir: string | null, canPick: boolean) => {
    picker = canPick
    if (directory === dir) return
    if (state && count(state)) drafts.set(directory, state)
    directory = dir
    prompts = null
    promptsError = ''
    promptsLoading = false
    promptsToken++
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

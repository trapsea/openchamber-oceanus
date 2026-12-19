import type { connectHost } from '@openchamber/sdk'
import {
  applyEdit, assertFresh, builtinWorkflowStages, configuredPrompt, load, localAgent,
  mergeWorkflowConfigs, normalizeWorkflow, presetNames, resolve, roles, sameWorkflowDraft,
  selected, toWorkflowConfig, workflowFeatures, type Edit, type Files, type Scope,
  type WorkflowConfig, type WorkflowDraft, type WorkflowPolicy, type WorkflowStage,
} from './config'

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

type ViewMode = 'presets' | 'overrides' | 'workflow'
type Draft = Edit & { files: Files; view: ViewMode; workflowDraft?: WorkflowDraft }
function start(files: Files, scope: Scope, view: ViewMode = 'presets'): Draft {
  const names = presetNames(files, scope)
  const active = selected(files, scope)
  const target = view === 'presets'
    ? (active && names.includes(active) ? active : names[0])
    : undefined
  return {
    files, scope, view, changes: [], target,
    ...(view === 'workflow' ? { workflowDraft: normalizeWorkflow(files[scope].config.workflow) } : {}),
  }
}
function workflowPayload(files: Files, scope: Scope, draft: WorkflowDraft): WorkflowConfig | null | undefined {
  const saved = normalizeWorkflow(files[scope].config.workflow)
  if (sameWorkflowDraft(saved, draft)) return undefined
  return toWorkflowConfig(draft)
}
function workflowDirty(draft: Draft) {
  if (draft.view !== 'workflow' || !draft.workflowDraft) return false
  return workflowPayload(draft.files, draft.scope, draft.workflowDraft) !== undefined
}
function count(draft: Draft) {
  return draft.changes.length + Number(!!draft.create) + Number(!!draft.remove) +
    Number(draft.active !== undefined) + (draft.removeAgents?.length ?? 0) + Number(workflowDirty(draft))
}
const policyLabels: Record<WorkflowPolicy, string> = { ask: '每次询问', on: '强制开启', off: '关闭' }
function stageName(stage: WorkflowStage) {
  if (typeof stage === 'string') return builtinWorkflowStages.find(item => item.id === stage)?.name ?? stage
  return stage.name
}
function stageSummary(stage: WorkflowStage) {
  if (typeof stage === 'string') {
    const info = builtinWorkflowStages.find(item => item.id === stage)
    return info ? `${info.name}（${info.id}）· ${info.description}` : stage
  }
  return `${stage.name}（${stage.id}）· 自定义阶段${stage.description ? ` · ${stage.description}` : ''}`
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
  const pendingOverrideAgents = new Set<string>()
  const agents = byId('agents'), preview = byId('preview'), workflowEditor = byId('workflow-editor')
  const selector = byId('target') as HTMLSelectElement
  const overrideSelector = byId('override-target') as HTMLSelectElement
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
    button('view-presets').disabled = !state || busy
    button('view-overrides').disabled = !state || busy
    button('view-workflow').disabled = !state || busy
    const view = state?.view
    agents.inert = busy || !!state?.remove || view === 'workflow'
    workflowEditor.inert = busy
    byId('view-presets').setAttribute('aria-pressed', String(view === 'presets'))
    byId('view-overrides').setAttribute('aria-pressed', String(view === 'overrides'))
    byId('view-workflow').setAttribute('aria-pressed', String(view === 'workflow'))
    byId('presets').hidden = !state || view !== 'presets'
    byId('override-toolbar').hidden = !state || view !== 'overrides'
    workflowEditor.hidden = !state || view !== 'workflow'
    agents.hidden = view === 'workflow'
    byId('effective').hidden = !state
    byId('presets').inert = busy
    byId('override-toolbar').inert = busy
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
      pendingOverrideAgents.clear()
      state = start(files, 'user')
      message()
    } catch (error) {
      if (current === version) message(String(error), 'error')
    } finally {
      if (current === version) { busy = false; render() }
    }
  }
  function paintEffective(files: Files) {
    const body = byId('effective-body')
    body.replaceChildren()
    const activePreset = selected(files, 'project')
    const projectOverrides = Object.keys(files.project.config.agents ?? {}).length
    const userOverrides = Object.keys(files.user.config.agents ?? {}).length
    byId('effective-title').textContent = directory ? '当前项目最终生效配置' : '当前生效配置'
    byId('effective-badge').textContent = `预设：${activePreset || '未设置'}`
    const note = text('p', `按已保存配置合并（项目独立覆盖 ${projectOverrides} 个 · 用户独立覆盖 ${userOverrides} 个）；不含未保存草稿。`, 'hint effective-note')
    body.append(note)
    const effectiveEdit: Edit = { scope: 'project', changes: [] }
    for (const [agent, role] of Object.entries(roles)) {
      const effective = resolve(files, agent)
      const prompt = configuredPrompt(files, agent, 'prompt', effectiveEdit)
      const orch = configuredPrompt(files, agent, 'orchestratorPrompt', effectiveEdit)
      const row = document.createElement('div')
      row.className = 'effective-row'
      const identity = document.createElement('div')
      identity.className = 'effective-agent'
      identity.append(text('strong', agent + (effective.disabled ? ' · 已禁用' : '')), text('small', role))
      const values = document.createElement('div')
      values.className = 'effective-values'
      values.append(text('code', effective.model || '跟随会话'), text('span', (effective.array ? '数组首项 · ' : '') + (effective.variant || '默认'), 'badge'))
      const promptLine = `模型：${effective.modelSource} · 变体：${effective.variantSource} · 提示词：${prompt.value ? `${prompt.source}（${prompt.value.length} 字符）` : '默认'}${orch.value ? ` · 附加：${orch.source}` : ''}`
      row.append(identity, values, text('div', promptLine, 'effective-prompt'))
      body.append(row)
    }
    const effectiveWorkflow = mergeWorkflowConfigs(files.user.config.workflow, files.project.config.workflow)
    const workflowRow = document.createElement('div')
    workflowRow.className = 'effective-row'
    const workflowIdentity = document.createElement('div')
    workflowIdentity.className = 'effective-agent'
    workflowIdentity.append(text('strong', 'Sisyphus 工作流'), text('small', '用户 / 项目 workflow 合并'))
    const workflowValues = document.createElement('div')
    workflowValues.className = 'effective-values'
    const reviewStageActive = effectiveWorkflow.stages.includes('review')
    for (const feature of workflowFeatures) {
      const policy = feature.id === 'review_loop' && !reviewStageActive ? 'off' : effectiveWorkflow.features[feature.id]
      workflowValues.append(text('span', `${feature.label}：${policyLabels[policy]}${feature.id === 'review_loop' && !reviewStageActive ? '（无 Review 阶段）' : ''}`, 'badge'))
    }
    const stageLine = effectiveWorkflow.stages.map((stage, index) => `${index + 1}. ${stageName(stage)}`).join(' → ')
    workflowRow.append(workflowIdentity, workflowValues, text('div', `阶段顺序：${stageLine || '未配置'}`, 'effective-prompt'))
    body.append(workflowRow)
  }
  function target() {
    const { scope, files } = state!
    return (scope === 'project' ? `${directory}/` : '') + files[scope].path
  }

  function updateWorkflowDraft(next: WorkflowDraft, rerender = false, notice = '') {
    if (!state || state.view !== 'workflow') return
    state.workflowDraft = next
    preview.hidden = true
    message(notice)
    controls()
    if (rerender) render()
  }

  function renderWorkflowEditor() {
    const draftState = state
    if (!draftState || draftState.view !== 'workflow') return
    const { files, scope } = draftState
    if (!draftState.workflowDraft) draftState.workflowDraft = normalizeWorkflow(files[scope].config.workflow)
    const wf = draftState.workflowDraft
    const scopeLabel = scope === 'user' ? '用户默认' : '当前项目'
    workflowEditor.replaceChildren()

    const head = document.createElement('div')
    head.className = 'section-head'
    head.append(text('span', 'Sisyphus 工作流', 'section-title'))
    head.append(text('span', files[scope].config.workflow ? '本层已配置' : '默认（未配置）', 'pill'))
    workflowEditor.append(head)
    workflowEditor.append(text('p', `当前编辑${scopeLabel}作用域的顶层 workflow 配置；特性开关为 ask 时保留逐任务询问，on/off 时固定且不再询问。`, 'hint'))

    const featureSection = document.createElement('div')
    featureSection.className = 'wf-section'
    featureSection.append(text('div', '特性开关', 'wf-title'))
    for (const feature of workflowFeatures) {
      const row = document.createElement('div')
      row.className = 'wf-feature'
      const main = document.createElement('div')
      main.className = 'wf-feature-main'
      main.append(text('strong', feature.label), text('small', feature.description))
      const select = document.createElement('select')
      select.className = 'control wf-policy'
      select.dataset.feature = feature.id
      select.setAttribute('aria-label', feature.label)
      for (const policy of ['ask', 'on', 'off'] as const) select.add(new Option(policyLabels[policy], policy))
      select.value = wf.features[feature.id]
      select.onchange = () => {
        const next: WorkflowDraft = {
          ...draftState.workflowDraft!,
          features: { ...draftState.workflowDraft!.features, [feature.id]: select.value as WorkflowPolicy },
        }
        updateWorkflowDraft(next, true)
      }
      row.append(main, select)
      featureSection.append(row)
    }
    if (!wf.stages.includes('review')) {
      featureSection.append(text('p', '当前阶段列表未包含 Review；review_loop 规则不会生效。', 'hint warn'))
    }
    workflowEditor.append(featureSection)

    const stageSection = document.createElement('div')
    stageSection.className = 'wf-section'
    stageSection.append(text('div', '阶段顺序', 'wf-title'))
    const stageList = document.createElement('div')
    stageList.className = 'wf-stages'

    const moveStage = (index: number, delta: -1 | 1) => {
      const targetIndex = index + delta
      if (targetIndex < 0 || targetIndex >= wf.stages.length) return
      const stages = [...wf.stages]
      const [item] = stages.splice(index, 1)
      stages.splice(targetIndex, 0, item)
      updateWorkflowDraft({ ...draftState.workflowDraft!, stages }, true)
    }
    const removeStage = (index: number) => {
      if (wf.stages.length <= 1) {
        message('工作流至少保留一个阶段。', 'warn')
        return
      }
      const removed = wf.stages[index]
      const stages = wf.stages.filter((_, i) => i !== index)
      updateWorkflowDraft({ ...draftState.workflowDraft!, stages }, true, `已移除阶段：${stageName(removed)}`)
    }

    wf.stages.forEach((stage, index) => {
      const row = document.createElement('div')
      row.className = 'wf-stage'
      row.dataset.stage = typeof stage === 'string' ? stage : stage.id
      const head = document.createElement('div')
      head.className = 'wf-stage-head'
      head.append(text('span', String(index + 1), 'wf-order'))
      const main = document.createElement('div')
      main.className = 'wf-stage-main'
      const title = text('strong', typeof stage === 'string' ? stageName(stage) : stage.name)
      const sub = text('small', typeof stage === 'string'
        ? (() => { const info = builtinWorkflowStages.find(item => item.id === stage); return `${info?.description ?? ''} · ${stage}` })()
        : `自定义阶段 · ${stage.id}${stage.description ? ` · ${stage.description}` : ''}`)
      main.append(title, sub)
      const actions = document.createElement('div')
      actions.className = 'wf-stage-actions'
      const up = text('button', '↑', 'btn ghost small') as HTMLButtonElement
      up.type = 'button'; up.title = '上移'; up.setAttribute('aria-label', `上移 ${stageName(stage)}`); up.disabled = index === 0
      up.onclick = () => moveStage(index, -1)
      const down = text('button', '↓', 'btn ghost small') as HTMLButtonElement
      down.type = 'button'; down.title = '下移'; down.setAttribute('aria-label', `下移 ${stageName(stage)}`); down.disabled = index === wf.stages.length - 1
      down.onclick = () => moveStage(index, 1)
      const remove = text('button', '移除', 'btn danger small') as HTMLButtonElement
      remove.type = 'button'; remove.setAttribute('aria-label', `移除 ${stageName(stage)}`)
      remove.onclick = () => removeStage(index)
      actions.append(up, down, remove)
      head.append(main, actions)
      row.append(head)

      if (typeof stage !== 'string') {
        const fields = document.createElement('div')
        fields.className = 'wf-custom-fields'
        const updateCustom = (patch: Partial<typeof stage>) => {
          const current = draftState.workflowDraft!
          const stages = current.stages.map((item, i) => i === index && typeof item !== 'string' ? { ...item, ...patch } : item)
          updateWorkflowDraft({ ...current, stages }, false)
        }
        const nameInput = document.createElement('input')
        nameInput.className = 'control wf-custom-name'
        nameInput.placeholder = '阶段名称'
        nameInput.ariaLabel = '自定义阶段名称'
        nameInput.value = stage.name
        nameInput.oninput = () => { updateCustom({ name: nameInput.value }); title.textContent = nameInput.value.trim() || '未命名阶段' }
        const descInput = document.createElement('input')
        descInput.className = 'control wf-custom-description'
        descInput.placeholder = '阶段说明（可选）'
        descInput.ariaLabel = '自定义阶段说明'
        descInput.value = stage.description ?? ''
        descInput.oninput = () => updateCustom({ description: descInput.value })
        const instructionsInput = document.createElement('textarea')
        instructionsInput.className = 'wf-custom-instructions'
        instructionsInput.placeholder = 'Sisyphus 在此阶段执行的具体指令（必填）'
        instructionsInput.ariaLabel = '自定义阶段指令'
        instructionsInput.value = stage.instructions
        instructionsInput.oninput = () => updateCustom({ instructions: instructionsInput.value })
        const outputInput = document.createElement('input')
        outputInput.className = 'control wf-custom-output'
        outputInput.placeholder = '产出名（可选，默认 <id>_report）'
        outputInput.ariaLabel = '自定义阶段产出名'
        outputInput.value = stage.output ?? ''
        outputInput.oninput = () => updateCustom({ output: outputInput.value })
        fields.append(nameInput, descInput, instructionsInput, outputInput)
        row.append(fields)
      }
      stageList.append(row)
    })
    stageSection.append(stageList)

    const addWrap = document.createElement('div')
    addWrap.className = 'wf-add'
    const existingIds = new Set(wf.stages.map(stage => typeof stage === 'string' ? stage : stage.id))
    const availableBuiltins = builtinWorkflowStages.filter(stage => !existingIds.has(stage.id))
    const builtinRow = document.createElement('div')
    builtinRow.className = 'wf-add-row'
    const builtinSelect = document.createElement('select')
    builtinSelect.className = 'control wf-add-builtin-select'
    builtinSelect.setAttribute('aria-label', '选择要添加的内置阶段')
    if (availableBuiltins.length === 0) {
      const option = new Option('全部内置阶段均已添加', '')
      option.disabled = true
      builtinSelect.add(option)
    } else {
      for (const info of availableBuiltins) builtinSelect.add(new Option(`${info.name} · ${info.description}`, info.id))
    }
    const addBuiltinBtn = text('button', '添加内置阶段', 'btn small') as HTMLButtonElement
    addBuiltinBtn.type = 'button'; addBuiltinBtn.className = 'btn small wf-add-builtin'
    addBuiltinBtn.disabled = availableBuiltins.length === 0
    addBuiltinBtn.onclick = () => {
      const id = builtinSelect.value as WorkflowStage
      if (!id) return
      const stages: WorkflowStage[] = [...draftState.workflowDraft!.stages, id]
      updateWorkflowDraft({ ...draftState.workflowDraft!, stages }, true, `已添加内置阶段：${stageName(id)}`)
    }
    builtinRow.append(builtinSelect, addBuiltinBtn)
    addWrap.append(builtinRow)

    const customGrid = document.createElement('div')
    customGrid.className = 'wf-add-grid'
    const idInput = document.createElement('input')
    idInput.className = 'control wf-new-id'; idInput.placeholder = '自定义阶段 id（如 security-review）'; idInput.ariaLabel = '新自定义阶段 id'
    const nameInput = document.createElement('input')
    nameInput.className = 'control wf-new-name'; nameInput.placeholder = '阶段名称'; nameInput.ariaLabel = '新自定义阶段名称'
    customGrid.append(idInput, nameInput)
    const descInput = document.createElement('input')
    descInput.className = 'control wf-new-description'; descInput.placeholder = '阶段说明（可选）'; descInput.ariaLabel = '新自定义阶段说明'
    const outputInput = document.createElement('input')
    outputInput.className = 'control wf-new-output'; outputInput.placeholder = '产出名（可选）'; outputInput.ariaLabel = '新自定义阶段产出名'
    const outputGrid = document.createElement('div')
    outputGrid.className = 'wf-add-grid'
    outputGrid.append(descInput, outputInput)
    const instructionsInput = document.createElement('textarea')
    instructionsInput.className = 'control wf-new-instructions'
    instructionsInput.placeholder = '阶段执行指令（必填）'
    instructionsInput.ariaLabel = '新自定义阶段指令'
    const addCustomBtn = text('button', '添加自定义阶段', 'btn small wf-add-custom') as HTMLButtonElement
    addCustomBtn.type = 'button'
    addCustomBtn.onclick = () => {
      const id = idInput.value.trim()
      const stageNameValue = nameInput.value.trim()
      const instructions = instructionsInput.value.trim()
      const description = descInput.value.trim()
      const output = outputInput.value.trim()
      if (!/^[a-z][a-z0-9-]{0,31}$/.test(id)) { message('自定义阶段 id 需以字母开头，仅包含小写字母、数字和连字符（最多 32 字符）。', 'error'); idInput.focus(); return }
      if (builtinWorkflowStages.some(stage => stage.id === id)) { message('自定义阶段 id 不能与内置阶段重名。', 'error'); idInput.focus(); return }
      if (existingIds.has(id)) { message('阶段 id 已存在，请更换。', 'error'); idInput.focus(); return }
      if (!stageNameValue) { message('请填写自定义阶段名称。', 'error'); nameInput.focus(); return }
      if (!instructions) { message('请填写自定义阶段指令。', 'error'); instructionsInput.focus(); return }
      const custom: WorkflowStage = {
        id, name: stageNameValue,
        ...(description ? { description } : {}),
        instructions,
        ...(output ? { output } : {}),
      }
      const stages = [...draftState.workflowDraft!.stages, custom]
      updateWorkflowDraft({ ...draftState.workflowDraft!, stages }, true, `已添加自定义阶段：${stageNameValue}`)
    }
    addWrap.append(customGrid, outputGrid, instructionsInput, addCustomBtn)
    stageSection.append(addWrap)
    workflowEditor.append(stageSection)
    workflowEditor.append(text('p', '允许任意裁剪、重排内置阶段并插入自定义阶段；自定义阶段第一版由 Sisyphus 主 Agent 执行。也可使用上方“添加内置阶段”恢复已移除阶段。', 'hint'))
  }

  function render() {
    promptListeners.clear()
    agents.replaceChildren()
    preview.hidden = true
    byId('path').textContent = byId('preset').textContent = byId('note').textContent = ''
    controls()
    if (!state) return
    const { files, scope, changes, target: editing, view } = state
    paintEffective(files)
    button('project').textContent = files.project.text === null ? '添加当前项目配置' : '当前项目'
    for (const s of ['project', 'user']) button(s).setAttribute('aria-pressed', String(scope === s))
    byId('path').textContent = `${files[scope].text === null ? '将新建' : '编辑'} ${target()}`
    const preset = selected(files, scope)
    const names = presetNames(files, scope)
    const inherited = scope === 'project' && files.project.config.preset === undefined && preset
    if (view === 'presets') {
      byId('preset').textContent = `${scope === 'user' ? '用户默认预设' : '当前预设'}：${preset || '未设置'}${inherited ? ' · 继承' : ''}`
      selector.replaceChildren()
      if (!state.create && !editing) {
        const placeholder = new Option('选择预设或新建…', '')
        placeholder.disabled = true
        selector.add(placeholder)
      }
      for (const id of names) {
        const user = !!files.user.config.presets?.[id]
        const project = scope === 'project' && !!files.project.config.presets?.[id]
        const source = project ? (user ? '项目 + 用户' : '项目') : '用户'
        selector.add(new Option(`${id} · ${source}`, `preset:${id}`))
      }
      selector.add(new Option('＋ 新建预设', 'new'))
      selector.value = state.create ? 'new' : editing ? `preset:${editing}` : ''
      name.value = state.create ? editing ?? '' : ''
      byId('note').textContent = (editing || state.create
        ? '预设摘要仅包含所选预设本身，不含独立覆盖；选择预设不会自动激活，按“设为当前预设”并保存后才切换。'
        : '请选择或新建预设。最终合并结果见上方“最终生效配置”。')
        + (scope === 'user' && files.project.config.preset !== undefined ? ` 当前项目已固定预设：${files.project.config.preset}。` : '')
        + (files.project.text === null && files.user.text === null ? ' 尚未找到配置文件，请确认已安装 Oceanus。' : '')
        + (preset && !names.includes(preset) ? ' 当前预设不存在。' : '')
    } else if (view === 'overrides') {
      byId('preset').textContent = ''
      selector.replaceChildren()
      selector.value = ''
      name.value = ''
      byId('note').textContent = `独立覆盖优先于所有预设；当前为${scope === 'user' ? '用户默认' : '当前项目'}作用域。按 Agent 单独新增、编辑或删除，最终结果见上方“最终生效配置”。`
        + (files.project.text === null && files.user.text === null ? ' 尚未找到配置文件，请确认已安装 Oceanus。' : '')
    } else {
      byId('preset').textContent = ''
      selector.replaceChildren()
      selector.value = ''
      name.value = ''
      byId('note').textContent = `工作流为顶层配置（${scope === 'user' ? '用户默认' : '当前项目'}作用域），独立于 preset；保存后由 Oceanus 读取 workflow.features 与 workflow.stages。`
        + (files.project.text === null && files.user.text === null ? ' 尚未找到配置文件，请确认已安装 Oceanus。' : '')
    }
    if (view === 'workflow') {
      renderWorkflowEditor()
      return
    }

    const savedOverrides = new Set(Object.keys(files[scope].config.agents ?? {}))
    const pendingChangedAgents = new Set(changes.map(change => change.agent))
    const overrideAgents = new Set<string>([...savedOverrides, ...pendingOverrideAgents, ...pendingChangedAgents])
    const renderAgents: [string, string][] = view === 'presets'
      ? (state.target || state.create ? Object.entries(roles) : [])
      : Object.entries(roles).filter(([agent]) => overrideAgents.has(agent))

    if (view === 'overrides') {
      const available = Object.entries(roles).filter(([agent]) => !overrideAgents.has(agent))
      overrideSelector.replaceChildren()
      if (available.length === 0) {
        const option = new Option('所有 Agent 均已配置独立覆盖', '')
        option.disabled = true
        overrideSelector.add(option)
      } else {
        for (const [agent, agentRole] of available) overrideSelector.add(new Option(`${agent} · ${agentRole}`, agent))
      }
      byId('override-count').textContent = `${savedOverrides.size} 个已保存`
      button('override-add').disabled = busy || available.length === 0
      overrideSelector.disabled = busy || available.length === 0
      if (renderAgents.length === 0) {
        const empty = document.createElement('section')
        empty.className = 'card empty-state'
        empty.append(text('p', '暂无独立 Agent 覆盖'), text('p', '在上方选择 Agent 并点击“添加独立覆盖”。'))
        agents.append(empty)
      }
    } else if (renderAgents.length === 0) {
      const empty = document.createElement('section')
      empty.className = 'card empty-state'
      empty.append(text('p', '当前作用域还没有可编辑的预设。'))
      empty.append(text('p', '请在“编辑对象”选择“＋ 新建预设”，或切换到“独立覆盖”配置单个 Agent。'))
      agents.append(empty)
    }

    for (const [agent, role] of renderAgents) {
      if (view === 'overrides' && state.removeAgents?.includes(agent) && savedOverrides.has(agent)) {
        const card = document.createElement('details')
        card.className = 'agent-card override-removed'
        card.dataset.agent = agent
        card.open = true
        card.innerHTML = `<summary>
            <span class="agent-icon" aria-hidden="true"></span>
            <span class="agent-main"><strong class="agent-name"></strong><small class="agent-role"></small></span>
            <span class="agent-meta"><span class="badge">待删除</span></span>
          </summary>
          <div class="agent-body"><div class="override-remove">
            <p class="warn">保存后将删除 ${agent} 的整个独立覆盖（模型、思考级别与提示词），恢复继承预设或默认值。</p>
            <button type="button" class="btn small cancel-remove-override">取消删除</button>
          </div></div>`
        ;(card.querySelector('.agent-icon') as HTMLElement).textContent = agent.slice(0, 1).toUpperCase()
        ;(card.querySelector('.agent-name') as HTMLElement).textContent = agent
        ;(card.querySelector('.agent-role') as HTMLElement).textContent = role
        ;(card.querySelector('.cancel-remove-override') as HTMLButtonElement).onclick = () => {
          const rest = (state!.removeAgents ?? []).filter(item => item !== agent)
          if (rest.length) state!.removeAgents = rest
          else delete state!.removeAgents
          message()
          render()
        }
        agents.append(card)
        continue
      }
      const effective = resolve(files, agent, state)
      const local = localAgent(files, state, agent)
      const row = document.createElement('details')
      row.className = 'agent-card'
      row.dataset.agent = agent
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
          ${view === 'overrides' ? '<div class="override-footer"><button type="button" class="btn danger small delete-override">删除独立覆盖</button></div>' : ''}
        </div>`
      agents.append(row)
      if (view === 'overrides' && pendingOverrideAgents.has(agent)) row.open = true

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
      const deleteOverride = row.querySelector('.delete-override') as HTMLButtonElement | null

      icon.textContent = agent.slice(0, 1).toUpperCase()
      agentRole.textContent = role + (effective.disabled ? ' · 已禁用' : '')
      if (view === 'overrides') {
        const localModelText = typeof local?.model === 'string' ? local.model : Array.isArray(local?.model) ? itemModel(local.model) : ''
        const overriddenFields = [
          local?.model !== undefined ? '模型' : '',
          local?.variant !== undefined ? '思考级别' : '',
          local?.prompt !== undefined || local?.orchestratorPrompt !== undefined ? '提示词' : '',
        ].filter(Boolean)
        modelSummary.textContent = localModelText || effective.model || '继承预设'
        variantSummary.textContent = overriddenFields.length ? overriddenFields.join(' · ') : '待配置'
      } else {
        modelSummary.textContent = effective.model || '跟随会话'
        variantSummary.textContent = (effective.array ? '数组首项 · ' : '') + (effective.variant || '默认')
      }
      fieldNote.textContent = `模型：${effective.modelSource} · 变体：${effective.variantSource}`
      if (effective.model) model.placeholder = `继承 · ${effective.model}`
      if (deleteOverride) {
        const savedOverride = savedOverrides.has(agent)
        deleteOverride.textContent = savedOverride ? '删除独立覆盖' : '移除新增覆盖'
        deleteOverride.onclick = () => {
          for (let i = changes.length - 1; i >= 0; i--) {
            if (changes[i].agent === agent) changes.splice(i, 1)
          }
          pendingOverrideAgents.delete(agent)
          if (savedOverride) {
            const current = state!.removeAgents ?? []
            if (!current.includes(agent)) state!.removeAgents = [...current, agent]
          }
          preview.hidden = true
          message(savedOverride ? `已标记删除 ${agent} 的独立覆盖，保存前可取消。` : `已移除 ${agent} 的新增草稿。`)
          render()
        }
      }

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
  function switchView(next: ViewMode) {
    if (!state || busy || state.view === next) return
    if (count(state) > 0) {
      message('请先预览保存或撤销当前修改，再切换配置类型。', 'warn')
      return
    }
    pendingOverrideAgents.clear()
    state = start(state.files, state.scope, next)
    message()
    render()
  }
  button('view-presets').onclick = () => switchView('presets')
  button('view-overrides').onclick = () => switchView('overrides')
  button('view-workflow').onclick = () => switchView('workflow')
  button('override-add').onclick = () => {
    if (!state || state.view !== 'overrides' || busy) return
    const agent = overrideSelector.value
    if (!agent || !Object.hasOwn(roles, agent)) return
    pendingOverrideAgents.add(agent)
    message(`已添加 ${agent} 的独立覆盖草稿，填写要覆盖的字段后预览保存。`)
    render()
    const card = agents.querySelector(`[data-agent="${agent}"]`) as HTMLElement | null
    card?.scrollIntoView({ block: 'nearest' })
    ;(card?.querySelector(`#${agent}-model`) as HTMLInputElement | null)?.focus()
  }
  for (const scope of ['project', 'user'] as const) button(scope).onclick = () => {
    pendingOverrideAgents.clear()
    state = start(state!.files, scope, state!.view)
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
    pendingOverrideAgents.clear()
    state = start(state!.files, state!.scope, state!.view)
    message()
    render()
  }
  button('review').onclick = () => {
    const draft = state!
    const { files, scope, changes, active, target: editing, removeAgents } = draft
    try {
      if (draft.view === 'workflow') {
        const beforeDraft = normalizeWorkflow(files[scope].config.workflow)
        const afterDraft = draft.workflowDraft ?? beforeDraft
        const payload = workflowPayload(files, scope, afterDraft)
        draft.workflow = payload
        const updated = applyEdit(files, draft)
        const next = { ...files, [scope]: updated }
        message()
        preview.replaceChildren(text('strong', `保存到 ${target()}`))
        preview.append(text('p', `${scope === 'user' ? '用户默认' : '当前项目'}工作流配置${payload === null ? '将恢复为默认（移除本层 workflow 配置）' : '将写入顶层 workflow 字段'}；保存前请核对以下差异。`))
        for (const feature of workflowFeatures) {
          const before = beforeDraft.features[feature.id]
          const after = afterDraft.features[feature.id]
          if (before !== after) preview.append(text('p', `${feature.label}：${policyLabels[before]} → ${policyLabels[after]}`))
        }
        const beforeIds = beforeDraft.stages.map(stage => typeof stage === 'string' ? stage : stage.id)
        const afterIds = afterDraft.stages.map(stage => typeof stage === 'string' ? stage : stage.id)
        if (JSON.stringify(beforeDraft.stages) !== JSON.stringify(afterDraft.stages)) {
          preview.append(text('p', `阶段顺序：之前 ${beforeDraft.stages.map(stageName).join(' → ') || '空'}；之后 ${afterDraft.stages.map(stageName).join(' → ') || '空'}`, 'warn'))
          const addedCustom = afterDraft.stages.filter(stage => typeof stage !== 'string' && !beforeIds.includes(stage.id))
          for (const stage of addedCustom) {
            if (typeof stage === 'string') continue
            preview.append(text('p', `新增自定义阶段 ${stage.name}（${stage.id}，由 Sisyphus 执行）：${stage.instructions.slice(0, 120)}${stage.instructions.length > 120 ? '…' : ''}`))
          }
          const removedNames = beforeDraft.stages.filter(stage => !afterIds.includes(typeof stage === 'string' ? stage : stage.id)).map(stageName)
          if (removedNames.length) preview.append(text('p', `移除阶段：${removedNames.join('、')}（对应阶段 Skill 不再注册）`, 'warn'))
          if (beforeIds.includes('review') && !afterIds.includes('review'))
            preview.append(text('p', '已移除 Review 阶段：保存后不再注册 oceanus-review Skill，Finish 与总契约会适配为直接接收上一阶段交接与验证证据。', 'warn'))
        }
        if (payload === null)
          preview.append(text('p', '本层 workflow 将与默认值一致：保存时移除 workflow 字段，恢复六阶段与全部“每次询问”。', 'hint'))
        preview.append(text('p', '保存后需重新加载 OpenCode 或等待 Oceanus 热重载；已有会话的旧提示词建议在新会话中完全刷新。', 'hint'))
        const save = document.createElement('button')
        save.textContent = '确认保存'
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
            state = start(next, scope, draft.view)
            render()
            message(`已保存：${path}。请重新加载 Oceanus / OpenCode 或等待插件热重载使工作流生效。`, 'ok')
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
        return
      }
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
      if (draft.create || changes.length || removeAgents?.length)
        preview.append(text('p', editing ? `${draft.create ? '新建' : '编辑'}预设：${editing}` : '编辑独立覆盖'))
      if (removeAgents?.length)
        preview.append(text('p', `删除独立覆盖：${removeAgents.join('、')}（将恢复继承预设或默认值）`, 'warn'))
      if (active !== undefined) preview.append(text('p', `本层预设：${files[scope].config.preset ?? '未设置'} → ${active ?? '移除选择'}`))
      const nextPreset = selected(next, 'project')
      preview.append(text('p', `保存后当前项目使用：${nextPreset || '无预设'}`))
      if (scope === 'user' && files.project.config.preset !== undefined)
        preview.append(text('p', '项目已固定预设，用户默认选择不会替换项目选择。', 'warn'))
      if (editing && nextPreset !== editing && (changes.length || draft.create))
        preview.append(text('p', '正在编辑的预设在当前项目中未启用。', 'warn'))
      const affected = new Set(changes.map(c => c.agent))
      for (const agent of removeAgents ?? []) affected.add(agent)
      if (active !== undefined || draft.remove) for (const agent of Object.keys(roles)) affected.add(agent)
      for (const agent of affected) {
        const after = resolve(next, agent)
        const before = resolve(files, agent)
        const lines: string[] = []
        if (removeAgents?.includes(agent)) lines.push('独立覆盖：删除（恢复继承）')
        for (const c of changes.filter(item => item.agent === agent)) {
          const current = localAgent(files, draft, agent)?.[c.field]
          if (c.field === 'prompt' || c.field === 'orchestratorPrompt') {
            const label = c.field
            if (c.value === undefined) lines.push(`${label}：恢复默认（清除本层覆盖）`)
            else {
              const oldLength = typeof current === 'string' ? current.length : 0
              lines.push(`${label}：${current === undefined ? '新增覆盖' : '修改覆盖'}（${oldLength} → ${c.value.length} 字符）`)
            }
          } else {
            lines.push(`${c.field}：${current ?? '继承'} → ${c.value ?? '继承'}`)
          }
        }
        const info = text('p', [agent, ...lines].join(' · '))
        const promptAfter = configuredPrompt(next, agent, 'prompt', { scope: 'project', changes: [] })
        const orchAfter = configuredPrompt(next, agent, 'orchestratorPrompt', { scope: 'project', changes: [] })
        info.append(document.createElement('br'), text('small', `预计：${after.model || '跟随会话'} · ${after.variant || '默认'}（${after.modelSource} / ${after.variantSource}） · 提示词：${promptAfter.value ? `${promptAfter.source}（${promptAfter.value.length} 字符）` : '默认'}${orchAfter.value ? ` + ${orchAfter.source} 附加` : ''}`))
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
        if (lines.length && before.model === after.model && before.variant === after.variant && (!editing || nextPreset === editing) && !promptChanges.length && !removeAgents?.includes(agent))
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
          pendingOverrideAgents.clear()
          if (version !== current) return
          state = active === null || draft.remove
            ? start(next, scope, draft.view)
            : { files: next, scope, view: draft.view, changes: [], target: editing }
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
    pendingOverrideAgents.clear()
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

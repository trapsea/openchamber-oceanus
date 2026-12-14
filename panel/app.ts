import type { connectHost } from '@openchamber/sdk'
import { assertFresh, fields, load, patch, resolve, roles, type Change, type Files, type Scope } from './config'

type Host = Pick<ReturnType<typeof connectHost>, 'readFile' | 'writeFile' | 'pickModel'>
const byId = (id: string) => document.getElementById(id)!
const button = (id: string) => byId(id) as HTMLButtonElement
function text(tag: string, content: string, className = '') {
  const el = document.createElement(tag)
  el.textContent = content
  el.className = className
  return el
}

type Draft = { files: Files; changes: Change[]; scope: Scope }
export function mount(host: Host) {
  const drafts = new Map<string | null, Draft>()
  let directory: string | null, state: Draft | undefined
  let picker = false, version = 0, busy = false
  const agents = byId('agents'), preview = byId('preview')
  function message(value = '', tone = '') {
    byId('status').textContent = value
    byId('status').className = tone
  }
  function controls() {
    const n = state?.changes.length ?? 0
    byId('count').textContent = n ? `${n} 项待保存` : '无未保存修改'
    button('review').disabled = button('discard').disabled = !n || busy
    button('reload').disabled = !!n || busy
    button('user').disabled = !state || !!n || busy
    button('project').disabled = !directory || !state || !!n || busy
    agents.inert = busy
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
      state = { files, scope: directory ? 'project' : 'user', changes: [] }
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
    const { files, scope, changes } = state
    for (const s of ['project', 'user']) button(s).setAttribute('aria-pressed', String(scope === s))
    const preset = resolve(files, 'oceanus').preset
    byId('preset').textContent = preset ? `预设 · ${preset}` : '无预设'
    byId('path').textContent = `${files[scope].text === null ? '将新建' : '编辑'} ${target()}`
    byId('note').textContent = '摘要为已保存的配置推算值。仅支持默认用户目录；自定义或远程配置请先核对路径。'
      + (files.project.text === null && files.user.text === null ? ' 尚未找到配置，请确认已安装 Oceanus。' : '')
      + (preset && !files.project.config.presets?.[preset] && !files.user.config.presets?.[preset] ? ' 当前预设不存在。' : '')
    for (const [agent, role] of Object.entries(roles)) {
      const effective = resolve(files, agent)
      const local = files[scope].config.agents?.[agent]
      const row = document.createElement('details')
      row.innerHTML = `<summary><div class="identity"><strong></strong><small></small></div><div class="selection"><code></code><small></small></div></summary>
        <div class="editor"><p class="sub"></p>
        <label for="${agent}-model">模型覆盖</label><div class="line"><input id="${agent}-model" spellcheck="false" placeholder="继承 · provider/model"><button>选择</button></div>
        <label for="${agent}-variant">思考级别 / 模型变体</label>
        <div class="line"><select aria-label="${agent} 思考级别">
          <option value="">继承</option><option value="minimal">最低</option><option value="low">低</option>
          <option value="medium">中</option><option value="high">高</option><option value="xhigh">极高</option>
          <option value="max">max</option><option value="thinking">thinking</option><option value="default">default</option>
          <option value=" ">自定义</option>
        </select><input id="${agent}-variant" placeholder="输入变体名称" spellcheck="false"></div>
        <p class="sub">留空移除本层覆盖。变体建议未经模型验证，切换模型后请核对。</p>
        <div class="controls"><button>恢复继承</button></div></div>`
      agents.append(row)
      const [model, variant] = row.querySelectorAll('input')
      const levelSelect = row.querySelector('select')!
      const syncLevel = () => {
        const name = variant.value.trim()
        levelSelect.value = Array.from(levelSelect.options).some(o => o.value === name) ? name : ' '
      }
      levelSelect.onchange = () => {
        if (levelSelect.value === ' ') { variant.focus(); variant.select(); return }
        variant.value = levelSelect.value
        variant.dispatchEvent(new Event('input'))
      }
      const [choose, reset] = row.querySelectorAll('button')
      const [desc, level] = row.querySelectorAll('small')
      const title = row.querySelector('strong')!
      desc.textContent = role + (effective.disabled ? ' · 已禁用' : '')
      row.querySelector('code')!.textContent = effective.model || '跟随会话'
      level.textContent = (effective.array ? '数组首项 · ' : '') + (effective.variant || '默认')
      row.querySelector('p')!.textContent = `模型：${effective.modelSource} · 变体：${effective.variantSource}`
      if (Array.isArray(local?.model)) {
        row.querySelector('.editor')!.prepend(text('p', `高级模型数组只读：${JSON.stringify(local.model)}`, 'warn'))
        model.disabled = true
        reset.textContent = '清除变体覆盖'
      }
      const mark = () => { title.textContent = agent + (changes.some(c => c.agent === agent) ? ' •' : '') }
      mark()
      for (const field of fields) {
        const input = field === 'model' ? model : variant
        const original = local?.[field]
        if (input.disabled) continue
        const draft = changes.find(c => c.agent === agent && c.field === field)
        input.value = (draft ? draft.value : original as string) ?? ''
        input.oninput = () => {
          if (field === 'variant') syncLevel()
          const i = changes.findIndex(c => c.agent === agent && c.field === field)
          if (i >= 0) changes.splice(i, 1)
          const value = input.value.trim() || undefined
          if (value !== original) changes.push({ agent, field, value })
          mark()
          preview.hidden = true
          message()
          controls()
        }
      }
      syncLevel()
      choose.hidden = !picker || model.disabled
      choose.onclick = async () => {
        const current = version
        const id = (model.value || effective.model).split('#')[0]
        const slash = id.indexOf('/')
        try {
          const ref = await host.pickModel(slash > 0 ? { current: { providerID: id.slice(0, slash), modelID: id.slice(slash + 1) } } : {})
          if (!ref || version !== current || !row.isConnected || busy) return
          model.value = `${ref.providerID}/${ref.modelID}`
          model.dispatchEvent(new Event('input'))
          variant.focus()
        } catch (e) { if (current === version) message(`选择失败，可手动填写：${e}`, 'error') }
      }
      reset.onclick = () => {
        for (const input of [model, variant]) if (!input.disabled) {
          input.value = ''
          input.dispatchEvent(new Event('input'))
        }
      }
    }
  }
  for (const scope of ['project', 'user'] as const) button(scope).onclick = () => {
    state!.scope = scope
    message()
    render()
  }
  button('reload').onclick = refresh
  button('discard').onclick = () => {
    drafts.delete(directory)
    state!.changes = []
    message()
    render()
  }
  button('review').onclick = () => {
    const { files, scope, changes } = state!
    try {
      const updated = patch(files[scope], changes)
      const next = { ...files, [scope]: updated }
      message()
      preview.replaceChildren(text('strong', `保存到 ${target()}`))
      for (const agent of new Set(changes.map(c => c.agent))) {
        const after = resolve(next, agent)
        const before = resolve(files, agent)
        const lines = changes.filter(c => c.agent === agent).map(c =>
          `${c.field}：${files[scope].config.agents?.[agent]?.[c.field] ?? '继承'} → ${c.value ?? '继承'}`)
        const info = text('p', `${agent} · ${lines.join('，')}`)
        info.append(document.createElement('br'), text('small', `预计：${after.model || '跟随会话'} · ${after.variant || '默认'}（${after.modelSource} / ${after.variantSource}）`))
        if (before.model !== after.model && after.variant)
          info.append(text('div', `请确认新模型支持 ${after.variant}`, 'warn'))
        if (before.model === after.model && before.variant === after.variant)
          info.append(text('div', '当前项目推算结果未变化，请检查覆盖优先级。', 'warn'))
        preview.append(info)
      }
      const save = document.createElement('button')
      save.textContent = scope === 'user' ? '确认保存用户默认' : '确认保存项目配置'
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
          state = { files: next, scope, changes: [] }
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
      byId('status').scrollIntoView()
    }
  }
  return (dir: string | null, canPick: boolean) => {
    picker = canPick
    if (directory === dir) return
    if (state?.changes.length) drafts.set(directory, state)
    directory = dir
    const draft = drafts.get(dir)
    if (!draft) { void refresh(); return }
    version++
    busy = false
    state = draft
    render()
    message('已恢复当前目录的草稿，保存前将重新核对文件。', 'warn')
  }
}

import { connectHost } from '@openchamber/sdk'
import { applyHostReady } from '@openchamber/sdk/ui'
import { mount } from './app'

const host = connectHost()
const ready = mount(host)
let canPick = false
host.onReady(ctx => {
  applyHostReady(ctx, document.documentElement)
  canPick = !!ctx.features?.modelPicker
  ready(ctx.directory, canPick)
})
host.onDirectory(dir => ready(dir, canPick))

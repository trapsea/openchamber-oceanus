import { accessSync, constants, statSync } from 'node:fs'
import { homedir as osHomedir } from 'node:os'
import * as nodePath from 'node:path'

export type LaunchSpec = {
  command: string
  prefixArgs: string[]
}

export type ResolveOptions = {
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  home?: string
  isExecutable?: (candidate: string, platform: NodeJS.Platform) => boolean
}

function envValue(env: NodeJS.ProcessEnv, name: string): string {
  const wanted = name.toLowerCase()
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === wanted && typeof value === 'string') return value
  }
  return ''
}

function stripQuotes(value: string): string {
  const trimmed = value.trim()
  if (trimmed.length >= 2 && ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))) {
    return trimmed.slice(1, -1).trim()
  }
  return trimmed
}

function expandHome(value: string, home: string, platform: NodeJS.Platform): string {
  if (!value.startsWith('~')) return value
  if (value === '~') return home
  if (value.startsWith('~/') || value.startsWith('~\\')) {
    const rest = value.slice(2)
    return platform === 'win32' ? nodePath.win32.join(home, rest) : nodePath.posix.join(home, rest)
  }
  return value
}

function defaultIsExecutable(candidate: string, platform: NodeJS.Platform): boolean {
  try {
    const stat = statSync(candidate)
    if (!stat.isFile()) return false
    if (platform === 'win32') {
      const ext = nodePath.win32.extname(candidate).toLowerCase()
      return ext === '' || ['.exe', '.cmd', '.bat', '.com'].includes(ext)
    }
    accessSync(candidate, constants.X_OK)
    return true
  } catch {
    return false
  }
}

function windowsExtensions(env: NodeJS.ProcessEnv): string[] {
  const raw = envValue(env, 'PATHEXT') || envValue(env, 'PathExt') || '.COM;.EXE;.BAT;.CMD'
  const fromEnv = raw.split(';').map(value => value.trim().toLowerCase()).filter(Boolean)
  const preferred = ['.exe', '.cmd', '.bat', '.com']
  const rest = fromEnv.filter(ext => !preferred.includes(ext) && ext.startsWith('.'))
  return [...preferred, ...rest]
}

function pathFor(platform: NodeJS.Platform) {
  return platform === 'win32' ? nodePath.win32 : nodePath.posix
}

export function resolveOpenCodeCandidates(options: ResolveOptions = {}): string[] {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const pathImpl = pathFor(platform)
  const isExecutable = options.isExecutable ?? defaultIsExecutable
  const home = options.home ?? (platform === 'win32'
    ? envValue(env, 'USERPROFILE') || envValue(env, 'HOME') || osHomedir()
    : envValue(env, 'HOME') || osHomedir())
  const candidates: string[] = []
  const seen = new Set<string>()
  const push = (candidate: string) => {
    const trimmed = candidate.trim()
    if (!trimmed) return
    const key = platform === 'win32' ? trimmed.toLowerCase() : trimmed
    if (seen.has(key) || !isExecutable(trimmed, platform)) return
    seen.add(key)
    candidates.push(trimmed)
  }
  const pushWithWindowsExtensions = (candidate: string) => {
    if (platform === 'win32' && pathImpl.extname(candidate) === '') {
      for (const ext of windowsExtensions(env)) push(`${candidate}${ext}`)
    }
    push(candidate)
  }

  // 1. Explicit binary overrides (may point at the executable or its directory).
  for (const name of ['OPENCODE_BINARY', 'OPENCODE_PATH', 'OPENCHAMBER_OPENCODE_PATH', 'OPENCHAMBER_OPENCODE_BIN']) {
    const raw = stripQuotes(envValue(env, name))
    if (!raw) continue
    const expanded = expandHome(raw, home, platform)
    const looksLikePath = pathImpl.isAbsolute(expanded) || /[\\/]/.test(expanded)
    if (looksLikePath) {
      const resolved = pathImpl.isAbsolute(expanded) ? expanded : pathImpl.resolve(expanded)
      pushWithWindowsExtensions(resolved)
      const names = platform === 'win32' ? ['opencode.exe', 'opencode.cmd', 'opencode.bat'] : ['opencode']
      for (const binaryName of names) push(pathImpl.join(resolved, binaryName))
    } else {
      pushWithWindowsExtensions(expanded)
    }
  }

  // 2. Search PATH (including PATHEXT on Windows).
  const pathValue = envValue(env, 'PATH')
  const segments = pathValue.split(platform === 'win32' ? ';' : ':')
    .map(segment => stripQuotes(segment))
    .filter(Boolean)
  const pathNames = platform === 'win32'
    ? [...windowsExtensions(env).map(ext => `opencode${ext}`), 'opencode']
    : ['opencode']
  for (const dir of segments) {
    for (const name of pathNames) push(pathImpl.join(dir, name))
  }

  // 3. Common installation directories when PATH was not inherited or is stale.
  const fallbacks = platform === 'win32'
    ? (() => {
        const userProfile = envValue(env, 'USERPROFILE') || home
        const appData = envValue(env, 'APPDATA') || pathImpl.join(userProfile, 'AppData', 'Roaming')
        const localAppData = envValue(env, 'LOCALAPPDATA') || pathImpl.join(userProfile, 'AppData', 'Local')
        const programData = envValue(env, 'PROGRAMDATA') || 'C:\\ProgramData'
        const programFiles = envValue(env, 'PROGRAMFILES') || 'C:\\Program Files'
        const programFilesX86 = envValue(env, 'PROGRAMFILES(X86)') || 'C:\\Program Files (x86)'
        return [
          pathImpl.join(userProfile, '.opencode', 'bin', 'opencode.exe'),
          pathImpl.join(userProfile, '.opencode', 'bin', 'opencode.cmd'),
          pathImpl.join(appData, 'npm', 'opencode.cmd'),
          pathImpl.join(appData, 'npm', 'opencode.exe'),
          pathImpl.join(programFiles, 'nodejs', 'opencode.cmd'),
          pathImpl.join(programFiles, 'nodejs', 'opencode.exe'),
          pathImpl.join(programFilesX86, 'nodejs', 'opencode.cmd'),
          pathImpl.join(programFilesX86, 'nodejs', 'opencode.exe'),
          pathImpl.join(userProfile, 'scoop', 'shims', 'opencode.exe'),
          pathImpl.join(userProfile, 'scoop', 'shims', 'opencode.cmd'),
          pathImpl.join(programData, 'chocolatey', 'bin', 'opencode.exe'),
          pathImpl.join(programData, 'chocolatey', 'bin', 'opencode.cmd'),
          pathImpl.join(userProfile, '.bun', 'bin', 'opencode.exe'),
          pathImpl.join(userProfile, '.bun', 'bin', 'opencode.cmd'),
          pathImpl.join(localAppData, 'Programs', 'opencode', 'opencode.exe'),
          pathImpl.join(localAppData, 'Programs', 'opencode', 'bin', 'opencode.exe'),
          pathImpl.join(localAppData, 'Microsoft', 'WinGet', 'Links', 'opencode.exe'),
          pathImpl.join(localAppData, 'Microsoft', 'WindowsApps', 'opencode.exe'),
        ]
      })()
    : [
        pathImpl.join(home, '.opencode', 'bin', 'opencode'),
        pathImpl.join(home, '.opencode', 'bin', 'opencode2'),
        pathImpl.join(home, '.bun', 'bin', 'opencode'),
        pathImpl.join(home, '.local', 'bin', 'opencode'),
        pathImpl.join(home, 'bin', 'opencode'),
        '/opt/homebrew/bin/opencode',
        '/usr/local/bin/opencode',
        '/home/linuxbrew/.linuxbrew/bin/opencode',
        '/usr/bin/opencode',
        '/bin/opencode',
      ]
  for (const candidate of fallbacks) push(candidate)

  return candidates
}

export function buildOpenCodeLaunch(binary: string, options: ResolveOptions = {}): LaunchSpec {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  if (platform !== 'win32') return { command: binary, prefixArgs: [] }
  const ext = nodePath.win32.extname(binary).toLowerCase()
  if (ext === '.cmd' || ext === '.bat' || ext === '.com') {
    return {
      command: envValue(env, 'COMSPEC') || 'cmd.exe',
      prefixArgs: ['/d', '/s', '/c', 'call', binary],
    }
  }
  return { command: binary, prefixArgs: [] }
}

import { test, expect } from 'bun:test'
import { buildOpenCodeLaunch, resolveOpenCodeCandidates } from '../service/opencode-command'

test('Windows 未继承 PATH 时从用户目录 .opencode/bin 找到 opencode.exe', () => {
  const existing = new Set(['C:\\Users\\Alice\\.opencode\\bin\\opencode.exe'])
  const candidates = resolveOpenCodeCandidates({
    platform: 'win32',
    env: { USERPROFILE: 'C:\\Users\\Alice', APPDATA: 'C:\\Users\\Alice\\AppData\\Roaming', PATH: '' },
    isExecutable: path => existing.has(path),
  })
  expect(candidates[0]).toBe('C:\\Users\\Alice\\.opencode\\bin\\opencode.exe')
  expect(buildOpenCodeLaunch(candidates[0], { platform: 'win32', env: {} })).toEqual({
    command: 'C:\\Users\\Alice\\.opencode\\bin\\opencode.exe',
    prefixArgs: [],
  })
})

test('Windows PATH 中优先 .exe，并通过 cmd 调用 .cmd', () => {
  const commonEnv = {
    USERPROFILE: 'C:\\Users\\Alice',
    PATHEXT: '.COM;.EXE;.BAT;.CMD',
    ComSpec: 'C:\\Windows\\System32\\cmd.exe',
  }
  const exe = 'C:\\Program Files\\OpenCode\\opencode.exe'
  const cmd = 'C:\\Program Files\\OpenCode\\opencode.cmd'
  const both = resolveOpenCodeCandidates({
    platform: 'win32',
    env: { ...commonEnv, Path: 'C:\\Windows;C:\\Program Files\\OpenCode' },
    isExecutable: path => path === exe || path === cmd,
  })
  expect(both[0]).toBe(exe)
  expect(buildOpenCodeLaunch(both[0], { platform: 'win32', env: commonEnv })).toEqual({
    command: exe, prefixArgs: [],
  })

  const cmdOnly = resolveOpenCodeCandidates({
    platform: 'win32',
    env: { ...commonEnv, Path: 'C:\\Program Files\\OpenCode' },
    isExecutable: path => path === cmd,
  })
  expect(cmdOnly[0]).toBe(cmd)
  expect(buildOpenCodeLaunch(cmdOnly[0], { platform: 'win32', env: commonEnv })).toEqual({
    command: 'C:\\Windows\\System32\\cmd.exe',
    prefixArgs: ['/d', '/s', '/c', 'call', cmd],
  })
})

test('Windows 支持显式 OPENCODE_BINARY（文件、目录和引号）及标准目录', () => {
  const exe = 'C:\\Tools\\OpenCode\\opencode.exe'
  const explicitFile = resolveOpenCodeCandidates({
    platform: 'win32',
    env: { USERPROFILE: 'C:\\Users\\Alice', OPENCODE_BINARY: '"C:\\Tools\\OpenCode\\opencode.exe"' },
    isExecutable: path => path === exe,
  })
  expect(explicitFile[0]).toBe(exe)

  const explicitDir = resolveOpenCodeCandidates({
    platform: 'win32',
    env: { USERPROFILE: 'C:\\Users\\Alice', opencode_binary: 'C:\\Tools\\OpenCode' },
    isExecutable: path => path === exe,
  })
  expect(explicitDir[0]).toBe(exe)

  const npmCmd = 'C:\\Users\\Alice\\AppData\\Roaming\\npm\\opencode.cmd'
  const fallback = resolveOpenCodeCandidates({
    platform: 'win32',
    env: { USERPROFILE: 'C:\\Users\\Alice', APPDATA: 'C:\\Users\\Alice\\AppData\\Roaming', PATH: '' },
    isExecutable: path => path === npmCmd,
  })
  expect(fallback[0]).toBe(npmCmd)
})

test('Linux/macOS 保留标准回退路径并直接启动', () => {
  const binary = '/home/alice/.opencode/bin/opencode'
  const candidates = resolveOpenCodeCandidates({
    platform: 'linux',
    env: { HOME: '/home/alice', PATH: '' },
    isExecutable: path => path === binary,
  })
  expect(candidates[0]).toBe(binary)
  expect(buildOpenCodeLaunch(binary, { platform: 'linux', env: { HOME: '/home/alice' } })).toEqual({
    command: binary, prefixArgs: [],
  })
})

test('Windows 找不到任何命令时返回空候选列表', () => {
  const candidates = resolveOpenCodeCandidates({
    platform: 'win32',
    env: { USERPROFILE: 'C:\\Users\\Alice', PATH: '' },
    isExecutable: () => false,
  })
  expect(candidates).toEqual([])
})

// CLI resolution and execution: the per-OS candidates, cmd.exe quoting, and fallback between them.
import { assert, test } from 'orca/testing'
import {
  BUNDLED,
  buildCmdLine,
  cliInvocation,
  defaultExec,
  failureText,
  isBatchFile,
  quoteCmdArg,
  resolveCliCandidates,
  resolveCliCommand,
  runCli,
  type Exec,
  type ExecFailure
} from '../src/cli'

const POSIX_ENV = { PATH: '/usr/local/bin:/usr/bin' }

test('resolveCliCandidates puts cliPath first, then ORCA_CLI_COMMAND, then the macOS bundle and PATH', () => {
  assert.deepEqual(resolveCliCandidates(undefined, POSIX_ENV, 'darwin'), [BUNDLED, 'orca'])
  assert.deepEqual(resolveCliCandidates('  /custom/orca  ', { ...POSIX_ENV, ORCA_CLI_COMMAND: '/env/orca' }, 'darwin'), [
    '/custom/orca',
    '/env/orca',
    BUNDLED,
    'orca'
  ])
  // An empty setting is not a candidate.
  assert.deepEqual(resolveCliCandidates('   ', { ...POSIX_ENV, ORCA_CLI_COMMAND: '' }, 'darwin'), [BUNDLED, 'orca'])
})

test('resolveCliCandidates keeps a duplicate out and resolveCliCommand returns the first', () => {
  assert.deepEqual(resolveCliCandidates(BUNDLED, {}, 'darwin'), [BUNDLED, 'orca'])
  assert.equal(resolveCliCommand(BUNDLED, {}, 'darwin'), BUNDLED)
})

test('resolveCliCandidates derives Windows launchers from LOCALAPPDATA, the app exe and the user data path', () => {
  const local = 'C:\\Users\\me\\AppData\\Local'
  const userData = 'C:\\Users\\me\\AppData\\Roaming\\orca'
  assert.deepEqual(resolveCliCandidates(undefined, { LOCALAPPDATA: local, ORCA_USER_DATA_PATH: userData }, 'win32'), [
    'C:\\Users\\me\\AppData\\Local\\Programs\\Orca\\resources\\bin\\orca.exe',
    'C:\\Users\\me\\AppData\\Local\\Programs\\Orca\\resources\\bin\\orca.cmd',
    'C:\\Users\\me\\AppData\\Roaming\\orca\\cli\\bin\\orca.exe',
    'C:\\Users\\me\\AppData\\Roaming\\orca\\cli\\bin\\orca.cmd',
    'orca.exe',
    'orca.cmd',
    'orca'
  ])
  const fromApp = resolveCliCandidates(undefined, { ORCA_APP_EXECUTABLE: 'C:\\Apps\\Orca\\Orca.exe' }, 'win32')
  assert.equal(fromApp[0], 'C:\\Apps\\Orca\\resources\\bin\\orca.exe')
  assert.equal(fromApp[1], 'C:\\Apps\\Orca\\resources\\bin\\orca.cmd')
})

test('resolveCliCandidates uses the Linux command names', () => {
  assert.deepEqual(resolveCliCandidates(undefined, POSIX_ENV, 'linux'), ['orca-ide', 'orca'])
  assert.equal(resolveCliCommand(undefined, POSIX_ENV, 'linux'), 'orca-ide')
})

test('isBatchFile spots .cmd and .bat launchers, and only Windows routes them through cmd.exe', () => {
  assert.equal(isBatchFile('C:\\Orca\\orca.cmd'), true)
  assert.equal(isBatchFile('C:\\Orca\\ORCA.BAT'), true)
  assert.equal(isBatchFile('C:\\Orca\\orca.exe'), false)

  assert.deepEqual(cliInvocation('C:\\Orca\\orca.exe', ['bot', 'list', '--json'], 'win32', {}), {
    file: 'C:\\Orca\\orca.exe',
    args: ['bot', 'list', '--json']
  })
  // A .cmd on a POSIX host is just an executable file name.
  assert.deepEqual(cliInvocation('/opt/orca.cmd', ['bot', 'list'], 'darwin', {}), {
    file: '/opt/orca.cmd',
    args: ['bot', 'list']
  })
})

test('a Windows .cmd runs through cmd.exe /d /s /c with every argv element escaped', () => {
  const invocation = cliInvocation(
    'C:\\Program Files\\Orca\\resources\\bin\\orca.cmd',
    ['bot', 'item', 'list', '--bot', 'close ai', '--json'],
    'win32',
    { ComSpec: 'C:\\Windows\\System32\\cmd.exe' }
  )
  assert.equal(invocation.file, 'C:\\Windows\\System32\\cmd.exe')
  assert.deepEqual(invocation.args.slice(0, 3), ['/d', '/s', '/c'])
  assert.equal(invocation.args.length, 4)
  assert.equal(invocation.windowsVerbatimArguments, true)
  assert.equal(invocation.batchFile, 'C:\\Program Files\\Orca\\resources\\bin\\orca.cmd')
  assert.equal(
    invocation.args[3],
    '"C:\\Program^ Files\\Orca\\resources\\bin\\orca.cmd ^"bot^" ^"item^" ^"list^" ^"--bot^" ^"close^ ai^" ^"--json^""'
  )
})

test('quoteCmdArg caret-escapes cmd meta characters and doubles backslashes around quotes', () => {
  assert.equal(quoteCmdArg('close ai'), '^"close^ ai^"')
  assert.equal(quoteCmdArg('a&b'), '^"a^&b^"')
  assert.equal(quoteCmdArg('100%'), '^"100^%^"')
  assert.equal(quoteCmdArg('x^y'), '^"x^^y^"')
  assert.equal(quoteCmdArg('say "hi"'), '^"say^ \\^"hi\\^"^"')
  assert.equal(quoteCmdArg('C:\\dir\\'), '^"C:\\dir\\\\^"')
  assert.equal(
    buildCmdLine('C:\\Program Files\\Orca\\resources\\bin\\orca.cmd', ['bot', 'list', '--json']),
    '"C:\\Program^ Files\\Orca\\resources\\bin\\orca.cmd ^"bot^" ^"list^" ^"--json^""'
  )
})

test('defaultExec reports a missing absolute batch file as ENOENT before cmd.exe can print its own error', async () => {
  const error = await new Promise<ExecFailure | null>((resolve) => {
    defaultExec(
      'cmd.exe',
      ['/d', '/s', '/c', '"C:\\no-such-folder\\orca.cmd"'],
      { timeoutMs: 1_000, env: {}, maxBuffer: 1024, batchFile: 'C:\\no-such-folder\\orca.cmd' },
      (failure) => resolve(failure)
    )
  })
  assert.equal(error?.code, 'ENOENT')
})

test('runCli falls through a missing candidate and uses the next one', async () => {
  const calls: string[] = []
  const exec: Exec = (file, _args, _options, callback) => {
    calls.push(file)
    if (file === BUNDLED) callback({ code: 'ENOENT', message: 'spawn orca ENOENT' }, '', '')
    else callback(null, '{"ok":true,"result":{"bots":[]}}', '')
  }

  const result = await runCli<{ bots: unknown[] }>({ args: ['bot', 'list', '--json'], env: POSIX_ENV, platform: 'darwin' }, exec)
  assert.deepEqual(result, { ok: true, value: { bots: [] }, command: 'orca' })
  assert.deepEqual(calls, [BUNDLED, 'orca'])
})

test('runCli falls through an unusable candidate and ends with a readable cliPath hint', async () => {
  const calls: string[] = []
  const exec: Exec = (file, _args, _options, callback) => {
    calls.push(file)
    callback({ code: 'EACCES', message: 'permission denied' }, '', '')
  }

  const result = await runCli({ args: ['bot', 'list', '--json'], env: POSIX_ENV, platform: 'darwin' }, exec)
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.missing, true)
  assert.ok(result.error.includes('cliPath'), 'the error names the setting')
  assert.ok(result.error.includes(BUNDLED), 'the error lists what was tried')
  assert.deepEqual(calls, [BUNDLED, 'orca'])
})

test('runCli does not fall through once a candidate answers with a CLI error', async () => {
  const calls: string[] = []
  const exec: Exec = (file, _args, _options, callback) => {
    calls.push(file)
    callback(null, '{"ok":false,"error":{"message":"no bots"}}', '')
  }

  const result = await runCli({ args: ['bot', 'list', '--json'], env: POSIX_ENV, platform: 'darwin' }, exec)
  assert.deepEqual(result, { ok: false, error: 'no bots', command: BUNDLED })
  assert.deepEqual(calls, [BUNDLED])
})

test('runCli keeps the envelope message and appends the exit code that came with it', async () => {
  const exec: Exec = (_file, _args, _options, callback) => {
    callback({ code: 1, message: 'Command failed' }, '{"ok":false,"error":{"message":"no bots"}}', '')
  }
  const result = await runCli({ args: ['bot', 'list', '--json'], env: POSIX_ENV, platform: 'darwin' }, exec)
  assert.deepEqual(result, { ok: false, error: 'no bots (exit code 1)', command: BUNDLED })
})

test('failureText keeps the CLI words and adds the exit code or signal', () => {
  assert.equal(failureText('/x/orca', ['bot', 'list'], { code: 3, message: 'Command failed' }, '', ''), 'Command failed (exit code 3)')
  assert.equal(failureText('/x/orca', ['bot', 'list'], { code: 'ETIMEDOUT', message: 'timed out' }, '', ''), 'timed out (ETIMEDOUT)')
  assert.equal(failureText('/x/orca', ['bot', 'list'], null, 'boom', ''), 'boom')
  assert.equal(failureText('/x/orca', ['bot', 'list'], null, '', ''), 'no output from: /x/orca bot list')
})

test('runCli runs a Windows cliPath .cmd through cmd.exe and keeps the arguments off a shell', async () => {
  const calls: { file: string; args: string[]; verbatim?: boolean; batchFile?: string }[] = []
  const exec: Exec = (file, args, options, callback) => {
    calls.push({ file, args, verbatim: options.windowsVerbatimArguments, batchFile: options.batchFile })
    callback(null, '{"ok":true,"result":{"bots":[]}}', '')
  }

  const cliPath = 'C:\\tools\\orca.cmd'
  const result = await runCli<{ bots: unknown[] }>(
    { args: ['bot', 'list', '--json'], cliPath, env: { ComSpec: 'C:\\Windows\\System32\\cmd.exe' }, platform: 'win32' },
    exec
  )

  assert.deepEqual(result, { ok: true, value: { bots: [] }, command: cliPath })
  assert.equal(calls.length, 1)
  const seen = calls[0]
  assert.equal(seen.file, 'C:\\Windows\\System32\\cmd.exe')
  assert.deepEqual(seen.args.slice(0, 3), ['/d', '/s', '/c'])
  assert.ok(seen.args[3].includes('^"bot^"'))
  assert.equal(seen.verbatim, true)
  assert.equal(seen.batchFile, cliPath)
})

test('runCli passes a Windows .exe straight to execFile without a shell', async () => {
  const calls: { file: string; args: string[] }[] = []
  const exec: Exec = (file, args, _options, callback) => {
    calls.push({ file, args })
    callback(null, '{"ok":true,"result":{"bots":[]}}', '')
  }

  const cliPath = 'C:\\tools\\orca.exe'
  const result = await runCli<{ bots: unknown[] }>({ args: ['bot', 'list', '--json'], cliPath, env: {}, platform: 'win32' }, exec)
  assert.deepEqual(result, { ok: true, value: { bots: [] }, command: cliPath })
  assert.deepEqual(calls, [{ file: cliPath, args: ['bot', 'list', '--json'] }])
})

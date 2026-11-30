// The only place that runs the `orca` CLI. Arguments go through execFile as an array, never a
// shell string, so a bot name or task title can never become a command.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { win32 as winPath } from 'node:path'

export type CliResult<T> =
  | {
      ok: true
      value: T
      /** The executable that answered; empty when a test seam supplied the value. */
      command?: string
    }
  | {
      ok: false
      error: string
      missing?: boolean
      /** The executable that answered with an error; empty when none could be started. */
      command?: string
    }

export type RunOptions = {
  /** Absolute path or command name; when empty, the resolution order below decides. */
  cliPath?: string
  /** Timeout for one CLI call. */
  timeoutMs?: number
  args: readonly string[]
  env?: Env
  /** Test seam; the machine's platform by default. */
  platform?: string
}

/** The environment a CLI call runs with; only what the resolution order reads. */
export type Env = Record<string, string | undefined>

/** The macOS app-bundle launcher. The other platforms resolve their own first choice below. */
export const BUNDLED = '/Applications/Orca.app/Contents/Resources/bin/orca'

/** True for a batch launcher, which Windows cannot execFile directly. */
export function isBatchFile(command: string): boolean {
  return /\.(?:cmd|bat)$/i.test(command)
}

function envValue(env: Env, ...names: string[]): string | undefined {
  for (const name of names) {
    const value = env[name]?.trim()
    if (value) return value
  }
  return undefined
}

/** Windows launchers under the Orca install: resources/bin/orca.exe, and the orca.cmd shim. */
function windowsInstallCandidates(env: Env): string[] {
  const installRoots: string[] = []
  const appExecutable = envValue(env, 'ORCA_APP_EXECUTABLE')
  if (appExecutable) installRoots.push(winPath.dirname(appExecutable))
  const localAppData = envValue(env, 'LOCALAPPDATA', 'LocalAppData')
  if (localAppData) installRoots.push(winPath.join(localAppData, 'Programs', 'Orca'))
  for (const name of ['ProgramFiles', 'ProgramW6432', 'ProgramFiles(x86)']) {
    const dir = envValue(env, name)
    if (dir) installRoots.push(winPath.join(dir, 'Orca'))
  }

  const candidates: string[] = []
  for (const root of installRoots) {
    // orca.exe first: unlike orca.cmd it can carry a message body for `orchestration send`.
    candidates.push(winPath.join(root, 'resources', 'bin', 'orca.exe'))
    candidates.push(winPath.join(root, 'resources', 'bin', 'orca.cmd'))
  }
  const userData = envValue(env, 'ORCA_USER_DATA_PATH')
  if (userData) {
    // A dev checkout publishes its CLI under the user data folder instead.
    candidates.push(winPath.join(userData, 'cli', 'bin', 'orca.exe'))
    candidates.push(winPath.join(userData, 'cli', 'bin', 'orca.cmd'))
  }
  return candidates
}

/**
 * Every command to try, best first: the `cliPath` setting, `ORCA_CLI_COMMAND`, this OS's Orca
 * install (Windows), then the names the Orca CLI is published under on PATH.
 */
export function resolveCliCandidates(
  cliPath?: string,
  env: Env = process.env,
  platform: string = process.platform
): string[] {
  const candidates: string[] = []
  const explicit = cliPath?.trim()
  if (explicit) candidates.push(explicit)
  const fromEnv = envValue(env, 'ORCA_CLI_COMMAND')
  if (fromEnv) candidates.push(fromEnv)

  if (platform === 'darwin') {
    candidates.push(BUNDLED, 'orca')
  } else if (platform === 'win32') {
    candidates.push(...windowsInstallCandidates(env), 'orca.exe', 'orca.cmd', 'orca')
  } else {
    // Linux renames the desktop launcher to orca-ide; SSH relays and headless hosts keep `orca`.
    candidates.push('orca-ide', 'orca')
  }
  return [...new Set(candidates)]
}

/** The first command resolution would try; kept for callers that only need one name. */
export function resolveCliCommand(
  cliPath?: string,
  env: Env = process.env,
  platform: string = process.platform
): string {
  return resolveCliCandidates(cliPath, env, platform)[0] ?? 'orca'
}

/** The shape of a failed process: what execFile reports for a missing binary and for a timeout. */
export type ExecFailure = { code?: string | number | null; message: string }

export type ExecOptions = {
  timeoutMs: number
  env: Env
  maxBuffer: number
  /** cmd.exe needs the already-escaped command line passed through untouched. */
  windowsVerbatimArguments?: boolean
  /** The .cmd/.bat cmd.exe will run, so a missing one can be reported as ENOENT. */
  batchFile?: string
}

export type Exec = (
  file: string,
  args: string[],
  options: ExecOptions,
  callback: (error: ExecFailure | null, stdout: string, stderr: string) => void
) => void

export const defaultExec: Exec = (file, args, options, callback) => {
  // cmd.exe turns a missing .cmd into exit code 1 plus a localized message, not ENOENT. Report it
  // as missing here so resolution can fall through to the next candidate.
  if (options.batchFile && winPath.isAbsolute(options.batchFile) && !existsSync(options.batchFile)) {
    callback({ code: 'ENOENT', message: `spawn ${options.batchFile} ENOENT` }, '', '')
    return
  }
  execFile(
    file,
    args,
    {
      timeout: options.timeoutMs,
      env: options.env,
      maxBuffer: options.maxBuffer,
      windowsHide: true,
      encoding: 'utf8',
      windowsVerbatimArguments: options.windowsVerbatimArguments
    },
    (error, stdout, stderr) => callback(error, stdout, stderr)
  )
}

/** Codes that mean "this candidate could not be started", never "the CLI answered with an error". */
const UNUSABLE_CODES = new Set(['ENOENT', 'EACCES', 'EPERM', 'EINVAL', 'ENOTDIR', 'EISDIR'])

/** True when a candidate could not be started at all, so resolution may try the next one. */
export function missingBinary(error: ExecFailure | null): boolean {
  return typeof error?.code === 'string' && UNUSABLE_CODES.has(error.code)
}

/** cmd.exe meta characters, including spaces and quotes. */
const CMD_METACHARS = /([()\][%!^"`<>&|;, *?])/g

/**
 * Quotes one argv element for the single command line cmd.exe /c receives. The algorithm is the
 * one cross-spawn uses (based on https://qntm.org/cmd): double the backslashes before an embedded
 * quote, double trailing backslashes, wrap in quotes, then caret-escape every meta character.
 */
export function quoteCmdArg(arg: string): string {
  const quoted = String(arg)
    .replace(/(\\*)"/g, '$1$1\\"')
    .replace(/(\\*)$/, '$1$1')
  return `"${quoted}"`.replace(CMD_METACHARS, '^$1')
}

/** The full command line for `cmd.exe /d /s /c`, wrapped so /s has exactly one outer pair. */
export function buildCmdLine(command: string, args: readonly string[]): string {
  const parts = [command.replace(CMD_METACHARS, '^$1'), ...args.map(quoteCmdArg)]
  return `"${parts.join(' ')}"`
}

export type CliInvocation = {
  file: string
  args: string[]
  windowsVerbatimArguments?: boolean
  batchFile?: string
}

/**
 * How one resolved command is started: a .cmd/.bat runs through cmd.exe with every argv element
 * escaped, while an executable is passed to execFile directly. No shell is added for .exe files.
 */
export function cliInvocation(
  command: string,
  args: readonly string[],
  platform: string = process.platform,
  env: Env = process.env
): CliInvocation {
  if (platform === 'win32' && isBatchFile(command)) {
    return {
      file: envValue(env, 'ComSpec', 'COMSPEC', 'comspec') ?? 'cmd.exe',
      args: ['/d', '/s', '/c', buildCmdLine(command, args)],
      windowsVerbatimArguments: true,
      batchFile: command
    }
  }
  return { file: command, args: [...args] }
}

function notFoundError(candidates: readonly string[], cliPath?: string): string {
  const explicit = cliPath?.trim()
  const hint = explicit
    ? `the cliPath setting "${explicit}" could not be started; point it at this machine's orca binary`
    : 'set the plugin\'s "orca executable" (cliPath) setting to this machine\'s orca binary, or set ORCA_CLI_COMMAND'
  return `orca CLI not found: ${hint} (tried: ${candidates.join(', ')})`
}

/**
 * Runs one CLI call and reads its `--json` envelope: `{ ok: true, result }` on success, or
 * `{ ok: false, error: { code, message } }`, which this turns into its message. A candidate that
 * cannot be started falls through to the next one; once every candidate is unusable the error
 * names them and points at the cliPath setting.
 */
export async function runCli<T>(options: RunOptions, exec: Exec = defaultExec): Promise<CliResult<T>> {
  const timeoutMs = options.timeoutMs ?? 60_000
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const candidates = resolveCliCandidates(options.cliPath, env, platform)

  for (const command of candidates) {
    const invocation = cliInvocation(command, options.args, platform, env)
    const result = await new Promise<CliResult<T>>((resolve) => {
      let settled = false
      const done = (value: CliResult<T>) => {
        if (settled) return
        settled = true
        resolve(value)
      }
      exec(
        invocation.file,
        invocation.args,
        {
          timeoutMs,
          env,
          maxBuffer: 16 * 1024 * 1024,
          windowsVerbatimArguments: invocation.windowsVerbatimArguments,
          batchFile: invocation.batchFile
        },
        (error, stdout, stderr) => {
          const out = typeof stdout === 'string' ? stdout : ''
          const parsed = parseEnvelope<T>(out)
          if (parsed) {
            // A CLI that reports a failure in its envelope still exited non-zero; keep that code.
            const failure =
              parsed.ok || !error
                ? parsed
                : { ...parsed, error: failureText(command, options.args, error, '', parsed.error) }
            return done({ ...failure, command })
          }
          if (missingBinary(error)) return done({ ok: false, error: `not found: ${command}`, missing: true })
          done({ ok: false, error: failureText(command, options.args, error, stderr, out), command })
        }
      )
    })
    if (result.ok || !result.missing) return result
  }
  return { ok: false, error: notFoundError(candidates, options.cliPath), missing: true }
}

/**
 * What a failed call reports: the CLI's own words, plus the exit code or signal that ended it, so
 * the editor can tell a crash from an empty answer.
 */
export function failureText(
  command: string,
  args: readonly string[],
  error: ExecFailure | null,
  stderr: string,
  stdout: string
): string {
  const base = (stderr || stdout || error?.message || '').trim() || `no output from: ${command} ${args.join(' ')}`
  const code = error?.code
  const suffix = typeof code === 'number' ? `exit code ${code}` : typeof code === 'string' ? code : ''
  return suffix && !base.includes(suffix) ? `${base} (${suffix})` : base
}

/** Reads the CLI's JSON envelope; the CLI prints one object, sometimes with a message after it. */
export function parseEnvelope<T>(stdout: string): CliResult<T> | null {
  const json = extractJson(stdout.trim())
  if (!json) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') return null
  const record = parsed as { ok?: unknown; result?: unknown; error?: unknown }
  if (record.ok === true) return { ok: true, value: record.result as T }
  if (record.ok === false) {
    const error = record.error as { message?: unknown; code?: unknown } | undefined
    const message =
      typeof error?.message === 'string'
        ? error.message
        : typeof error?.code === 'string'
          ? error.code
          : 'the orca CLI reported a failure'
    return { ok: false, error: message }
  }
  return null
}

/** The first balanced JSON object in the text, so a banner before it does not break parsing. */
export function extractJson(text: string): string | null {
  const start = text.indexOf('{')
  if (start < 0) return null
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < text.length; i++) {
    const char = text[i]
    if (inString) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') inString = true
    else if (char === '{') depth++
    else if (char === '}') {
      depth--
      if (depth === 0) return text.slice(start, i + 1)
    }
  }
  return null
}

/** `orca bot list --json` rows, untyped. */
export function readBots(result: unknown): Record<string, unknown>[] {
  return readArray(result, 'bots')
}

/** `orca bot item list --json` and `orca bot work list --json` rows both live under `items`. */
export function readRows(result: unknown): Record<string, unknown>[] {
  return readArray(result, 'items')
}

function readArray(result: unknown, key: string): Record<string, unknown>[] {
  const record = result as Record<string, unknown> | null
  const value = record?.[key]
  return Array.isArray(value) ? (value.filter((row) => row && typeof row === 'object') as Record<string, unknown>[]) : []
}

// The only place that runs the `orca` CLI. Arguments go through execFile as an array, never a
// shell string, so a bot name or task title can never become a command.
import { execFile } from 'node:child_process'

export type CliResult<T> = { ok: true; value: T } | { ok: false; error: string; missing?: boolean }

export type RunOptions = {
  /** Absolute path or command name; when empty, the resolution order below decides. */
  cliPath?: string
  /** Timeout for one CLI call. */
  timeoutMs?: number
  args: readonly string[]
  env?: Env
}

/** The environment a CLI call runs with; only what the resolution order reads. */
export type Env = Record<string, string | undefined>

export const BUNDLED = '/Applications/Orca.app/Contents/Resources/bin/orca'

/** `ORCA_CLI_COMMAND`, then the bundled app binary, then `orca` on PATH. */
export function resolveCliCommand(cliPath?: string, env: Env = process.env): string {
  const explicit = cliPath?.trim()
  if (explicit) return explicit
  const fromEnv = env.ORCA_CLI_COMMAND?.trim()
  if (fromEnv) return fromEnv
  return BUNDLED
}

/** The shape of a failed process: what execFile reports for a missing binary and for a timeout. */
export type ExecFailure = { code?: string | number | null; message: string }

export type Exec = (
  file: string,
  args: string[],
  options: { timeoutMs: number; env: Env; maxBuffer: number },
  callback: (error: ExecFailure | null, stdout: string, stderr: string) => void
) => void

export const defaultExec: Exec = (file, args, options, callback) => {
  execFile(
    file,
    args,
    { timeout: options.timeoutMs, env: options.env, maxBuffer: options.maxBuffer, windowsHide: true, encoding: 'utf8' },
    (error, stdout, stderr) => callback(error, stdout, stderr)
  )
}

function missingBinary(error: ExecFailure | null): boolean {
  return error?.code === 'ENOENT'
}

/**
 * Runs one CLI call and reads its `--json` envelope: `{ ok: true, result }` on success, or
 * `{ ok: false, error: { code, message } }`, which this turns into its message. A binary the CLI
 * resolution picked that does not exist falls through to the next candidate.
 */
export async function runCli<T>(options: RunOptions, exec: Exec = defaultExec): Promise<CliResult<T>> {
  const timeoutMs = options.timeoutMs ?? 60_000
  const env = options.env ?? process.env
  const first = resolveCliCommand(options.cliPath, env)
  const candidates = first === BUNDLED && env.ORCA_CLI_COMMAND === undefined ? [BUNDLED, 'orca'] : [first]

  let last: CliResult<T> = { ok: false, error: 'orca CLI not found', missing: true }
  for (const command of candidates) {
    const result = await new Promise<CliResult<T>>((resolve) => {
      let settled = false
      const done = (value: CliResult<T>) => {
        if (settled) return
        settled = true
        resolve(value)
      }
      exec(
        command,
        [...options.args],
        { timeoutMs, env, maxBuffer: 16 * 1024 * 1024 },
        (error, stdout, stderr) => {
          const out = typeof stdout === 'string' ? stdout : ''
          const parsed = parseEnvelope<T>(out)
          if (parsed) return done(parsed)
          if (missingBinary(error)) return done({ ok: false, error: `not found: ${command}`, missing: true })
          const text = (stderr || out || error?.message || '').trim()
          done({ ok: false, error: text || `no output from: ${command} ${options.args.join(' ')}` })
        }
      )
    })
    if (result.ok || !result.missing) return result
    last = result
  }
  return last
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

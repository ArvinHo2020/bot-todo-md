// Zentao support that does not touch Orca: where the query script lives, how to run it without a
// shell, and how to read its JSON. The plugin never holds Zentao credentials; the script keeps its
// own machine-local defaults and the plugin only passes a file path to the interpreter.
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { posix as posixPath, win32 as winPath } from 'node:path'
import {
  defaultExec,
  extractJson,
  failureText,
  missingBinary,
  type Env,
  type Exec,
  type ExecFailure
} from './cli'
import { normalizeZentaoTitle, type ParsedTask, type TaskState, type ZentaoBug } from './markdown'

export type { ZentaoBug } from './markdown'

/** The script the probe order looks for. */
export const ZENTAO_SCRIPT_NAME = 'get_zentao_assigned_bugs.py'
const SCRIPT_PARTS = ['skills', 'zentao-bug-query', 'scripts', ZENTAO_SCRIPT_NAME]

/** Storage keys are `zentao:<id>`, one entry per bug number. */
export const ZENTAO_KEY_PREFIX = 'zentao:'

export function zentaoKey(id: number): string {
  return `${ZENTAO_KEY_PREFIX}${id}`
}

/**
 * A bug's state as every open editor shows it, keyed by bug number in storage. The table is the
 * source of truth across files: the line text in each file is never rewritten from it.
 */
export type ZentaoStateEntry = {
  status: TaskState
  title: string
  updatedAt: number
}

/** A JSON object keyed by bug number, e.g. `{ "38103": { status: "pending", ... } }`. */
export type ZentaoStates = Record<string, ZentaoStateEntry>

/** What the editor reports about its own lines, so a first sync can keep a hand-set state. */
export type ZentaoLineState = { id: number; status: TaskState; title?: string }

export type ZentaoSyncResult = {
  ok: boolean
  /** The script path this call used; empty when none could be found. */
  script: string
  /** The interpreter's own words when the call failed. */
  error?: string
  bugs: ZentaoBug[]
  states: ZentaoStates
  fetchedAt: number
  /** Zentao's total count for the query, when it reported one. */
  recTotal?: number
}

/** The parsed answer of `get_zentao_assigned_bugs.py`. */
export type ZentaoQuery = {
  bugs: ZentaoBug[]
  /** The script got the login page back: credentials or permissions are wrong. */
  isLoginPage: boolean
  recTotal: number
}

export type ZentaoQueryResult =
  | { ok: true; value: ZentaoQuery; interpreter: string }
  | { ok: false; error: string }

/** One interpreter attempt: `file` plus the argv before the script path. */
export type PythonCommand = { file: string; args: string[] }

/**
 * The interpreters to try, in order. Windows has no `python3` by default, and `py -3` is the
 * launcher that usually survives a Store alias; everywhere else `python3` is the one name.
 */
export function pythonCommands(platform: string = process.platform): PythonCommand[] {
  if (platform === 'win32') {
    return [
      { file: 'python', args: [] },
      { file: 'py', args: ['-3'] }
    ]
  }
  return [{ file: 'python3', args: [] }]
}

/** The paths the empty-setting probe walks, first choice first. */
export function zentaoScriptCandidates(
  env: Env = process.env,
  platform: string = process.platform,
  home: string = homedir()
): string[] {
  const join = platform === 'win32' ? winPath.join : posixPath.join
  const candidates = [
    join(home, '.codex', ...SCRIPT_PARTS),
    join(home, '.claude', ...SCRIPT_PARTS)
  ]
  if (platform === 'win32') {
    const profile = env.USERPROFILE?.trim()
    if (profile) candidates.push(join(profile, '.codex', ...SCRIPT_PARTS))
  }
  return [...new Set(candidates)]
}

/**
 * The script to run: the `zentaoScript` setting verbatim when set (a missing file is reported by
 * the call, with the interpreter's own error), else the first probe path that exists, else null.
 */
export function resolveZentaoScript(
  setting: string | undefined,
  env: Env = process.env,
  platform: string = process.platform,
  home: string = homedir(),
  exists: (path: string) => boolean = existsSync
): string | null {
  const explicit = setting?.trim()
  if (explicit) return explicit
  return zentaoScriptCandidates(env, platform, home).find((path) => exists(path)) ?? null
}

/** The message a missing script produces, naming every path the probe tried. */
export function missingZentaoScriptError(
  env: Env = process.env,
  platform: string = process.platform,
  home: string = homedir()
): string {
  const candidates = zentaoScriptCandidates(env, platform, home)
  return `禅道查询脚本未找到；在插件设置 zentaoScript 里填 ${ZENTAO_SCRIPT_NAME} 的绝对路径。已尝试：${candidates.join(', ')}`
}

/**
 * Reads the script's stdout. It prints one JSON object (no CLI envelope): `{ url, isLoginPage,
 * recTotal, count, bugs: [...] }`. A banner before it does not matter; anything that is not JSON
 * or has no `bugs` array is no answer.
 */
export function parseZentaoQuery(stdout: string): ZentaoQuery | null {
  const json = extractJson(stdout)
  if (!json) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') return null
  const record = parsed as Record<string, unknown>
  if (!Array.isArray(record.bugs)) return null

  const bugs: ZentaoBug[] = []
  for (const raw of record.bugs) {
    if (!raw || typeof raw !== 'object') continue
    const row = raw as Record<string, unknown>
    const id = typeof row.id === 'number' ? row.id : Number(row.id)
    if (!Number.isFinite(id)) continue
    bugs.push({
      id: Math.trunc(id),
      title: normalizeZentaoTitle(typeof row.title === 'string' ? row.title : ''),
      status: typeof row.status === 'string' ? row.status.trim().toLowerCase() : ''
    })
  }
  return {
    bugs,
    isLoginPage: record.isLoginPage === true,
    recTotal: typeof record.recTotal === 'number' ? record.recTotal : bugs.length
  }
}

export type ZentaoRunOptions = {
  /** Absolute path to `get_zentao_assigned_bugs.py`. */
  script: string
  timeoutMs?: number
  env?: Env
  /** Test seam; the machine's platform by default. */
  platform?: string
  /** Test seam; execFile by default. */
  exec?: Exec
}

type Attempt =
  | { kind: 'ok'; stdout: string }
  | { kind: 'missing' }
  | { kind: 'failed'; error: string }

/**
 * Runs the query with `python3` (`python`, then `py -3`, on Windows). Every argument is one argv
 * element passed to execFile; no shell string is ever built.
 */
export async function runZentaoQuery(options: ZentaoRunOptions): Promise<ZentaoQueryResult> {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const timeoutMs = options.timeoutMs ?? 60_000
  const exec = options.exec ?? defaultExec
  const commands = pythonCommands(platform)
  const tried: string[] = []
  let lastError = ''

  for (const command of commands) {
    const argv = [...command.args, options.script]
    tried.push([command.file, ...argv].join(' '))
    const attempt = await new Promise<Attempt>((resolve) => {
      exec(
        command.file,
        argv,
        { timeoutMs, env, maxBuffer: 16 * 1024 * 1024 },
        (error: ExecFailure | null, stdout: string, stderr: string) => {
          if (error && missingBinary(error)) return resolve({ kind: 'missing' })
          if (error) {
            return resolve({
              kind: 'failed',
              error: failureText(command.file, argv, error, typeof stderr === 'string' ? stderr : '', typeof stdout === 'string' ? stdout : '')
            })
          }
          resolve({ kind: 'ok', stdout: typeof stdout === 'string' ? stdout : '' })
        }
      )
    })

    if (attempt.kind === 'missing') continue
    if (attempt.kind === 'failed') {
      lastError = attempt.error
      // A Windows `python` is often the Store alias, which starts and exits non-zero; the next
      // launcher (`py -3`) is still worth a try.
      if (platform === 'win32') continue
      return { ok: false, error: attempt.error }
    }
    const parsed = parseZentaoQuery(attempt.stdout)
    if (!parsed) {
      const head = attempt.stdout.trim().slice(0, 300)
      return {
        ok: false,
        error: `禅道脚本没有输出 JSON：${head || '（stdout 为空）'}`
      }
    }
    return { ok: true, value: parsed, interpreter: command.file }
  }

  if (lastError) return { ok: false, error: lastError }
  return {
    ok: false,
    error: `找不到可用的 Python 解释器（已尝试：${tried.join('；')}）。Windows 需要 python 或 py -3，其它平台需要 python3。`
  }
}

/** The state a line shows: the table wins for a bound bug, the line's own token otherwise. */
export function effectiveTaskState(
  task: Pick<ParsedTask, 'zentao' | 'state'>,
  states: ZentaoStates
): TaskState {
  if (typeof task.zentao !== 'number') return task.state
  return states[String(task.zentao)]?.status ?? task.state
}

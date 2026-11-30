// The plugin's worker: the only place that shells out to the `orca` CLI. Orca transpiles this
// module when it loads. A save restarts the worker and drops memory, so the snapshot and the
// assignment log live in orca.storage.
import type { OrcaWorkerApi } from 'orca/worker'
import type {
  AssignInput,
  AssignResult,
  Assignment,
  BotError,
  BotItem,
  BotsSnapshot,
  BotSummary,
  BotWork,
  ItemCommentInput,
  ItemCommentResult,
  ItemDetail,
  ItemDispatchLink,
  ItemEvent,
  ItemLink
} from './bots'
import { ASSIGNMENTS_KEY, SNAPSHOT_KEY, itemsKey } from './bots'
import { readBots, readRows, runCli, type CliResult, type RunOptions } from './cli'
import { isZentaoDoneStatus, type TaskState } from './markdown'
import {
  ZENTAO_KEY_PREFIX,
  missingZentaoScriptError,
  resolveZentaoScript,
  runZentaoQuery,
  zentaoKey,
  type ZentaoBug,
  type ZentaoLineState,
  type ZentaoQueryResult,
  type ZentaoRunOptions,
  type ZentaoStateEntry,
  type ZentaoStates,
  type ZentaoSyncResult
} from './zentao'

/** How long a cached snapshot answers without asking the CLI again. */
const SNAPSHOT_TTL_MS = 15_000
const MAX_ASSIGNMENTS = 500

type SnapshotInput = { force?: boolean } | undefined

/** One in-flight refresh, shared by every request that arrives while it runs. */
let inflight: Promise<BotsSnapshot> | null = null

/** The CLI call this worker makes; tests swap it through `setCliRunner`. */
export type CliRunner = <T>(options: RunOptions) => Promise<CliResult<T>>

let cliRunner: CliRunner = (options) => runCli(options)

/** Replaces how the worker reaches the CLI. Only `orca plugin test` calls this. */
export function setCliRunner(runner: CliRunner): void {
  cliRunner = runner
}

/** The Zentao query call this worker makes; tests swap it through `setZentaoRunner`. */
export type ZentaoRunner = (options: ZentaoRunOptions) => Promise<ZentaoQueryResult>

let zentaoRunner: ZentaoRunner = (options) => runZentaoQuery(options)

/** Replaces how the worker runs the Zentao script. Only `orca plugin test` calls this. */
export function setZentaoRunner(runner: ZentaoRunner): void {
  zentaoRunner = runner
}

/** Drops `undefined` fields: storage and the panel bridge accept JSON only. */
export function jsonSafe<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

export function buildSubject(title: string): string {
  const clean = title.replace(/\s+/g, ' ').trim()
  return clean.length > 120 ? `${clean.slice(0, 117)}...` : clean || 'New task'
}

export function buildBody(input: AssignInput): string {
  const lines = [
    'From the Orca todo editor (bot-todo-md).',
    '',
    `Task: ${input.title.trim()}`,
    input.fileHint ? `Todo file: ${input.fileHint}` : null,
    '',
    'Please track this as an item and work on it. Keep the item title the same as "Task:" so the',
    'todo file can match the item number back to this line.'
  ]
  return lines.filter((line) => line !== null).join('\n')
}

function str(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback
}

function normalizeBot(row: Record<string, unknown>): BotSummary | null {
  const name = typeof row.name === 'string' && row.name.trim() ? row.name : null
  if (!name) return null
  return {
    id: str(row.id, name),
    name,
    agent: typeof row.agent === 'string' ? row.agent : null,
    paused: row.paused === true,
    specialty: str(row.specialty, '')
  }
}

/** The dispatch links an item carries: the only reliable tie between an item and a worker. */
export function normalizeDispatches(value: unknown): ItemDispatchLink[] {
  if (!Array.isArray(value)) return []
  const links: ItemDispatchLink[] = []
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue
    const link = raw as Record<string, unknown>
    if (link.kind !== 'dispatch') continue
    links.push({
      ref: typeof link.ref === 'string' ? link.ref : null,
      latest: typeof link.latest === 'string' ? link.latest : null,
      title: str(link.title, ''),
      state: str(link.state, ''),
      startedAt: typeof link.startedAt === 'number' ? link.startedAt : 0,
      settledAt: typeof link.settledAt === 'number' ? link.settledAt : null
    })
  }
  return links
}

function normalizeItem(row: Record<string, unknown>): BotItem | null {
  const number = typeof row.number === 'number' ? row.number : Number(row.number)
  if (!Number.isFinite(number)) return null
  return {
    uid: str(row.uid, String(number)),
    number,
    title: str(row.title, ''),
    status: str(row.status, 'unknown'),
    updatedAt: typeof row.updatedAt === 'number' ? row.updatedAt : 0,
    createdAt: typeof row.createdAt === 'number' ? row.createdAt : undefined,
    question: typeof row.question === 'string' ? row.question : null,
    doneMeans: typeof row.doneMeans === 'string' ? row.doneMeans : null,
    dispatches: normalizeDispatches(row.links)
  }
}

function normalizeWork(row: Record<string, unknown>): BotWork | null {
  const id = typeof row.id === 'string' ? row.id : null
  if (!id) return null
  return {
    id,
    title: str(row.title, ''),
    agent: typeof row.agent === 'string' ? row.agent : null,
    state: str(row.state, 'unknown'),
    dispatchId: typeof row.dispatchId === 'string' ? row.dispatchId : null,
    workspace: typeof row.workspace === 'string' ? row.workspace : null,
    startedAt: typeof row.startedAt === 'number' ? row.startedAt : 0,
    pr: typeof row.pr === 'string' ? row.pr : null
  }
}

function compact<T>(rows: (T | null)[]): T[] {
  return rows.filter((row): row is T => row !== null)
}

export async function readCliSettings(
  orca: OrcaWorkerApi
): Promise<{ cliPath: string; maxBots: number; environment: string; zentaoScript: string }> {
  let cliPath = ''
  let maxBots = 20
  let environment = ''
  let zentaoScript = ''
  try {
    const value = await orca.settings.get('cliPath')
    if (typeof value === 'string') cliPath = value
  } catch {
    /* settings unavailable: fall back to the resolution order */
  }
  try {
    const value = await orca.settings.get('maxBots')
    if (typeof value === 'number' && value > 0) maxBots = Math.min(100, Math.floor(value))
  } catch {
    /* keep the default */
  }
  try {
    const value = await orca.settings.get('environment')
    if (typeof value === 'string') environment = value.trim()
  } catch {
    /* keep the default */
  }
  try {
    const value = await orca.settings.get('zentaoScript')
    if (typeof value === 'string') zentaoScript = value.trim()
  } catch {
    /* keep the default */
  }
  return { cliPath, maxBots, environment, zentaoScript }
}

/** A paired server selector on a bot command; empty means this machine, so no flag is passed. */
function withEnvironment(args: string[], environment: string): string[] {
  return environment ? [...args, '--environment', environment] : args
}

export async function fetchSnapshot(orca: OrcaWorkerApi): Promise<BotsSnapshot> {
  const { cliPath, maxBots, environment } = await readCliSettings(orca)
  const list = await cliRunner<unknown>({
    args: withEnvironment(['bot', 'list', '--json'], environment),
    cliPath,
    timeoutMs: 30_000
  })
  if (!list.ok) {
    orca.log(`orca bot list failed: ${list.error}`)
    return {
      bots: [],
      itemsByBot: {},
      worksByBot: {},
      errorsByBot: { '': [{ command: 'bot list', message: list.error }] },
      cli: list.command ?? '',
      environment,
      fetchedAt: Date.now()
    }
  }

  const bots = compact(readBots(list.value).map(normalizeBot)).slice(0, maxBots)
  const itemsByBot: Record<string, BotItem[]> = {}
  const worksByBot: Record<string, BotWork[]> = {}
  const errorsByBot: Record<string, BotError[]> = {}

  await Promise.all(
    bots.map(async (bot) => {
      const [items, works] = await Promise.all([
        cliRunner<unknown>({
          args: withEnvironment(
            ['bot', 'item', 'list', '--bot', bot.name, '--all', '--limit', '50', '--json'],
            environment
          ),
          cliPath,
          timeoutMs: 45_000
        }),
        cliRunner<unknown>({
          args: withEnvironment(['bot', 'work', 'list', '--bot', bot.name, '--json'], environment),
          cliPath,
          timeoutMs: 45_000
        })
      ])
      const errors: BotError[] = []
      if (items.ok) {
        itemsByBot[bot.name] = compact(readRows(items.value).map(normalizeItem))
      } else {
        itemsByBot[bot.name] = []
        errors.push({ command: 'bot item list', message: items.error })
      }
      if (works.ok) {
        worksByBot[bot.name] = compact(readRows(works.value).map(normalizeWork))
      } else {
        worksByBot[bot.name] = []
        errors.push({ command: 'bot work list', message: works.error })
      }
      if (errors.length > 0) errorsByBot[bot.name] = errors
    })
  )

  return {
    bots,
    itemsByBot,
    worksByBot,
    errorsByBot,
    cli: list.command ?? '',
    environment,
    fetchedAt: Date.now()
  }
}

async function readSnapshotCache(orca: OrcaWorkerApi): Promise<BotsSnapshot | null> {
  const raw = (await orca.storage.get(SNAPSHOT_KEY)) as BotsSnapshot | null
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.bots)) return null
  const errors = raw.errorsByBot as unknown
  if (!errors || typeof errors !== 'object' || !Object.values(errors).every(Array.isArray)) return null
  return raw
}

async function persistSnapshot(orca: OrcaWorkerApi, snapshot: BotsSnapshot): Promise<void> {
  await orca.storage.set(SNAPSHOT_KEY, jsonSafe(snapshot))
  await Promise.all(
    Object.entries(snapshot.itemsByBot).map(([name, items]) => orca.storage.set(itemsKey(name), jsonSafe(items)))
  )
}

export async function snapshot(orca: OrcaWorkerApi, input: SnapshotInput): Promise<BotsSnapshot> {
  if (!input?.force) {
    const cached = await readSnapshotCache(orca)
    if (cached && Date.now() - cached.fetchedAt < SNAPSHOT_TTL_MS) return cached
  }
  if (inflight) return inflight
  inflight = (async () => {
    try {
      const fresh = await fetchSnapshot(orca)
      // A CLI that failed outright leaves no cached snapshot behind to show as real data.
      if (fresh.bots.length > 0) {
        await persistSnapshot(orca, fresh)
      } else if (Object.keys(fresh.errorsByBot).length > 0) {
        // Nothing reachable: drop the old cache, so no stale bot row is drawn as current.
        await orca.storage.delete(SNAPSHOT_KEY).catch(() => undefined)
      }
      return fresh
    } finally {
      inflight = null
    }
  })()
  return inflight
}

export async function readAssignments(orca: OrcaWorkerApi): Promise<Assignment[]> {
  const raw = (await orca.storage.get(ASSIGNMENTS_KEY)) as Assignment[] | null
  return Array.isArray(raw) ? raw.filter((row) => row && typeof row === 'object') : []
}

async function recordAssignment(orca: OrcaWorkerApi, entry: Assignment): Promise<void> {
  const kept = await readAssignments(orca)
  await orca.storage.set(ASSIGNMENTS_KEY, jsonSafe([entry, ...kept].slice(0, MAX_ASSIGNMENTS)))
}

function firstString(...values: unknown[]): string | null {
  for (const value of values) if (typeof value === 'string' && value) return value
  return null
}

export function readMessageId(result: unknown): string | null {
  const record = result as Record<string, unknown> | null
  const message = record?.message as Record<string, unknown> | undefined
  const row = record?.record as Record<string, unknown> | undefined
  return firstString(record?.messageId, record?.id, message?.id, row?.id)
}

export function readTaskId(result: unknown): string | null {
  const record = result as Record<string, unknown> | null
  const row = record?.record as Record<string, unknown> | undefined
  return firstString(record?.taskId, row?.taskId)
}

/** The handoff body: what the bot needs to make an item out of this line. */
export async function assign(orca: OrcaWorkerApi, input: AssignInput): Promise<AssignResult> {
  const botName = input?.botName?.trim()
  const title = input?.title?.trim()
  if (!botName) throw Object.assign(new Error('botName is required'), { code: 'invalid_params' })
  if (!title) throw Object.assign(new Error('title is required'), { code: 'invalid_params' })

  const { cliPath, environment } = await readCliSettings(orca)
  const subject = buildSubject(title)
  const body = buildBody({ ...input, title, botName })
  // No --chat: the handoff lands in the bot's Home Chat, whoever sent it. A paired server is named
  // with --on: `orchestration send` refuses --environment from an agent and pairs --on with --to
  // bot:<name> for another computer's bot.
  const args = ['orchestration', 'send']
  if (environment) args.push('--on', environment)
  args.push('--to', `bot:${botName}`, '--type', 'handoff', '--subject', subject, '--body', body, '--json')
  const sent = await cliRunner<unknown>({ args, cliPath, timeoutMs: 60_000 })

  const at = Date.now()
  const result: AssignResult = sent.ok
    ? { botName, title, at, messageId: readMessageId(sent.value), taskId: readTaskId(sent.value), ok: true }
    : { botName, title, at, messageId: null, taskId: null, ok: false, error: sent.error }

  await recordAssignment(orca, { ...result, subject })
  void orca.host
    .call('notifications.show', {
      title: sent.ok ? `Assigned to @${botName}` : `Could not assign to @${botName}`,
      body: sent.ok ? subject : sent.error
    })
    .catch((error: Error) => orca.log(`notification failed: ${error.message}`))
  return result
}

/* ------------------------------ item detail ------------------------------ */

function normalizeEvent(raw: Record<string, unknown>): ItemEvent | null {
  const id = typeof raw.id === 'string' ? raw.id : null
  const kind = typeof raw.kind === 'string' ? raw.kind : null
  if (!id || !kind) return null
  const data = (raw.data ?? {}) as Record<string, unknown>
  const actor = (raw.actor ?? {}) as Record<string, unknown>
  const event: ItemEvent = {
    id,
    kind,
    at: typeof raw.at === 'number' ? raw.at : 0,
    actor: typeof actor.name === 'string' ? actor.name : typeof actor.kind === 'string' ? actor.kind : '',
    text: typeof data.text === 'string' ? data.text : ''
  }
  if (typeof data.from === 'string') event.from = data.from
  if (typeof data.to === 'string') event.to = data.to
  // An `ask` event carries the question and its quick replies.
  const ask = data.ask as Record<string, unknown> | undefined
  if (ask && typeof ask === 'object') {
    const options = Array.isArray(ask.options) ? ask.options.filter((o): o is string => typeof o === 'string') : []
    event.ask = {
      context: typeof ask.context === 'string' ? ask.context : undefined,
      options
    }
  }
  return event
}

function normalizeLink(raw: Record<string, unknown>): ItemLink | null {
  if (typeof raw.kind !== 'string') return null
  const report = raw.report as Record<string, unknown> | undefined
  return {
    kind: raw.kind,
    ref: typeof raw.ref === 'string' ? raw.ref : null,
    latest: typeof raw.latest === 'string' ? raw.latest : null,
    title: str(raw.title, ''),
    state: str(raw.state, ''),
    startedAt: typeof raw.startedAt === 'number' ? raw.startedAt : 0,
    settledAt: typeof raw.settledAt === 'number' ? raw.settledAt : null,
    report: report && typeof report.body === 'string' ? report.body : null
  }
}

/** Reads one `orca bot item show --json` answer into the panel's shape. */
export function normalizeDetail(botName: string, result: unknown): ItemDetail | null {
  const record = result as { item?: Record<string, unknown>; events?: unknown } | null
  const item = record?.item
  if (!item || typeof item !== 'object') return null
  const number = typeof item.number === 'number' ? item.number : Number(item.number)
  if (!Number.isFinite(number)) return null
  const chat = (item.chat ?? {}) as Record<string, unknown>
  const events = Array.isArray(record?.events)
    ? (record!.events as Record<string, unknown>[]).map(normalizeEvent).filter((e): e is ItemEvent => e !== null)
    : []
  const links = Array.isArray(item.links)
    ? (item.links as Record<string, unknown>[]).map(normalizeLink).filter((l): l is ItemLink => l !== null)
    : []
  return {
    botName,
    number,
    uid: str(item.uid, String(number)),
    title: str(item.title, ''),
    status: str(item.status, 'unknown'),
    doneMeans: typeof item.doneMeans === 'string' ? item.doneMeans : null,
    description: typeof item.description === 'string' ? item.description : null,
    question: typeof item.question === 'string' ? item.question : null,
    updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : 0,
    createdAt: typeof item.createdAt === 'number' ? item.createdAt : null,
    closedAt: typeof item.closedAt === 'number' ? item.closedAt : null,
    chatTitle: typeof chat.title === 'string' ? chat.title : null,
    links,
    events,
    fetchedAt: Date.now()
  }
}

/**
 * Reads one item's live detail. `show` needs the item's uid from the snapshot, so the number is
 * looked up in the cached item list first and the uid is remembered afterwards.
 */
export async function itemDetail(orca: OrcaWorkerApi, input: { botName: string; number: number; uid?: string }): Promise<ItemDetail | null> {
  const botName = input?.botName?.trim()
  const number = Number(input?.number)
  if (!botName || !Number.isFinite(number)) {
    throw Object.assign(new Error('botName and number are required'), { code: 'invalid_params' })
  }
  const { cliPath, environment } = await readCliSettings(orca)
  const uid = input.uid || (await findItemUid(orca, cliPath, environment, botName, number))
  if (!uid) {
    orca.log(`item ${number} of @${botName} not found in its item list`)
    return null
  }
  const shown = await cliRunner<unknown>({
    args: withEnvironment(['bot', 'item', 'show', uid, '--json'], environment),
    cliPath,
    timeoutMs: 45_000
  })
  if (!shown.ok) {
    orca.log(`orca bot item show failed: ${shown.error}`)
    throw Object.assign(new Error(shown.error), { code: 'action_failed' })
  }
  return normalizeDetail(botName, shown.value)
}

async function findItemUid(
  orca: OrcaWorkerApi,
  cliPath: string,
  environment: string,
  botName: string,
  number: number
): Promise<string | null> {
  const cached = (await orca.storage.get(itemsKey(botName)).catch(() => null)) as BotItem[] | null
  const fromCache = Array.isArray(cached) ? cached.find((item) => item.number === number) : undefined
  if (fromCache?.uid) return fromCache.uid
  const listed = await cliRunner<unknown>({
    args: withEnvironment(['bot', 'item', 'list', '--bot', botName, '--all', '--limit', '100', '--json'], environment),
    cliPath,
    timeoutMs: 45_000
  })
  if (!listed.ok) return null
  const items = readRows(listed.value).map(normalizeItem).filter((item): item is BotItem => item !== null)
  return items.find((item) => item.number === number)?.uid ?? null
}

/** Posts a comment to one item, then re-reads it so the panel shows the reply immediately. */
export async function itemComment(orca: OrcaWorkerApi, input: ItemCommentInput): Promise<ItemCommentResult> {
  const botName = input?.botName?.trim()
  const number = Number(input?.number)
  const text = input?.text?.trim()
  const at = Date.now()
  if (!botName || !Number.isFinite(number)) {
    throw Object.assign(new Error('botName and number are required'), { code: 'invalid_params' })
  }
  if (!text) throw Object.assign(new Error('text is required'), { code: 'invalid_params' })

  const { cliPath, environment } = await readCliSettings(orca)
  const uid = input.uid || (await findItemUid(orca, cliPath, environment, botName, number))
  if (!uid) {
    return { ok: false, botName, number, at, error: `item #${number} of @${botName} not found` }
  }
  const posted = await cliRunner<unknown>({
    // --text carries the comment as one argv element, never through a shell.
    args: withEnvironment(['bot', 'item', 'comment', uid, '--text', text, '--json'], environment),
    cliPath,
    timeoutMs: 45_000
  })
  if (!posted.ok) {
    orca.log(`orca bot item comment failed: ${posted.error}`)
    return { ok: false, botName, number, at, error: posted.error }
  }
  const detail = await normalizeDetail(botName, posted.value) ??
    (await itemDetail(orca, { botName, number, uid }).catch(() => null))
  return { ok: true, botName, number, at, detail: detail ?? undefined }
}

/* ------------------------------ Zentao sync ------------------------------ */

const TASK_STATES: readonly TaskState[] = ['todo', 'pending', 'done']

function isTaskState(value: unknown): value is TaskState {
  return typeof value === 'string' && (TASK_STATES as readonly string[]).includes(value)
}

function normalizeZentaoState(raw: unknown): ZentaoStateEntry | null {
  if (!raw || typeof raw !== 'object') return null
  const row = raw as Record<string, unknown>
  if (!isTaskState(row.status)) return null
  return {
    status: row.status,
    title: typeof row.title === 'string' ? row.title : '',
    updatedAt: typeof row.updatedAt === 'number' ? row.updatedAt : 0
  }
}

/** Every `zentao:<id>` entry, keyed by the bug number as a string. */
export async function readZentaoStates(orca: OrcaWorkerApi): Promise<ZentaoStates> {
  const keys = await orca.storage.keys().catch(() => [] as string[])
  const states: ZentaoStates = {}
  for (const key of keys) {
    if (!key.startsWith(ZENTAO_KEY_PREFIX)) continue
    const entry = normalizeZentaoState(await orca.storage.get(key).catch(() => null))
    if (entry) states[key.slice(ZENTAO_KEY_PREFIX.length)] = entry
  }
  return states
}

/**
 * Records one badge click. Storage is the shared table; the posted event is what makes every other
 * open editor repaint its `ZT-` lines.
 */
export async function setZentaoState(
  orca: OrcaWorkerApi,
  input: { id: number; status: TaskState; title?: string }
): Promise<ZentaoStates> {
  const id = Number(input?.id)
  const status = input?.status
  if (!Number.isFinite(id) || !isTaskState(status)) {
    throw Object.assign(new Error('id and status are required'), { code: 'invalid_params' })
  }
  const entry: ZentaoStateEntry = {
    status,
    title: typeof input.title === 'string' ? input.title : '',
    updatedAt: Date.now()
  }
  await orca.storage.set(zentaoKey(Math.trunc(id)), jsonSafe(entry))
  const states = await readZentaoStates(orca)
  orca.panels.post('zentao.updated', { id: Math.trunc(id), fetchedAt: entry.updatedAt })
  return states
}

/**
 * Merges a query into the state table. A resolved or closed bug is `done`; any other state stays
 * whatever the person set — the document's own lines seed a first entry, so a hand-set `[pending]`
 * is never reset to `[todo]` by the first sync.
 */
async function storeZentaoStates(
  orca: OrcaWorkerApi,
  bugs: readonly ZentaoBug[],
  lines: readonly ZentaoLineState[],
  at: number
): Promise<ZentaoStates> {
  const states = await readZentaoStates(orca)
  const fromLines = new Map<number, TaskState>()
  for (const line of lines) {
    const id = Number(line?.id)
    if (Number.isFinite(id) && isTaskState(line.status)) fromLines.set(Math.trunc(id), line.status)
  }
  for (const bug of bugs) {
    const previous = states[String(bug.id)]
    const status: TaskState = isZentaoDoneStatus(bug.status)
      ? 'done'
      : previous?.status ?? fromLines.get(bug.id) ?? 'todo'
    const next: ZentaoStateEntry = { status, title: bug.title, updatedAt: at }
    if (previous && previous.status === next.status && previous.title === next.title) continue
    await orca.storage.set(zentaoKey(bug.id), jsonSafe(next))
    states[String(bug.id)] = next
  }
  return states
}

/**
 * Runs `get_zentao_assigned_bugs.py` (read-only) and refreshes the shared state table. Nothing is
 * ever sent back to Zentao, and no credential passes through this worker: the script carries its
 * own machine-local defaults.
 */
export async function syncZentao(
  orca: OrcaWorkerApi,
  input: { lines?: ZentaoLineState[] } | undefined
): Promise<ZentaoSyncResult> {
  const at = Date.now()
  const { zentaoScript } = await readCliSettings(orca)
  const script = resolveZentaoScript(zentaoScript)
  if (!script) {
    const error = missingZentaoScriptError()
    orca.log(error)
    return { ok: false, script: '', error, bugs: [], states: await readZentaoStates(orca), fetchedAt: at }
  }

  let result: ZentaoQueryResult
  try {
    result = await zentaoRunner({ script, timeoutMs: 60_000 })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    orca.log(`zentao query failed: ${message}`)
    return { ok: false, script, error: message, bugs: [], states: await readZentaoStates(orca), fetchedAt: at }
  }
  if (!result.ok) {
    orca.log(`zentao query failed: ${result.error}`)
    return { ok: false, script, error: result.error, bugs: [], states: await readZentaoStates(orca), fetchedAt: at }
  }
  if (result.value.isLoginPage) {
    const error = '禅道返回了登录页：脚本本机默认凭据失效或账号无权限。'
    orca.log(error)
    return { ok: false, script, error, bugs: [], states: await readZentaoStates(orca), fetchedAt: at }
  }

  const bugs = result.value.bugs
  const nextStates = await storeZentaoStates(orca, bugs, input?.lines ?? [], at)
  orca.panels.post('zentao.updated', { fetchedAt: at })
  return { ok: true, script, bugs, states: nextStates, fetchedAt: at, recTotal: result.value.recTotal }
}

export default function activate(orca: OrcaWorkerApi): void {
  orca.panels.handle('bots.snapshot', async (input) => snapshot(orca, input))
  orca.panels.handle('task.assign', async (input) => assign(orca, input))
  orca.panels.handle('item.detail', async (input) => itemDetail(orca, input))
  orca.panels.handle('item.comment', async (input) => itemComment(orca, input))
  orca.panels.handle('zentao.sync', async (input) => syncZentao(orca, input))
  orca.panels.handle('zentao.states', async () => readZentaoStates(orca))
  orca.panels.handle('zentao.setState', async (input) => setZentaoState(orca, input))

  // Any agent movement is a hint that a bot's items changed: refresh and tell open editors.
  orca.events.on('agent.status.changed', () => {
    void snapshot(orca, { force: true })
      .then((fresh) => {
        if (fresh.bots.length > 0) orca.panels.post('bots.updated', { fetchedAt: fresh.fetchedAt })
      })
      .catch((error: Error) => orca.log(`refresh after agent.status.changed failed: ${error.message}`))
  })
}

// Pure Markdown model for .todo.md files. Nothing here touches disks or Orca: parse, mutate and
// serialize are plain functions, so the editor and the tests share one definition.
//
// A line is kept verbatim (`raw`) until something changes it; mutators rewrite only that one line,
// which is what keeps headings, prose and blank lines byte-for-byte intact on save.
import type { BotsSnapshot } from './bots'
import { isOpenItem, normalizeBotName, resolveBotName } from './bots'

export type TaskState = 'todo' | 'pending' | 'done'

/** A parsed `- [todo] @Bot title #12` line, with every piece of spacing kept. */
export type ParsedTask = {
  /** Indent and list marker, e.g. `- ` or `  * `. */
  prefix: string
  state: TaskState
  /** The token exactly as written, so `[pedding]` survives until the line changes. */
  stateToken: string
  /** Whitespace between `[state]` and the rest. */
  gap: string
  bot: string | null
  title: string
  item: number | null
  /** Trailing whitespace. */
  tail: string
}

export type TodoLine = { raw: string; task: ParsedTask | null }
export type TodoDoc = { lines: TodoLine[] }

const TASK_RE = /^([ \t]*(?:[-*+]|\d+[.)])[ \t]+)\[([A-Za-z_-]+)\](?=[ \t]|$)([\s\S]*)$/

const STATE_ALIASES: Record<string, TaskState> = {
  todo: 'todo',
  pending: 'pending',
  pedding: 'pending',
  pendding: 'pending',
  done: 'done'
}

/** How the three states are written back to disk. */
export const STATE_TOKEN: Record<TaskState, string> = { todo: 'todo', pending: 'pending', done: 'done' }

/** Markdown that a new task line is made of. */
export function taskLine(title: string, state: TaskState = 'todo', bot?: string | null, item?: number | null): string {
  const head = `- [${STATE_TOKEN[state]}]`
  const who = bot ? ` @${bot}` : ''
  const num = item === null || item === undefined ? '' : ` #${item}`
  return `${head}${who} ${title.trim()}${num}`
}

/** Splits one line into its fields; `botNames` lets a bot name with spaces (`close ai`) parse. */
export function parseTaskLine(raw: string, botNames: readonly string[] = []): ParsedTask | null {
  const match = TASK_RE.exec(raw)
  if (!match) return null
  const stateToken = match[2]
  const state = STATE_ALIASES[stateToken.toLowerCase()]
  if (!state) return null
  const prefix = match[1]
  const rest = match[3]
  const gap = /^[ \t]*/.exec(rest)?.[0] ?? ''
  const tail = /[ \t]*$/.exec(rest)?.[0] ?? ''
  const body = rest.slice(gap.length, rest.length - tail.length)

  let bot: string | null = null
  let remainder = body
  if (body.startsWith('@')) {
    // `@` then whitespace names no bot: the title simply starts with `@`. Consuming the
    // whitespace here would silently swallow the title's first word.
    const after = body.slice(1)
    if (/^[ \t]|^$/.test(after)) {
      remainder = body
    } else if (resolveBotName(after, botNames)) {
      bot = resolveBotName(after, botNames)!
      remainder = after.slice(bot.length).replace(/^[ \t]+/, '')
    } else {
      const token = /^(\S+)/.exec(after)
      if (token) {
        bot = token[1]
        remainder = after.slice(token[1].length).replace(/^[ \t]+/, '')
      }
    }
  }

  let item: number | null = null
  const itemMatch = /(?:^|[ \t])#(\d+)$/.exec(remainder)
  if (itemMatch) {
    item = Number(itemMatch[1])
    remainder = remainder.slice(0, itemMatch.index).replace(/[ \t]+$/, '')
  }

  return { prefix, state, stateToken, gap: gap || ' ', bot, title: remainder.trim(), item, tail }
}

/** Writes a task back out, canonicalizing only the state token. */
export function renderTask(task: ParsedTask): string {
  const body: string[] = []
  if (task.bot) body.push(`@${task.bot}`)
  if (task.title) body.push(task.title)
  if (task.item !== null) body.push(`#${task.item}`)
  let out = `${task.prefix}[${STATE_TOKEN[task.state]}]`
  if (body.length > 0) out += `${task.gap || ' '}${body.join(' ')}`
  return out + task.tail
}

export function parseLine(raw: string, botNames: readonly string[] = []): TodoLine {
  return { raw, task: parseTaskLine(raw, botNames) }
}

export type ParseOptions = { botNames?: readonly string[] }

export function parseDocument(text: string, options: ParseOptions = {}): TodoDoc {
  const botNames = options.botNames ?? []
  return { lines: text.split('\n').map((raw) => parseLine(raw, botNames)) }
}

export function serializeDocument(doc: TodoDoc): string {
  return doc.lines.map((line) => line.raw).join('\n')
}

/** Replaces one line's text and re-parses it. */
export function setLineText(doc: TodoDoc, index: number, raw: string, options: ParseOptions = {}): TodoDoc {
  if (index < 0 || index >= doc.lines.length) return doc
  const lines = doc.lines.slice()
  lines[index] = parseLine(raw, options.botNames ?? [])
  return { lines }
}

export function insertLineAfter(doc: TodoDoc, index: number, raw = ''): TodoDoc {
  const lines = doc.lines.slice()
  lines.splice(index + 1, 0, { raw, task: null })
  return { lines }
}

export function removeLine(doc: TodoDoc, index: number): TodoDoc {
  if (index < 0 || index >= doc.lines.length) return doc
  const lines = doc.lines.slice()
  lines.splice(index, 1)
  return { lines }
}

/** Rewrites one task's fields and re-renders just that line. */
export function updateTask(
  doc: TodoDoc,
  index: number,
  patch: Partial<Pick<ParsedTask, 'state' | 'bot' | 'title' | 'item'>>
): TodoDoc {
  const line = doc.lines[index]
  if (!line?.task) return doc
  const next: ParsedTask = { ...line.task, ...patch }
  const lines = doc.lines.slice()
  lines[index] = { raw: renderTask(next), task: next }
  return { lines }
}

/** The three-state cycle a badge click walks: todo → pending → done → todo. */
export function nextState(state: TaskState): TaskState {
  if (state === 'todo') return 'pending'
  if (state === 'pending') return 'done'
  return 'todo'
}

export function cycleTaskState(doc: TodoDoc, index: number): TodoDoc {
  const task = doc.lines[index]?.task
  if (!task) return doc
  return updateTask(doc, index, { state: nextState(task.state) })
}

/** Marks a line as assigned to `botName` and stored as pending, matching the disk format. */
export function assignTask(doc: TodoDoc, index: number, botName: string): TodoDoc {
  const task = doc.lines[index]?.task
  if (!task) return doc
  return updateTask(doc, index, { state: 'pending', bot: botName })
}

export function setTaskState(doc: TodoDoc, index: number, state: TaskState): TodoDoc {
  return updateTask(doc, index, { state })
}

export function setTaskItem(doc: TodoDoc, index: number, item: number): TodoDoc {
  return updateTask(doc, index, { item })
}

/** `@bot#12`, the identity an imported item is deduplicated by. */
export function taskKey(task: ParsedTask): string | null {
  if (!task.bot || task.item === null) return null
  return `${normalizeBotName(task.bot)}#${task.item}`
}

export function collectTaskKeys(doc: TodoDoc): Set<string> {
  const keys = new Set<string>()
  for (const line of doc.lines) {
    const key = line.task ? taskKey(line.task) : null
    if (key) keys.add(key)
  }
  return keys
}

export function findTasks(doc: TodoDoc): { index: number; task: ParsedTask }[] {
  const out: { index: number; task: ParsedTask }[] = []
  doc.lines.forEach((line, index) => {
    if (line.task) out.push({ index, task: line.task })
  })
  return out
}

/** The heading `## Bot 进行中任务` and its line range `[start, end)`. */
export function findSection(
  doc: TodoDoc,
  title = 'Bot 进行中任务'
): { heading: number; end: number } | null {
  const wanted = normalizeHeading(title)
  let heading = -1
  let level = 0
  doc.lines.forEach((line, index) => {
    if (heading >= 0) return
    const match = /^(#{1,6})[ \t]+(.*?)[ \t]*$/.exec(line.raw)
    if (match && normalizeHeading(match[2]) === wanted) {
      heading = index
      level = match[1].length
    }
  })
  if (heading < 0) return null
  let end = doc.lines.length
  for (let i = heading + 1; i < doc.lines.length; i++) {
    const match = /^(#{1,6})[ \t]+/.exec(doc.lines[i].raw)
    if (match && match[1].length <= level) {
      end = i
      break
    }
  }
  return { heading, end }
}

function normalizeHeading(text: string): string {
  return text.trim().replace(/\s+/g, ' ').toLowerCase()
}

export type ImportResult = { doc: TodoDoc; added: { botName: string; item: number; title: string }[] }

/**
 * Appends every open bot item the document does not yet list, under `## Bot 进行中任务`,
 * deduplicated by `@Bot + #item`. The section is created once and kept at the end of the file.
 */
/**
 * Appends every open bot item the document does not list yet, at the end of the list.
 *
 * There is no section heading any more: the list stays a flat run of task lines, and the reading
 * view is what sorts it (active first, finished at the bottom). Deduplication stays by `@Bot +
 * #item`.
 */
export function importOpenTasks(doc: TodoDoc, snapshot: BotsSnapshot, options: ParseOptions = {}): ImportResult {
  const known = collectTaskKeys(doc)
  const fresh: { botName: string; item: number; title: string }[] = []
  for (const bot of snapshot.bots) {
    const items = snapshot.itemsByBot[bot.name] ?? []
    const seen = new Set<number>()
    for (const item of items) {
      if (!isOpenItem(item) || seen.has(item.number)) continue
      seen.add(item.number)
      const key = `${normalizeBotName(bot.name)}#${item.number}`
      if (known.has(key)) continue
      known.add(key)
      fresh.push({ botName: bot.name, item: item.number, title: item.title })
    }
  }
  if (fresh.length === 0) return { doc, added: [] }

  const bots = options.botNames ?? snapshot.bots.map((bot) => bot.name)
  const lines = doc.lines.slice()
  const insertAt = appendIndex(lines)
  const inserted = fresh.map((entry) => parseLine(taskLine(entry.title, 'pending', entry.botName, entry.item), bots))
  // With no list to join yet, keep the new tasks off the prose that precedes them.
  const joinsProse =
    insertAt > 0 &&
    lines[insertAt - 1].task === null &&
    lines[insertAt - 1].raw.trim() !== '' &&
    !/^[ \t]*[-*+][ \t]/.test(lines[insertAt - 1].raw)
  lines.splice(insertAt, 0, ...(joinsProse ? [{ raw: '', task: null }, ...inserted] : inserted))
  return { doc: { lines }, added: fresh }
}

/** Where a new task line goes: after the last task line, else at the end of the document. */
function appendIndex(lines: readonly { raw: string; task: unknown }[]): number {
  let lastTask = -1
  lines.forEach((line, index) => {
    if (line.task) lastTask = index
  })
  if (lastTask >= 0) return lastTask + 1
  return lines.length
}

/** Every task line, in document order, with its index. */
export function orderedTasks(doc: TodoDoc): { index: number; task: ParsedTask }[] {
  return findTasks(doc)
}

/** Active tasks in reading order: pending, then todo; finished ones are separate. */
export function activeTasks(doc: TodoDoc): { index: number; task: ParsedTask }[] {
  return findTasks(doc).filter(({ task }) => task.state !== 'done')
}

export function finishedTasks(doc: TodoDoc): { index: number; task: ParsedTask }[] {
  return findTasks(doc).filter(({ task }) => task.state === 'done')
}

/**
 * Rewrites the task lines into the canonical list order — active first, finished at the bottom —
 * leaving every non-task line exactly where it was.
 *
 * Only the task slots move; prose, headings and blank lines keep their positions, so a hand-written
 * note above the list never jumps. Returns the same doc when the order already holds.
 */
export function sortTaskLines(doc: TodoDoc): { doc: TodoDoc; moved: number } {
  const tasks = findTasks(doc)
  if (tasks.length < 2) return { doc, moved: 0 }
  const ordered = [...tasks.filter(({ task }) => task.state !== 'done'), ...tasks.filter(({ task }) => task.state === 'done')]
  // The slots the task lines occupy, in document order.
  const slots = tasks.map(({ index }) => index)
  const nextLines = doc.lines.slice()
  let moved = 0
  slots.forEach((slot, i) => {
    const source = ordered[i].index
    if (source !== slot) moved++
    nextLines[slot] = doc.lines[source]
  })
  if (moved === 0) return { doc, moved: 0 }
  return { doc: { lines: nextLines }, moved }
}

export function findItem(snapshot: BotsSnapshot, botName: string, item: number) {
  const wanted = normalizeBotName(botName)
  const key = Object.keys(snapshot.itemsByBot).find((name) => normalizeBotName(name) === wanted)
  if (!key) return null
  return snapshot.itemsByBot[key].find((row) => row.number === item) ?? null
}

/** Flips `[pending]` lines whose bot item has finished to `[done]`, and nothing else. */
export function applyRemoteDone(doc: TodoDoc, snapshot: BotsSnapshot): { doc: TodoDoc; changed: number } {
  let next = doc
  let changed = 0
  findTasks(doc).forEach(({ index, task }) => {
    if (task.state !== 'pending' || !task.bot || task.item === null) return
    const item = findItem(snapshot, task.bot, task.item)
    if (!item || item.status !== 'done') return
    const current = next.lines[index]
    if (!current?.task) return
    const updated = { ...current.task, state: 'done' as TaskState }
    const lines = next.lines.slice()
    lines[index] = { raw: renderTask(updated), task: updated }
    next = { lines }
    changed++
  })
  return { doc: next, changed }
}

/**
 * Links `[pending]` lines that name a bot but no `#item`, by matching their title to a bot item
 * created by an earlier assignment. Only an exact (normalized) title match is used.
 */
export function linkAssignedItems(
  doc: TodoDoc,
  snapshot: BotsSnapshot,
  assignments: readonly { botName: string; title: string }[]
): { doc: TodoDoc; linked: number } {
  let next = doc
  let linked = 0
  findTasks(doc).forEach(({ index, task }) => {
    if (!task.bot || task.item !== null) return
    const titled = assignments.filter(
      (row) =>
        normalizeBotName(row.botName) === normalizeBotName(task.bot ?? '') &&
        normalizeTitle(row.title) === normalizeTitle(task.title)
    )
    if (titled.length === 0) return
    const key = Object.keys(snapshot.itemsByBot).find(
      (name) => normalizeBotName(name) === normalizeBotName(task.bot ?? '')
    )
    if (!key) return
    const item = snapshot.itemsByBot[key].find(
      (row) => normalizeTitle(row.title) === normalizeTitle(task.title)
    )
    if (!item) return
    const current = next.lines[index]
    if (!current?.task) return
    const updated = { ...current.task, item: item.number }
    const lines = next.lines.slice()
    lines[index] = { raw: renderTask(updated), task: updated }
    next = { lines }
    linked++
  })
  return { doc: next, linked }
}

export function normalizeTitle(title: string): string {
  return title.trim().replace(/\s+/g, ' ').toLowerCase()
}

/** A markdown-escaped one-line summary, for rendering a task in the UI. */
export function taskSummary(task: ParsedTask): string {
  return task.title
}

export { resolveBotName }

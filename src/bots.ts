/** One bot from `orca bot list --json`. */
export type BotSummary = {
  id: string
  name: string
  agent: string | null
  paused: boolean
  specialty: string
}

/** A dispatch linked to an item: the only trustworthy tie between work and an item. */
export type ItemDispatchLink = {
  /** The dispatch that first took the item. */
  ref: string | null
  /** The newest dispatch for it, when the item was handed on. */
  latest: string | null
  title: string
  state: string
  startedAt: number
  settledAt: number | null
}

/** The subset of a bot item this plugin reads (`orca bot item list --json`). */
export type BotItem = {
  uid: string
  number: number
  title: string
  status: string
  updatedAt: number
  createdAt?: number
  /** The question a `needs_you` item is waiting on, when it has one. */
  question?: string | null
  /** What finishing the item means, as the bot wrote it. */
  doneMeans?: string | null
  /** Dispatching work linked to this exact item. */
  dispatches?: ItemDispatchLink[]
}

/** The subset of a bot work row this plugin reads (`orca bot work list --json`). */
export type BotWork = {
  id: string
  title: string
  agent: string | null
  state: string
  dispatchId: string | null
  workspace: string | null
  startedAt: number
  pr?: string | null
}

/** Why a bot's items or work are missing: which command failed, and what the CLI said. */
export type BotError = {
  /** The command that failed, as the editor names it: `bot list`, `bot item list`, `bot work list`. */
  command: string
  /** The CLI's error text, including its exit code when it had one. */
  message: string
}

export type BotsSnapshot = {
  bots: BotSummary[]
  itemsByBot: Record<string, BotItem[]>
  worksByBot: Record<string, BotWork[]>
  /** Failed commands per bot name; the empty key is a `bot list` failure that stopped the refresh. */
  errorsByBot: Record<string, BotError[]>
  /** The orca executable that answered `bot list`; empty when none could be started. */
  cli: string
  /** The environment selector the snapshot was read with; empty means this machine. */
  environment: string
  fetchedAt: number
}

/** One recorded `task.assign`, kept in storage so a row can show it. */
export type Assignment = {
  at: number
  botName: string
  title: string
  taskId: string | null
  messageId: string | null
  subject: string
  ok: boolean
  error?: string
}

export type AssignInput = {
  botName: string
  title: string
  lineText: string
  fileHint?: string
}

export type AssignResult = {
  botName: string
  title: string
  at: number
  messageId: string | null
  taskId: string | null
  ok: boolean
  error?: string
}

/** One activity row of an item, as the detail panel draws it. */
export type ItemEvent = {
  id: string
  kind: string
  at: number
  actor: string
  text: string
  /** Status changes carry both ends, so the panel can say `进行中 → 需要你确认`. */
  from?: string
  to?: string
  /** The bot's question in an `ask` event. */
  ask?: { context?: string; options?: string[] }
}

/** One linked worker (a dispatch) of an item. */
export type ItemLink = {
  kind: string
  ref: string | null
  latest: string | null
  title: string
  state: string
  startedAt: number
  settledAt: number | null
  report?: string | null
}

/** Everything the detail panel needs for one item (`orca bot item show`). */
export type ItemDetail = {
  botName: string
  number: number
  uid: string
  title: string
  status: string
  doneMeans: string | null
  description: string | null
  question: string | null
  updatedAt: number
  createdAt: number | null
  closedAt: number | null
  chatTitle: string | null
  links: ItemLink[]
  events: ItemEvent[]
  fetchedAt: number
}

export type ItemDetailInput = { botName: string; number: number; uid?: string }

export type ItemCommentInput = { botName: string; number: number; uid?: string; text: string }

export type ItemCommentResult = {
  ok: boolean
  botName: string
  number: number
  at: number
  /** The events the bot returned after commenting, when it did. */
  detail?: ItemDetail
  error?: string
}

/** Storage keys the worker and the editor share. */
export const SNAPSHOT_KEY = 'snapshot'
export const ASSIGNMENTS_KEY = 'assignments'

/** Item statuses that mean the bot is still working on it. */
export const OPEN_ITEM_STATUSES = ['in_progress', 'needs_you', 'waiting'] as const

/** Work states that are no longer running. */
export const SETTLED_WORK_STATES = ['completed', 'failed', 'cancelled', 'canceled', 'stopped', 'done']

export function isOpenItem(item: BotItem): boolean {
  return (OPEN_ITEM_STATUSES as readonly string[]).includes(item.status)
}

export function isSettledWork(work: BotWork): boolean {
  return SETTLED_WORK_STATES.includes(work.state)
}

/** The same bot name, compared the way people type it: case- and space-insensitive. */
export function sameBot(a: string, b: string): boolean {
  return normalizeBotName(a) === normalizeBotName(b)
}

export function normalizeBotName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ')
}

/**
 * The known bot a line's `@name` text means, or `''`. Names may contain spaces (`close ai`), so
 * the longest match that ends at a word boundary wins; matching ignores case and spacing.
 */
export function resolveBotName(text: string, botNames: readonly string[]): string {
  const candidates = [...botNames]
    .filter((name) => name.trim())
    .sort((a, b) => b.length - a.length)
  for (const name of candidates) {
    const head = text.slice(0, name.length)
    if (normalizeBotName(head) !== normalizeBotName(name)) continue
    const next = text[name.length]
    if (next === undefined || next === ' ' || next === '\t') return name
  }
  return ''
}

/** Storage key for one bot's newest item snapshot. */
export function itemsKey(botName: string): string {
  return `items:${normalizeBotName(botName)}`
}

/**
 * The running worker that belongs to this exact item, or null.
 *
 * A bot runs several items at once, so a worker is only this item's when one of its dispatch links
 * names it — `ref` (the dispatch that took the item) or `latest` (after a hand-off). Anything else
 * under the same bot is some other item's work, and must never be shown here.
 */
export function workerForItem(botName: string, item: BotItem, works: readonly BotWork[]): BotWork | null {
  const dispatchIds = new Set(
    (item.dispatches ?? []).flatMap((link) => [link.ref, link.latest]).filter((id): id is string => Boolean(id))
  )
  if (dispatchIds.size === 0) return null
  const mine = works.filter((work) => work.dispatchId !== null && dispatchIds.has(work.dispatchId))
  if (mine.length === 0) return null
  return mine.find((work) => !isSettledWork(work)) ?? mine[0]
}

/**
 * The row order the list uses: what needs the person first, then what is running, then what is
 * waiting for a bot, and finally everything finished.
 */
export const ITEM_STATUS_RANK: Record<string, number> = {
  needs_you: 0,
  in_progress: 1,
  waiting: 2,
  planned: 3,
  done: 4,
  canceled: 5,
  cancelled: 5
}

export function itemRank(status: string | undefined): number {
  if (!status) return 3
  return ITEM_STATUS_RANK[status] ?? 2
}
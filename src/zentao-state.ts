// The shared Zentao state table and the one lookup over it. Both the worker (which fills it) and
// the editor frame (which draws badges from it) load this module, so it stays pure: no Node
// built-ins, no CLI, no filesystem.
import type { ParsedTask, TaskState } from './markdown'

/** A bug's state as every open editor shows it, keyed by bug number in storage. The table is the
 * source of truth across files: the line text in each file is never rewritten from it. */
export type ZentaoStateEntry = {
  status: TaskState
  title: string
  updatedAt: number
}

/** A JSON object keyed by bug number, e.g. `{ "38103": { status: "pending", ... } }`. */
export type ZentaoStates = Record<string, ZentaoStateEntry>

/** What the editor reports about its own lines, so a first sync can keep a hand-set state. */
export type ZentaoLineState = { id: number; status: TaskState; title?: string }

/** The state a line shows: the table wins for a bound bug, the line's own token otherwise. */
export function effectiveTaskState(
  task: Pick<ParsedTask, 'zentao' | 'state'>,
  states: ZentaoStates
): TaskState {
  if (typeof task.zentao !== 'number') return task.state
  return states[String(task.zentao)]?.status ?? task.state
}

// The editor <-> worker contract, declared once so both sides type-check end to end.
import type {
  AssignInput,
  AssignResult,
  BotsSnapshot,
  ItemCommentInput,
  ItemCommentResult,
  ItemDetail,
  ItemDetailInput
} from './bots'

export {}

declare module 'orca' {
  interface PluginRequests {
    /** Every reachable bot with its items and started work, cached by the worker. */
    'bots.snapshot': { input: { force?: boolean }; output: BotsSnapshot }
    /** Sends a handoff to one bot's Home Chat and records the assignment in storage. */
    'task.assign': { input: AssignInput; output: AssignResult }
    /** One item's live detail and activity, for the right-hand panel. */
    'item.detail': { input: ItemDetailInput; output: ItemDetail | null }
    /** Adds a comment to one item, then returns its refreshed detail. */
    'item.comment': { input: ItemCommentInput; output: ItemCommentResult }
  }
  interface PluginPanelEvents {
    /** Posted to every open panel and editor after the worker refreshed its snapshot. */
    'bots.updated': { fetchedAt: number }
  }
}
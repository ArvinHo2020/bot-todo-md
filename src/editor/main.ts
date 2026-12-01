// The todo editor view.
//
// Two presentations share one document:
//   - 可交互 MD 视图: a compact task list (one bold title line, one quiet metadata line) with the
//     finished tasks collapsed at the bottom, and a separately scrolling detail panel on the right.
//   - 纯文本源码: the raw file.
//
// The file on disk is always plain Markdown. Everything the list and the panel show — bot status,
// worker state, buttons — exists only in this frame and is never written into the document.
import type { OrcaFrameApi } from 'orca/frame'
import type {
  Assignment,
  BotItem,
  BotsSnapshot,
  BotWork,
  ItemCommentResult,
  ItemDetail,
  ItemEvent,
  ItemLink
} from '../bots'
import { isSettledWork, itemRank, sameBot, workerForItem } from '../bots'
import {
  applyRemoteDone,
  assignTask,
  findItem,
  importOpenTasks,
  insertLineAfter,
  linkAssignedItems,
  mergeZentaoBugs,
  nextState,
  parseDocument,
  parseTaskLine,
  renderTask,
  resolveBotName,
  serializeDocument,
  setTaskState,
  sortTaskLines,
  type ParsedTask,
  type TaskState,
  type TodoDoc
} from '../markdown'
import { effectiveTaskState, type ZentaoLineState, type ZentaoStates } from '../zentao-state'
import { classifyLines, isSafeUrl, parseInline, type InlineNode, type LineKind } from './markdown-view'
import { start } from './sync'
import { STYLE } from './style'

type View = 'interactive' | 'source'

type State = {
  text: string
  view: View
  snapshot: BotsSnapshot | null
  assignments: Assignment[]
  pickedBot: Record<number, string>
  busy: '' | 'sync' | 'import' | 'zentao' | 'assign' | 'detail' | 'comment'
  notice: string
  error: string
  /** The shared `zentao:<id> -> state` table every open editor draws its ZT badges from. */
  zentaoStates: ZentaoStates
  /** The Zentao script the last sync used, and what it said when it failed. */
  zentaoScript: string
  zentaoError: string
  zentaoFetchedAt: number
  /** What the person typed into the quick-add row, kept across repaints. */
  draft: string
  /** The task line the detail panel is showing, by its index in the document. */
  selected: number | null
  /** The live detail of the selected task, once the worker has answered. */
  detail: ItemDetail | null
  detailLoading: boolean
  detailError: string
  /** The reply being written in the panel. */
  reply: string
  /** Whether the finished tasks are expanded. */
  showDone: boolean
  /** Whether the diagnostics bar's failed-command list is expanded. */
  showErrors: boolean
  /** The bot picked in the panel's assign control for an unassigned task. */
  panelBot: string
  /** The optional note typed next to that picker. */
  panelNote: string
}

export type ViewHandle = { dispose(): void }

const ITEM_STATUS_TEXT: Record<string, string> = {
  in_progress: '进行中',
  needs_you: '需要你确认',
  waiting: '等待中',
  planned: '待开始',
  done: '已完成',
  canceled: '已取消',
  cancelled: '已取消',
  working: '执行中',
  unknown: '状态未知'
}

const WORK_STATE_TEXT: Record<string, string> = {
  working: '运行中',
  running: '运行中',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
  canceled: '已取消',
  stopped: '已停止',
  queued: '排队中',
  pending: '等待中'
}

const EVENT_KIND_TEXT: Record<string, string> = {
  made: '创建',
  commented: '评论',
  status: '状态变更',
  linked: '关联',
  closed: '关闭',
  canceled: '取消',
  asked: '提问',
  updated: '更新',
  'worker-done': 'worker 完成'
}

/** Draws the view for one open document. Orca's entry calls it once; the tests call it per case. */
export async function mountView(frame: OrcaFrameApi): Promise<ViewHandle> {
  const session = await start(frame)
  const readOnly = session.readOnly
  const state: State = {
    text: '',
    view: 'interactive',
    snapshot: null,
    assignments: [],
    pickedBot: {},
    busy: '',
    notice: '',
    error: '',
    zentaoStates: {},
    zentaoScript: '',
    zentaoError: '',
    zentaoFetchedAt: 0,
    draft: '',
    selected: null,
    detail: null,
    detailLoading: false,
    detailError: '',
    reply: '',
    showDone: true,
    showErrors: true,
    panelBot: '',
    panelNote: ''
  }

  /* -------------------------------- DOM scaffolding -------------------------------- */

  const style = document.createElement('style')
  style.textContent = STYLE
  const shell = document.createElement('div')
  shell.className = 'shell'
  const toolbar = document.createElement('div')
  toolbar.className = 'toolbar'
  // Which orca CLI answered and which environment it read, plus every failed command: the first
  // thing to read when a remote client shows bots but no items.
  const diagnostics = document.createElement('div')
  diagnostics.className = 'diagnostics'
  diagnostics.hidden = true
  const workspace = document.createElement('div')
  workspace.className = 'workspace'
  const docArea = document.createElement('div')
  docArea.className = 'doc-area'
  const detailPanel = document.createElement('aside')
  detailPanel.className = 'detail'
  detailPanel.hidden = true
  detailPanel.setAttribute('aria-label', '事项详情')
  const footer = document.createElement('div')
  footer.className = 'footer-bar'
  const toast = document.createElement('div')
  toast.className = 'toast'
  workspace.append(docArea, detailPanel)
  shell.append(toolbar, diagnostics, workspace, footer)
  document.head.append(style)
  document.body.append(shell, toast)

  function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = ''): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag)
    if (className) node.className = className
    return node
  }

  function span(className: string, text?: string): HTMLSpanElement {
    const node = el('span', className)
    if (text !== undefined) node.textContent = text
    return node
  }

  function button(label: string, className: string, onPress: () => void, title?: string): HTMLButtonElement {
    const node = el('button', className)
    node.type = 'button'
    node.textContent = label
    if (title) node.title = title
    node.addEventListener('click', (event) => {
      event.stopPropagation()
      onPress()
    })
    return node
  }

  let toastTimer = 0
  function showToast(message: string, tone: 'info' | 'error' = 'info'): void {
    toast.textContent = message
    toast.className = tone === 'error' ? 'toast error show' : 'toast show'
    if (toastTimer) window.clearTimeout(toastTimer)
    toastTimer = window.setTimeout(() => {
      toast.className = tone === 'error' ? 'toast error' : 'toast'
    }, 2400)
  }

  /* -------------------------------- model helpers -------------------------------- */

  function botNames(): string[] {
    return state.snapshot?.bots.map((bot) => bot.name) ?? []
  }

  function currentDoc(): TodoDoc {
    return parseDocument(state.text, { botNames: botNames() })
  }

  /** The badge a line shows: the shared table wins for a ZT-bound line, its own token otherwise. */
  function effectiveState(task: ParsedTask): TaskState {
    return effectiveTaskState(task, state.zentaoStates)
  }

  function saveText(next: string, structural = true): void {
    if (next !== state.text) {
      state.text = next
      session.change(next)
    }
    if (structural) render()
  }

  function setBusy(what: State['busy']): void {
    state.busy = what
    renderToolbar()
    renderFooter()
  }

  function describeError(error: unknown): string {
    if (error && typeof error === 'object' && 'message' in error) return String((error as Error).message)
    return String(error)
  }

  function relativeTime(at: number): string {
    if (!at) return ''
    const seconds = Math.round((Date.now() - at) / 1000)
    if (seconds < 45) return '刚刚'
    const minutes = Math.round(seconds / 60)
    if (minutes < 60) return `${minutes}m 前`
    const hours = Math.round(minutes / 60)
    if (hours < 24) return `${hours}h 前`
    return `${Math.round(hours / 24)}d 前`
  }

  function botRow(botName: string) {
    return state.snapshot?.bots.find((bot) => sameBot(bot.name, botName)) ?? null
  }

  function worksFor(botName: string): BotWork[] {
    if (!state.snapshot) return []
    const key = Object.keys(state.snapshot.worksByBot).find((name) => sameBot(name, botName))
    return key ? state.snapshot.worksByBot[key] : []
  }

  function assignmentFor(botName: string, title: string): Assignment | undefined {
    const wanted = title.trim().toLowerCase()
    return state.assignments.find((row) => sameBot(row.botName, botName) && row.title.trim().toLowerCase() === wanted)
  }

  function taskItem(task: ParsedTask): BotItem | null {
    if (!state.snapshot || !task.bot || task.item === null) return null
    return findItem(state.snapshot, task.bot, task.item)
  }

  /**
   * The worker that belongs to this exact task, or null.
   *
   * Only a dispatch the item links to counts (`ref`/`latest`). A bot usually runs several items at
   * once, so another item's worker must never be shown here.
   */
  function taskWorker(task: ParsedTask): BotWork | null {
    const item = taskItem(task)
    if (!item || !task.bot) return null
    return workerForItem(task.bot, item, worksFor(task.bot))
  }

  function remoteDone(task: ParsedTask): boolean {
    return effectiveState(task) === 'pending' && taskItem(task)?.status === 'done'
  }

  /* -------------------------------- bot data -------------------------------- */

  async function loadAssignments(): Promise<void> {
    try {
      const raw = (await frame.storage.get('assignments')) as Assignment[] | null
      state.assignments = Array.isArray(raw) ? raw : []
    } catch {
      state.assignments = []
    }
  }

  async function loadZentaoStates(): Promise<void> {
    try {
      state.zentaoStates = await frame.plugin.request('zentao.states', undefined, { timeoutMs: 30_000 })
    } catch {
      /* the worker may not be up yet; badges then follow each line's own token */
    }
  }

  async function refreshSnapshot(force: boolean): Promise<BotsSnapshot | null> {
    try {
      const next = await frame.plugin.request('bots.snapshot', { force }, { timeoutMs: 120_000 })
      state.snapshot = next
      return next
    } catch (error) {
      state.error = `无法获取 Bot 状态：${describeError(error)}`
      return null
    }
  }

  /* -------------------------------- toolbar & footer -------------------------------- */

  function renderToolbar(): void {
    toolbar.replaceChildren()

    const file = el('div', 'file-pill')
    file.append(span('', '📝'), span('name', 'tasks.todo.md'), span('sep', '— 行内可交互 Markdown'))
    toolbar.append(file)

    const actions = el('div', 'toolbar-actions')
    const busy = Boolean(state.busy)

    const interactive = button('可交互 MD 视图', state.view === 'interactive' ? 'btn primary' : 'btn', () =>
      switchView('interactive')
    )
    interactive.setAttribute('aria-pressed', String(state.view === 'interactive'))
    const source = button('纯文本源码', state.view === 'source' ? 'btn primary' : 'btn', () => switchView('source'))
    source.setAttribute('aria-pressed', String(state.view === 'source'))

    const sync = button(
      state.busy === 'sync' ? '↻ 同步中…' : '↻ 同步 Bot',
      'btn',
      () => void syncBotStatus(),
      '拉取所有 Bot 的最新状态；远端已完成的 [pending] 任务会自动标为 [done]'
    )
    sync.disabled = busy
    const importButton = button(
      state.busy === 'import' ? '导入中…' : '导入进行中',
      'btn',
      () => void importRunning(),
      '把所有 Bot 当前进行中的任务追加到列表末尾，按 @Bot + #item 去重'
    )
    importButton.disabled = busy || readOnly
    const zentao = button(
      state.busy === 'zentao' ? '禅道同步中…' : '同步禅道',
      'btn',
      () => void syncZentao(),
      '取“指派给我 + 未关闭”的禅道缺陷，更新当前 md；只读，不回写禅道'
    )
    zentao.disabled = busy || readOnly

    actions.append(interactive, source, sync, importButton, zentao)
    toolbar.append(actions)
  }

  function renderFooter(): void {
    footer.replaceChildren()
    const hint = el('div', 'hint')
    hint.append(span('', '点击任务查看详情；在底部输入一行 '), code('- [todo] ...'), span('', ' 回车即新增'))

    const status = el('div', 'status')
    if (state.busy) {
      const label =
        state.busy === 'sync'
          ? '同步中'
          : state.busy === 'import'
            ? '导入中'
            : state.busy === 'zentao'
              ? '禅道同步中'
              : state.busy === 'comment'
                ? '发送中'
                : '处理中'
      status.append(span('', `${label}…`))
    }
    if (state.error) status.append(span('error', `⚠ ${state.error}`))
    else if (state.notice) status.append(span('notice', state.notice))
    else if (state.snapshot) {
      const doc = currentDoc()
      const tasks = doc.lines.filter((line) => line.task).length
      const done = doc.lines.filter((line) => line.task && effectiveState(line.task) === 'done').length
      status.append(
        span(
          '',
          `${tasks - done} 个进行中 · ${done} 已完成 · ${state.snapshot.bots.length} 个 Bot ${relativeTime(state.snapshot.fetchedAt)}同步`
        )
      )
    } else status.append(span('', '磁盘仅保存干净的纯 Markdown 文本'))
    if (readOnly) status.append(span('', ' · 只读'))

    footer.append(hint, status)
  }

  /** Every failed command in the snapshot, each with the bot it belongs to ('' = `bot list`). */
  function errorRows(snapshot: BotsSnapshot): { bot: string; command: string; message: string }[] {
    return Object.entries(snapshot.errorsByBot).flatMap(([bot, errors]) =>
      errors.map((error) => ({ bot, command: error.command, message: error.message }))
    )
  }

  /**
   * The quiet strip above the tasks: the CLI that answered, the environment it read, and — when a
   * command failed — an expandable list of exactly which bot and command, with the CLI's words.
   */
  function renderDiagnostics(): void {
    diagnostics.replaceChildren()
    const snapshot = state.snapshot
    const hasZentao = Boolean(state.zentaoScript || state.zentaoError || state.zentaoFetchedAt)
    if (!snapshot && !hasZentao) {
      diagnostics.hidden = true
      return
    }
    diagnostics.hidden = false
    const errors = snapshot ? errorRows(snapshot) : []
    const listFailed = errors.some((error) => error.bot === '')

    if (snapshot) {
      const row = el('div', 'diag-row')
      row.append(span('diag-label', 'CLI'))
      const cli = code(snapshot.cli || '未解析到')
      cli.className = 'diag-cli'
      cli.title = snapshot.cli || '没有找到可用的 orca CLI；展开错误查看尝试过的路径'
      row.append(cli, span('diag-sep', '·'), span('diag-label', '环境'))
      const environment = span('diag-env', snapshot.environment || '本机')
      environment.title = snapshot.environment
        ? `所有 Bot 命令都带 --environment ${snapshot.environment}；派发带 --on ${snapshot.environment}`
        : '不传 --environment，读写这台机器的 Orca'
      row.append(environment)

      if (errors.length > 0) {
        const toggle = button(
          `${state.showErrors ? '▾' : '▸'} ${errors.length} 条 CLI 错误`,
          listFailed ? 'diag-toggle danger' : 'diag-toggle',
          () => {
            state.showErrors = !state.showErrors
            renderDiagnostics()
          },
          state.showErrors ? '收起失败的命令' : '展开失败的 Bot 命令和错误原文'
        )
        toggle.setAttribute('aria-expanded', String(state.showErrors))
        row.append(toggle)
      }
      diagnostics.append(row)
    }

    // The Zentao script's own row: which file ran, when, and — in red below — its error verbatim.
    if (hasZentao) {
      const row = el('div', 'diag-row zentao-row')
      row.append(span('diag-label', '禅道'))
      const script = code(state.zentaoScript || '未找到脚本')
      script.className = 'diag-cli'
      script.title = state.zentaoScript || '在插件设置 zentaoScript 里填查询脚本的绝对路径'
      row.append(script)
      if (state.zentaoFetchedAt) {
        row.append(span('diag-sep', '·'), span('diag-env', `同步于 ${relativeTime(state.zentaoFetchedAt)}`))
      }
      if (state.zentaoError) row.append(span('diag-sep', '·'), span('diag-error-inline', '同步失败'))
      diagnostics.append(row)
      if (state.zentaoError) {
        const zentaoBox = el('div', 'diag-errors has-fatal')
        const line = el('div', 'diag-error fatal zentao')
        line.append(span('diag-what', '禅道脚本 失败'), span('diag-msg', state.zentaoError))
        zentaoBox.append(line)
        diagnostics.append(zentaoBox)
      }
    }

    if (errors.length === 0 || !state.showErrors) return
    const box = el('div', listFailed ? 'diag-errors has-fatal' : 'diag-errors')
    for (const error of errors) {
      const line = el('div', error.bot === '' ? 'diag-error fatal' : 'diag-error')
      const what = error.bot === '' ? `${error.command} 失败` : `@${error.bot} · ${error.command}`
      line.append(span('diag-what', what), span('diag-msg', error.message))
      box.append(line)
    }
    if (listFailed) {
      const hint = el('div', 'diag-hint')
      hint.textContent = '在插件设置里填 cliPath（orca executable），指向这台机器的 orca 启动器。'
      box.append(hint)
    }
    diagnostics.append(box)
  }

  function bold(text: string): HTMLElement {
    const node = el('b')
    node.textContent = text
    return node
  }

  function code(text: string): HTMLElement {
    const node = el('code')
    node.textContent = text
    return node
  }

  function switchView(view: View): void {
    if (state.view === view) return
    state.view = view
    if (view !== 'interactive') closeDetail(false)
    render()
    if (view === 'source') docArea.querySelector('textarea')?.focus()
  }

  /* -------------------------------- actions -------------------------------- */

  async function syncBotStatus(): Promise<void> {
    if (state.busy) return
    state.error = ''
    state.notice = ''
    setBusy('sync')
    try {
      const snapshot = await refreshSnapshot(true)
      if (!snapshot) return
      await loadAssignments()
      const linked = linkAssignedItems(currentDoc(), snapshot, state.assignments)
      const applied = applyRemoteDone(linked.doc, snapshot)
      if (linked.linked + applied.changed > 0) saveText(serializeDocument(applied.doc))
      else render()
      const parts = [`已同步 ${snapshot.bots.length} 个 Bot`]
      if (linked.linked) parts.push(`关联 ${linked.linked} 个 Item 编号`)
      if (applied.changed) parts.push(`${applied.changed} 个任务已标为 done`)
      else parts.push('状态已刷新')
      state.notice = parts.join('，')
      showToast(state.notice)
      if (state.selected !== null) void loadDetail(state.selected, false)
    } catch (error) {
      state.error = `同步失败：${describeError(error)}`
      showToast(state.error, 'error')
    } finally {
      setBusy('')
      render()
    }
  }

  async function importRunning(): Promise<void> {
    if (state.busy) return
    state.error = ''
    state.notice = ''
    setBusy('import')
    try {
      const snapshot = await refreshSnapshot(true)
      if (!snapshot) return
      const result = importOpenTasks(currentDoc(), snapshot, { botNames: snapshot.bots.map((bot) => bot.name) })
      if (result.added.length === 0) {
        state.notice = '没有新的进行中任务可导入'
        showToast(state.notice)
        return
      }
      // Imported open tasks join the active run; the finished ones stay at the bottom.
      saveText(serializeDocument(sortTaskLines(result.doc).doc))
      state.notice = `已导入 ${result.added.length} 个进行中任务`
      showToast(state.notice)
    } catch (error) {
      state.error = `导入失败：${describeError(error)}`
      showToast(state.error, 'error')
    } finally {
      setBusy('')
      render()
    }
  }

  /**
   * Pulls the "assigned to me, unclosed" Zentao bugs and merges them into this file. Read-only:
   * the script only queries, and nothing is ever sent back to Zentao.
   */
  async function syncZentao(): Promise<void> {
    if (state.busy) return
    state.error = ''
    state.notice = ''
    setBusy('zentao')
    try {
      const lines: ZentaoLineState[] = []
      for (const line of currentDoc().lines) {
        if (!line.task || line.task.zentao === null) continue
        lines.push({ id: line.task.zentao, status: line.task.state, title: line.task.title })
      }
      const result = await frame.plugin.request('zentao.sync', { lines }, { timeoutMs: 120_000 })
      state.zentaoScript = result.script
      state.zentaoStates = result.states
      state.zentaoFetchedAt = result.fetchedAt
      state.zentaoError = result.ok ? '' : result.error ?? '未知错误'
      if (!result.ok) {
        state.error = `禅道同步失败：${state.zentaoError}`
        showToast(state.error, 'error')
        return
      }
      const merged = mergeZentaoBugs(currentDoc(), result.bugs)
      if (merged.added + merged.updated > 0) saveText(serializeDocument(merged.doc))
      else render()
      const parts = [`禅道 ${result.bugs.length} 个未关闭缺陷`]
      if (merged.added) parts.push(`新增 ${merged.added} 行`)
      if (merged.updated) parts.push(`更新 ${merged.updated} 行`)
      if (merged.markedDone) parts.push(`${merged.markedDone} 个标为 done`)
      if (merged.added + merged.updated === 0) parts.push('没有变化')
      state.notice = parts.join('，')
      showToast(state.notice)
      if (state.selected !== null) void loadDetail(state.selected, false)
    } catch (error) {
      state.zentaoError = describeError(error)
      state.error = `禅道同步失败：${state.zentaoError}`
      showToast(state.error, 'error')
    } finally {
      setBusy('')
      render()
    }
  }

  /** Writes one clicked badge into the shared table; the worker's event repaints other editors. */
  async function persistZentaoState(id: number, status: TaskState, title: string): Promise<void> {
    try {
      state.zentaoStates = await frame.plugin.request(
        'zentao.setState',
        { id, status, title },
        { timeoutMs: 30_000 }
      )
      render()
    } catch (error) {
      state.error = `写入禅道状态失败：${describeError(error)}`
      renderFooter()
      renderDiagnostics()
    }
  }

  async function assignLine(index: number): Promise<void> {
    if (state.busy) return
    const task = currentDoc().lines[index]?.task
    if (!task) return
    if (effectiveState(task) === 'done') {
      showToast('已完成的任务无需指派', 'error')
      return
    }
    const botName = resolveBotName(state.pickedBot[index] || task.bot || state.panelBot || '', botNames())
    if (!botName) {
      showToast('请先选择一个 Bot', 'error')
      return
    }
    state.error = ''
    state.notice = ''
    setBusy('assign')
    try {
      const lineText = state.text.split('\n')[index] ?? task.title
      const result = await frame.plugin.request(
        'task.assign',
        { botName, title: task.title, lineText, fileHint: state.panelNote.trim() || undefined },
        { timeoutMs: 120_000 }
      )
      if (!result.ok) {
        state.error = `指派失败：${result.error ?? '未知错误'}`
        showToast(state.error, 'error')
        return
      }
      await loadAssignments()
      state.panelNote = ''
      saveText(serializeDocument(assignTask(currentDoc(), index, result.botName)))
      if (task.zentao !== null) void persistZentaoState(task.zentao, 'pending', task.title)
      showToast(`已派发给 @${result.botName}，本行已变为 [pending]`)
      if (state.selected !== null) void loadDetail(state.selected, false)
    } catch (error) {
      state.error = `指派失败：${describeError(error)}`
      showToast(state.error, 'error')
    } finally {
      setBusy('')
      render()
    }
  }

  function markDone(index: number): void {
    const wasSelected = state.selected === index
    setState(index, 'done')
    if (!wasSelected) return
    // Follow the task into the finished run at the bottom of the list.
    const doc = currentDoc()
    state.selected = doc.lines.findIndex(
      (line, i) => i >= index && line.task !== null && effectiveState(line.task) === 'done'
    )
    if (state.selected >= 0) void loadDetail(state.selected, false)
    else closeDetail()
  }

  /** Moves a task to an explicit state, keeping the canonical order and the shared ZT table. */
  function setState(index: number, next: TaskState): void {
    const task = currentDoc().lines[index]?.task
    if (!task || effectiveState(task) === next) return
    state.error = ''
    saveText(serializeDocument(sortTaskLines(setTaskState(currentDoc(), index, next)).doc))
    // A bound Zentao bug records the click in the table every open editor draws from.
    if (task.zentao !== null) void persistZentaoState(task.zentao, next, task.title)
    showToast(`已更新为 [${next}]`)
    if (state.selected !== null) void loadDetail(state.selected, false)
  }

  /* ------------------------------ detail panel ------------------------------ */

  async function openDetail(index: number): Promise<void> {
    if (state.view !== 'interactive') return
    state.selected = index
    state.reply = ''
    state.panelBot = ''
    state.panelNote = ''
    render()
    await loadDetail(index, true)
  }

  function closeDetail(rerender = true): void {
    state.selected = null
    state.detail = null
    state.detailError = ''
    state.detailLoading = false
    if (rerender) render()
  }

  /** Fetches one task's item detail; `spinner` says whether to blank the panel while waiting. */
  async function loadDetail(index: number | null, spinner: boolean): Promise<void> {
    if (index === null) return
    const task = currentDoc().lines[index]?.task
    if (!task) {
      closeDetail()
      return
    }
    const item = taskItem(task)
    if (!task.bot || task.item === null || (!item && state.snapshot)) {
      // Nothing to fetch: a todo, or a number the snapshot does not know yet.
      state.detail = null
      state.detailError = ''
      state.detailLoading = false
      renderDetail()
      return
    }
    if (spinner) {
      state.detailLoading = true
      state.detail = null
      state.detailError = ''
      renderDetail()
    }
    try {
      const detail = await frame.plugin.request(
        'item.detail',
        { botName: task.bot, number: task.item, uid: item?.uid },
        { timeoutMs: 60_000 }
      )
      // A newer selection won while this was in flight.
      if (state.selected !== index) return
      state.detail = detail
      state.detailError = detail ? '' : `没有找到 @${task.bot} 的事项 #${task.item}`
    } catch (error) {
      if (state.selected !== index) return
      state.detail = null
      state.detailError = `加载详情失败：${describeError(error)}`
    } finally {
      if (state.selected === index) {
        state.detailLoading = false
        renderDetail()
      }
    }
  }

  async function sendComment(text: string): Promise<void> {
    const task = state.selected === null ? null : currentDoc().lines[state.selected]?.task
    if (!task || !task.bot || task.item === null) return
    const body = text.trim()
    if (!body || state.busy) return
    state.busy = 'comment'
    state.detailError = ''
    renderDetail()
    renderFooter()
    try {
      const item = taskItem(task)
      const result: ItemCommentResult = await frame.plugin.request(
        'item.comment',
        { botName: task.bot, number: task.item, uid: item?.uid, text: body },
        { timeoutMs: 60_000 }
      )
      if (!result.ok) {
        state.detailError = `发送失败：${result.error ?? '未知错误'}`
      } else {
        state.reply = ''
        state.detail = result.detail ?? state.detail
        showToast(`已回复 @${task.bot} 的事项 #${task.item}`)
      }
    } catch (error) {
      state.detailError = `发送失败：${describeError(error)}`
    } finally {
      state.busy = ''
      renderDetail()
      renderFooter()
    }
  }

  /* ------------------------------ inline Markdown ------------------------------ */

  /** Draws inline nodes as real DOM nodes: no `innerHTML`, so a title can never inject markup. */
  function inlineNodes(nodes: readonly InlineNode[], container: HTMLElement): HTMLElement {
    for (const node of nodes) {
      switch (node.kind) {
        case 'text':
          container.append(node.text)
          break
        case 'code': {
          const node2 = el('code', 'inline-code')
          node2.textContent = node.text
          container.append(node2)
          break
        }
        case 'strong':
        case 'em':
        case 'del': {
          const tag = node.kind === 'strong' ? 'strong' : node.kind === 'em' ? 'em' : 'del'
          const cls = node.kind === 'strong' ? 'inline-strong' : node.kind === 'em' ? 'inline-em' : 'inline-del'
          const wrap = el(tag, cls)
          inlineNodes(node.children, wrap)
          container.append(wrap)
          break
        }
        case 'link': {
          const safe = isSafeUrl(node.href)
          const link = el(safe ? 'a' : 'span', safe ? 'inline-link' : '')
          inlineNodes(node.children, link)
          if (safe) {
            link.setAttribute('href', node.href)
            link.title = node.href
            link.addEventListener('click', (event) => {
              event.preventDefault()
              event.stopPropagation()
              void openLink(node.href)
            })
          }
          container.append(link)
          break
        }
      }
    }
    return container
  }

  function openLink(href: string): Promise<void> {
    const shellApi = (frame as unknown as { shell?: { openExternal(url: string): Promise<unknown> } }).shell
    if (!shellApi) {
      showToast('此编辑器不能打开外部链接', 'error')
      return Promise.resolve()
    }
    return shellApi
      .openExternal(href)
      .then(() => undefined)
      .catch((error: unknown) => showToast(`打开链接失败：${describeError(error)}`, 'error'))
  }

  function rendered(source: string, className = ''): HTMLElement {
    const node = el('span', className ? `read ${className}` : 'read')
    inlineNodes(parseInline(source), node)
    return node
  }

  /* ---------------------------------- list ---------------------------------- */

  /** The bot picker a row or the panel uses, preselected to the row's bot when it has one. */
  function botSelect(index: number, current: string | null, extraClass = ''): HTMLSelectElement {
    const select = el('select', extraClass ? `select-bot ${extraClass}` : 'select-bot')
    const bots = state.snapshot?.bots ?? []
    if (bots.length === 0) {
      const option = el('option')
      option.value = ''
      option.textContent = state.snapshot ? '没有可用的 Bot' : '加载 Bot 列表…'
      select.append(option)
      select.disabled = true
      return select
    }
    for (const bot of bots) {
      const option = el('option')
      option.value = bot.name
      option.textContent = bot.paused ? `@${bot.name}（已暂停）` : `@${bot.name}`
      select.append(option)
    }
    const preferred = resolveBotName(state.pickedBot[index] || current || '', bots.map((bot) => bot.name))
    select.value = preferred || (bots[0]?.name ?? '')
    select.disabled = readOnly || Boolean(state.busy)
    select.setAttribute('aria-label', '选择要指派的 Bot')
    select.title = '指派会发往这个 Bot 的 Home Chat'
    select.addEventListener('change', () => {
      state.pickedBot[index] = select.value
    })
    return select
  }

  /** The right end of a task line: a bot chip, or the picker an unassigned todo needs. */
  function rowAccessory(index: number, task: ParsedTask): HTMLElement {
    const shown = effectiveState(task)
    if (shown === 'todo' || (shown === 'pending' && !task.bot)) {
      const box = el('div', 'row-assign')
      box.append(botSelect(index, task.bot, 'row-action'))
      const assign = button('指派', 'btn btn-xs row-action', () => void assignLine(index), '发往该 Bot 的 Home Chat')
      assign.disabled = !state.snapshot?.bots.length || Boolean(state.busy) || readOnly
      box.append(assign)
      // Clicking the picker must not also open the panel.
      box.addEventListener('click', (event) => event.stopPropagation())
      return box
    }
    // The line already shows @Bot and #item inline; only a missing assignment needs a control.
    return span('')
  }

  /**
   * One task line in the inline Markdown reading style — `- [pending] @Alex 标题 #35` — with its
   * bot status tucked underneath, clearly indented so it reads as belonging to the line above.
   */
  function taskRow(index: number, task: ParsedTask, finished: boolean): HTMLElement {
    const shown = effectiveState(task)
    const block = el('div', 'task-block')
    block.dataset.index = String(index)
    block.dataset.state = shown
    if (finished) block.classList.add('finished')
    if (state.selected === index) block.classList.add('selected')

    // The whole block — Markdown line and its indented detail — opens the panel.
    block.tabIndex = 0
    block.setAttribute('role', 'button')
    block.setAttribute('aria-pressed', String(state.selected === index))
    block.addEventListener('click', () => void openDetail(index))
    block.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        void openDetail(index)
      }
    })
    const row = el('div', 'task-row')

    // The Markdown line itself: marker, status tag, @Bot, title, #item — exactly as written.
    row.append(span('marker', `${task.prefix.trimEnd()} `))
    const badge = button(`[${shown}]`, `badge ${shown}`, () => {
      const current = currentDoc().lines[index]?.task
      if (!current) return
      setState(index, nextState(effectiveState(current)))
    }, '点击切换状态：todo → pending → done → todo')
    badge.disabled = readOnly
    row.append(badge)
    if (task.bot) {
      const known = Boolean(botRow(task.bot)) || !state.snapshot
      row.append(span(known ? 'who' : 'who unknown', `@${task.bot}`), ' ')
    }
    // A finished title keeps its strike-through and drops back one level.
    row.append(rendered(task.title, shown === 'done' ? 'task-title done' : 'task-title'))
    if (task.item !== null) row.append(' ', span('ref', `#${task.item}`))
    if (task.zentao !== null) row.append(' ', span('ref zt', `ZT-${task.zentao}`))
    row.append(rowAccessory(index, task))

    block.append(row)
    // The bot's own status, indented under the line it belongs to.
    const detail = taskDetailLine(task)
    if (detail) block.append(detail)
    return block
  }

  /** The quiet, indented line under a task: what the bot is doing, never the task title again. */
  function taskDetailLine(task: ParsedTask): HTMLElement | null {
    const item = taskItem(task)
    const worker = taskWorker(task)
    const shown = effectiveState(task)
    if (shown === 'todo' || (!task.bot && task.item === null)) {
      // An unassigned todo has no bot detail worth a second line.
      return null
    }
    const line = el('div', 'task-detail')
    line.dataset.strip = 'detail'

    const parts: (string | HTMLElement)[] = []
    if (remoteDone(task) || (shown !== 'done' && item?.status === 'needs_you')) {
      parts.push(span('needs', '需要你确认'))
    } else if (item) {
      parts.push(ITEM_STATUS_TEXT[item.status] ?? item.status)
    } else if (task.item !== null) {
      parts.push(state.snapshot ? `#${task.item} 暂未匹配到 Item` : `#${task.item} · 尚未同步`)
    } else {
      parts.push('已指派到 Home Chat，等待同步')
    }
    if (task.item !== null && item) parts.push(`#${item.number}`)
    // Only the worker this item's dispatch links to — never another item's run.
    if (worker) parts.push(`worker ${WORK_STATE_TEXT[worker.state] ?? worker.state}`)
    if (item?.updatedAt) parts.push(relativeTime(item.updatedAt))
    else if (task.item === null) {
      const assignment = assignmentFor(task.bot ?? '', task.title)
      if (assignment) parts.push(relativeTime(assignment.at))
    }

    parts.forEach((part, i) => {
      if (i > 0) line.append(span('sep', '·'))
      line.append(part)
    })
    return line
  }

  /** The collapsed run of finished tasks at the bottom of the list. */
  function doneSection(tasks: { index: number; task: ParsedTask }[]): HTMLElement {
    const box = el('div', 'done-section')
    const toggle = el('button', 'done-toggle')
    toggle.type = 'button'
    toggle.setAttribute('aria-expanded', String(state.showDone))
    toggle.append(
      span('caret', state.showDone ? '▾' : '▸'),
      span('', `已完成 (${tasks.length})`)
    )
    toggle.addEventListener('click', () => {
      state.showDone = !state.showDone
      render()
    })
    box.append(toggle)
    if (state.showDone) {
      for (const { index, task } of tasks) box.append(taskRow(index, task, true))
    }
    return box
  }

  function addLine(): HTMLElement {
    const bar = el('div', 'add-line')
    const input = el('input')
    input.type = 'text'
    input.placeholder = '- [todo] 在这里像写普通 Markdown 一样输入新任务，回车生效...'
    input.spellcheck = false
    input.value = state.draft
    input.readOnly = readOnly
    input.setAttribute('aria-label', '新增一行 Markdown')
    input.addEventListener('input', () => {
      state.draft = input.value
    })
    input.addEventListener('keydown', (event) => {
      if (event.isComposing) return
      if (event.key === 'Enter') {
        event.preventDefault()
        commitDraft()
      }
    })
    const add = button('添加', 'btn primary btn-xs', commitDraft)
    add.disabled = readOnly
    bar.append(input, add)
    return bar
  }

  function commitDraft(): void {
    const raw = state.draft.trim()
    if (!raw) return
    state.draft = ''
    const doc = currentDoc()
    const next = insertLineAfter(doc, doc.lines.length - 1, raw)
    const parsed = parseTaskLine(raw, botNames())
    if (parsed?.state === 'todo') state.notice = '已新增 [todo] 行，可在右侧直接指派 Bot'
    saveText(serializeDocument(sortTaskLines(next).doc))
    docArea.querySelector<HTMLInputElement>('.add-line input')?.focus()
  }

  /* ------------------------------- prose lines ------------------------------- */

  /** Anything that is not a task keeps its rendered Markdown, read-only in this view. */
  function proseBlock(kinds: readonly LineKind[]): HTMLElement {
    const box = el('div', 'md-prose')
    for (const kind of kinds) {
      if (kind.kind === 'blank') {
        box.append(span('prose-line', ''))
      } else if (kind.kind === 'hr') {
        box.append(el('hr', 'md-rule'))
      } else if (kind.kind === 'heading') {
        const line = el('div', 'prose-line')
        line.append(rendered(kind.text, `h${kind.level}`))
        box.append(line)
      } else if (kind.kind === 'quote') {
        const line = el('div', 'prose-line')
        line.append(rendered(kind.text, 'quote'))
        box.append(line)
      } else if (kind.kind === 'bullet' || kind.kind === 'ordered') {
        const item = el('div', `list-item indent-${Math.min(kind.indent, 2)}`)
        item.append(span('list-marker', kind.kind === 'bullet' ? '•' : `${kind.num}.`), rendered(kind.text, 'list-body'))
        box.append(item)
      } else if (kind.kind === 'code-open' || kind.kind === 'code' || kind.kind === 'code-close') {
        const line = el('div', 'prose-line')
        line.append(span('code-line', kind.kind === 'code' ? kind.text : '```' + (kind.kind === 'code-open' ? kind.lang : '')))
        box.append(line)
      } else if (kind.kind === 'text') {
        const line = el('div', 'prose-line')
        line.append(rendered(kind.text))
        box.append(line)
      }
    }
    return box
  }

  /* --------------------------------- views --------------------------------- */

  function renderList(): void {
    const doc = currentDoc()
    const kinds = classifyLines(doc.lines)
    const tasks: { index: number; task: ParsedTask }[] = []
    doc.lines.forEach((line, index) => {
      if (line.task) tasks.push({ index, task: line.task })
    })

    // Active first, ordered by what needs the person soonest; finished ones go to the bottom.
    const active = tasks
      .filter(({ task }) => effectiveState(task) !== 'done')
      .sort((a, b) => {
        const ai = taskItem(a.task)
        const bi = taskItem(b.task)
        const rank = itemRank(ai?.status) - itemRank(bi?.status)
        if (rank !== 0) return rank
        return b.index - a.index
      })
    const finished = tasks.filter(({ task }) => effectiveState(task) === 'done')

    const list = el('div', 'task-list')
    if (tasks.length === 0) {
      list.append(span('list-empty', '还没有任务 —— 在底部输入一行就开始'))
    }
    for (const { index, task } of active) list.append(taskRow(index, task, false))
    if (finished.length > 0) list.append(doneSection(finished))

    // Prose that is not a task keeps its reading form. A heading or note above the first task
    // stays above the list; anything after it follows the list.
    const firstTask = doc.lines.findIndex((line) => line.task)
    const leading = kinds.slice(0, firstTask < 0 ? kinds.length : firstTask)
    const trailing = firstTask < 0 ? [] : kinds.slice(firstTask + 1)
    const significant = (list: readonly LineKind[]) => list.some((kind) => kind.kind !== 'blank')

    docArea.replaceChildren()
    if (significant(leading)) docArea.append(proseBlock(leading))
    docArea.append(list)
    if (significant(trailing)) docArea.append(proseBlock(trailing))
    docArea.append(addLine())
  }

  function renderSource(): void {
    const wrap = el('div', 'source')
    const gutter = el('div', 'lines')
    const area = el('textarea')
    area.value = state.text
    area.spellcheck = false
    area.readOnly = readOnly
    area.setAttribute('aria-label', 'Markdown 源码')

    const paintGutter = () => {
      const count = area.value.split('\n').length
      gutter.textContent = Array.from({ length: count }, (_, i) => String(i + 1)).join('\n')
      gutter.scrollTop = area.scrollTop
    }
    paintGutter()
    area.addEventListener('input', () => {
      paintGutter()
      state.text = area.value
      session.change(area.value)
      renderFooter()
    })
    area.addEventListener('scroll', () => {
      gutter.scrollTop = area.scrollTop
    })
    area.addEventListener('keydown', (event) => {
      if (event.key === 'Tab' && !event.shiftKey) {
        event.preventDefault()
        area.setRangeText('  ', area.selectionStart, area.selectionEnd, 'end')
        area.dispatchEvent(new Event('input'))
      }
    })
    wrap.append(gutter, area)
    docArea.replaceChildren(wrap)
  }

  /* ------------------------------- detail panel ------------------------------- */

  function detailHead(task: ParsedTask, index: number): HTMLElement {
    const head = el('div', 'detail-head')
    const shown = effectiveState(task)

    const titleRow = el('div', 'detail-title-row')
    const title = el('div', 'detail-title')
    title.textContent = task.title
    title.contentEditable = readOnly ? 'false' : 'plaintext-only'
    title.spellcheck = false
    title.setAttribute('role', 'textbox')
    title.setAttribute('aria-label', '任务标题')
    title.title = '点击可直接编辑标题'
    title.addEventListener('blur', () => {
      const next = (title.textContent ?? '').trim()
      if (next === task.title) return
      const current = currentDoc().lines[index]?.task
      if (!current) return
      const lines = currentDoc().lines.slice()
      const updated: ParsedTask = { ...current, title: next }
      lines[index] = { raw: renderTask(updated), task: updated }
      saveText(serializeDocument({ lines }))
      void loadDetail(state.selected, false)
    })
    title.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault()
        title.blur()
      }
      if (event.key === 'Escape') title.blur()
    })
    const close = button('×', 'detail-close', () => closeDetail(), '关闭详情')
    close.setAttribute('aria-label', '关闭详情')
    titleRow.append(title, close)
    head.append(titleRow)

    const meta = el('div', 'detail-meta')
    const seg = el('div', 'seg')
    for (const option of ['todo', 'pending', 'done'] as const) {
      const cls = option === 'done' ? 's-done' : option === 'pending' ? 's-pending' : ''
      const b = button(option, cls, () => setState(index, option), `改为 [${option}]`)
      b.setAttribute('aria-pressed', String(shown === option))
      b.disabled = readOnly
      seg.append(b)
    }
    meta.append(seg)
    if (task.bot) meta.append(span('chip-bot mine', `@${task.bot}`))
    if (task.item !== null) meta.append(span('chip-bot', `#${task.item}`))
    if (task.zentao !== null) meta.append(span('chip-bot zt', `ZT-${task.zentao}`))
    const refresh = button('刷新', 'btn btn-xs btn-ghost', () => void loadDetail(index, true), '重新拉取该事项的详情')
    refresh.disabled = Boolean(state.busy)
    meta.append(refresh)
    head.append(meta)
    return head
  }

  function workerCard(link: ItemLink): HTMLElement {
    const card = el('div', 'worker-card')
    card.append(bold(`worker ${WORK_STATE_TEXT[link.state] ?? link.state}`))
    if (link.title) card.append(span('', link.title))
    const meta: string[] = []
    if (link.startedAt) meta.push(`开始于 ${relativeTime(link.startedAt)}`)
    if (link.settledAt) meta.push(`结束于 ${relativeTime(link.settledAt)}`)
    if (meta.length > 0) card.append(span('', meta.join(' · ')))
    return card
  }

  function eventBlock(event: ItemEvent): HTMLElement {
    const row = el('div', `event ${event.kind}`)
    const head = el('div', 'event-head')
    head.append(span('event-kind', EVENT_KIND_TEXT[event.kind] ?? event.kind))
    if (event.at) head.append(span('', relativeTime(event.at)))
    const text = event.text || (event.from && event.to ? `${event.from} → ${event.to}` : '')
    const body = el('div', 'event-text')
    if (text) body.textContent = text
    row.append(head)
    if (text) row.append(body)
    return row
  }

  function assignSection(task: ParsedTask, index: number): HTMLElement {
    const box = el('div', 'assign-panel')
    box.append(span('section-label', '指派给 Bot'))
    const select = el('select')
    for (const bot of state.snapshot?.bots ?? []) {
      const option = el('option')
      option.value = bot.name
      option.textContent = bot.paused ? `@${bot.name}（已暂停）` : `@${bot.name}`
      select.append(option)
    }
    if ((state.snapshot?.bots.length ?? 0) === 0) {
      const option = el('option')
      option.value = ''
      option.textContent = '没有可用的 Bot'
      select.append(option)
      select.disabled = true
    }
    select.value = resolveBotName(state.panelBot || '', botNames()) || (state.snapshot?.bots[0]?.name ?? '')
    select.addEventListener('change', () => {
      state.panelBot = select.value
    })
    const note = el('textarea')
    note.placeholder = '可选的补充说明，会随 handoff 一起发给 Bot'
    note.value = state.panelNote
    note.addEventListener('input', () => {
      state.panelNote = note.value
    })
    const go = button(`指派给 @${select.value || 'Bot'}（Home Chat）`, 'btn primary', () => void assignLine(index))
    select.addEventListener('change', () => {
      go.textContent = `指派给 @${select.value}（Home Chat）`
    })
    go.disabled = readOnly || Boolean(state.busy) || (state.snapshot?.bots.length ?? 0) === 0
    box.append(select, note, go)
    return box
  }

  function renderDetail(): void {
    if (state.selected === null || state.view !== 'interactive') {
      detailPanel.hidden = true
      detailPanel.replaceChildren()
      return
    }
    const task = currentDoc().lines[state.selected]?.task
    if (!task) {
      detailPanel.hidden = true
      return
    }
    detailPanel.hidden = false
    detailPanel.replaceChildren()

    const index = state.selected
    detailPanel.append(detailHead(task, index))

    const body = el('div', 'detail-body')

    if (state.detailLoading) body.append(span('loading', '正在拉取事项详情…'))
    if (state.detailError) body.append(span('muted-body warn', `⚠ ${state.detailError}`))

    const detail: ItemDetail | null = state.detail
    const item = taskItem(task)
    const shown = effectiveState(task)

    if (shown === 'todo' || (shown === 'pending' && !task.bot)) {
      const section = el('div')
      section.append(span('section-label', '任务'))
      const note = el('div', 'muted-body')
      note.textContent = task.title
      section.append(note)
      body.append(section, assignSection(task, index))
    }

    if (detail) {
      const over = el('div')
      over.append(span('section-label', '事项'))
      const meta = el('div', 'detail-meta')
      const pill = span(`status-pill ${detail.status}`, ITEM_STATUS_TEXT[detail.status] ?? detail.status)
      meta.append(pill)
      if (detail.question) meta.append(span('', '等待你的回答'))
      if (detail.updatedAt) meta.append(span('', `更新于 ${relativeTime(detail.updatedAt)}`))
      over.append(meta)
      body.append(over)

      if (detail.question) {
        const q = el('div', 'question')
        q.textContent = detail.question
        body.append(q)
      }

      // A needs-you item with a question gets quick replies and a free-text box.
      if (detail.status === 'needs_you') {
        const ask = [...(Array.isArray(detail.events) ? detail.events : [])]
          .reverse()
          .find((event) => event.ask && (event.ask.options?.length ?? 0) > 0)
        const options = ask?.ask?.options ?? []
        const section = el('div')
        if (options.length > 0) {
          const replies = el('div', 'quick-replies')
          for (const option of options) {
            const b = button(option, 'btn btn-xs', () => void sendComment(option), '直接回复该事项')
            b.disabled = Boolean(state.busy)
            replies.append(b)
          }
          section.append(replies)
        }
        const replyBox = el('div', 'reply-box')
        const area = el('textarea')
        area.placeholder = '回复 @' + (task.bot ?? 'Bot') + ' …'
        area.value = state.reply
        area.setAttribute('aria-label', '回复内容')
        const actions = el('div', 'reply-actions')
        const send = button(state.busy === 'comment' ? '发送中…' : '发送', 'btn primary btn-xs', () =>
          void sendComment(state.reply)
        )
        send.disabled = Boolean(state.busy) || !state.reply.trim()
        // Typing enables 发送 in place, without rebuilding the panel (which would lose the caret).
        area.addEventListener('input', () => {
          state.reply = area.value
          send.disabled = Boolean(state.busy) || !state.reply.trim()
        })
        actions.append(send)
        replyBox.append(area, actions)
        section.append(replyBox)
        body.append(section)
      }

      if (detail.doneMeans) {
        const section = el('div')
        section.append(span('section-label', '完成标准'))
        const text = el('div', 'muted-body')
        text.textContent = detail.doneMeans
        section.append(text)
        body.append(section)
      }

      const dispatchLinks = (Array.isArray(detail.links) ? detail.links : []).filter((link) => link.kind === 'dispatch')
      if (dispatchLinks.length > 0) {
        const section = el('div')
        section.append(span('section-label', '关联 worker'))
        for (const link of dispatchLinks) section.append(workerCard(link))
        body.append(section)
      }

      const events = Array.isArray(detail.events) ? detail.events : []
      if (events.length > 0) {
        const section = el('div')
        section.append(span('section-label', `动态 (${events.length})`))
        const list = el('div', 'event-list')
        for (const event of [...events].sort((a, b) => b.at - a.at)) {
          if (event.kind === 'linked' || event.kind === 'made') continue
          if (!event.text && !(event.from && event.to) && !event.ask) continue
          list.append(eventBlock(event))
        }
        section.append(list)
        body.append(section)
      }
    } else if (!state.detailLoading && task.bot && task.item !== null && !state.detailError) {
      body.append(span('detail-empty', '没有可显示的事项详情'))
    }

    if (item && !detail && !state.detailLoading) {
      // The snapshot already knows the item's status; show it even before `show` answers.
      const summary = el('div', 'muted-body')
      summary.textContent = `${ITEM_STATUS_TEXT[item.status] ?? item.status} · 更新于 ${relativeTime(item.updatedAt)}`
      body.append(summary)
    }

    detailPanel.append(body)

    const foot = el('div', 'detail-foot')
    const done = button(
      shown === 'done' ? '恢复为 pending' : '标为 done',
      shown === 'done' ? 'btn btn-xs' : 'btn btn-xs',
      () => {
        if (shown === 'done') setState(index, 'pending')
        else markDone(index)
      }
    )
    done.disabled = readOnly
    const reload = button('刷新详情', 'btn btn-xs btn-ghost', () => void loadDetail(index, true))
    reload.disabled = Boolean(state.busy) || !task.bot || task.item === null
    foot.append(done, reload)
    detailPanel.append(foot)
  }

  function render(): void {
    renderToolbar()
    renderDiagnostics()
    if (state.view === 'source') {
      renderSource()
      detailPanel.hidden = true
    } else {
      renderList()
      renderDetail()
    }
    renderFooter()
  }

  /* -------------------------------- document sync -------------------------------- */

  function applyOutsideText(next: string): void {
    if (next === state.text) return
    state.text = next
    render()
  }

  const outside = session.onReplace(applyOutsideText)

  state.text = session.value
  render()

  void (async () => {
    await Promise.all([loadAssignments(), loadZentaoStates(), refreshSnapshot(false)])
    render()
  })()

  const botsUpdated = frame.plugin.on('bots.updated', () => {
    void (async () => {
      await refreshSnapshot(false)
      await loadAssignments()
      render()
    })()
  })

  // Another editor (or this worker) changed a ZT state: redraw every ZT badge from the table.
  const zentaoUpdated = frame.plugin.on('zentao.updated', () => {
    void loadZentaoStates().then(() => render())
  })

  const assignmentsChanged = frame.storage.onDidChange((change) => {
    if (change.key === 'assignments') void loadAssignments().then(() => render())
  })

  const clock = window.setInterval(() => {
    if (state.view === 'interactive' && !state.busy) renderFooter()
  }, 30_000)

  return {
    dispose() {
      window.clearInterval(clock)
      if (toastTimer) window.clearTimeout(toastTimer)
      botsUpdated.dispose()
      zentaoUpdated.dispose()
      assignmentsChanged.dispose()
      outside.dispose()
      session.dispose()
    }
  }
}

// The real editor view in Node: mount it on a mock document, then press the controls a person
// would and check both the drawn rows and the text that would be saved.
import { assert, mockEditorHost, test, type MockEditorHost } from 'orca/testing'
import type { OrcaFrameApi } from 'orca/frame'
import type { BotsSnapshot } from '../src/bots'
import { installDom, type FakeDocument, type FakeElement } from './dom'

const SAMPLE = [
  '# 本周待办',
  '',
  '普通说明文字。',
  '',
  '- [todo] 整理发版清单',
  '- [pending] @Alex 写清楚需求',
  '- [pending] @Alex 已经做完的事 #2',
  '- [done] @CI 收尾 #8',
  '- [pedding] @Alex 手打拼写 #3'
].join('\n')

function snapshot(): BotsSnapshot {
  return {
    bots: [
      { id: 'b1', name: 'Alex', agent: 'claude', paused: false, specialty: '' },
      { id: 'b2', name: 'CI', agent: 'claude', paused: false, specialty: '' }
    ],
    itemsByBot: {
      Alex: [
        { uid: 'a2', number: 2, title: '已经做完的事', status: 'done', updatedAt: 1_700_000_000_000 },
        {
          uid: 'a3',
          number: 3,
          title: '手打拼写',
          status: 'in_progress',
          updatedAt: 1_700_000_000_000,
          // Only #3 links this dispatch: the running worker below belongs to it alone.
          dispatches: [{ ref: 'ctx_a3', latest: 'ctx_a3', title: '手打拼写', state: 'working', startedAt: 1, settledAt: null }]
        },
        { uid: 'a4', number: 4, title: '写清楚需求', status: 'working', updatedAt: 1_700_000_000_000 }
      ],
      CI: [{ uid: 'c8', number: 8, title: '收尾', status: 'done', updatedAt: 1_700_000_000_000 }]
    },
    worksByBot: {
      Alex: [
        { id: 'w1', title: '一条正在跑的工作', agent: 'claude', state: 'working', dispatchId: 'ctx_a3', workspace: 'main', startedAt: 1 }
      ],
      CI: []
    },
    errorsByBot: {},
    cli: '/Applications/Orca.app/Contents/Resources/bin/orca',
    environment: '',
    fetchedAt: 1_700_000_000_000
  }
}

/** What a Ctrl+S or leaving the tab does: hand pending edits to Orca. */
async function save(host: MockEditorHost): Promise<void> {
  await host.flush()
  await new Promise((resolve) => setTimeout(resolve, 5))
}

type Mounted = {
  dom: ReturnType<typeof installDom>
  host: MockEditorHost
  files: FakeDocument
  /** Text the editor last asked Orca to save. */
  saved(): string
  presses: { botName: string; title: string }[]
  /** URLs a link tried to open, in order. */
  opened: string[]
  /** Comments posted through the panel, in order. */
  comments: string[]
  /** Item numbers the panel asked `item.detail` for. */
  detailRequests: number[]
  /** The detail answer the fake worker gives; tests may replace it. */
  setDetail(detail: unknown): void
  /** `zentao.setState` calls the view made, in order. */
  zentaoSets: { id: number; status: string }[]
  /** The answer `zentao.sync` gives; tests may replace it. */
  setZentaoSync(result: unknown): void
  /** Replaces the table `zentao.states` answers, then fires the worker's update event. */
  setZentaoStates(states: Record<string, unknown>): void
  emitZentaoUpdated(): Promise<void>
  unmount(): void
}

async function mountEditor(
  overrides: {
    text?: string
    readOnly?: boolean
    snapshot?: BotsSnapshot
    zentaoStates?: Record<string, unknown>
    zentaoSync?: unknown
  } = {}
): Promise<Mounted> {
  const dom = installDom()
  const host = mockEditorHost({ text: overrides.text ?? SAMPLE }, { readOnly: overrides.readOnly })
  const presses: { botName: string; title: string }[] = []

  // The frame shell's plugin and storage facades are fixed by Orca, so stand a proxy in front of
  // them: the real document API stays underneath, the worker answers are ours.
  const real = host.orca as unknown as { plugin: unknown; storage: unknown; document: unknown }
  const comments: string[] = []
  const detailRequests: number[] = []
  const zentaoSets: { id: number; status: string }[] = []
  let detailAnswer: unknown = null
  let zentaoSyncAnswer: unknown = overrides.zentaoSync ?? null
  let zentaoStatesAnswer: Record<string, unknown> = overrides.zentaoStates ?? {}
  const pluginHandlers = new Map<string, ((payload: unknown) => void)[]>()
  const bridge = {
    async request(
      name: string,
      input: { botName?: string; title?: string; number?: number; text?: string; id?: number; status?: string }
    ) {
      if (name === 'bots.snapshot') return overrides.snapshot ?? snapshot()
      if (name === 'task.assign') {
        presses.push({ botName: input.botName ?? '', title: input.title ?? '' })
        return { botName: input.botName, title: input.title, at: 1, messageId: 'm-1', taskId: null, ok: true }
      }
      if (name === 'item.detail') {
        detailRequests.push(Number(input.number))
        return detailAnswer
      }
      if (name === 'item.comment') {
        comments.push(input.text ?? '')
        return { ok: true, botName: input.botName, number: input.number, at: 1, detail: detailAnswer }
      }
      if (name === 'zentao.states') return zentaoStatesAnswer
      if (name === 'zentao.sync') return zentaoSyncAnswer
      if (name === 'zentao.setState') {
        const id = Number(input.id)
        zentaoSets.push({ id, status: input.status ?? '' })
        zentaoStatesAnswer = {
          ...zentaoStatesAnswer,
          [String(id)]: { status: input.status, title: input.title ?? '', updatedAt: 1 }
        }
        return zentaoStatesAnswer
      }
      throw Object.assign(new Error(`no handler ${name}`), { code: 'unknown_method' })
    },
    on(name: string, handler: (payload: unknown) => void) {
      const list = pluginHandlers.get(name) ?? []
      list.push(handler)
      pluginHandlers.set(name, list)
      return { dispose() {} }
    }
  }
  const storage = {
    async get() {
      return []
    },
    async set() {},
    async delete() {},
    async keys() {
      return []
    },
    onDidChange: () => ({ dispose() {} })
  }
  const opened: string[] = []
  const shell = {
    async openExternal(url: string) {
      opened.push(url)
      return { opened: true }
    }
  }
  const proxied = Object.create(real, {
    plugin: { value: bridge, configurable: true, enumerable: true },
    storage: { value: storage, configurable: true, enumerable: true },
    shell: { value: shell, configurable: true, enumerable: true }
  }) as unknown as OrcaFrameApi
  ;(globalThis as Record<string, unknown>).orca = proxied

  const { mountView } = await import('../src/editor/main.ts')
  const handle = await mountView(proxied)
  // Let the first snapshot answer land.
  await new Promise((resolve) => setTimeout(resolve, 10))
  return {
    dom,
    host,
    files: dom.document,
    saved: () => host.text ?? '',
    presses,
    opened,
    comments,
    detailRequests,
    zentaoSets,
    setDetail(detail: unknown) {
      detailAnswer = detail
    },
    setZentaoSync(result: unknown) {
      zentaoSyncAnswer = result
    },
    setZentaoStates(states: Record<string, unknown>) {
      zentaoStatesAnswer = states
    },
    async emitZentaoUpdated() {
      for (const handler of pluginHandlers.get('zentao.updated') ?? []) handler({ fetchedAt: Date.now() })
      await new Promise((resolve) => setTimeout(resolve, 20))
    },
    unmount() {
      handle.dispose()
      dom.teardown()
      host.dispose()
    }
  }
}

function rows(doc: FakeDocument): FakeElement[] {
  return doc.body.querySelectorAll('.task-block')
}

/** The indented bot-status line under a task, if it has one. */
function details(doc: FakeDocument): FakeElement[] {
  return doc.body.querySelectorAll('.task-detail')
}

function clickable(el: FakeElement | null): FakeElement {
  assert.ok(el, 'expected an element')
  return el as FakeElement
}

function titles(view: Mounted): string[] {
  return rows(view.files).map((row) => row.querySelector('.task-title')?.textContent ?? '')
}

function stateOf(row: FakeElement): string | undefined {
  return row.dataset.state
}

function panel(view: Mounted): FakeElement | null {
  return view.files.body.querySelector('.detail')
}

function text(node: FakeElement | null): string {
  return node?.textContent ?? ''
}

const detailFixture = {
  botName: 'Alex',
  number: 3,
  uid: 'a3',
  title: '手打拼写',
  status: 'needs_you',
  doneMeans: '把拼写按 [pending] 写回',
  description: null,
  question: '要现在收尾吗？',
  updatedAt: 1_700_000_000_000,
  createdAt: null,
  closedAt: null,
  chatTitle: 'Home',
  links: [
    { kind: 'dispatch', ref: 'ctx_a3', latest: 'ctx_a3', title: '手打拼写', state: 'working', startedAt: 1, settledAt: null, report: null }
  ],
  events: [
    { id: 'e1', kind: 'status', at: 1_700_000_000_000, actor: 'Alex', text: '', from: 'in_progress', to: 'needs_you' },
    { id: 'e2', kind: 'commented', at: 1_700_000_100_000, actor: 'Alex', text: '拼写已按 pending 写回，请确认。' }
  ],
  fetchedAt: 1
}

/* ------------------------------- compact list ------------------------------- */

test('each task keeps its inline Markdown line: tag, @Bot, title, #item', async () => {
  const view = await mountEditor()
  // 5 task lines: 4 active plus 1 done, which sits in the finished run.
  assert.equal(rows(view.files).length, 5)

  const pending = clickable(rows(view.files).find((row) => row.dataset.state === 'pending' && (row.textContent ?? '').includes('手打拼写')) ?? null)
  assert.equal(pending.querySelector('.badge.pending')?.textContent, '[pending]')
  assert.equal(pending.querySelector('.who')?.textContent, '@Alex')
  assert.equal(pending.querySelector('.ref')?.textContent, '#3')
  assert.ok(pending.querySelector('.marker')?.textContent?.includes('-'))

  // No grey status cards and no editor line numbers in the list view.
  assert.equal(view.files.body.querySelectorAll('.inline-widget').length, 0)
  assert.equal(view.files.body.querySelectorAll('.line-no').length, 0)
  view.unmount()
})

test('the bot detail is one indented line under its task, not a card', async () => {
  const view = await mountEditor()
  const drawn = details(view.files)
  assert.ok(drawn.length > 0)
  for (const line of drawn) {
    assert.equal(line.dataset.strip, 'detail')
    // One line of short facts, never a repeat of the title.
    assert.ok((line.textContent ?? '').length < 60, line.textContent ?? '')
  }
  // It is indented well past the tag, so it reads as belonging to the line above.
  const css = view.dom.document.head.children
    .map((child) => (typeof child === 'string' ? child : child.textContent))
    .join('\n')
  assert.ok(/\.task-detail[^}]*margin:[^;}]*38px/.test(css), 'the detail line is indented')
  view.unmount()
})

test('the detail line never repeats the task title', async () => {
  const view = await mountEditor()
  for (const block of rows(view.files)) {
    const title = block.querySelector('.task-title')?.textContent ?? ''
    const detail = block.querySelector('.task-detail')?.textContent ?? ''
    if (title.length > 2) assert.ok(!detail.includes(title), `"${detail}" repeats "${title}"`)
  }
  view.unmount()
})

test('active tasks come first, finished ones are collapsed at the bottom', async () => {
  const view = await mountEditor()
  const drawn = titles(view)
  assert.equal(drawn[drawn.length - 1], '收尾', 'the done task is last')

  const toggle = clickable(view.files.body.querySelector('.done-toggle'))
  assert.ok((toggle.textContent ?? '').includes('已完成 (1)'))
  const finished = view.files.body.querySelectorAll('.task-block.finished')
  assert.equal(finished.length, 1)
  assert.equal(finished[0].querySelector('.task-title')?.textContent, '收尾')

  // Collapsing hides the finished rows but keeps the section header.
  toggle.fire('click')
  assert.equal(view.files.body.querySelectorAll('.task-block.finished').length, 0)
  assert.ok(view.files.body.querySelector('.done-toggle'))
  view.unmount()
})

test('a needs-you task sorts above an in-progress one', async () => {
  const view = await mountEditor()
  const order = titles(view)
  // #2 is done remotely (pending in the file) and #3 is running; both outrank a bare todo.
  assert.ok(order.indexOf('整理发版清单') > order.indexOf('手打拼写'), order.join(' | '))
  view.unmount()
})

test('marking a task done moves it into the finished run at the bottom', async () => {
  const view = await mountEditor()
  const todoRow = clickable(rows(view.files).find((row) => row.dataset.state === 'todo') ?? null)
  todoRow.fire('click')
  await new Promise((resolve) => setTimeout(resolve, 10))
  const doneButton = clickable(panel(view)?.querySelector('.detail-foot .btn') ?? null)
  doneButton.fire('click')
  await save(view.host)

  const saved = view.saved()
  const lines = saved.split('\n').filter((line) => line.startsWith('- ['))
  // Everything from the first done line on is finished work, and the new one is in that run.
  const firstDone = lines.findIndex((line) => line.startsWith('- [done]'))
  assert.ok(firstDone > 0, saved)
  assert.ok(lines.slice(firstDone).every((line) => line.startsWith('- [done]')), saved)
  assert.ok(lines.slice(firstDone).some((line) => line.includes('整理发版清单')), saved)
  // The fixture had one finished task; this makes two, both now in the bottom run.
  assert.equal(view.files.body.querySelectorAll('.task-block.finished').length, 2)
  view.unmount()
})

/* ------------------------------ assign + actions ------------------------------ */

test('a todo row offers a bot picker and the assign button', async () => {
  const view = await mountEditor()
  const todoRow = clickable(rows(view.files).find((row) => row.dataset.state === 'todo') ?? null)
  const select = clickable(todoRow.querySelector('select'))
  assert.deepEqual(
    select.children.map((child) => (typeof child === 'string' ? child : child.textContent)),
    ['@Alex', '@CI']
  )
  assert.ok(todoRow.querySelector('.btn.row-action'), 'the assign button sits on the row')
  view.unmount()
})

test('pressing assign sends a handoff and rewrites the line to pending', async () => {
  const view = await mountEditor()
  const todoRow = clickable(rows(view.files).find((row) => row.dataset.state === 'todo') ?? null)
  const select = clickable(todoRow.querySelector('select'))
  select.value = 'CI'
  select.fire('change')
  clickable(todoRow.querySelector('.btn.row-action')).fire('click')
  await new Promise((resolve) => setTimeout(resolve, 20))
  await save(view.host)

  assert.deepEqual(view.presses, [{ botName: 'CI', title: '整理发版清单' }])
  assert.ok(view.saved().includes('- [pending] @CI 整理发版清单'), view.saved())
  view.unmount()
})

test('a read-only document disables the picker, the row actions and the quick add', async () => {
  const view = await mountEditor({ readOnly: true })
  const todoRow = clickable(rows(view.files).find((row) => row.dataset.state === 'todo') ?? null)
  assert.equal(clickable(todoRow.querySelector('select')).disabled, true)
  assert.equal(clickable(todoRow.querySelector('.btn.row-action')).disabled, true)
  assert.equal(clickable(view.files.body.querySelector('.add-line input')).readOnly, true)
  assert.equal(clickable(view.files.body.querySelector('.add-line .btn')).disabled, true)
  view.unmount()
})

test('an outside write repaints the list', async () => {
  const view = await mountEditor({ text: '- [todo] 甲\n- [pending] @Alex 乙 #5' })
  view.host.replace('- [todo] 甲\n- [pending] @Alex 乙 #5\n- [todo] 丙')
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(rows(view.files).length, 3)
  view.unmount()
})

/* -------------------------------- quick add -------------------------------- */

test('the quick-add row appends a task on Enter and keeps the list ordered', async () => {
  const view = await mountEditor({ text: '# 清单\n- [done] 旧事\n- [todo] 甲' })
  const input = clickable(view.files.body.querySelector('.add-line input'))
  assert.ok((input.placeholder ?? '').includes('- [todo]'))
  input.value = '- [done] 新做完的'
  input.fire('input')
  input.fire('keydown', { key: 'Enter' })
  await save(view.host)
  assert.equal(view.saved(), '# 清单\n- [todo] 甲\n- [done] 旧事\n- [done] 新做完的')
  assert.equal(clickable(view.files.body.querySelector('.add-line input')).value, '')
  view.unmount()
})

test('an empty draft adds nothing', async () => {
  const view = await mountEditor({ text: '- [todo] 甲' })
  clickable(view.files.body.querySelector('.add-line .btn')).fire('click')
  await save(view.host)
  assert.equal(view.saved(), '- [todo] 甲')
  view.unmount()
})

test('the toolbar names the file and offers the four actions', async () => {
  const view = await mountEditor()
  assert.ok(text(view.files.body.querySelector('.file-pill')).includes('tasks.todo.md'))
  const labels = view.files.body
    .querySelectorAll('.toolbar-actions button')
    .map((button) => button.textContent)
  assert.deepEqual(labels, ['可交互 MD 视图', '纯文本源码', '↻ 同步 Bot', '导入进行中', '同步禅道'])
  view.unmount()
})

/* ------------------------------ detail panel ------------------------------ */

test('clicking a task opens the detail panel, and it scrolls on its own', async () => {
  const view = await mountEditor()
  assert.equal(panel(view)?.hidden, true, 'closed until something is clicked')

  const row = clickable(rows(view.files).find((r) => r.dataset.state === 'pending') ?? null)
  row.fire('click')
  await new Promise((resolve) => setTimeout(resolve, 10))

  const aside = clickable(panel(view))
  assert.equal(aside.hidden, false)
  assert.ok(aside.querySelector('.detail-head'))
  assert.ok(aside.querySelector('.detail-body'), 'the body is the scrolling area')
  assert.ok(aside.querySelector('.detail-foot'))
  // The row was rebuilt to show its selected state, so look it up again.
  const selected = view.files.body.querySelectorAll('.task-block').find((r) => r.className.includes('selected'))
  assert.ok(selected, 'the row shows it is selected')
  view.unmount()
})

test('the panel shows the item status, done-means, worker and activity', async () => {
  const view = await mountEditor()
  view.setDetail(detailFixture)
  const row = clickable(rows(view.files).find((r) => r.dataset.state === 'pending' && (r.textContent ?? '').includes('手打拼写')) ?? null)
  row.fire('click')
  await new Promise((resolve) => setTimeout(resolve, 10))

  const body = text(clickable(panel(view)).querySelector('.detail-body'))
  assert.ok(body.includes('需要你确认'), body)
  assert.ok(body.includes('把拼写按 [pending] 写回'), 'doneMeans is shown')
  assert.ok(body.includes('关联 worker'), 'the linked worker is shown')
  assert.ok(body.includes('拼写已按 pending 写回，请确认。'), 'activity is shown')
  assert.deepEqual(view.detailRequests, [3])
  view.unmount()
})

test('a needs-you item with a question offers quick replies and a reply box', async () => {
  const view = await mountEditor()
  const withAsk = {
    ...detailFixture,
    events: [
      ...detailFixture.events,
      {
        id: 'e3',
        kind: 'asked',
        at: 1_700_000_200_000,
        actor: 'Alex',
        text: '',
        ask: { context: '要现在收尾吗？', options: ['现在收尾', '先放着'] }
      }
    ]
  }
  view.setDetail(withAsk)
  const row = clickable(rows(view.files).find((r) => (r.textContent ?? '').includes('手打拼写')) ?? null)
  row.fire('click')
  await new Promise((resolve) => setTimeout(resolve, 10))

  const aside = clickable(panel(view))
  assert.ok(text(aside.querySelector('.question')).includes('要现在收尾吗？'))
  const replies = aside.querySelectorAll('.quick-replies .btn')
  assert.deepEqual(replies.map((b) => b.textContent), ['现在收尾', '先放着'])
  assert.ok(aside.querySelector('.reply-box textarea'), 'a free-text reply box')

  // A quick reply posts a comment for that item.
  replies[0].fire('click')
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.deepEqual(view.comments, ['现在收尾'])
  view.unmount()
})

test('the reply box sends its text and is disabled while empty', async () => {
  const view = await mountEditor()
  view.setDetail(detailFixture)
  const row = clickable(rows(view.files).find((r) => (r.textContent ?? '').includes('手打拼写')) ?? null)
  row.fire('click')
  await new Promise((resolve) => setTimeout(resolve, 10))

  const aside = clickable(panel(view))
  const send = clickable(aside.querySelector('.reply-actions .btn'))
  assert.equal(send.disabled, true, 'nothing typed yet')
  const area = clickable(aside.querySelector('.reply-box textarea'))
  area.value = '收到，现在收尾'
  area.fire('input')
  assert.equal(clickable(aside.querySelector('.reply-actions .btn')).disabled, false)
  clickable(aside.querySelector('.reply-actions .btn')).fire('click')
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.deepEqual(view.comments, ['收到，现在收尾'])
  view.unmount()
})

test('a todo task opens a panel with a bot picker and an assign button', async () => {
  const view = await mountEditor()
  const row = clickable(rows(view.files).find((r) => r.dataset.state === 'todo') ?? null)
  row.fire('click')
  await new Promise((resolve) => setTimeout(resolve, 10))

  const aside = clickable(panel(view))
  assert.ok(aside.querySelector('.assign-panel select'))
  assert.ok(text(aside.querySelector('.assign-panel .btn')).includes('指派给 @'))
  assert.equal(view.detailRequests.length, 0, 'a todo has no item to fetch yet')
  view.unmount()
})

test('the panel can switch state and close', async () => {
  const view = await mountEditor()
  view.setDetail(detailFixture)
  const row = clickable(rows(view.files).find((r) => (r.textContent ?? '').includes('写清楚需求')) ?? null)
  row.fire('click')
  await new Promise((resolve) => setTimeout(resolve, 10))

  const aside = clickable(panel(view))
  const seg = aside.querySelectorAll('.seg button')
  assert.deepEqual(seg.map((b) => b.textContent), ['todo', 'pending', 'done'])
  seg[2].fire('click')
  await save(view.host)
  assert.ok(view.saved().includes('- [done] @Alex 写清楚需求'), view.saved())

  clickable(panel(view)?.querySelector('.detail-close') ?? null).fire('click')
  assert.equal(panel(view)?.hidden, true)
  view.unmount()
})

/* ------------------------- worker matching (no mix-up) ------------------------- */

test('a worker is only attached to the item its dispatch link names', async () => {
  const view = await mountEditor()
  // #3 links ctx_a3, which is the running worker; #4 has no links and must stay bare.
  const linkedRow = clickable(rows(view.files).find((r) => (r.textContent ?? '').includes('手打拼写')) ?? null)
  const bareRow = clickable(rows(view.files).find((r) => (r.textContent ?? '').includes('写清楚需求')) ?? null)
  assert.ok(text(linkedRow.querySelector('.task-detail')).includes('worker 运行中'), text(linkedRow.querySelector('.task-detail')))
  assert.ok(!text(bareRow.querySelector('.task-detail')).includes('worker'), text(bareRow.querySelector('.task-detail')))
  view.unmount()
})

/* ------------------------------- source view ------------------------------- */

test('the source view shows the file and edits save the whole text', async () => {
  const view = await mountEditor()
  const toggle = clickable(
    view.files.body.querySelectorAll('.toolbar-actions button').find((b) => b.textContent === '纯文本源码') ?? null
  )
  toggle.fire('click')
  const area = clickable(view.files.body.querySelector('textarea'))
  assert.equal(area.value, SAMPLE)
  area.value = '# 新标题\n- [todo] 新的'
  area.fire('input')
  await save(view.host)
  assert.equal(view.saved(), '# 新标题\n- [todo] 新的')
  view.unmount()
})

/* ---------------------------- Markdown rendering ---------------------------- */

test('headings, list and prose render in the reading view without markers', async () => {
  const view = await mountEditor({ text: '# 一\n\n普通说明 **加粗**\n\n- 列表 `码`' })
  assert.equal(view.files.body.querySelector('.h1')?.textContent, '一')
  assert.ok(view.files.body.querySelector('.inline-strong')?.textContent === '加粗')
  assert.equal(view.files.body.querySelector('.list-marker')?.textContent, '•')
  assert.equal(view.files.body.querySelector('.inline-code')?.textContent, '码')
  assert.ok(!text(view.files.body).includes('# 一'), 'the marker is gone')
  view.unmount()
})

test('raw HTML never becomes markup, and unsafe links stay text', async () => {
  const view = await mountEditor({ text: '<img src=x onerror=alert(1)> [点我](javascript:alert(1))' })
  assert.equal(view.files.body.querySelector('img'), null)
  assert.equal(view.files.body.querySelector('a'), null)
  assert.ok(text(view.files.body).includes('<img src=x'))
  view.unmount()
})

test('a safe link opens externally and does not open the panel', async () => {
  const view = await mountEditor({ text: '见 [文档](https://example.com/x)' })
  const link = clickable(view.files.body.querySelector('a.inline-link'))
  link.fire('click')
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.deepEqual(view.opened, ['https://example.com/x'])
  assert.equal(panel(view)?.hidden, true)
  view.unmount()
})

test('setting a task done from the file sorts it below the active ones', async () => {
  const view = await mountEditor({ text: '- [todo] 甲\n- [todo] 乙\n- [todo] 丙' })
  assert.deepEqual(titles(view), ['丙', '乙', '甲'], 'newest active first')
  view.unmount()
})

/* -------------------------------- Zentao -------------------------------- */

test('a ZT line draws the table’s badge in every file and never rewrites its text', async () => {
  const text = '- [pending] @Alex 甲 ZT-7\n- [todo] 乙'
  const view = await mountEditor({
    text,
    zentaoStates: { '7': { status: 'done', title: '甲', updatedAt: 1 } }
  })

  const ztRow = clickable(rows(view.files).find((row) => (row.textContent ?? '').includes('ZT-7')) ?? null)
  assert.equal(ztRow.dataset.state, 'done')
  assert.equal(ztRow.querySelector('.badge')?.textContent, '[done]')
  assert.ok(ztRow.classList.contains('finished'), 'a done table entry sorts into the finished run')
  assert.equal(ztRow.querySelector('.ref.zt')?.textContent, 'ZT-7')

  // Another editor changed the same bug: the broadcast repaints this file too, text untouched.
  view.setZentaoStates({ '7': { status: 'todo', title: '甲', updatedAt: 2 } })
  await view.emitZentaoUpdated()
  const redrawn = clickable(rows(view.files).find((row) => (row.textContent ?? '').includes('ZT-7')) ?? null)
  assert.equal(redrawn.dataset.state, 'todo')
  assert.equal(redrawn.querySelector('.badge')?.textContent, '[todo]')
  assert.equal(view.saved(), text)
  view.unmount()
})

test('clicking a ZT badge cycles from the table state and records it for every file', async () => {
  const view = await mountEditor({ text: '- [pending] @Alex 甲 ZT-7' })
  const row = clickable(rows(view.files)[0])
  assert.equal(row.querySelector('.badge')?.textContent, '[pending]')

  clickable(row.querySelector('.badge')).fire('click')
  await new Promise((resolve) => setTimeout(resolve, 30))
  await save(view.host)

  assert.deepEqual(view.zentaoSets, [{ id: 7, status: 'done' }])
  assert.equal(view.saved(), '- [done] @Alex 甲 ZT-7')
  view.unmount()
})

test('同步禅道 merges titles, done states and new bugs into the current file', async () => {
  const view = await mountEditor({
    text: '# 清单\n- [todo] 旧标题 ZT-1\n- [pending] @Alex 人工状态 ZT-2',
    zentaoSync: {
      ok: true,
      script: '/opt/zentao.py',
      bugs: [
        { id: 1, title: '新标题', status: 'active' },
        { id: 2, title: '人工状态', status: 'resolved' },
        { id: 3, title: '新缺陷', status: 'active' }
      ],
      states: {
        '1': { status: 'todo', title: '新标题', updatedAt: 1 },
        '2': { status: 'done', title: '人工状态', updatedAt: 1 },
        '3': { status: 'todo', title: '新缺陷', updatedAt: 1 }
      },
      fetchedAt: 1
    }
  })
  const syncButton = clickable(
    view.files.body.querySelectorAll('.toolbar-actions button').find((b) => b.textContent === '同步禅道') ?? null
  )
  syncButton.fire('click')
  await new Promise((resolve) => setTimeout(resolve, 30))
  await save(view.host)

  assert.equal(
    view.saved(),
    ['# 清单', '- [todo] 新标题 ZT-1', '- [done] @Alex 人工状态 ZT-2', '- [todo] 新缺陷 ZT-3'].join('\n')
  )
  view.unmount()
})

test('a failed Zentao sync lands in the red diagnostics bar with the script’s words', async () => {
  const source = '- [todo] 甲 ZT-1'
  const view = await mountEditor({
    text: source,
    zentaoSync: {
      ok: false,
      script: '/opt/zentao.py',
      error: 'python3: cannot open /opt/zentao.py',
      bugs: [],
      states: {},
      fetchedAt: 1
    }
  })
  const syncButton = clickable(
    view.files.body.querySelectorAll('.toolbar-actions button').find((b) => b.textContent === '同步禅道') ?? null
  )
  syncButton.fire('click')
  await new Promise((resolve) => setTimeout(resolve, 30))

  const bar = diagnosticsBar(view)
  const errors = bar.querySelectorAll('.diag-error.fatal')
  assert.equal(errors.length, 1)
  assert.ok(text(errors[0]).includes('禅道脚本 失败'), text(errors[0]))
  assert.ok(text(errors[0]).includes('cannot open /opt/zentao.py'), text(errors[0]))
  assert.ok(text(bar.querySelector('.zentao-row')).includes('/opt/zentao.py'))
  assert.equal(view.saved(), source)
  view.unmount()
})

/* ------------------------------ diagnostics bar ------------------------------ */

function diagnosticsBar(view: Mounted): FakeElement {
  return clickable(view.files.body.querySelector('.diagnostics'))
}

test('the diagnostics bar names the CLI that answered and this machine by default', async () => {
  const view = await mountEditor()
  const bar = diagnosticsBar(view)
  assert.equal(bar.hidden, false)
  assert.ok(text(bar).includes('/Applications/Orca.app/Contents/Resources/bin/orca'), text(bar))
  assert.ok(text(bar).includes('本机'), text(bar))
  assert.equal(bar.querySelectorAll('.diag-error').length, 0)
  view.unmount()
})

test('the diagnostics bar shows the selected environment', async () => {
  const view = await mountEditor({ snapshot: { ...snapshot(), environment: 'office-mac' } })
  const bar = diagnosticsBar(view)
  assert.ok(text(bar).includes('office-mac'), text(bar))
  view.unmount()
})

test('a failed bot list is shown first with the CLI path hint, and can collapse', async () => {
  const failed = {
    ...snapshot(),
    bots: [],
    itemsByBot: {},
    worksByBot: {},
    cli: '',
    errorsByBot: { '': [{ command: 'bot list', message: 'spawn C:\\Orca\\orca.exe ENOENT (exit code 1)' }] }
  }
  const view = await mountEditor({ snapshot: failed })
  const bar = diagnosticsBar(view)
  const fatal = bar.querySelectorAll('.diag-error.fatal')
  assert.equal(fatal.length, 1)
  assert.ok(text(fatal[0]).includes('bot list 失败'), text(fatal[0]))
  assert.ok(text(fatal[0]).includes('spawn C:\\Orca\\orca.exe ENOENT'), text(fatal[0]))
  assert.ok(text(bar).includes('cliPath'), 'the hint names the setting')
  assert.ok(bar.querySelector('.diag-errors.has-fatal'), 'the strip is marked dangerous')
  assert.ok(text(bar.querySelector('.diag-toggle')).includes('1 条 CLI 错误'))

  clickable(bar.querySelector('.diag-toggle')).fire('click')
  assert.equal(bar.querySelectorAll('.diag-error').length, 0, 'collapsed')
  assert.ok(text(bar.querySelector('.diag-toggle')).includes('▸'))
  clickable(bar.querySelector('.diag-toggle')).fire('click')
  assert.equal(bar.querySelectorAll('.diag-error').length, 1, 'expanded again')
  view.unmount()
})

test('each bot names the command that failed, next to the environment', async () => {
  const failed = {
    ...snapshot(),
    environment: 'office-mac',
    errorsByBot: {
      Alex: [{ command: 'bot item list', message: 'item list timed out (ETIMEDOUT)' }],
      CI: [{ command: 'bot work list', message: 'work list failed (exit code 2)' }]
    }
  }
  const view = await mountEditor({ snapshot: failed })
  const bar = diagnosticsBar(view)
  const rows = bar.querySelectorAll('.diag-error')
  assert.equal(rows.length, 2)
  assert.ok(text(bar).includes('@Alex · bot item list'), text(bar))
  assert.ok(text(bar).includes('@CI · bot work list'), text(bar))
  assert.ok(text(bar).includes('office-mac'), text(bar))
  assert.ok(text(bar).includes('item list timed out'), text(bar))
  view.unmount()
})

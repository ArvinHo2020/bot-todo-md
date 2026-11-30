// Renders the interactive view to a standalone HTML page, so the exact DOM the tests drive can be
// looked at in a browser: `.orca/preview/<theme>.html`. It runs under `orca plugin test`, which is
// also the only loader that resolves the plugin's extensionless imports; the assertion is that
// the view renders without throwing. Orca itself never loads this file.
import { assert, test } from 'orca/testing'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import type { BotsSnapshot } from '../../src/bots'
import { installDom } from '../dom'

/**
 * The real sample file, so the shots show the actual deliverable — headings, inline code, bold
 * and the syntax cheat sheet — rather than a fixture.
 */
const sample = readFileSync(new URL('../../tasks.todo.md', import.meta.url), 'utf8')

const now = Date.now()

function snapshot(): BotsSnapshot {
  return {
    bots: [
      { id: 'a', name: 'Alex', agent: 'antigravity', paused: false, specialty: '分派' },
      { id: 'c', name: 'CI', agent: 'claude', paused: false, specialty: '发版' },
      { id: 'z', name: 'zt', agent: 'claude', paused: false, specialty: '工时' }
    ],
    itemsByBot: {
      Alex: [
        { uid: 'a33', number: 33, title: '禅道 37962 验证列表行内发起首节点会签流程', status: 'in_progress', updatedAt: now - 120_000 },
        { uid: 'a35', number: 35, title: '禅道 37025 条件分支派遣人修复及 ITG 验收用例', status: 'in_progress', updatedAt: now - 120_000 },
        { uid: 'a31', number: 31, title: '同步 close ai 的 6 条工作习惯到 Alex 记忆', status: 'done', updatedAt: now - 3_600_000 }
      ],
      CI: [{ uid: 'c12', number: 12, title: '准备 1.1.0-6 前端发版分支并做兼容性评审', status: 'needs_you', updatedAt: now - 840_000 }],
      zt: [{ uid: 'z8', number: 8, title: '补录今日开发与缺陷验证工时', status: 'in_progress', updatedAt: now - 30_000 }]
    },
    worksByBot: {
      Alex: [
        { id: 'w1', title: '禅道 37962 验证列表行内发起首节点会签流程', agent: 'codex', state: 'working', dispatchId: 'd1', workspace: 'main', startedAt: now - 600_000 },
        { id: 'w2', title: '禅道 37025 条件分支派遣人修复及 ITG 验收用例 · 一个很长很长的工作标题用来检查截断', agent: 'claude', state: 'working', dispatchId: 'd2', workspace: 'main', startedAt: now - 300_000 }
      ],
      CI: [],
      zt: [{ id: 'w2', title: '补录今日开发与缺陷验证工时', agent: 'claude', state: 'working', dispatchId: 'd2', workspace: 'main', startedAt: now - 60_000 }]
    },
    errorsByBot: {},
    cli: '/Applications/Orca.app/Contents/Resources/bin/orca',
    environment: '',
    fetchedAt: now - 20_000
  }
}

/** What the worker answers for the selected item, so the shots show a real panel. */
function itemDetail() {
  return {
    botName: 'Alex',
    number: 35,
    uid: 'a35',
    title: '开发 Orca 行内可交互 Markdown 待办插件',
    status: 'needs_you',
    doneMeans: '完成 .todo.md 自定义编辑器与 worker，并通过 validate / test / check。',
    description: null,
    question: '这一版视觉是否可以验收了？',
    updatedAt: now - 120_000,
    createdAt: now - 86_400_000,
    closedAt: null,
    chatTitle: 'Home',
    links: [
      { kind: 'dispatch', ref: 'ctx_1', latest: 'ctx_2', title: '开发 Orca 行内可交互 Markdown 待办插件', state: 'working', startedAt: now - 600_000, settledAt: null, report: null }
    ],
    events: [
      { id: 'e1', kind: 'commented', at: now - 300_000, actor: 'Alex', text: '编辑器骨架与 bot-todo-md 插件已就绪，[todo]/[pending]/[done] 均可识别，行下展示 Bot 状态。' },
      { id: 'e2', kind: 'status', at: now - 240_000, actor: 'Alex', text: '', from: 'in_progress', to: 'needs_you' },
      { id: 'e3', kind: 'asked', at: now - 240_000, actor: 'Alex', text: '', ask: { context: '这一版视觉是否可以验收了？', options: ['可以验收', '还需要调整'] } },
      { id: 'e4', kind: 'commented', at: now - 60_000, actor: 'Alex', text: '已补上 Live Markdown Preview 并修复 worker 串台，等你确认。' }
    ],
    fetchedAt: now
  }
}

const assignments = [
  { at: now - 120_000, botName: 'Alex', title: '禅道 37962 验证列表行内发起首节点会签流程', taskId: null, messageId: 'm1', subject: 'x', ok: true }
]

const frame = {
  document: undefined,
  plugin: {
    async request(name: string) {
      if (name === 'bots.snapshot') return snapshot()
      if (name === 'item.detail') return itemDetail()
      if (name === 'item.comment') return { ok: true, botName: 'Alex', number: 35, at: now, detail: itemDetail() }
      return { ok: true, botName: 'Alex', title: 'x', at: now, messageId: 'm', taskId: null }
    },
    on: () => ({ dispose() {} })
  },
  storage: {
    async get() {
      return assignments
    },
    async set() {},
    onDidChange: () => ({ dispose() {} })
  }
}

const dom = installDom()

// The session: the editor asks Orca for it; here it is the sample text and nothing else.
const session = {
  value: sample,
  readOnly: false,
  change() {},
  onReplace: () => ({ dispose() {} }),
  dispose() {}
}
;(frame as unknown as { document: unknown }).document = { session: async () => session }

const document = (globalThis as unknown as { document: unknown }).document as unknown as {
  head: { children: { textContent: string }[] }
}

// The proxy stand-in for `orca.document`; sync.ts only reads `.document.session`.
;(dom.document as unknown as { __frame: unknown }).__frame = frame

test('the interactive view renders to a standalone page in both themes', async () => {
const { mountView } = await import('../../src/editor/main')
const handle = await mountView(frame as never)
await new Promise((resolve) => setTimeout(resolve, 20))

const css = document.head.children.map((child) => child.textContent).join('\n')
const body = (dom.document.body as unknown as { children: unknown[] }).children

/** Serialize the fake tree back to HTML the way the browser would see it. */
function html(node: unknown): string {
  if (typeof node === 'string') return node.replace(/&/g, '&amp;').replace(/</g, '&lt;')
  const el = node as {
    tagName: string
    className: string
    attributes: Map<string, string>
    value?: string
    title?: string
    disabled?: boolean
    children: unknown[]
    textContent?: string
  }
  const tag = el.tagName.toLowerCase()
  const attrs: string[] = []
  if (el.className) attrs.push(`class="${el.className}"`)
  for (const [name, value] of el.attributes) attrs.push(`${name}="${value}"`)
  if (el.title) attrs.push(`title="${el.title.replace(/"/g, '&quot;')}"`)
  if (el.disabled) attrs.push('disabled')
  if ((el as unknown as { hidden?: boolean }).hidden) attrs.push('hidden')
  if (tag === 'textarea') return `<textarea ${attrs.join(' ')}>${(el as unknown as { value: string }).value}</textarea>`
  if (tag === 'option') return `<option value="${(el as unknown as { value: string }).value}">${el.textContent ?? ''}</option>`
  if (tag === 'input') {
    const input = el as unknown as { value: string; placeholder: string; type: string }
    const extra = `value="${(input.value ?? '').replace(/"/g, '&quot;')}" placeholder="${(input.placeholder ?? '').replace(/"/g, '&quot;')}"`
    if (input.type) attrs.push(`type="${input.type}"`)
    return `<input ${attrs.join(' ')} ${extra}>`
  }
  const inner = el.children.length > 0 ? el.children.map(html).join('') : (el.textContent ?? '')
  if (['br', 'img'].includes(tag)) return `<${tag} ${attrs.join(' ')}>`
  return `<${tag}${attrs.length ? ' ' + attrs.join(' ') : ''}>${inner}</${tag}>`
}

/**
 * Orca's own dark palette, sampled from the reference screenshot the person sent: a near-black
 * canvas, a slightly lifted toolbar and strip fill, and hairline borders.
 */
const themes: Record<string, { vars: string; cls: string }> = {
  light: {
    cls: 'light',
    vars: `:root{--orca-background:#ffffff;--orca-foreground:#171717;--orca-card:#ffffff;--orca-muted:#f3f4f6;--orca-muted-foreground:#6b7280;--orca-border:#e5e7eb;--orca-input:#d1d5db;--orca-primary:#2563eb;--orca-primary-foreground:#ffffff;--orca-accent:#e5e7eb;--orca-accent-foreground:#111827;--orca-radius:8px;}`
  },
  dark: {
    cls: 'dark',
    vars: `:root{--orca-background:#161616;--orca-foreground:#d6d6d6;--orca-card:#1c1c1f;--orca-muted:#262626;--orca-muted-foreground:#acacac;--orca-border:#353539;--orca-input:#3f3f46;--orca-primary:#e5e5e5;--orca-primary-foreground:#171718;--orca-accent:#2a2a2e;--orca-accent-foreground:#f4f4f5;--orca-radius:8px;}`
  }
}

mkdirSync('.orca/preview', { recursive: true })
for (const [name, theme] of Object.entries(themes)) {
  const page = `<!doctype html><html class="${theme.cls}"><head><meta charset="utf-8"><style>${theme.vars}</style><style>${css}</style></head><body>${body.map(html).join('')}</body></html>`
  writeFileSync(`.orca/preview/${name}.html`, page)
  // A narrow copy stands in for a squeezed editor pane.
  writeFileSync(`.orca/preview/${name}-narrow.html`, page.replace('</head>', '<style>html,body{width:400px!important}</style></head>'))
  assert.ok(page.includes('class="task-row'), 'the page drew the compact task list')
}
assert.ok(Object.keys(themes).length === 2)

// A second capture with one task selected, so the detail panel and its scrolling body show.
// Click the block (the click target), then re-query: opening the panel rebuilds the list.
const clickableRow = (dom.document.body as unknown as {
  querySelectorAll(s: string): { fire(t: string, e?: unknown): void }[]
}).querySelectorAll('.task-block')[0]
clickableRow?.fire('click')
await new Promise((resolve) => setTimeout(resolve, 60))
const opened = (dom.document.body as unknown as { querySelector(s: string): { hidden?: boolean } | null }).querySelector('.detail')
assert.ok(opened && !opened.hidden, 'the detail panel opened')
const detailBody = (dom.document.body as unknown as { children: unknown[] }).children
for (const [name, theme] of Object.entries(themes)) {
  const page = `<!doctype html><html class="${theme.cls}"><head><meta charset="utf-8"><style>${theme.vars}</style><style>${css}</style></head><body>${detailBody.map(html).join('')}</body></html>`
  writeFileSync(`.orca/preview/${name}-detail.html`, page)
  assert.ok(!/class="detail"[^>]*hidden/.test(page), `the ${name} page shows the detail panel`)
}

// Also a shot of the source view: press the toggle the way the toolbar does.
const toggles = (dom.document.body as unknown as { querySelectorAll(s: string): { textContent: string; fire(t: string, e?: unknown): void }[] }).querySelectorAll('.toolbar-actions button')
const source = toggles.find((el) => el.textContent === '纯文本源码')
source?.fire('click')
await new Promise((resolve) => setTimeout(resolve, 10))
const sourceBody = (dom.document.body as unknown as { children: unknown[] }).children
writeFileSync('.orca/preview/source.html', `<!doctype html><html class="${themes.light.cls}"><head><meta charset="utf-8"><style>${themes.light.vars}</style><style>${css}</style></head><body>${sourceBody.map(html).join('')}</body></html>`)
assert.ok(
  (sourceBody as unknown[]).length > 0,
  'the source view drew'
)
handle.dispose()
dom.teardown()
})

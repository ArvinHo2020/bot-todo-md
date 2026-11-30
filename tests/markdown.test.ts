// Markdown parsing, serialization, the `[pedding]` spelling, import de-duplication and the
// status-sync passes. Pure functions; no Orca host involved.
import { assert, test } from 'orca/testing'
import type { BotsSnapshot } from '../src/bots'
import {
  applyRemoteDone,
  assignTask,
  collectTaskKeys,
  cycleTaskState,
  findSection,
  importOpenTasks,
  insertLineAfter,
  linkAssignedItems,
  mergeZentaoBugs,
  nextState,
  normalizeZentaoTitle,
  parseDocument,
  parseTaskLine,
  removeLine,
  renderTask,
  serializeDocument,
  setLineText,
  setTaskState,
  taskLine
} from '../src/markdown'

const BOTS = ['Alex', 'CI', 'close ai']

function snapshot(partial: Partial<BotsSnapshot> = {}): BotsSnapshot {
  return {
    bots: BOTS.map((name) => ({ id: name, name, agent: 'claude', paused: false, specialty: '' })),
    itemsByBot: {},
    worksByBot: {},
    errorsByBot: {},
    cli: '/usr/local/bin/orca',
    environment: '',
    fetchedAt: 1,
    ...partial
  }
}

test('parses each task state and keeps the text around it', () => {
  const doc = parseDocument(
    ['# 标题', '', '- [todo] 写文档', '- [pending] @Alex 发版 #35', '- [done] @CI 收尾', '普通文字'].join('\n'),
    { botNames: BOTS }
  )
  assert.equal(doc.lines.length, 6)
  assert.equal(doc.lines[0].task, null)
  assert.equal(doc.lines[1].task, null)

  const todo = doc.lines[2].task!
  assert.equal(todo.state, 'todo')
  assert.equal(todo.bot, null)
  assert.equal(todo.title, '写文档')

  const pending = doc.lines[3].task!
  assert.equal(pending.state, 'pending')
  assert.equal(pending.bot, 'Alex')
  assert.equal(pending.title, '发版')
  assert.equal(pending.item, 35)

  const done = doc.lines[4].task!
  assert.equal(done.state, 'done')
  assert.equal(done.bot, 'CI')
  assert.equal(done.item, null)
})

test('reads a bot name that contains a space', () => {
  const task = parseTaskLine('- [pending] @close ai 修一条规则 #7', BOTS)!
  assert.equal(task.bot, 'close ai')
  assert.equal(task.title, '修一条规则')
  assert.equal(task.item, 7)
})

test('reads the misspelled [pedding] as pending', () => {
  const task = parseTaskLine('- [pedding] @Alex 手打拼写 #3', BOTS)!
  assert.equal(task.state, 'pending')
  assert.equal(task.stateToken, 'pedding')
  assert.equal(task.bot, 'Alex')
  assert.equal(task.item, 3)
})

test('accepts other list markers and leaves non-tasks alone', () => {
  assert.equal(parseTaskLine('  * [todo] 星号列表')?.prefix, '  * ')
  assert.equal(parseTaskLine('1. [todo] 有序列表')?.state, 'todo')
  assert.equal(parseTaskLine('- [todoing] 不是任务'), null)
  assert.equal(parseTaskLine('-[todo] 没有空格'), null)
  assert.equal(parseTaskLine('## [todo] 标题不是任务'), null)
})

test('serializes untouched text byte for byte', () => {
  const text = ['# 标题', '', '  缩进的说明', '- [pedding] @Alex 手写 #3', ''].join('\n')
  const doc = parseDocument(text, { botNames: BOTS })
  assert.equal(serializeDocument(doc), text)
})

test('only rewrites the line it changes', () => {
  const text = ['# 标题', '', '- [todo] 甲', '- [todo] 乙'].join('\n')
  const doc = parseDocument(text, { botNames: BOTS })
  const next = setTaskState(doc, 3, 'done')
  assert.equal(serializeDocument(next), ['# 标题', '', '- [todo] 甲', '- [done] 乙'].join('\n'))
})

test('cycles todo → pending → done → todo and writes canonical tokens', () => {
  assert.equal(nextState('todo'), 'pending')
  assert.equal(nextState('pending'), 'done')
  assert.equal(nextState('done'), 'todo')

  const doc = parseDocument('- [pedding] @Alex 手写 #3', { botNames: BOTS })
  const pendingToDone = cycleTaskState(doc, 0)
  assert.equal(pendingToDone.lines[0].raw, '- [done] @Alex 手写 #3')
  const doneToTodo = cycleTaskState(pendingToDone, 0)
  assert.equal(doneToTodo.lines[0].raw, '- [todo] @Alex 手写 #3')
})

test('assigning a todo writes the pending line the disk format expects', () => {
  const doc = parseDocument('- [todo] 整理清单', { botNames: BOTS })
  const next = assignTask(doc, 0, 'Alex')
  assert.equal(next.lines[0].raw, '- [pending] @Alex 整理清单')
  assert.equal(next.lines[0].task?.item, null)
})

test('renders a task line from fields', () => {
  assert.equal(taskLine('发版', 'pending', 'Alex', 12), '- [pending] @Alex 发版 #12')
  assert.equal(taskLine(' 空闲 ', 'todo'), '- [todo] 空闲')
  assert.equal(
    renderTask({
      prefix: '- ',
      state: 'done',
      stateToken: 'done',
      gap: ' ',
      bot: 'CI',
      title: '收尾',
      item: 8,
      zentao: null,
      zentaoSep: '',
      tail: ''
    }),
    '- [done] @CI 收尾 #8'
  )
})

test('inserts and removes lines without touching neighbours', () => {
  const doc = parseDocument('a\nb\nc')
  assert.equal(serializeDocument(insertLineAfter(doc, 1, 'new')), 'a\nb\nnew\nc')
  assert.equal(serializeDocument(removeLine(doc, 1)), 'a\nc')
  assert.equal(serializeDocument(setLineText(doc, 2, 'C')), 'a\nb\nC')
})

test('imports only open items the document does not list, once each', () => {
  const text = ['# 清单', '', '- [pending] @Alex 已有任务 #1'].join('\n')
  const doc = parseDocument(text, { botNames: BOTS })
  const data = snapshot({
    itemsByBot: {
      Alex: [
        { uid: 'a1', number: 1, title: '已有任务', status: 'in_progress', updatedAt: 1 },
        { uid: 'a2', number: 2, title: '新任务', status: 'needs_you', updatedAt: 2 },
        { uid: 'a3', number: 3, title: '已做完', status: 'done', updatedAt: 3 },
        { uid: 'a4', number: 4, title: '待开始', status: 'planned', updatedAt: 4 }
      ],
      CI: [{ uid: 'c1', number: 9, title: '流水线', status: 'waiting', updatedAt: 5 }]
    }
  })

  const first = importOpenTasks(doc, data)
  assert.deepEqual(
    first.added.map((row) => `${row.botName}#${row.item}`),
    ['Alex#2', 'CI#9']
  )
  const out = serializeDocument(first.doc)
  // No section heading is inserted any more: the list stays flat.
  assert.ok(!out.includes('## Bot 进行中任务'))
  assert.ok(out.includes('- [pending] @Alex 新任务 #2'))
  assert.ok(out.includes('- [pending] @CI 流水线 #9'))
  assert.ok(!out.includes('已做完'))
  assert.ok(!out.includes('待开始'))

  // Once each: importing the same snapshot again adds nothing.
  const second = importOpenTasks(first.doc, data)
  assert.deepEqual(second.added, [])
  assert.equal(serializeDocument(second.doc), out)
})

test('imports append after the last task line, never under a new heading', () => {
  const text = ['# 清单', '', '- [pending] @CI 旧的 #9', '', '## 附录', '尾巴'].join('\n')
  const doc = parseDocument(text, { botNames: BOTS })
  const { doc: next, added } = importOpenTasks(
    doc,
    snapshot({
      itemsByBot: { Alex: [{ uid: 'a2', number: 2, title: '新任务', status: 'in_progress', updatedAt: 1 }] }
    })
  )
  assert.equal(added.length, 1)
  const lines = serializeDocument(next).split('\n')
  assert.equal(lines.filter((line) => line.startsWith('## Bot 进行中任务')).length, 0)
  // The new task joins the run of tasks; the prose below keeps its place.
  assert.equal(lines[3], '- [pending] @Alex 新任务 #2')
  assert.equal(lines[5], '## 附录')
  assert.equal(lines[6], '尾巴')
})

test('findSection still reads a heading a document already has', () => {
  const doc = parseDocument('# 清单\n## Bot 进行中任务\n- [todo] 甲\n# 尾')
  assert.deepEqual(findSection(doc), { heading: 1, end: 3 })
})

test('dedupes by @Bot + #item, not by title', () => {
  const doc = parseDocument('- [done] @Alex 老标题 #2', { botNames: BOTS })
  assert.ok(collectTaskKeys(doc).has('alex#2'))
  const { added } = importOpenTasks(doc, snapshot({ itemsByBot: { CI: [] } }))
  assert.deepEqual(added, [])
})

test('flips a pending task to done when its remote item is done', () => {
  const doc = parseDocument(
    ['- [pending] @Alex 做完了 #5', '- [pending] @Alex 还在做 #6', '- [pending] @CI 无编号'].join('\n'),
    { botNames: BOTS }
  )
  const data = snapshot({
    itemsByBot: {
      Alex: [
        { uid: 'a5', number: 5, title: '做完了', status: 'done', updatedAt: 1 },
        { uid: 'a6', number: 6, title: '还在做', status: 'in_progress', updatedAt: 2 }
      ]
    }
  })
  const { doc: next, changed } = applyRemoteDone(doc, data)
  assert.equal(changed, 1)
  assert.equal(next.lines[0].raw, '- [done] @Alex 做完了 #5')
  assert.equal(next.lines[1].raw, '- [pending] @Alex 还在做 #6')
  assert.equal(next.lines[2].raw, '- [pending] @CI 无编号')
})

test('a done task with no matching item stays untouched', () => {
  const doc = parseDocument('- [done] @Alex 早已完成 #99', { botNames: BOTS })
  assert.equal(applyRemoteDone(doc, snapshot()).changed, 0)
})

test('links an assigned pending line to the item the bot made for it', () => {
  const doc = parseDocument('- [pending] @Alex 写清楚需求', { botNames: BOTS })
  const data = snapshot({
    itemsByBot: {
      Alex: [{ uid: 'a7', number: 7, title: '写清楚需求', status: 'in_progress', updatedAt: 1 }]
    }
  })
  const { doc: next, linked } = linkAssignedItems(doc, data, [{ botName: 'Alex', title: '写清楚需求' }])
  assert.equal(linked, 1)
  assert.equal(next.lines[0].raw, '- [pending] @Alex 写清楚需求 #7')
})

test('never links by title alone, without a recorded assignment', () => {
  const doc = parseDocument('- [pending] @Alex 写清楚需求', { botNames: BOTS })
  const data = snapshot({
    itemsByBot: { Alex: [{ uid: 'a7', number: 7, title: '写清楚需求', status: 'in_progress', updatedAt: 1 }] }
  })
  assert.equal(linkAssignedItems(doc, data, []).linked, 0)
})

test('an empty document round-trips as one empty line', () => {
  const doc = parseDocument('')
  assert.equal(doc.lines.length, 1)
  assert.equal(serializeDocument(doc), '')
})

/* -------------------------------- Zentao refs -------------------------------- */

test('parses a trailing ZT reference beside @Bot and #item, and keeps the separator', () => {
  const raw = '- [pending] @Alex 修复审批结论保存失败 #39 · ZT-38103'
  const task = parseTaskLine(raw, BOTS)!
  assert.equal(task.bot, 'Alex')
  assert.equal(task.title, '修复审批结论保存失败')
  assert.equal(task.item, 39)
  assert.equal(task.zentao, 38103)
  assert.equal(task.zentaoSep, ' · ')
  assert.equal(renderTask(task), raw)

  const plain = parseTaskLine('- [todo] 修复回退历史审批人类型 ZT-37431')!
  assert.equal(plain.title, '修复回退历史审批人类型')
  assert.equal(plain.zentao, 37431)
  assert.equal(plain.zentaoSep, ' ')
  assert.equal(plain.state, 'todo')
  assert.equal(renderTask(plain), '- [todo] 修复回退历史审批人类型 ZT-37431')
})

test('reads ZT- case-insensitively and writes the canonical spelling', () => {
  const task = parseTaskLine('- [todo] 小写引用 zt-38103')!
  assert.equal(task.zentao, 38103)
  assert.equal(renderTask(task), '- [todo] 小写引用 ZT-38103')
})

test('a line without ZT keeps its exact bytes when re-rendered', () => {
  const text = ['# 标题', '', '  缩进的说明', '- [pedding] @Alex 手写 #3', '- [todo] 没有引用'].join('\n')
  const doc = parseDocument(text, { botNames: BOTS })
  // Saving an untouched document is byte-for-byte; only a rewritten line canonicalizes its token.
  assert.equal(serializeDocument(doc), text)

  const canonical = parseDocument('- [pending] @Alex 手写 #3\n- [todo] 没有引用', { botNames: BOTS })
  for (const line of canonical.lines) if (line.task) assert.equal(renderTask(line.task), line.raw)
})

test('merges existing ZT lines by number, keeping @Bot, #item and the separator', () => {
  const text = '- [pending] @Alex 旧标题 #39 · ZT-38103'
  const { doc, updated, added, markedDone } = mergeZentaoBugs(parseDocument(text, { botNames: BOTS }), [
    { id: 38103, title: '新标题\n第二行', status: 'active' }
  ])
  assert.equal(updated, 1)
  assert.equal(added, 0)
  assert.equal(markedDone, 0)
  assert.equal(serializeDocument(doc), '- [pending] @Alex 新标题 第二行 #39 · ZT-38103')
})

test('a resolved or closed ZT line becomes done; any other state is the person’s', () => {
  const doc = parseDocument(
    ['- [pending] @Alex 已解决 ZT-1', '- [pending] @Alex 已关闭 ZT-2', '- [pending] @Alex 还在改 ZT-3'].join('\n'),
    { botNames: BOTS }
  )
  const merged = mergeZentaoBugs(doc, [
    { id: 1, title: '已解决', status: 'resolved' },
    { id: 2, title: '已关闭', status: 'closed' },
    { id: 3, title: '还在改', status: 'active' }
  ])
  assert.equal(merged.markedDone, 2)
  assert.equal(merged.updated, 2)
  assert.equal(
    serializeDocument(merged.doc),
    ['- [done] @Alex 已解决 ZT-1', '- [done] @Alex 已关闭 ZT-2', '- [pending] @Alex 还在改 ZT-3'].join('\n')
  )
})

test('appends unseen bug numbers as [todo] with no bot, once', () => {
  const text = '# 清单\n\n- [pending] @Alex 已有 #1 ZT-1'
  const bugs = [
    { id: 1, title: '已有', status: 'active' },
    { id: 9, title: '新的缺陷标题', status: 'active' },
    { id: 9, title: '重复的编号', status: 'active' },
    { id: 7, title: '已经关闭的不加', status: 'closed' }
  ]
  const first = mergeZentaoBugs(parseDocument(text, { botNames: BOTS }), bugs)
  assert.equal(first.added, 1)
  const out = serializeDocument(first.doc)
  assert.ok(out.endsWith('- [todo] 新的缺陷标题 ZT-9'), out)
  assert.ok(!out.includes('ZT-7'))
  assert.ok(out.includes('- [pending] @Alex 已有 #1 ZT-1'))

  // A second sync adds nothing and rewrites nothing.
  const second = mergeZentaoBugs(first.doc, bugs)
  assert.equal(second.added, 0)
  assert.equal(second.updated, 0)
  assert.equal(serializeDocument(second.doc), out)
})

test('Zentao titles lose line breaks and stop at 100 characters', () => {
  assert.equal(normalizeZentaoTitle('一\n二\t三'), '一 二 三')
  assert.equal(normalizeZentaoTitle('字'.repeat(120)).length, 100)
})

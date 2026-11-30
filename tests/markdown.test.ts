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
  nextState,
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
    renderTask({ prefix: '- ', state: 'done', stateToken: 'done', gap: ' ', bot: 'CI', title: '收尾', item: 8, tail: '' }),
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

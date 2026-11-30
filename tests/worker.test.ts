// The worker's two panel handlers over a mock Orca host, with the CLI call stood in for.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { CliResult, RunOptions } from '../src/cli'
import { parseEnvelope } from '../src/cli'
import * as worker from '../src/worker'

type Reply = { ok: true; result: unknown } | { ok: false; error: string }

const BOT_LIST = {
  bots: [
    { id: 'b1', name: 'Alex', agent: 'claude', paused: false, specialty: '分派' },
    { id: 'b2', name: 'close ai', agent: 'codex', paused: true, specialty: '' },
    { id: 'b3', name: '', agent: 'claude' }
  ]
}

const ITEMS: Record<string, unknown> = {
  Alex: {
    items: [
      { uid: 'a1', number: 1, title: '进行中', status: 'in_progress', updatedAt: 11 },
      { uid: 'a2', number: '2', title: '字符串编号', status: 'done', updatedAt: 12 },
      { uid: 'a3', title: '没有编号', status: 'done' }
    ]
  },
  'close ai': { items: [{ uid: 'c1', number: 9, title: '等待', status: 'waiting', updatedAt: 21 }] }
}

const WORK: Record<string, unknown> = {
  Alex: { items: [{ id: 'w1', title: '一条工作', agent: 'claude', state: 'working', startedAt: 5 }] },
  'close ai': { items: [] }
}

/** Answers by the command line the worker asked for; every test sets its own. */
function stubCli(replies: (options: RunOptions) => Reply): void {
  worker.setCliRunner(async <T>(options: RunOptions): Promise<CliResult<T>> => {
    const reply = replies(options)
    return reply.ok ? { ok: true, value: reply.result as T } : { ok: false, error: reply.error }
  })
}

function defaultReply(options: RunOptions): Reply {
  const args = options.args
  if (args[0] === 'bot' && args[1] === 'list') return { ok: true, result: BOT_LIST }
  if (args[0] === 'bot' && args[1] === 'item' && args[2] === 'list') {
    const bot = args[args.indexOf('--bot') + 1]
    return ITEMS[bot] ? { ok: true, result: ITEMS[bot] } : { ok: false, error: `no bot ${bot}` }
  }
  if (args[0] === 'bot' && args[1] === 'work' && args[2] === 'list') {
    const bot = args[args.indexOf('--bot') + 1]
    return WORK[bot] ? { ok: true, result: WORK[bot] } : { ok: false, error: `no bot ${bot}` }
  }
  if (args[0] === 'bot' && args[1] === 'item' && (args[2] === 'show' || args[2] === 'comment')) {
    return {
      ok: true,
      result: { item: { uid: 'a1', number: 1, title: '进行中', status: 'in_progress', updatedAt: 11 }, events: [] }
    }
  }
  if (args[0] === 'orchestration' && args[1] === 'send') {
    return { ok: true, result: { messageId: 'm-1', taskId: 't-1' } }
  }
  return { ok: false, error: `unexpected command: ${args.join(' ')}` }
}

test('bots.snapshot aggregates items and work for every bot, skipping bad rows', async () => {
  stubCli(defaultReply)
  const shown: RunOptions[] = []
  worker.setCliRunner(async <T>(options: RunOptions): Promise<CliResult<T>> => {
    shown.push(options)
    const reply = defaultReply(options)
    return reply.ok ? { ok: true, value: reply.result as T } : { ok: false, error: reply.error }
  })

  const host = mockHost()
  const run = await mountWorker(worker, { host, events: ['agent.status.changed'] })
  const result = await run.request('bots.snapshot', { force: true })

  assert.deepEqual(result.bots.map((bot) => bot.name), ['Alex', 'close ai'])
  assert.equal(result.bots[1].paused, true)
  assert.deepEqual(result.itemsByBot.Alex.map((item) => item.number), [1, 2])
  assert.equal(result.itemsByBot.Alex[0].status, 'in_progress')
  assert.equal(result.worksByBot.Alex[0].state, 'working')
  assert.deepEqual(result.errorsByBot, {})
  assert.ok(result.fetchedAt > 0)

  // One list call, then an item and a work call per bot, all with --json.
  const lines = shown.map((call) => call.args.join(' '))
  assert.ok(lines.includes('bot list --json'))
  assert.ok(lines.includes('bot item list --bot Alex --all --limit 50 --json'))
  assert.ok(lines.includes('bot work list --bot Alex --json'))
  assert.ok(lines.includes('bot item list --bot close ai --all --limit 50 --json'))
  assert.ok(shown.every((call) => call.args.includes('--json')))
  assert.deepEqual(run.refusals, [])
  await run.deactivate()
})

test('bots.snapshot caches the last answer in storage', async () => {
  stubCli(defaultReply)
  const host = mockHost()
  const run = await mountWorker(worker, { host })
  await run.request('bots.snapshot', { force: true })
  const stored = host.data().storage as Record<string, unknown>
  const cached = stored.snapshot as { bots: { name: string }[]; fetchedAt: number }
  assert.deepEqual(cached.bots.map((bot) => bot.name), ['Alex', 'close ai'])
  assert.deepEqual((stored['items:alex'] as { number: number }[]).map((item) => item.number), [1, 2])
  await run.deactivate()
})

test('a fresh cached snapshot answers without asking the CLI again', async () => {
  let calls = 0
  worker.setCliRunner(async <T>(options: RunOptions): Promise<CliResult<T>> => {
    calls++
    const reply = defaultReply(options)
    return reply.ok ? { ok: true, value: reply.result as T } : { ok: false, error: reply.error }
  })
  const host = mockHost()
  const run = await mountWorker(worker)

  const first = await run.request('bots.snapshot', { force: true })
  const before = calls
  const second = await run.request('bots.snapshot', {})
  assert.equal(calls, before)
  assert.equal(second.fetchedAt, first.fetchedAt)
  await run.deactivate()
})

test('a previously cached snapshot is dropped once the CLI stops answering', async () => {
  stubCli(defaultReply)
  const host = mockHost()
  const cacheRun = await mountWorker(worker, { host })
  await cacheRun.request('bots.snapshot', { force: true })
  assert.ok(host.data().storage.snapshot, 'a snapshot was cached')
  await cacheRun.deactivate()

  stubCli(() => ({ ok: false, error: 'orca CLI not found' }))
  const run = await mountWorker(worker, { host })
  const result = await run.request('bots.snapshot', { force: true })
  assert.deepEqual(result.bots, [])
  assert.equal(host.data().storage.snapshot, undefined, 'the stale cache is gone')
  await run.deactivate()
})

test('a failing bot list surfaces the CLI message and stores nothing', async () => {
  stubCli(() => ({ ok: false, error: 'There is no bot named nope' }))
  const host = mockHost()
  const run = await mountWorker(worker)
  const result = await run.request('bots.snapshot', { force: true })
  assert.deepEqual(result.bots, [])
  assert.deepEqual(result.errorsByBot[''], [{ command: 'bot list', message: 'There is no bot named nope' }])
  assert.deepEqual(host.data().storage, {})
  assert.ok(run.logs.some((line) => line.includes('There is no bot named nope')))
  await run.deactivate()
})

test('one bot failing does not sink the snapshot', async () => {
  stubCli((options) => {
    if (options.args.includes('close ai') && options.args[1] === 'item') {
      return { ok: false, error: 'item list timed out' }
    }
    return defaultReply(options)
  })
  const run = await mountWorker(worker)
  const result = await run.request('bots.snapshot', { force: true })
  assert.equal(result.bots.length, 2)
  assert.deepEqual(result.itemsByBot['close ai'], [])
  assert.deepEqual(result.errorsByBot['close ai'], [{ command: 'bot item list', message: 'item list timed out' }])
  assert.equal(result.worksByBot['close ai'].length, 0)
  await run.deactivate()
})

test('the environment setting reaches every bot command, and send uses --on', async () => {
  const seen: RunOptions[] = []
  worker.setCliRunner(async <T>(options: RunOptions): Promise<CliResult<T>> => {
    seen.push(options)
    const reply = defaultReply(options)
    return reply.ok
      ? { ok: true, value: reply.result as T, command: 'C:\\Orca\\orca.exe' }
      : { ok: false, error: reply.error, command: 'C:\\Orca\\orca.exe' }
  })
  const host = mockHost({ settings: { environment: ' office-mac ' } })
  const run = await mountWorker(worker, { host })

  const snapshot = await run.request('bots.snapshot', { force: true })
  assert.equal(snapshot.environment, 'office-mac', 'the setting is trimmed and reported back')
  assert.equal(snapshot.cli, 'C:\\Orca\\orca.exe', 'the CLI that answered is reported back')
  await run.request('item.detail', { botName: 'Alex', number: 1, uid: 'a1' })
  await run.request('item.comment', { botName: 'Alex', number: 1, uid: 'a1', text: '收到' })
  const assigned = await run.request('task.assign', { botName: 'Alex', title: '甲', lineText: '- [todo] 甲' })
  assert.equal(assigned.ok, true)

  const botCalls = seen.filter((call) => call.args[0] === 'bot')
  // bot list, one item list and one work list per bot, item show, item comment, plus find lookups.
  assert.ok(botCalls.length >= 6, `saw ${botCalls.length} bot calls`)
  for (const call of botCalls) {
    assert.equal(call.args[call.args.indexOf('--environment') + 1], 'office-mac', call.args.join(' '))
  }
  const sent = seen.find((call) => call.args[0] === 'orchestration')!
  assert.equal(sent.args[sent.args.indexOf('--on') + 1], 'office-mac')
  assert.ok(!sent.args.includes('--environment'), 'send carries --on, never --environment')
  await run.deactivate()
})

test('both failed commands of one bot are listed apart, with the command named', async () => {
  stubCli((options) => {
    if (options.args[0] === 'bot' && options.args[1] === 'item' && options.args[2] === 'list') {
      return { ok: false, error: 'items down (exit code 1)' }
    }
    if (options.args[0] === 'bot' && options.args[1] === 'work') {
      return { ok: false, error: 'work down (ETIMEDOUT)' }
    }
    return defaultReply(options)
  })
  const run = await mountWorker(worker)
  const result = await run.request('bots.snapshot', { force: true })
  assert.deepEqual(result.errorsByBot.Alex, [
    { command: 'bot item list', message: 'items down (exit code 1)' },
    { command: 'bot work list', message: 'work down (ETIMEDOUT)' }
  ])
  await run.deactivate()
})

test('task.assign handoffs to the bot Home Chat with no --chat flag, then records it', async () => {
  const seen: string[][] = []
  stubCli((options) => {
    seen.push([...options.args])
    return defaultReply(options)
  })
  const host = mockHost()
  const run = await mountWorker(worker, { host })

  const result = await run.request('task.assign', {
    botName: 'Alex',
    title: '  整理发版清单  ',
    lineText: '- [todo] 整理发版清单',
    fileHint: '/work/tasks.todo.md'
  })

  assert.equal(result.ok, true)
  assert.equal(result.botName, 'Alex')
  assert.equal(result.title, '整理发版清单')
  assert.equal(result.messageId, 'm-1')
  assert.equal(result.taskId, 't-1')

  const sent = seen.find((args) => args[0] === 'orchestration')!
  assert.ok(sent)
  assert.equal(sent[sent.indexOf('--to') + 1], 'bot:Alex')
  assert.equal(sent[sent.indexOf('--type') + 1], 'handoff')
  assert.equal(sent[sent.indexOf('--subject') + 1], '整理发版清单')
  assert.ok(!sent.includes('--chat'), 'a handoff must land in the Home Chat, never a new chat')
  assert.ok(!sent.includes('--on'), 'a local send names no server')
  assert.ok(sent[sent.indexOf('--body') + 1].includes('Todo file: /work/tasks.todo.md'))

  const records = host.data().storage.assignments as { botName: string; title: string; ok: boolean }[]
  assert.equal(records.length, 1)
  assert.equal(records[0].botName, 'Alex')
  assert.equal(records[0].ok, true)

  const notes = host.callsOf('notifications.show')
  assert.equal(notes.length, 1)
  assert.deepEqual(run.refusals, [])
  await run.deactivate()
})

test('a failed handoff is reported and still recorded, so the row can say so', async () => {
  stubCli((options) => {
    if (options.args[0] === 'orchestration') return { ok: false, error: 'bot is paused' }
    return defaultReply(options)
  })
  const host = mockHost()
  const run = await mountWorker(worker, { host })
  const result = await run.request('task.assign', { botName: 'Alex', title: '甲', lineText: '- [todo] 甲' })
  assert.equal(result.ok, false)
  assert.equal(result.error, 'bot is paused')
  assert.equal(result.messageId, null)
  const records = host.data().storage.assignments as { ok: boolean; error?: string }[]
  assert.equal(records[0].ok, false)
  assert.equal(records[0].error, 'bot is paused')
  await run.deactivate()
})

test('task.assign refuses a missing bot or title before touching the CLI', async () => {
  let calls = 0
  stubCli((options) => {
    calls++
    return defaultReply(options)
  })
  const run = await mountWorker(worker)
  await assert.rejects(run.request('task.assign', { botName: '', title: '甲', lineText: '' }), /botName/)
  await assert.rejects(run.request('task.assign', { botName: 'Alex', title: '  ', lineText: '' }), /title/)
  assert.equal(calls, 0)
  await run.deactivate()
})

test('agent.status.changed refreshes and posts bots.updated to open editors', async () => {
  stubCli(defaultReply)
  const run = await mountWorker(worker, { events: ['agent.status.changed'] })
  await run.emit('agent.status.changed', {
    workspaceId: null,
    paneKey: 'tab-1:pane-1',
    state: 'working',
    receivedAt: 1
  })
  await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.ok(run.posts.length >= 1)
  assert.equal(run.posts[0].event, 'bots.updated')
  assert.deepEqual(run.refusals, [])
  await run.deactivate()
})

/* ------------------------------ Zentao sync ------------------------------ */

test('zentao.sync runs the script, seeds the table from the document and broadcasts', async () => {
  const seen: string[] = []
  worker.setZentaoRunner(async (options) => {
    seen.push(options.script)
    return {
      ok: true,
      value: {
        isLoginPage: false,
        recTotal: 2,
        bugs: [
          { id: 38103, title: '活动缺陷', status: 'active' },
          { id: 37019, title: '已解决缺陷', status: 'resolved' }
        ]
      },
      interpreter: 'python3'
    }
  })
  const host = mockHost({ settings: { zentaoScript: ' /opt/zentao.py ' } })
  const run = await mountWorker(worker, { host })

  const result = await run.request('zentao.sync', {
    lines: [{ id: 38103, status: 'pending', title: '手写标题' }]
  })

  assert.equal(result.ok, true)
  assert.equal(result.script, '/opt/zentao.py')
  assert.deepEqual(seen, ['/opt/zentao.py'])
  // A first sync keeps the state the document already carries.
  assert.equal(result.states['38103'].status, 'pending')
  // Zentao says the fix is in, so the badge everywhere becomes done.
  assert.equal(result.states['37019'].status, 'done')
  const stored = host.data().storage as Record<string, { status: string; title: string }>
  assert.equal(stored['zentao:38103'].status, 'pending')
  assert.equal(stored['zentao:38103'].title, '活动缺陷')
  assert.equal(stored['zentao:37019'].status, 'done')
  assert.ok(run.posts.some((post) => post.event === 'zentao.updated'))
  await run.deactivate()
})

test('a failed Zentao query comes back with the interpreter’s words and writes no state', async () => {
  worker.setZentaoRunner(async () => ({ ok: false, error: 'python3: cannot open /opt/query.py' }))
  const host = mockHost({ settings: { zentaoScript: '/opt/query.py' } })
  const run = await mountWorker(worker, { host })

  const result = await run.request('zentao.sync', {})

  assert.equal(result.ok, false)
  assert.equal(result.error, 'python3: cannot open /opt/query.py')
  assert.deepEqual(host.data().storage, {})
  assert.ok(run.logs.some((line) => line.includes('cannot open')))
  await run.deactivate()
})

test('a login page is an error with a hint, not an empty bug list', async () => {
  worker.setZentaoRunner(async () => ({
    ok: true,
    value: { isLoginPage: true, recTotal: 0, bugs: [] },
    interpreter: 'python3'
  }))
  const run = await mountWorker(worker, { host: mockHost({ settings: { zentaoScript: '/opt/query.py' } }) })
  const result = await run.request('zentao.sync', {})
  assert.equal(result.ok, false)
  assert.ok(result.error?.includes('登录页'), result.error)
  await run.deactivate()
})

test('zentao.setState writes one entry, answers the table and tells every open editor', async () => {
  const host = mockHost()
  const run = await mountWorker(worker, { host })

  const states = await run.request('zentao.setState', { id: 38103, status: 'done', title: '修完' })
  assert.equal(states['38103'].status, 'done')

  const stored = host.data().storage as Record<string, { status: string; title: string; updatedAt: number }>
  assert.equal(stored['zentao:38103'].status, 'done')
  assert.equal(stored['zentao:38103'].title, '修完')
  assert.ok(stored['zentao:38103'].updatedAt > 0)

  const post = run.posts.find((row) => row.event === 'zentao.updated')
  assert.deepEqual(post?.payload, { id: 38103, fetchedAt: stored['zentao:38103'].updatedAt })
  assert.deepEqual(await run.request('zentao.states'), states)
  await assert.rejects(run.request('zentao.setState', { id: Number.NaN, status: 'todo' }), /id and status/)
  await run.deactivate()
})

test('parseEnvelope reads the CLI envelope and ignores a banner before it', () => {
  assert.deepEqual(parseEnvelope<{ a: number }>('{"ok":true,"result":{"a":1}}'), { ok: true, value: { a: 1 } })
  assert.deepEqual(parseEnvelope('warning: hi\n{"ok":true,"result":[1,2]}'), { ok: true, value: [1, 2] })
  assert.deepEqual(parseEnvelope('{"ok":false,"error":{"code":"x","message":"boom"}}'), { ok: false, error: 'boom' })
  assert.deepEqual(parseEnvelope('{"ok":false,"error":{"code":"x"}}'), { ok: false, error: 'x' })
  assert.equal(parseEnvelope('not json'), null)
  assert.equal(parseEnvelope(''), null)
})

// Zentao support without Orca: which script the probe finds, how python is called (argv arrays,
// never a shell string), how the script's JSON is read, and how the shared state table decides a
// badge in every open file.
import { assert, test } from 'orca/testing'
import { win32 as winPath } from 'node:path'
import type { Exec } from '../src/cli'
import { parseDocument, serializeDocument } from '../src/markdown'
import {
  ZENTAO_SCRIPT_NAME,
  effectiveTaskState,
  missingZentaoScriptError,
  parseZentaoQuery,
  pythonCommands,
  resolveZentaoScript,
  runZentaoQuery,
  zentaoScriptCandidates
} from '../src/zentao'

const CODEX = `/home/me/.codex/skills/zentao-bug-query/scripts/${ZENTAO_SCRIPT_NAME}`
const CLAUDE = `/home/me/.claude/skills/zentao-bug-query/scripts/${ZENTAO_SCRIPT_NAME}`

/** The real script's output shape, from one run on 2026-12-01. */
const SAMPLE = JSON.stringify({
  url: 'https://zentao.example/zentao/my-work-bug-assignedTo-0-id_desc-14-100-1.html',
  isLoginPage: false,
  recTotal: 2,
  count: 2,
  bugs: [
    {
      id: 38103,
      title: '流程设计：条件分支 新增规则\n选择流程信息的审批结论 保存模型失败',
      pri: 2,
      severity: 3,
      type: 'codeerror',
      status: 'active',
      assignedTo: 'hewenqiang',
      url: 'https://zentao.example/zentao/bug-view-38103.html'
    },
    {
      id: 37019,
      title: '表单绑定流程：内容较长时会遮挡流转记录',
      status: 'resolved',
      assignedTo: 'hewenqiang'
    }
  ],
  htmlPath: null
})

/* ------------------------------ script probe ------------------------------ */

test('an explicit zentaoScript setting wins, even when the file is not there yet', () => {
  assert.equal(resolveZentaoScript('  /custom/query.py  ', {}, 'darwin', '/home/me', () => false), '/custom/query.py')
})

test('an empty setting probes ~/.codex, then ~/.claude', () => {
  assert.deepEqual(zentaoScriptCandidates({}, 'darwin', '/home/me'), [CODEX, CLAUDE])
  assert.equal(resolveZentaoScript('', {}, 'darwin', '/home/me', (path) => path === CODEX), CODEX)
  assert.equal(resolveZentaoScript('', {}, 'darwin', '/home/me', (path) => path === CLAUDE), CLAUDE)
  assert.equal(resolveZentaoScript('', {}, 'darwin', '/home/me', () => false), null)
})

test('Windows adds %USERPROFILE%\\.codex after the two home paths', () => {
  const homeCodex = winPath.join('/home/me', '.codex', 'skills', 'zentao-bug-query', 'scripts', ZENTAO_SCRIPT_NAME)
  const profileCodex = winPath.join('C:\\Users\\me', '.codex', 'skills', 'zentao-bug-query', 'scripts', ZENTAO_SCRIPT_NAME)
  const candidates = zentaoScriptCandidates({ USERPROFILE: 'C:\\Users\\me' }, 'win32', '/home/me')
  assert.equal(candidates[0], homeCodex)
  assert.equal(candidates[2], profileCodex)
  assert.equal(
    resolveZentaoScript('', { USERPROFILE: 'C:\\Users\\me' }, 'win32', '/home/me', (path) => path === profileCodex),
    profileCodex
  )
})

test('the missing-script error names the setting and every tried path', () => {
  const message = missingZentaoScriptError({}, 'darwin', '/home/me')
  assert.ok(message.includes('zentaoScript'), message)
  assert.ok(message.includes(CODEX), message)
  assert.ok(message.includes(CLAUDE), message)
})

/* ------------------------------ python call ------------------------------ */

test('POSIX uses python3; Windows tries python, then py -3', () => {
  assert.deepEqual(pythonCommands('darwin'), [{ file: 'python3', args: [] }])
  assert.deepEqual(pythonCommands('win32'), [
    { file: 'python', args: [] },
    { file: 'py', args: ['-3'] }
  ])
})

test('the script path is one argv element, and a missing interpreter falls through', async () => {
  const calls: { file: string; args: string[] }[] = []
  const exec: Exec = (file, args, _options, callback) => {
    calls.push({ file, args })
    if (file === 'python') return callback({ code: 'ENOENT', message: 'spawn python ENOENT' }, '', '')
    callback(null, SAMPLE, '')
  }

  const result = await runZentaoQuery({ script: '/opt/query.py', platform: 'win32', env: {}, exec })
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.interpreter, 'py')
  assert.deepEqual(calls, [
    { file: 'python', args: ['/opt/query.py'] },
    { file: 'py', args: ['-3', '/opt/query.py'] }
  ])
  assert.equal(result.value.bugs.length, 2)
})

test('a Windows python that starts but fails still falls through to py -3', async () => {
  const calls: string[] = []
  const exec: Exec = (file, _args, _options, callback) => {
    calls.push(file)
    if (file === 'python') return callback({ code: 9009, message: 'Command failed' }, '', 'Python was not found')
    callback(null, SAMPLE, '')
  }
  const result = await runZentaoQuery({ script: 'C:\\query.py', platform: 'win32', env: {}, exec })
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.interpreter, 'py')
  assert.deepEqual(calls, ['python', 'py'])
})

test('an interpreter that answers with an error stops the fall-through and keeps its words', async () => {
  const exec: Exec = (_file, _args, _options, callback) => {
    callback({ code: 1, message: 'Command failed' }, '', 'Traceback: cannot import zentao_client')
  }
  const result = await runZentaoQuery({ script: '/opt/query.py', platform: 'darwin', env: {}, exec })
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.ok(result.error.includes('cannot import zentao_client'), result.error)
  assert.ok(result.error.includes('exit code 1'), result.error)
})

/* ------------------------------ output shape ------------------------------ */

test('reads the script’s bare JSON object, folding newlines and statuses', () => {
  const parsed = parseZentaoQuery(`warning: cookie\n${SAMPLE}`)
  assert.ok(parsed)
  if (!parsed) return
  assert.equal(parsed.isLoginPage, false)
  assert.equal(parsed.recTotal, 2)
  assert.deepEqual(parsed.bugs[0], {
    id: 38103,
    title: '流程设计：条件分支 新增规则 选择流程信息的审批结论 保存模型失败',
    status: 'active'
  })
  assert.equal(parsed.bugs[1].status, 'resolved')
})

test('rejects anything that is not the script’s answer', () => {
  assert.equal(parseZentaoQuery('not json'), null)
  assert.equal(parseZentaoQuery('{"isLoginPage":true}'), null)
  assert.equal(parseZentaoQuery('{"ok":true,"result":{"bugs":[]}}'), null)
})

/* --------------------------- cross-file binding --------------------------- */

test('the shared table decides the badge in every file without rewriting either text', () => {
  const a = parseDocument('- [pending] @Alex 修 A ZT-38103')
  const b = parseDocument('- [todo] 同一个缺陷，另一份文件 ZT-38103')
  const states = { '38103': { status: 'done' as const, title: '修 A', updatedAt: 1 } }

  assert.equal(effectiveTaskState(a.lines[0].task!, states), 'done')
  assert.equal(effectiveTaskState(b.lines[0].task!, states), 'done')
  // The table is for display: neither file's text is touched.
  assert.equal(serializeDocument(a), '- [pending] @Alex 修 A ZT-38103')
  assert.equal(serializeDocument(b), '- [todo] 同一个缺陷，另一份文件 ZT-38103')

  // With no entry yet, each line shows its own token.
  assert.equal(effectiveTaskState(a.lines[0].task!, {}), 'pending')
  assert.equal(effectiveTaskState(b.lines[0].task!, {}), 'todo')
})

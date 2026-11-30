// A smoke test against this machine's real `orca` CLI: bots, items and work are aggregated and
// the sample document merges against them. It asserts shape, not this person's data, so it stays
// honest on a machine with no bots while still exercising the whole CLI path where they exist.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as worker from '../../src/worker'
import { applyRemoteDone, importOpenTasks, parseDocument, serializeDocument } from '../../src/markdown'
import { readFileSync } from 'node:fs'

const SAMPLE = new URL('../../tasks.todo.md', import.meta.url)

test('the real orca CLI answers a snapshot the document can merge with', async () => {
  const run = await mountWorker(worker, { host: mockHost() })
  const snapshot = await run.request('bots.snapshot', { force: true })

  assert.ok(Array.isArray(snapshot.bots))
  assert.equal(typeof snapshot.fetchedAt, 'number')
  assert.ok(snapshot.fetchedAt > 0)
  for (const bot of snapshot.bots) {
    assert.ok(bot.name.length > 0, 'every bot has a name')
    assert.ok(Array.isArray(snapshot.itemsByBot[bot.name]), `${bot.name} has an items row`)
    assert.ok(Array.isArray(snapshot.worksByBot[bot.name]), `${bot.name} has a work row`)
  }

  const text = readFileSync(SAMPLE, 'utf8')
  const botNames = snapshot.bots.map((bot) => bot.name)
  const doc = parseDocument(text, { botNames })

  // Importing is what the toolbar button does; it must never touch a line outside its section.
  const imported = importOpenTasks(doc, snapshot, { botNames })
  const merged = serializeDocument(imported.doc)
  for (const line of text.split('\n')) {
    if (line.includes('Bot 进行中任务') || /^- \[pending\] @/.test(line)) continue
    assert.ok(merged.includes(line), `import kept: ${line}`)
  }

  // Linking/remote-done rewrites only `[pending]` task lines, so every non-task line survives.
  const applied = applyRemoteDone(imported.doc, snapshot)
  const after = serializeDocument(applied.doc)
  for (const line of merged.split('\n')) {
    if (/^[ ]*[-*+] \[(todo|pending|done|pedding)\]/i.test(line)) continue
    assert.ok(after.includes(line), `merge kept: ${line}`)
  }

  assert.deepEqual(run.refusals, [])
  await run.deactivate()
})

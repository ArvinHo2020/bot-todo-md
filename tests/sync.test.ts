// Document sync in Node with the real frame shell: edit → save → outside write → merge.
import { assert, mockEditorHost, test } from 'orca/testing'
import { diffHunks, mergeText, start } from '../src/editor/sync'

test('identical values merge to either side', () => {
  assert.equal(mergeText('a\nb', 'a\nb', 'a\nb'), 'a\nb')
  assert.equal(mergeText('a\nb', 'a\nb\nc', 'a\nb'), 'a\nb\nc')
  assert.equal(mergeText('a\nb', 'a\nb', 'a\nB'), 'a\nB')
})

test('a local edit and an outside edit to different lines both survive', () => {
  const base = ['# 待办', '', '- [todo] 甲', '- [todo] 乙', '- [todo] 丙'].join('\n')
  const mine = ['# 待办', '', '- [done] 甲', '- [todo] 乙', '- [todo] 丙'].join('\n')
  const outside = ['# 待办（改）', '', '- [todo] 甲', '- [todo] 乙', '- [todo] 丙'].join('\n')
  assert.equal(mergeText(base, outside, mine), ['# 待办（改）', '', '- [done] 甲', '- [todo] 乙', '- [todo] 丙'].join('\n'))
})

test('when both sides change the same line, the local text wins', () => {
  const base = '- [todo] 甲'
  const mine = '- [done] 甲'
  const outside = '- [pending] @Bot 甲'
  assert.equal(mergeText(base, outside, mine), '- [done] 甲')
})

test('an outside append after a local change lands after it', () => {
  const base = ['a', 'b'].join('\n')
  const mine = ['A', 'b'].join('\n')
  const outside = ['a', 'b', 'c'].join('\n')
  assert.equal(mergeText(base, outside, mine), ['A', 'b', 'c'].join('\n'))
})

test('a local append and an outside append keep both, outside first', () => {
  const base = 'a'
  const mine = 'a\nmine'
  const outside = 'a\ntheirs'
  assert.equal(mergeText(base, outside, mine), 'a\ntheirs\nmine')
})

test('a ZT-bound line survives a merge like any other line', () => {
  const base = ['- [pending] @Alex 甲 #39 · ZT-38103', '- [todo] 乙'].join('\n')
  const mine = ['- [done] @Alex 甲 #39 · ZT-38103', '- [todo] 乙'].join('\n')
  const outside = ['- [pending] @Alex 甲 #39 · ZT-38103', '- [todo] 乙（外部改）'].join('\n')
  assert.equal(
    mergeText(base, outside, mine),
    ['- [done] @Alex 甲 #39 · ZT-38103', '- [todo] 乙（外部改）'].join('\n')
  )
})

test('diffHunks names the changed base range', () => {
  assert.deepEqual(diffHunks(['a', 'b', 'c'], ['a', 'B', 'c']), [{ start: 1, end: 2, lines: ['B'] }])
  assert.deepEqual(diffHunks(['a'], ['a', 'b']), [{ start: 1, end: 1, lines: ['b'] }])
  assert.deepEqual(diffHunks(['a', 'b'], ['a']), [{ start: 1, end: 2, lines: [] }])
})

test('a person’s edit saves, and an outside write replaces the view without a banner', async () => {
  const file = '- [todo] 甲\n- [todo] 乙'
  const host = mockEditorHost({ text: file })
  const doc = await start()
  assert.equal(doc.value, file)
  assert.equal(doc.readOnly, false)

  const replaced: string[] = []
  doc.onReplace((value) => replaced.push(value))

  doc.change('- [done] 甲\n- [todo] 乙')
  await host.flush()
  assert.equal(host.text, '- [done] 甲\n- [todo] 乙')

  host.replace('- [done] 甲\n- [pending] @Alex 乙 #3')
  await host.flush()
  assert.deepEqual(replaced, ['- [done] 甲\n- [pending] @Alex 乙 #3'])
  assert.equal(doc.value, '- [done] 甲\n- [pending] @Alex 乙 #3')

  doc.dispose()
  host.dispose()
})

test('an edit racing an outside write is merged, not dropped', async () => {
  const base = ['# 清单', '- [todo] 甲', '- [todo] 乙'].join('\n')
  const host = mockEditorHost({ text: base })
  const doc = await start()

  doc.change(['# 清单', '- [done] 甲', '- [todo] 乙'].join('\n'))
  host.replace(['# 清单（外部）', '- [todo] 甲', '- [todo] 乙'].join('\n'))
  await host.flush()

  assert.equal(host.text, ['# 清单（外部）', '- [done] 甲', '- [todo] 乙'].join('\n'))

  doc.dispose()
  host.dispose()
})

test('a read-only document refuses the edit and keeps the draft', async () => {
  const host = mockEditorHost({ text: '- [todo] 甲' }, { readOnly: true })
  const doc = await start()
  assert.equal(doc.readOnly, true)
  doc.change('- [done] 甲')
  await host.flush().catch(() => undefined)
  assert.equal(host.text, '- [todo] 甲')
  doc.dispose()
  host.dispose()
})

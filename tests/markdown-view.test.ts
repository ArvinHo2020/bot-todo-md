// The reading view's Markdown: inline splitting, block classification, and the safety rules
// that keep a title from becoming markup.
import { assert, test } from 'orca/testing'
import {
  classifyLines,
  groupLines,
  inlineText,
  isSafeUrl,
  parseInline,
  type InlineNode,
  type SourceLine
} from '../src/editor/markdown-view'
import { parseTaskLine } from '../src/markdown'

function plain(source: string): SourceLine[] {
  return source.split('\n').map((raw) => ({ raw, task: parseTaskLine(raw, ['Alex', 'CI', 'close ai']) }))
}

test('inline code keeps its text and hides the backticks', () => {
  const nodes = parseInline('用 `.todo.md` 打开')
  assert.deepEqual(nodes, [
    { kind: 'text', text: '用 ' },
    { kind: 'code', text: '.todo.md' },
    { kind: 'text', text: ' 打开' }
  ])
  assert.equal(inlineText(nodes), '用 .todo.md 打开')
})

test('double backticks hold a literal backtick', () => {
  const nodes = parseInline('``a ` b``')
  assert.deepEqual(nodes, [{ kind: 'code', text: 'a ` b' }])
})

test('bold, italic and strikethrough', () => {
  assert.deepEqual(parseInline('**粗**'), [{ kind: 'strong', children: [{ kind: 'text', text: '粗' }] }])
  assert.deepEqual(parseInline('__粗__'), [{ kind: 'strong', children: [{ kind: 'text', text: '粗' }] }])
  assert.deepEqual(parseInline('*斜*'), [{ kind: 'em', children: [{ kind: 'text', text: '斜' }] }])
  assert.deepEqual(parseInline('_斜_'), [{ kind: 'em', children: [{ kind: 'text', text: '斜' }] }])
  assert.deepEqual(parseInline('~~删~~'), [{ kind: 'del', children: [{ kind: 'text', text: '删' }] }])
})

test('inline Markdown nests', () => {
  const nodes = parseInline('**粗 `码` 粗**')
  assert.deepEqual(nodes, [
    {
      kind: 'strong',
      children: [
        { kind: 'text', text: '粗 ' },
        { kind: 'code', text: '码' },
        { kind: 'text', text: ' 粗' }
      ]
    }
  ])
})

test('a link carries its label and href, and keeps inline markup in the label', () => {
  const nodes = parseInline('see [**docs**](https://example.com/a_b) now')
  assert.equal(nodes[1].kind, 'link')
  const link = nodes[1] as Extract<InlineNode, { kind: 'link' }>
  assert.equal(link.href, 'https://example.com/a_b')
  assert.deepEqual(link.children, [{ kind: 'strong', children: [{ kind: 'text', text: 'docs' }] }])
})

test('unclosed delimiters stay literal text, never half-rendered', () => {
  assert.deepEqual(parseInline('**没闭合'), [{ kind: 'text', text: '**没闭合' }])
  assert.deepEqual(parseInline('`没闭合'), [{ kind: 'text', text: '`没闭合' }])
  assert.deepEqual(parseInline('[label](没闭合'), [{ kind: 'text', text: '[label](没闭合' }])
  assert.deepEqual(parseInline('a * b'), [{ kind: 'text', text: 'a * b' }])
})

test('underscores inside words are not emphasis', () => {
  assert.deepEqual(parseInline('snake_case_name'), [{ kind: 'text', text: 'snake_case_name' }])
})

test('a backslash escapes the marker after it', () => {
  assert.deepEqual(parseInline('\\*不是斜体\\*'), [{ kind: 'text', text: '*不是斜体*' }])
  assert.deepEqual(parseInline('\\`不是代码\\`'), [{ kind: 'text', text: '`不是代码`' }])
})

test('only http, https and mailto links are safe to open', () => {
  assert.equal(isSafeUrl('https://example.com'), true)
  assert.equal(isSafeUrl('http://example.com'), true)
  assert.equal(isSafeUrl('mailto:a@b.c'), true)
  assert.equal(isSafeUrl('javascript:alert(1)'), false)
  assert.equal(isSafeUrl('JaVaScRiPt:alert(1)'), false)
  assert.equal(isSafeUrl('data:text/html,<script>x</script>'), false)
  assert.equal(isSafeUrl('file:///etc/passwd'), false)
  assert.equal(isSafeUrl('java\nscript:alert(1)'), false)
  assert.equal(isSafeUrl(''), false)
})

test('HTML-looking text is data, not markup', () => {
  const nodes = parseInline('<img src=x onerror=alert(1)> **<b>粗</b>**')
  assert.deepEqual(nodes, [
    { kind: 'text', text: '<img src=x onerror=alert(1)> ' },
    { kind: 'strong', children: [{ kind: 'text', text: '<b>粗</b>' }] }
  ])
  // The tree can only ever hold text and parsed delimiters — there is no `html` node to inject.
  assert.equal(inlineText(nodes), '<img src=x onerror=alert(1)> <b>粗</b>')
})

test('headings of every level drop their marker', () => {
  const kinds = classifyLines(plain('# 一\n## 二\n### 三\n#### 四\n##### 五\n###### 六\n####### 七'))
  assert.deepEqual(
    kinds.map((kind) => (kind.kind === 'heading' ? [kind.level, kind.text] : kind.kind)),
    [[1, '一'], [2, '二'], [3, '三'], [4, '四'], [5, '五'], [6, '六'], 'text']
  )
})

test('# without a space is not a heading', () => {
  assert.deepEqual(classifyLines(plain('#标签 不是标题'))[0], { kind: 'text', text: '#标签 不是标题' })
})

test('blockquotes nest and lose their markers', () => {
  const kinds = classifyLines(plain('> 一级\n> > 二级\n> > > 三级'))
  assert.deepEqual(kinds, [
    { kind: 'quote', depth: 1, text: '一级' },
    { kind: 'quote', depth: 2, text: '二级' },
    { kind: 'quote', depth: 3, text: '三级' }
  ])
})

test('rules of three markers in every spelling', () => {
  const kinds = classifyLines(plain('---\n***\n___\n- - -\n45'))
  assert.deepEqual(
    kinds.map((kind) => kind.kind),
    ['hr', 'hr', 'hr', 'hr', 'text']
  )
})

test('bullet, ordered and indented list items', () => {
  const kinds = classifyLines(plain('- 甲\n* 乙\n+ 丙\n  - 缩进\n1. 一\n2) 二\n10. 十'))
  assert.deepEqual(kinds, [
    { kind: 'bullet', indent: 0, text: '甲' },
    { kind: 'bullet', indent: 0, text: '乙' },
    { kind: 'bullet', indent: 0, text: '丙' },
    { kind: 'bullet', indent: 1, text: '缩进' },
    { kind: 'ordered', indent: 0, num: '1', text: '一' },
    { kind: 'ordered', indent: 0, num: '2', text: '二' },
    { kind: 'ordered', indent: 0, num: '10', text: '十' }
  ])
})

test('a fenced block stays code even when its lines look like tasks or headings', () => {
  const kinds = classifyLines(plain(['```md', '- [todo] 不算任务', '# 不算标题', '```', '结尾'].join('\n')))
  assert.deepEqual(kinds, [
    { kind: 'code-open', lang: 'md', marker: '```' },
    { kind: 'code', text: '- [todo] 不算任务' },
    { kind: 'code', text: '# 不算标题' },
    { kind: 'code-close', marker: '```' },
    { kind: 'text', text: '结尾' }
  ])
})

test('an unclosed fence runs to the end of the document', () => {
  const kinds = classifyLines(plain('```\n甲\n乙'))
  assert.deepEqual(kinds.map((kind) => kind.kind), ['code-open', 'code', 'code'])
})

test('a tilde fence and a longer backtick fence both close correctly', () => {
  const kinds = classifyLines(plain('~~~\na\n~~~\n````js\nb\n````'))
  assert.deepEqual(
    kinds.map((kind) => (kind.kind === 'code-open' ? `open:${kind.lang}` : kind.kind)),
    ['open:', 'code', 'code-close', 'open:js', 'code', 'code-close']
  )
})

test('task lines win over list parsing, and `[pedding]` is a task', () => {
  const kinds = classifyLines(plain('- [todo] 甲\n- [pedding] @Alex 乙 #3\n- 普通列表'))
  assert.equal(kinds[0].kind, 'task')
  assert.equal(kinds[1].kind, 'task')
  assert.equal((kinds[1] as Extract<ReturnType<typeof classifyLines>[number], { kind: 'task' }>).task.state, 'pending')
  assert.deepEqual(kinds[2], { kind: 'bullet', indent: 0, text: '普通列表' })
})

test('groups put each fence in one unit and everything else on its own line', () => {
  const groups = groupLines(classifyLines(plain('# 标题\n```js\nx\n```\n尾巴')))
  assert.deepEqual(groups, [
    { kind: 'single', index: 0, line: { kind: 'heading', level: 1, text: '标题' } },
    { kind: 'code', start: 1, end: 4, lang: 'js', marker: '```' },
    { kind: 'single', index: 4, line: { kind: 'text', text: '尾巴' } }
  ])
})

test('the syntax cheat sheet in tasks.todo.md renders as styled list items', () => {
  const kinds = classifyLines(
    plain([
      '- `- [todo] 任务标题`：待指派，行下可以选择 Bot 并「指派领取」。',
      '- `- [pedding] @Bot名 任务标题`：手打的拼写也能识别，保存时按 `[pending]` 写回。'
    ].join('\n'))
  )
  assert.deepEqual(kinds[0], {
    kind: 'bullet',
    indent: 0,
    text: '`- [todo] 任务标题`：待指派，行下可以选择 Bot 并「指派领取」。'
  })
  // The inline code marker and the bracket text inside it are one code node, not a task.
  const nodes = parseInline((kinds[0] as Extract<typeof kinds[number], { kind: 'bullet' }>).text)
  assert.equal(nodes[0].kind, 'code')
  assert.equal((nodes[0] as Extract<InlineNode, { kind: 'code' }>).text, '- [todo] 任务标题')
})

test('each source line maps to exactly one block, so the gutter stays aligned', () => {
  const source = ['# 一', '', '段落', '- 列表', '> 引用', '---', '```', '码', '```', '- [todo] 任务']
  const kinds = classifyLines(plain(source.join('\n')))
  assert.equal(kinds.length, source.length)
  assert.ok(kinds.every((kind) => typeof kind.kind === 'string'))
})
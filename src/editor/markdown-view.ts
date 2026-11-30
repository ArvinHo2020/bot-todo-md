// Markdown for the reading view: classify each source line into a block, and split inline text
// into safe nodes. Nothing here writes to the document, so the disk stays 100% raw Markdown.
//
// Every source line maps to exactly one visual row — that is what keeps the line-number gutter
// aligned and lets a click on any row swap it for its raw Markdown.
import type { ParsedTask } from '../markdown'

/* ------------------------------ inline syntax ------------------------------ */

export type InlineNode =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'strong'; children: InlineNode[] }
  | { kind: 'em'; children: InlineNode[] }
  | { kind: 'del'; children: InlineNode[] }
  | { kind: 'link'; href: string; children: InlineNode[] }

/** Characters a backslash may escape, so `\*` means a literal star. */
const ESCAPABLE = '\\`*_{}[]()#+-.!|~<>'

/** Only these schemes ever become a clickable link; anything else stays plain text. */
export function isSafeUrl(href: string): boolean {
  const url = href.trim()
  if (!url) return false
  // Control characters and whitespace inside a scheme are how `java\nscript:` gets smuggled in.
  if (/[\u0000-\u001f\u007f\s]/.test(url.slice(0, 12))) return false
  return /^(https?:|mailto:)/i.test(url)
}

function isSpace(char: string | undefined): boolean {
  return char === undefined || /\s/.test(char)
}

function wordBefore(source: string, index: number): boolean {
  const prev = source[index - 1]
  return prev !== undefined && /[\p{L}\p{N}]/u.test(prev)
}

function runLength(source: string, at: number, char: string): number {
  let n = 0
  while (source[at + n] === char) n++
  return n
}

/** The offset of a closing run of exactly `size` backticks, or -1. */
function findCodeClose(source: string, from: number, size: number): number {
  let i = from
  while (i < source.length) {
    const at = source.indexOf('`', i)
    if (at < 0) return -1
    const run = runLength(source, at, '`')
    if (run === size) return at
    i = at + run
  }
  return -1
}

/** The offset of a closing delimiter whose preceding character is not whitespace. */
function findDelimClose(source: string, from: number, delim: string): number {
  let i = from
  while (i < source.length) {
    const at = source.indexOf(delim, i)
    if (at < 0) return -1
    if (at > from && !isSpace(source[at - 1])) return at
    i = at + delim.length
  }
  return -1
}

/** `_` only opens emphasis at a word boundary; `*` opens anywhere. */
function findEmClose(source: string, from: number, char: string): number {
  let i = from
  while (i < source.length) {
    const at = source.indexOf(char, i)
    if (at < 0) return -1
    if (at > from && !isSpace(source[at - 1]) && !(char === '_' && /[\p{L}\p{N}]/u.test(source[at + 1] ?? ''))) {
      return at
    }
    i = at + 1
  }
  return -1
}

/** `[label](url)`, with balanced brackets in the label and no unescaped `)` in the url. */
function matchLink(source: string, at: number): { label: string; href: string; end: number } | null {
  if (source[at] !== '[') return null
  let depth = 1
  let i = at + 1
  while (i < source.length) {
    const char = source[i]
    if (char === '\\') {
      i += 2
      continue
    }
    if (char === '[') depth++
    else if (char === ']') {
      depth--
      if (depth === 0) break
    }
    i++
  }
  if (depth !== 0 || source[i] !== ']') return null
  const labelEnd = i
  if (source[labelEnd + 1] !== '(') return null
  let j = labelEnd + 2
  while (j < source.length) {
    const char = source[j]
    if (char === '\\') {
      j += 2
      continue
    }
    if (char === ')') break
    if (char === '\n') return null
    j++
  }
  if (source[j] !== ')') return null
  const href = source.slice(labelEnd + 2, j).trim()
  if (!href) return null
  return { label: source.slice(at + 1, labelEnd), href, end: j + 1 }
}

/**
 * Splits one line of inline Markdown into nodes. Every node comes from a delimiter actually
 * present in the source; an unclosed delimiter degrades to literal text.
 */
export function parseInline(source: string): InlineNode[] {
  const out: InlineNode[] = []
  let buffer = ''
  const flush = () => {
    if (buffer) {
      out.push({ kind: 'text', text: buffer })
      buffer = ''
    }
  }
  let i = 0
  while (i < source.length) {
    const char = source[i]

    if (char === '\\' && i + 1 < source.length && ESCAPABLE.includes(source[i + 1])) {
      buffer += source[i + 1]
      i += 2
      continue
    }

    if (char === '`') {
      const run = runLength(source, i, '`')
      const close = findCodeClose(source, i + run, run)
      if (close >= 0) {
        flush()
        out.push({ kind: 'code', text: source.slice(i + run, close) })
        i = close + run
        continue
      }
      buffer += '`'.repeat(run)
      i += run
      continue
    }

    if (char === '[') {
      const link = matchLink(source, i)
      if (link) {
        flush()
        out.push({ kind: 'link', href: link.href, children: parseInline(link.label) })
        i = link.end
        continue
      }
      buffer += char
      i++
      continue
    }

    if ((char === '*' || char === '_') && source[i + 1] === char) {
      const delim = char + char
      // `___` / `***` are a rule or a stray run, not emphasis around nothing.
      const close = findDelimClose(source, i + 2, delim)
      if (close >= 0 && !isSpace(source[i + 2]) && !(char === '_' && wordBefore(source, i))) {
        flush()
        out.push({ kind: 'strong', children: parseInline(source.slice(i + 2, close)) })
        i = close + 2
        continue
      }
      buffer += delim
      i += 2
      continue
    }

    if (char === '~' && source[i + 1] === '~') {
      const close = findDelimClose(source, i + 2, '~~')
      if (close >= 0 && !isSpace(source[i + 2])) {
        flush()
        out.push({ kind: 'del', children: parseInline(source.slice(i + 2, close)) })
        i = close + 2
        continue
      }
      buffer += '~~'
      i += 2
      continue
    }

    if (char === '*' || char === '_') {
      const opensWord = char === '_' && wordBefore(source, i)
      if (!opensWord && !isSpace(source[i + 1])) {
        const close = findEmClose(source, i + 1, char)
        if (close >= 0) {
          flush()
          out.push({ kind: 'em', children: parseInline(source.slice(i + 1, close)) })
          i = close + 1
          continue
        }
      }
      buffer += char
      i++
      continue
    }

    buffer += char
    i++
  }
  flush()
  return out
}

/** The plain text of inline nodes, e.g. for a tooltip or a test assertion. */
export function inlineText(nodes: readonly InlineNode[]): string {
  return nodes
    .map((node) => {
      switch (node.kind) {
        case 'text':
        case 'code':
          return node.text
        default:
          return inlineText(node.children)
      }
    })
    .join('')
}

/* -------------------------------- block kinds -------------------------------- */

export type SourceLine = { raw: string; task: ParsedTask | null }

export type LineKind =
  | { kind: 'blank' }
  | { kind: 'text'; text: string }
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'hr' }
  | { kind: 'quote'; depth: number; text: string }
  | { kind: 'bullet'; indent: number; text: string }
  | { kind: 'ordered'; indent: number; num: string; text: string }
  | { kind: 'code-open'; lang: string; marker: string }
  | { kind: 'code'; text: string }
  | { kind: 'code-close'; marker: string }
  | { kind: 'task'; task: ParsedTask }

const FENCE = /^[ \t]*(`{3,}|~{3,})[ \t]*([^\s`]*)[ \t]*$/
const FENCE_CLOSE = /^[ \t]*(`{3,}|~{3,})[ \t]*$/
const HEADING = /^(#{1,6})[ \t]+(.*)$/
const RULE = /^[ \t]{0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/
const QUOTE = /^([ \t]*)>[ \t]?(.*)$/
const BULLET = /^([ \t]*)([-*+])[ \t]+(.*)$/
const ORDERED = /^([ \t]*)(\d{1,9})([.)])[ \t]+(.*)$/

function indentWidth(prefix: string): number {
  let width = 0
  for (const char of prefix) width += char === '\t' ? 2 : 1
  return Math.floor(width / 2)
}

/**
 * Classifies every source line. Fenced code wins over everything else, so a `- [todo]` line
 * inside a fence stays code rather than becoming a task.
 */
export function classifyLines(lines: readonly SourceLine[]): LineKind[] {
  const kinds: LineKind[] = new Array(lines.length)
  let i = 0
  while (i < lines.length) {
    const raw = lines[i].raw

    const open = FENCE.exec(raw)
    if (open) {
      const marker = open[1]
      const fenceChar = marker[0]
      // A closing fence only counts with the same character and at least as many of them.
      let close = -1
      for (let j = i + 1; j < lines.length; j++) {
        const candidate = FENCE_CLOSE.exec(lines[j].raw)
        if (candidate && candidate[1][0] === fenceChar && candidate[1].length >= marker.length) {
          close = j
          break
        }
      }
      kinds[i] = { kind: 'code-open', lang: open[2] ?? '', marker }
      const end = close < 0 ? lines.length : close
      for (let j = i + 1; j < end; j++) kinds[j] = { kind: 'code', text: lines[j].raw }
      if (close >= 0) kinds[close] = { kind: 'code-close', marker }
      i = close < 0 ? lines.length : close + 1
      continue
    }

    if (lines[i].task) {
      kinds[i] = { kind: 'task', task: lines[i].task as ParsedTask }
      i++
      continue
    }

    if (/^[ \t]*$/.test(raw)) kinds[i] = { kind: 'blank' }
    else if (RULE.test(raw)) kinds[i] = { kind: 'hr' }
    else {
      const heading = HEADING.exec(raw)
      const quote = QUOTE.exec(raw)
      const ordered = ORDERED.exec(raw)
      const bullet = BULLET.exec(raw)
      if (heading) kinds[i] = { kind: 'heading', level: heading[1].length, text: heading[2].trim() }
      else if (quote) {
        // `> > text` nests: count every leading marker, not just the outermost one.
        let depth = 1
        let rest = quote[2]
        let inner = QUOTE.exec(rest)
        while (inner) {
          depth++
          rest = inner[2]
          inner = QUOTE.exec(rest)
        }
        kinds[i] = { kind: 'quote', depth, text: rest }
      } else if (ordered) {
        kinds[i] = { kind: 'ordered', indent: indentWidth(ordered[1]), num: ordered[2], text: ordered[4] }
      } else if (bullet) {
        kinds[i] = { kind: 'bullet', indent: indentWidth(bullet[1]), text: bullet[3] }
      } else {
        kinds[i] = { kind: 'text', text: raw.trim() }
      }
    }
    i++
  }
  return kinds
}

export type LineGroup =
  | { kind: 'single'; index: number; line: LineKind }
  | { kind: 'code'; start: number; end: number; lang: string; marker: string }

/** Groups a fenced block into one unit so it can share a single background and language chip. */
export function groupLines(kinds: readonly LineKind[]): LineGroup[] {
  const groups: LineGroup[] = []
  let i = 0
  while (i < kinds.length) {
    const kind = kinds[i]
    if (kind.kind === 'code-open') {
      let end = i + 1
      while (end < kinds.length && (kinds[end].kind === 'code' || kinds[end].kind === 'code-close')) {
        if (kinds[end].kind === 'code-close') {
          end++
          break
        }
        end++
      }
      groups.push({ kind: 'code', start: i, end, lang: kind.lang, marker: kind.marker })
      i = end
      continue
    }
    groups.push({ kind: 'single', index: i, line: kind })
    i++
  }
  return groups
}
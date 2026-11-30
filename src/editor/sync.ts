/**
 * Document sync for the todo editor. Orca hands the file over as text, so the whole editor is one
 * `session<string>`; both views (interactive and source) write into the same value.
 *
 * The merge works line by line: hunks each side changed against the common base are applied to
 * the base, and where both sides touched the same lines the editor's own text wins. That keeps an
 * agent's rewrite of a different part of the file while the person types here.
 */

export type Hunk = { start: number; end: number; lines: string[] }

/** Changed ranges base[i..j) → replacement lines, from a longest-common-subsequence diff. */
export function diffHunks(base: readonly string[], next: readonly string[]): Hunk[] {
  const n = base.length
  const m = next.length
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] = base[i] === next[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1])
    }
  }
  const hunks: Hunk[] = []
  let i = 0
  let j = 0
  let current: Hunk | null = null
  const open = () => {
    if (!current) current = { start: i, end: i, lines: [] }
  }
  const close = () => {
    if (current) {
      hunks.push(current)
      current = null
    }
  }
  while (i < n || j < m) {
    if (i < n && j < m && base[i] === next[j]) {
      close()
      i++
      j++
      continue
    }
    // Same-length runs of a pure change read better as one hunk than as delete+insert.
    open()
    if (i < n && j < m) {
      current!.end = i + 1
      current!.lines.push(next[j])
      i++
      j++
      continue
    }
    if (i < n) {
      current!.end = i + 1
      i++
      continue
    }
    current!.lines.push(next[j])
    j++
  }
  close()
  return hunks
}

/** True when two hunks' base ranges are the same lines, or touch when both insert there. */
export function overlaps(a: Hunk, b: Hunk): boolean {
  const aInsert = a.start === a.end
  const bInsert = b.start === b.end
  // Two insertions at the same spot are an append race: keep both, outside first.
  if (aInsert && bInsert) return false
  if (aInsert) return a.start > b.start && a.start < b.end
  if (bInsert) return b.start > a.start && b.start < a.end
  return a.start < b.end && b.start < a.end
}

export function mergeLines(base: string, outside: string, mine: string): string {
  if (mine === base) return outside
  if (outside === base) return mine
  const baseLines = base.split('\n')
  const outsideLines = outside.split('\n')
  const mineLines = mine.split('\n')
  const mineHunks = diffHunks(baseLines, mineLines)
  const outsideHunks = diffHunks(baseLines, outsideLines)
  const conflicts = mineHunks.filter((m) => outsideHunks.some((o) => overlaps(m, o)))
  const applied = outsideHunks.filter((o) => !conflicts.some((m) => overlaps(m, o)))

  // Apply the non-conflicting outside hunks to base, remembering the new line numbers.
  const shift = (position: number): number => {
    let delta = 0
    for (const hunk of applied) {
      if (hunk.end <= position) delta += hunk.lines.length - (hunk.end - hunk.start)
    }
    return position + delta
  }
  let result = baseLines.slice()
  for (const hunk of [...applied].sort((a, b) => b.start - a.start)) {
    result = [...result.slice(0, hunk.start), ...hunk.lines, ...result.slice(hunk.end)]
  }
  // Then mine's hunks, mapped through the applied shifts (walking backwards keeps it simple).
  const mapped = mineHunks
    .map((hunk) => ({ ...hunk, start: shift(hunk.start), end: shift(hunk.end) }))
    .sort((a, b) => b.start - a.start)
  for (const hunk of mapped) {
    result = [...result.slice(0, hunk.start), ...hunk.lines, ...result.slice(hunk.end)]
  }
  return result.join('\n')
}

export function mergeText(base: string, outside: string, mine: string): string {
  return mergeLines(base, outside, mine)
}

/** The one thing the view needs from a session: its value, its changes and its disposal. */
export type TodoSession = {
  readonly value: string
  readonly readOnly: boolean
  change(next: string): void
  onReplace(handler: (value: string) => void): { dispose(): void }
  dispose(): void
}

/**
 * The only code that talks to Orca about the document. `frame` is the global `orca` the editor
 * runs under; passing it keeps the module mountable more than once in one process.
 */
export function start(
  frame: { document?: { session: (options: { merge: typeof mergeText }) => Promise<TodoSession> } } | undefined = (
    globalThis as unknown as { orca?: { document?: { session: (options: { merge: typeof mergeText }) => Promise<TodoSession> } } }
  ).orca
): Promise<TodoSession> {
  const document = frame?.document
  if (!document) {
    return Promise.reject(new Error('this file runs as a custom editor'))
  }
  return document.session({ merge: mergeText })
}

// The editor runs inside a plugin frame where Node built-ins do not exist: one `node:` import
// anywhere in its runtime graph makes Orca block the whole editor script and the panel stays blank.
// This walks entry.ts's runtime imports — `import type` is erased at build time, everything else is
// loaded — and names every module that would break the frame.
import { readFileSync } from 'node:fs'
import { assert, test } from 'orca/testing'

const ENTRY = new URL('../src/editor/entry.ts', import.meta.url)

/**
 * Runtime module edges of one source file: `import ... from`, side-effect imports, and `export ...
 * from` re-exports (a re-export loads its target too). `import type` / `export type` are erased.
 */
function runtimeImports(source: string): string[] {
  const pattern = /\b(?:import|export)\s+(?!type\b)(?:[^'"]*?\sfrom\s*)?['"]([^'"]+)['"]/g
  const specifiers: string[] = []
  for (const match of source.matchAll(pattern)) specifiers.push(match[1])
  return specifiers
}

/** The file a relative specifier names, trying the module itself and the two TypeScript forms. */
function resolveModule(base: URL, specifier: string): URL | null {
  if (!specifier.startsWith('.')) return null
  for (const candidate of [specifier, `${specifier}.ts`, `${specifier}/index.ts`]) {
    const url = new URL(candidate, base)
    try {
      readFileSync(url, 'utf8')
      return url
    } catch {
      /* try the next form */
    }
  }
  return null
}

type Edge = { from: URL; specifier: string; to: URL | null }

/** Every runtime edge reachable from the editor entry, following relative imports depth-first. */
function importGraph(): Edge[] {
  const edges: Edge[] = []
  const seen = new Set<string>()
  const queue = [ENTRY]
  while (queue.length > 0) {
    const file = queue.shift() as URL
    if (seen.has(file.href)) continue
    seen.add(file.href)
    for (const specifier of runtimeImports(readFileSync(file, 'utf8'))) {
      const to = resolveModule(file, specifier)
      edges.push({ from: file, specifier, to })
      if (to) queue.push(to)
    }
  }
  return edges
}

function name(url: URL): string {
  return decodeURIComponent(url.pathname).split('/src/').pop() ?? url.pathname
}

test('the editor runtime import graph never reaches Node built-ins or worker-only modules', () => {
  const bad: string[] = []
  for (const edge of importGraph()) {
    const where = `${name(edge.from)}: '${edge.specifier}'`
    if (edge.specifier.startsWith('node:')) bad.push(`${where} is a Node built-in`)
    else if (edge.specifier.includes('child_process')) bad.push(`${where} runs child processes`)
    else if (!edge.specifier.startsWith('.')) continue
    else if (!edge.to) bad.push(`${where} does not resolve`)
    else {
      const file = name(edge.to)
      // The worker-only modules: `zentao.ts` loads `node:fs`/`node:os`/`node:path` and `cli.ts`.
      if (file === 'zentao.ts' || file === 'cli.ts') bad.push(`${where} loads ${file}`)
    }
  }
  assert.deepEqual(bad, [], `the editor frame has no Node runtime:\n${bad.join('\n')}`)
})

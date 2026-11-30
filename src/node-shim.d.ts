// The two Node shapes this plugin's worker uses, declared here so the plugin folder needs no
// node_modules: Orca refuses symlinks inside plugin content, and a `npm install` would add them.
declare module 'node:child_process' {
  export type ExecFileFailure = { code?: string | number | null; message: string }
  export function execFile(
    file: string,
    args: readonly string[],
    options: { timeout?: number; env?: Record<string, string | undefined>; maxBuffer?: number; windowsHide?: boolean; encoding?: 'utf8' },
    callback: (error: ExecFileFailure | null, stdout: string, stderr: string) => void
  ): unknown
}

declare module 'node:fs' {
  export function readFileSync(path: string | URL, encoding: 'utf8'): string
  export function writeFileSync(path: string | URL, data: string): void
  export function mkdirSync(path: string, options?: { recursive?: boolean }): void
}

declare const process: {
  env: Record<string, string | undefined>
}

// The two Node shapes this plugin's worker uses, declared here so the plugin folder needs no
// node_modules: Orca refuses symlinks inside plugin content, and a `npm install` would add them.
declare module 'node:child_process' {
  export type ExecFileFailure = { code?: string | number | null; message: string }
  export function execFile(
    file: string,
    args: readonly string[],
    options: {
      timeout?: number
      env?: Record<string, string | undefined>
      maxBuffer?: number
      windowsHide?: boolean
      encoding?: 'utf8'
      windowsVerbatimArguments?: boolean
    },
    callback: (error: ExecFileFailure | null, stdout: string, stderr: string) => void
  ): unknown
}

declare module 'node:fs' {
  export function readFileSync(path: string | URL, encoding: 'utf8'): string
  export function writeFileSync(path: string | URL, data: string): void
  export function mkdirSync(path: string, options?: { recursive?: boolean }): void
  export function existsSync(path: string): boolean
}

declare module 'node:path' {
  type PathApi = {
    join(...parts: string[]): string
    dirname(path: string): string
    isAbsolute(path: string): boolean
  }
  /** Windows path rules, usable on any host so resolution is testable off Windows. */
  export const win32: PathApi
  /** POSIX path rules, usable on any host so resolution is testable off POSIX. */
  export const posix: PathApi
}

declare module 'node:os' {
  export function homedir(): string
}

declare const process: {
  env: Record<string, string | undefined>
  platform: string
}

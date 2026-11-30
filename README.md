# Bot Todo Markdown

An Orca plugin that edits `.todo.md` files in place: click status badges, assign a task to a bot's
Home Chat, bind Zentao bugs by number, and read each bot's live item status under its row — while
the file on disk stays plain, clean Markdown.

```
- [todo] 整理发版清单
- [pending] @Alex 发版 1.1.0-12 #8
- [pending] @Alex 修复审批结论保存失败 #39 · ZT-38103
- [done] @CI 收尾 #5
```

## What it contributes

- **A custom editor** for `*.todo.md` (default), with two views:
  - **可交互 MD 视图** (default) — a clean task list that keeps each line's Markdown reading style:
    `- [pending] @Alex 标题 #35`, with the tag, `@Bot` and `#item` rendered inline and the bot's
    live status on one quiet, indented line underneath (never repeating the title). Active tasks
    come first — `needs_you`, then running, then unassigned — and finished ones collapse into
    「已完成 (N)」 at the bottom. Clicking a task, or its status line, opens a separately scrolling
    detail panel on the right: the item's status, done-means, linked workers, activity, and — for a
    `needs_you` item — its question with quick replies and a reply box.
  - **纯文本源码** — the file as text, with a line-number gutter, synced through
    `orca.document.session()`, so agent writes and outside edits merge instead of clobbering.
- **A worker** with `bots.snapshot`, `item.detail` (`orca bot item show`) and `item.comment`
  (`orca bot item comment`), so the panel reads and replies without leaving the editor.
- **A toolbar** with the view switch, **↻ 同步 Bot** (refresh every bot; flip `[pending]` lines
  whose item went `done` to `[done]`, and link just-assigned lines to their new item number),
  **导入进行中** (append every open bot task the file does not list yet at the end of the list,
  deduplicated by `@Bot + #item`, with no section heading) and **同步禅道** (read the Zentao bugs
  assigned to you that are still open, then merge them into the current file by `ZT-<id>`).
- **A diagnostics strip** above the tasks: the orca executable that actually answered, the
  environment it read (「本机」 when none), and — when a command failed — an expandable list naming
  each bot, the command (`bot list`, `bot item list`, `bot work list`) and the CLI's own error,
  exit code included.
- **A new-file entry** that creates an empty `.todo.md` from `templates/blank.todo.md`.
- **Effects**: an agent status change refreshes the snapshot and pushes `bots.updated` to open
  editors.

## Markdown rules

| Line | Meaning |
| --- | --- |
| `- [todo] 标题` | unassigned |
| `- [pending] @Bot 标题 #12` | assigned / in progress |
| `- [pedding] @Bot 标题` | same as `pending` — the common misspelling parses, and saves back as `pending` |
| `- [done] @Bot 标题 #12` | finished |
| `- [todo] 标题 ZT-38103` | bound to Zentao bug 38103 |
| `- [pending] @Alex 标题 #39 · ZT-38103` | the Orca item and the Zentao bug on one line |

`#<n>` is an Orca item number; `ZT-<n>` is a Zentao bug number. They are independent and may sit on
the same line. `ZT-` is case-insensitive when read (`zt-38103` works) and always written as
`ZT-<number>`; at most one `ZT-` reference per line, at the end after an optional `·` separator.
Lines without `ZT-` are untouched, so existing files keep their exact bytes.

Headings, blank lines, prose and any other lines are kept byte for byte: only a line you act on is
rewritten. Bot names may contain spaces (`@close ai`).

## Zentao sync (`ZT-<id>`) — read-only

**同步禅道** runs `get_zentao_assigned_bugs.py` and merges the bugs assigned to you that are still
open into the file you have open. It only queries: the plugin never writes to Zentao, and it neither
stores nor passes Zentao account or password — the script keeps its own machine-local defaults.

Merge rules:

- a line already carrying `ZT-<id>` gets the bug's current title. Its `@Bot`, `#item`, the separator
  before `ZT-` and trailing whitespace survive the rewrite;
- when Zentao reports `resolved` or `closed`, the line becomes `[done]`. Any other state marker is
  the person's and is never overwritten;
- an id the file does not list is appended at the end of the list as `- [todo] <title> ZT-<id>`,
  with no bot. `closed` bugs are not appended;
- deduplication is by `ZT-` number only, so pressing the button twice adds no duplicate line;
- titles are folded to one line and cut at 100 characters.

### Cross-file binding

The worker keeps one state table in the plugin's own storage:
`zentao:<id> -> { status, title, updatedAt }`. Clicking a `ZT-` row's badge writes that line, updates
the table and broadcasts `zentao.updated`; every other open editor repaints its same-numbered rows
from the table. Those other files are **not** rewritten — the table is the source of truth for the
badge, while the text on disk stays theirs. Copying a `ZT-` line into another `.todo.md` therefore
needs no extra step: the number identifies the task.

This linkage only holds inside one Orca environment (one plugin storage). Two machines, or two Orca
hosts, keep separate tables; nothing syncs between them.

### The query script

Set **Zentao query script** (`zentaoScript`) to the absolute path of
`get_zentao_assigned_bugs.py`. When it is empty the plugin probes, in order:

1. `~/.codex/skills/zentao-bug-query/scripts/get_zentao_assigned_bugs.py`
2. `~/.claude/skills/zentao-bug-query/scripts/get_zentao_assigned_bugs.py`
3. `%USERPROFILE%\.codex\skills\zentao-bug-query\scripts\get_zentao_assigned_bugs.py` (Windows)

The script is run with `python3`; on Windows `python` is tried, then `py -3`. Every argument is one
argv element passed to `execFile` — no shell string is built. It prints one JSON object; the plugin
reads `bugs[].id`, `bugs[].title` and `bugs[].status` (plus `isLoginPage` and `recTotal`):

```json
{
  "url": "https://…/my-work-bug-assignedTo-…html",
  "isLoginPage": false,
  "recTotal": 14,
  "count": 14,
  "bugs": [
    {
      "id": 38528,
      "title": "自定义流程-批量审批：自动派遣全部选择是，批量审批时还是需要选择审批人",
      "pri": 2,
      "severity": 3,
      "type": "codeerror",
      "status": "active",
      "assignedTo": "hewenqiang",
      "productName": "…",
      "openedBy": "…",
      "openedDate": "…",
      "confirmed": 0,
      "url": "https://…/zentao/bug-view-38528.html"
    }
  ],
  "htmlPath": null
}
```

A missing script, a non-zero exit, unparseable output or a returned login page is shown in the
diagnostics strip as a red row with the interpreter's own words, and the file is left unchanged.

## Files

```
orca-plugin.json        manifest (trusted-worker, .todo.md editor, newFiles, agent.status.changed)
src/markdown.ts         pure parse / mutate / serialize for the todo format
src/bots.ts             snapshot and assignment types, bot-name matching
src/cli.ts              the only code that runs `orca`: per-OS resolution, execFile argv arrays,
                        and cmd.exe quoting on Windows
src/zentao.ts           Zentao script probe, argv-only python runs, output parsing, state table
src/worker.ts           panel handlers: bots.snapshot, task.assign, zentao.*; storage; events
src/editor/entry.ts     the editor entry Orca loads
src/editor/main.ts      the view (DOM, strips, quick-add row, both modes)
src/editor/style.ts     the stylesheet (Orca --orca-* variables, light and dark)
src/editor/markdown-view.ts  the reading-view Markdown: inline nodes and block classification
src/editor/sync.ts      line-based merge for the document session
templates/blank.todo.md the new-file template
tasks.todo.md           a sample file to open and try
tests/                  markdown, merge, worker and view tests, plus a live CLI smoke test
```

## Verify

```sh
orca plugin validate . --json
orca plugin test . --json
orca plugin check . --json
orca plugin inspect . --json
npx -p typescript@5.9.3 tsc -p .   # the folder ships no node_modules; npx supplies tsc
```

`tests/preview/render.test.ts` writes `.orca/preview/{light,dark,source}.html` — the exact DOM the
tests drive, for looking at the view in a browser without loading the plugin. For the real editor,
`orca plugin shot . --editor tasks.todo.md` saves a PNG of it.

## Load it locally

The plugin runs code and reads agent status, so Orca asks for approval first:

```sh
orca plugin dev watch .        # prints the access and an --approve fingerprint
orca plugin dev watch . --approve <fingerprint>
orca plugin open local.bot-todo-md --editor tasks.todo.md
```

`dev watch` registers this folder on this Orca host only. It is not part of the repository, and it
does not follow the checkout to another machine or a remote Orca host.

## Install on another machine or a remote Orca host

The plugin is installed per Orca host: each machine, remote host or isolated environment needs its
own install and its own approval. Nothing syncs between them, and a plugin installed on one host
does not appear on another.

On every host that should have it:

```sh
orca plugin install ArvinHo2020/bot-todo-md         # latest main
orca plugin install ArvinHo2020/bot-todo-md@v0.2.0  # pinned release
```

Orca prints the access the plugin asks for and an approval fingerprint; approve that fingerprint.
The plugin then edits `.todo.md` files on that host, reading bots through that host's Orca CLI.

### When the CLI is not found (Windows in particular)

The plugin resolves the Orca CLI in this order:

1. the plugin setting **orca executable** (`cliPath`);
2. `ORCA_CLI_COMMAND`;
3. this OS's Orca install: `/Applications/Orca.app/Contents/Resources/bin/orca` on macOS,
   `%LOCALAPPDATA%\Programs\Orca\resources\bin\orca.exe` (then `orca.cmd`) on Windows, and
   `orca-ide` / `orca` on Linux;
4. `orca` / `orca.exe` / `orca.cmd` / `orca-ide` on `PATH`.

If the status area reports that the orca CLI was not found, set **orca executable** to this machine's
launcher and reopen the file. On Windows that is usually:

```
C:\Users\<you>\AppData\Local\Programs\Orca\resources\bin\orca.exe
```

Use `orca.exe` rather than `orca.cmd` when both exist: Orca's `orca.cmd` refuses
`orchestration send`/`reply`, which the editor uses to assign a task to a bot. The plugin tries
`orca.exe` first for that reason, and only routes a `.cmd`/`.bat` launcher through
`cmd.exe /d /s /c` when that is the only option.

## v0.2.0 — Zentao sync and cross-file binding

- A trailing `ZT-<id>` binds a task line to a Zentao bug; `#<item>` keeps its Orca meaning and both
  may sit on one line.
- **同步禅道** reads the open bugs assigned to you (read-only) and merges them by number: titles
  refresh, `resolved`/`closed` becomes `[done]`, and unseen numbers are appended as `[todo]`.
- A badge click writes the shared `zentao:<id>` state table and broadcasts it; every open editor
  draws same-numbered rows from that table without rewriting their text.
- New setting **Zentao query script** (`zentaoScript`); empty probes `~/.codex`, `~/.claude`, and
  `%USERPROFILE%\.codex` on Windows.
- The plugin never stores or passes Zentao credentials, and never writes back to Zentao.

## v0.1.1 — reading another Orca host

A **remote client** (for example Orca on Windows paired to a host that runs the bots) can show the
bot names while every item is missing: rows read `#39 暂未匹配到 Item`, 导入进行中 says there is
nothing to import, and the status strip's item and work calls fail. `orca bot list` alone reads the
local roster; the item and work commands need to be pointed at the host that owns the bots.

### Set `environment` on the client

Run this on the client and note the **name or id** of the Orca host that runs the bots:

```sh
orca environment list
```

Then set the plugin setting **Orca environment** to that value. When it is non-empty the plugin
passes:

- `--environment <value>` to `orca bot list`, `bot item list`, `bot work list`, `bot item show`
  and `bot item comment`;
- `--on <value>` to `orca orchestration send`, which is what 指派 uses. The CLI rejects
  `--environment` on `send` from an agent, and a bot on another computer is addressed as
  `orca orchestration send --on <server> --to bot:<name> ...`.

Leave it empty to keep the local behaviour: no selector is passed and the strip shows 「本机」.
Worker starts are not routed through this setting.

### Read the diagnostics strip

The strip under the toolbar always shows the executable that answered and the environment in use.
When something failed it also shows, per bot, exactly which command failed and the CLI's error
text — including exit codes and signals such as `exit code 1`, `ETIMEDOUT`, or a “not found” error
listing every path the plugin tried.

- **`bot list 失败`** is drawn first, in red. It means no bot was reachable at all. Set
  **orca executable** (`cliPath`) to this machine's launcher — on Windows
  `C:\Users\<you>\AppData\Local\Programs\Orca\resources\bin\orca.exe`. The error text lists what
  was tried.
- **One bot's `bot item list` / `bot work list` failed** while the others succeeded: only that bot
  is affected. A remote client usually sees this when `environment` is empty or names the wrong
  host.
- If the list is collapsed, press「N 条 CLI 错误」to expand it again.

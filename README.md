# Bot Todo Markdown

An Orca plugin that edits `.todo.md` files in place: click status badges, assign a task to a bot's
Home Chat, and read each bot's live item status under its row — while the file on disk stays plain,
clean Markdown.

```
- [todo] 整理发版清单
- [pending] @Alex 发版 1.1.0-12 #8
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
  whose item went `done` to `[done]`, and link just-assigned lines to their new item number) and
  **导入进行中** (append every open bot task the file does not list yet at the end of the list,
  deduplicated by `@Bot + #item`, with no section heading).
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

Headings, blank lines, prose and any other lines are kept byte for byte: only a line you act on is
rewritten. Bot names may contain spaces (`@close ai`).

## Files

```
orca-plugin.json        manifest (trusted-worker, .todo.md editor, newFiles, agent.status.changed)
src/markdown.ts         pure parse / mutate / serialize for the todo format
src/bots.ts             snapshot and assignment types, bot-name matching
src/cli.ts              the only code that runs `orca`, via execFile with an argv array
src/worker.ts           panel handlers: bots.snapshot, task.assign; storage cache; agent events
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
npm run typecheck   # needs tsc on PATH; the folder ships no node_modules
```

Screenshots: `.preview-orca-live.png` (the real editor in Orca, dark), `.preview-dark.png` and
`.preview-light.png` (standalone renders of the same DOM), and `.preview-detail-panel.png` (the
detail panel, standalone render — `plugin shot --act` needs the Orca window hidden).

`tests/preview/render.test.ts` also writes `.orca/preview/{light,dark,source}.html` — the exact DOM
the tests drive, for looking at the view in a browser without loading the plugin.

## Load it

The plugin runs code and reads agent status, so Orca asks for approval first:

```sh
orca plugin dev watch .        # prints the access and an --approve fingerprint
orca plugin dev watch . --approve <fingerprint>
orca plugin open local.bot-todo-md --editor tasks.todo.md
```
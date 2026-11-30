// The editor's stylesheet, kept apart from the view code so the layout can be read on its own.
//
// Every colour comes from Orca's frame variables (`--orca-*`), then the unprefixed theme names,
// then a fallback that follows `html.light` / `html.dark`. The design follows the prototype in
// md-inline-todo-mockup-c3d4.html: a muted toolbar over a compact task list — one bold title line,
// one quiet metadata line — with the item detail in a separately scrolling right-hand panel.
export const STYLE = `
:root {
  /* Fallbacks, used only when Orca's own theme variables are absent. */
  --t-fb-bg: #ffffff;
  --t-fb-fg: #171717;
  --t-fb-card: #ffffff;
  --t-fb-muted: #f3f4f6;
  --t-fb-muted-fg: #6b7280;
  --t-fb-border: #e5e7eb;
  --t-fb-input: #d1d5db;
  --t-fb-primary: #2563eb;
  --t-fb-primary-fg: #ffffff;
  --t-fb-accent: #e5e7eb;
  --t-fb-accent-fg: #111827;
  --t-fb-hover: rgba(128, 128, 128, 0.07);

  --t-bg: var(--orca-background, var(--background, var(--t-fb-bg)));
  --t-fg: var(--orca-foreground, var(--foreground, var(--t-fb-fg)));
  --t-card: var(--orca-card, var(--card, var(--t-fb-card)));
  --t-muted: var(--orca-muted, var(--muted, var(--t-fb-muted)));
  --t-muted-fg: var(--orca-muted-foreground, var(--muted-foreground, var(--t-fb-muted-fg)));
  --t-border: var(--orca-border, var(--border, var(--t-fb-border)));
  --t-input: var(--orca-input, var(--input, var(--t-fb-input)));
  --t-primary: var(--orca-primary, var(--primary, var(--t-fb-primary)));
  --t-primary-fg: var(--orca-primary-foreground, var(--primary-foreground, var(--t-fb-primary-fg)));
  --t-accent: var(--orca-accent, var(--accent, var(--t-fb-accent)));
  --t-accent-fg: var(--orca-accent-foreground, var(--accent-foreground, var(--t-fb-accent-fg)));
  --t-hover: var(--t-fb-hover);
  --t-radius: var(--orca-radius, var(--radius, 8px));
  --t-sans: var(--orca-font-sans, var(--font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif));
  --t-mono: var(--orca-font-mono, var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace));

  /* Status tints, as in the prototype: translucent fills and a matching hairline. */
  --t-blue: #2563eb;
  --t-blue-soft: rgba(37, 99, 235, 0.14);
  --t-blue-line: rgba(37, 99, 235, 0.32);
  --t-green: #059669;
  --t-green-soft: rgba(16, 185, 129, 0.15);
  --t-green-line: rgba(16, 185, 129, 0.32);
  --t-amber: #f59e0b;
  --t-amber-soft: rgba(245, 158, 11, 0.16);
  --t-amber-line: rgba(245, 158, 11, 0.34);
  --t-danger: var(--orca-destructive, var(--destructive, #dc2626));
  --t-danger-soft: rgba(220, 38, 38, 0.12);
  --t-danger-line: rgba(220, 38, 38, 0.4);
  --t-grey-soft: rgba(107, 114, 128, 0.16);
  --t-grey-line: rgba(107, 114, 128, 0.3);
}

html.dark {
  --t-fb-bg: #161618;
  --t-fb-fg: #e6e6e6;
  --t-fb-card: #1c1c1f;
  --t-fb-muted: #262628;
  --t-fb-muted-fg: #a1a1aa;
  --t-fb-border: #353538;
  --t-fb-input: #3f3f46;
  --t-fb-primary: #e5e5e5;
  --t-fb-primary-fg: #171718;
  --t-fb-accent: #2a2a2e;
  --t-fb-accent-fg: #f4f4f5;
  --t-fb-hover: rgba(255, 255, 255, 0.045);
  --t-grey-soft: rgba(161, 161, 170, 0.16);
  --t-grey-line: rgba(161, 161, 170, 0.3);
}

* { box-sizing: border-box; }
html, body { height: 100%; margin: 0; }
body {
  background: var(--t-bg);
  color: var(--t-fg);
  font-family: var(--t-sans);
  font-size: 13px;
  line-height: 1.5;
  overflow: hidden;
  -webkit-font-smoothing: antialiased;
}

/* ---------------------------------- shell ---------------------------------- */

.shell {
  height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--t-bg);
}

.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 12px;
  background: var(--t-muted);
  border-bottom: 1px solid var(--t-border);
  flex: 0 0 auto;
}
.file-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-family: var(--t-mono);
  font-size: 12px;
  font-weight: 600;
}
.file-pill .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.file-pill .sep { font-weight: 400; color: var(--t-muted-fg); }
.toolbar-actions { display: flex; align-items: center; gap: 6px; flex: 0 0 auto; }

/* --------------------- diagnostics: CLI, environment, errors --------------------- */

.diagnostics {
  flex: 0 0 auto;
  max-height: 40%;
  overflow-y: auto;
  background: var(--t-bg);
  border-bottom: 1px solid var(--t-border);
  font-size: 11px;
  color: var(--t-muted-fg);
}
.diagnostics[hidden] { display: none; }
.diag-row { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; padding: 3px 12px; }
.diag-label {
  font-size: 9.5px;
  font-weight: 600;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: var(--t-muted-fg);
}
.diag-cli {
  font-family: var(--t-mono);
  font-size: 10.5px;
  padding: 0 4px;
  border: 1px solid var(--t-border);
  border-radius: 3px;
  background: var(--t-muted);
  color: var(--t-fg);
  max-width: 60ch;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.diag-env { color: var(--t-fg); font-weight: 500; }
.diag-sep { opacity: 0.4; }
.diag-toggle {
  margin-left: auto;
  border: 1px solid var(--t-amber-line);
  border-radius: 5px;
  padding: 0 7px;
  font: inherit;
  font-size: 10.5px;
  line-height: 17px;
  cursor: pointer;
  background: var(--t-amber-soft);
  color: var(--t-amber);
}
.diag-toggle:hover { filter: brightness(1.08); }
.diag-toggle.danger {
  border-color: var(--t-danger-line);
  background: var(--t-danger-soft);
  color: var(--t-danger);
}
.diag-errors {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 5px 12px 7px;
  border-top: 1px dashed var(--t-border);
}
.diag-errors.has-fatal {
  border-top-color: var(--t-danger-line);
  border-left: 3px solid var(--t-danger);
  background: var(--t-danger-soft);
  padding-left: 9px;
}
.diag-error { display: flex; align-items: baseline; gap: 7px; min-width: 0; }
.diag-error .diag-what {
  flex: 0 0 auto;
  font-family: var(--t-mono);
  font-size: 10.5px;
  font-weight: 600;
  color: var(--t-amber);
}
.diag-error.fatal .diag-what { color: var(--t-danger); }
.diag-error .diag-msg {
  min-width: 0;
  color: var(--t-fg);
  font-size: 11.5px;
  white-space: pre-wrap;
  word-break: break-word;
  user-select: text;
}
.diag-hint { color: var(--t-danger); font-size: 11.5px; font-weight: 500; }
.diag-error-inline { color: var(--t-danger); font-size: 11.5px; font-weight: 600; }

.btn {
  border: 1px solid var(--t-border);
  border-radius: 6px;
  padding: 4px 9px;
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1.4;
  cursor: pointer;
  background: var(--t-bg);
  color: var(--t-fg);
  white-space: nowrap;
  transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease, opacity 120ms ease;
}
.btn:hover:not(:disabled) { background: var(--t-accent); color: var(--t-accent-fg); }
.btn:disabled { opacity: 0.5; cursor: default; }
.btn.primary {
  background: var(--t-primary);
  color: var(--t-primary-fg);
  border-color: transparent;
  font-weight: 600;
}
.btn.primary:hover:not(:disabled) { background: var(--t-primary); color: var(--t-primary-fg); opacity: 0.9; }
.btn-xs { padding: 2px 7px; font-size: 11px; }
.btn-ghost { border-color: transparent; background: transparent; color: var(--t-muted-fg); }
.btn-ghost:hover:not(:disabled) { background: var(--t-accent); color: var(--t-accent-fg); }

/* --------------------------- workspace: list + panel --------------------------- */

.workspace {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  overflow: hidden;
  position: relative;
}

.doc-area {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
  padding: 8px 0 18px;
  background: var(--t-bg);
}

/* ------------------------------- task list ------------------------------- */

/* Rows follow the Markdown line itself, with the bot's status indented beneath it. */
.task-list { display: flex; flex-direction: column; padding: 2px 0; }

.task-block {
  display: flex;
  flex-direction: column;
  padding: 3px 12px 4px;
  border-bottom: 1px solid transparent;
  cursor: pointer;
  transition: background-color 120ms ease;
}
.task-block:hover { background: var(--t-hover); }
.task-block.selected { background: var(--t-accent); }
.task-block:focus-within { background: var(--t-hover); }

/* The Markdown line itself: - [pending] @Alex title #35, exactly as written. */
.task-row {
  display: flex;
  align-items: baseline;
  gap: 5px;
  min-width: 0;
  min-height: 22px;
  outline: none;
}
.task-row:focus-visible { box-shadow: inset 0 0 0 1px var(--t-primary); border-radius: 3px; }

.marker { flex: 0 0 auto; font-family: var(--t-mono); color: var(--t-muted-fg); }

/* Status tag: the prototype's compact tinted pill with a hairline. */
.badge {
  flex: 0 0 auto;
  padding: 0 6px;
  border: 1px solid transparent;
  border-radius: 4px;
  font-family: var(--t-mono);
  font-size: 11.5px;
  font-weight: 600;
  line-height: 18px;
  cursor: pointer;
  user-select: none;
  background: transparent;
  transition: filter 110ms ease;
}
.badge:disabled { cursor: default; }
.badge:hover:not(:disabled) { filter: brightness(1.25) saturate(1.1); }
.badge.todo { background: var(--t-grey-soft); color: var(--t-fg); border-color: var(--t-grey-line); }
.badge.pending { background: var(--t-blue-soft); color: var(--t-blue); border-color: var(--t-blue-line); }
.badge.done { background: var(--t-green-soft); color: var(--t-green); border-color: var(--t-green-line); }

.who { flex: 0 0 auto; font-family: var(--t-mono); font-size: 12px; color: var(--t-primary); font-weight: 600; }
html.dark .who { color: var(--t-fg); }
.who.unknown { color: var(--t-muted-fg); font-weight: 500; }
.ref { flex: 0 0 auto; font-family: var(--t-mono); font-size: 11px; color: var(--t-muted-fg); }

.task-title {
  flex: 1 1 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  font-weight: 500;
  color: var(--t-fg);
}
.task-title.done { text-decoration: line-through; opacity: 0.6; font-weight: 400; }

/* --- the bot detail: one quiet, weakly coloured line, clearly indented under its task --- */

.task-detail {
  display: flex;
  align-items: baseline;
  gap: 4px;
  flex-wrap: nowrap;
  min-width: 0;
  overflow: hidden;
  /* Indented well past the badge so it plainly belongs to the line above. */
  margin: 1px 0 0 38px;
  padding: 1px 0 1px 8px;
  border-left: 2px solid var(--t-border);
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--t-muted-fg);
  white-space: nowrap;
  text-overflow: ellipsis;
}
.task-detail > * { flex: 0 0 auto; }
.task-detail .needs { color: var(--t-amber); font-weight: 500; }
.task-detail .sep { opacity: 0.5; }
.task-block.finished .task-detail { margin-left: 38px; opacity: 0.75; }

.row-assign { flex: 0 0 auto; display: flex; align-items: center; gap: 4px; margin-left: auto; }
.row-assign select {
  font-family: inherit;
  font-size: 11px;
  padding: 0 4px;
  max-width: 96px;
  border: 1px solid var(--t-input);
  border-radius: 5px;
  background: var(--t-bg);
  color: var(--t-fg);
}
.row-action { opacity: 0; transition: opacity 120ms ease; }
.task-block:hover .row-action,
.task-block:focus-within .row-action,
.task-block.selected .row-action { opacity: 1; }
@media (hover: none) { .row-action { opacity: 1; } }

/* Finished: collapsed into a quiet run at the bottom. */
.done-section { border-top: 1px solid var(--t-border); margin-top: 6px; }
.done-toggle {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 9px 12px 3px;
  border: 0;
  background: transparent;
  color: var(--t-muted-fg);
  font: inherit;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  cursor: pointer;
}
.done-toggle:hover { color: var(--t-fg); }
.done-toggle .caret { font-size: 9px; }

.task-block.finished { opacity: 0.6; padding: 1px 12px 2px; }
.task-block.finished:hover { opacity: 0.9; }
.task-block.finished .task-title { font-weight: 400; }
.task-block.finished .marker,
.task-block.finished .who,
.task-block.finished .ref { opacity: 0.8; }
/* A finished row's detail line is rare; keep it one line and quiet. */
.task-block.finished .task-detail { padding-top: 0; padding-bottom: 0; }

.list-empty {
  padding: 28px 16px;
  text-align: center;
  color: var(--t-muted-fg);
  font-size: 12px;
}

/* ------------------------------- quick add ------------------------------- */

.add-line {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 10px 12px 0;
}
.add-line input {
  flex: 1 1 auto;
  min-width: 0;
  padding: 6px 9px;
  border: 1px dashed var(--t-input);
  border-radius: 6px;
  background: var(--t-bg);
  color: var(--t-fg);
  font-family: var(--t-mono);
  font-size: 12px;
}
.add-line input::placeholder { color: var(--t-muted-fg); opacity: 0.85; }
.add-line input:focus { outline: none; border-style: solid; border-color: var(--t-primary); }

/* --------------------------------- extras --------------------------------- */

/* Anything that is not a task — a heading, a note, a code fence — keeps the reading view. */
.md-prose { padding: 2px 12px; display: flex; flex-direction: column; gap: 1px; }
.prose-line { display: flex; align-items: baseline; gap: 9px; min-height: 22px; }
.prose-line .read { flex: 1 1 0; min-width: 0; }
.prose-divider { height: 1px; margin: 8px 12px; background: var(--t-border); }

.h1, .h2, .h3, .h4, .h5, .h6 { color: var(--t-fg); }
.h1 { font-size: 17px; font-weight: 700; letter-spacing: -0.01em; padding-bottom: 4px; border-bottom: 1px solid var(--t-border); }
.h2 { font-size: 14.5px; font-weight: 650; }
.h3 { font-size: 13.5px; font-weight: 650; }
.h4, .h5, .h6 { font-size: 13px; font-weight: 600; }
.read { min-width: 0; color: var(--t-fg); white-space: pre-wrap; word-break: break-word; cursor: text; outline: none; }
.read:empty::before { content: "\\200b"; }
.quote { display: block; padding-left: 10px; border-left: 2px solid var(--t-border); color: var(--t-muted-fg); font-style: italic; }
.list-item { display: flex; align-items: baseline; gap: 7px; }
.list-marker { flex: 0 0 auto; min-width: 16px; color: var(--t-muted-fg); text-align: right; user-select: none; }
.list-item.indent-1 { padding-left: 18px; }
.list-item.indent-2 { padding-left: 36px; }
.list-body { flex: 1 1 0; min-width: 0; }
.md-rule { border: 0; height: 1px; margin: 6px 0; background: var(--t-border); }
.code-block { margin: 3px 0; border: 1px solid var(--t-border); border-radius: 6px; background: var(--t-muted); overflow: hidden; }
.code-fence { display: flex; align-items: center; gap: 6px; padding: 2px 10px; font-family: var(--t-mono); font-size: 10.5px; color: var(--t-muted-fg); min-height: 20px; }
.code-lang { padding: 0 6px; border: 1px solid var(--t-border); border-radius: 4px; background: var(--t-bg); font-size: 10px; font-weight: 600; }
.code-line { min-width: 0; overflow-wrap: anywhere; padding: 0 10px 0 0; font-family: var(--t-mono); font-size: 12.5px; line-height: 22px; white-space: pre-wrap; word-break: break-word; }

.inline-code {
  font-family: var(--t-mono);
  font-size: 0.92em;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--t-muted);
  border: 1px solid var(--t-border);
}
.inline-strong { font-weight: 700; }
.inline-em { font-style: italic; }
.inline-del { text-decoration: line-through; opacity: 0.7; }
.inline-link { color: var(--t-primary); text-decoration: underline; text-underline-offset: 2px; cursor: pointer; }

/* ------------------------------ detail panel ------------------------------ */

.detail {
  flex: 0 0 360px;
  min-width: 280px;
  max-width: 46%;
  display: flex;
  flex-direction: column;
  min-height: 0;
  border-left: 1px solid var(--t-border);
  background: var(--t-card);
}
.detail[hidden] { display: none; }

.detail-head {
  flex: 0 0 auto;
  padding: 10px 12px 8px;
  border-bottom: 1px solid var(--t-border);
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.detail-title-row { display: flex; align-items: flex-start; gap: 6px; }
.detail-title {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.4;
  color: var(--t-fg);
  outline: none;
  border-radius: 4px;
  padding: 1px 2px;
  cursor: text;
  word-break: break-word;
}
.detail-title:focus { background: var(--t-bg); box-shadow: 0 0 0 1px var(--t-border); }
.detail-close {
  flex: 0 0 auto;
  border: 0;
  background: transparent;
  color: var(--t-muted-fg);
  font-size: 15px;
  line-height: 1;
  padding: 2px 4px;
  border-radius: 4px;
  cursor: pointer;
}
.detail-close:hover { background: var(--t-accent); color: var(--t-fg); }

.detail-meta { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 11.5px; color: var(--t-muted-fg); }

.seg { display: inline-flex; border: 1px solid var(--t-border); border-radius: 6px; overflow: hidden; }
.seg button {
  border: 0;
  background: transparent;
  color: var(--t-muted-fg);
  padding: 2px 8px;
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.seg button[aria-pressed="true"] { background: var(--t-accent); color: var(--t-accent-fg); font-weight: 600; }
.seg button[aria-pressed="true"].s-pending { background: var(--t-blue-soft); color: var(--t-blue); }
.seg button[aria-pressed="true"].s-done { background: var(--t-green-soft); color: var(--t-green); }

.detail-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 10px 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.section-label {
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: var(--t-muted-fg);
  margin-bottom: 4px;
}
.muted-body { color: var(--t-muted-fg); font-size: 12px; line-height: 1.55; white-space: pre-wrap; word-break: break-word; }

.status-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 1px 7px;
  border-radius: 999px;
  border: 1px solid var(--t-border);
  font-size: 11px;
  font-weight: 600;
}
.status-pill.in_progress { color: var(--t-blue); background: var(--t-blue-soft); border-color: var(--t-blue-line); }
.status-pill.needs_you { color: var(--t-amber); background: var(--t-amber-soft); border-color: var(--t-amber-line); }
.status-pill.done { color: var(--t-green); background: var(--t-green-soft); border-color: var(--t-green-line); }

.question {
  border: 1px solid var(--t-amber-line);
  background: var(--t-amber-soft);
  border-radius: 7px;
  padding: 8px 10px;
  font-size: 12px;
  line-height: 1.55;
  color: var(--t-fg);
  white-space: pre-wrap;
  word-break: break-word;
}
.quick-replies { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 7px; }
.quick-replies .btn { white-space: normal; text-align: left; }

.reply-box { display: flex; flex-direction: column; gap: 5px; margin-top: 7px; }
.reply-box textarea {
  width: 100%;
  min-height: 56px;
  resize: vertical;
  padding: 6px 8px;
  border: 1px solid var(--t-input);
  border-radius: 6px;
  background: var(--t-bg);
  color: var(--t-fg);
  font: inherit;
  font-size: 12px;
  line-height: 1.5;
}
.reply-box textarea:focus { outline: none; border-color: var(--t-primary); }
.reply-actions { display: flex; justify-content: flex-end; gap: 6px; }

.event-list { display: flex; flex-direction: column; gap: 9px; }
.event { display: flex; flex-direction: column; gap: 2px; }
.event-head { display: flex; align-items: baseline; gap: 6px; font-size: 10.5px; color: var(--t-muted-fg); }
.event-kind { font-weight: 600; color: var(--t-fg); opacity: 0.8; }
.event-text {
  font-size: 12px;
  line-height: 1.55;
  color: var(--t-fg);
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 190px;
  overflow-y: auto;
}
.event.status .event-text { color: var(--t-muted-fg); font-size: 11.5px; }

.worker-card {
  border: 1px solid var(--t-border);
  border-radius: 7px;
  padding: 7px 9px;
  font-size: 11.5px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  background: var(--t-bg);
}
.worker-card b { font-weight: 600; }

.detail-foot {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 12px;
  border-top: 1px solid var(--t-border);
}

.assign-panel { display: flex; flex-direction: column; gap: 6px; }
.assign-panel select,
.assign-panel textarea {
  width: 100%;
  padding: 5px 7px;
  border: 1px solid var(--t-input);
  border-radius: 6px;
  background: var(--t-bg);
  color: var(--t-fg);
  font: inherit;
  font-size: 12px;
}
.assign-panel textarea { min-height: 54px; resize: vertical; }

.detail-empty { color: var(--t-muted-fg); font-size: 12px; padding: 18px 4px; text-align: center; }
.loading { color: var(--t-muted-fg); font-size: 12px; padding: 14px 2px; }

/* Narrow panes: the detail panel covers the list instead of squeezing it. */
@media (max-width: 720px) {
  .detail {
    position: absolute;
    inset: 0 0 0 auto;
    width: min(92%, 380px);
    max-width: none;
    z-index: 5;
    box-shadow: -8px 0 24px rgba(0, 0, 0, 0.18);
  }
}

/* --------------------------------- source --------------------------------- */

.source { display: flex; height: 100%; min-height: 0; overflow: hidden; font-family: var(--t-mono); font-size: 12.5px; line-height: 1.65; }
.source .lines { flex: 0 0 42px; overflow: hidden; padding: 10px 12px 10px 0; text-align: right; white-space: pre; color: var(--t-muted-fg); user-select: none; }
.source textarea {
  flex: 1 1 auto;
  min-width: 0;
  resize: none;
  border: 0;
  outline: none;
  margin: 0;
  padding: 10px 18px 10px 0;
  background: var(--t-bg);
  color: var(--t-fg);
  font-family: inherit;
  font-size: inherit;
  line-height: inherit;
  tab-size: 2;
  white-space: pre;
  overflow: auto;
}

/* --------------------------------- footer --------------------------------- */

.footer-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px 8px;
  padding: 5px 12px;
  flex: 0 0 auto;
  background: var(--t-muted);
  border-top: 1px solid var(--t-border);
  font-size: 11px;
  color: var(--t-muted-fg);
}
.footer-bar .hint { flex: 1 1 240px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.footer-bar .hint b { color: var(--t-fg); font-weight: 600; }
.footer-bar .hint code { font-family: var(--t-mono); font-size: 10.5px; padding: 0 3px; border-radius: 3px; background: var(--t-bg); border: 1px solid var(--t-border); }
.footer-bar .status { flex: 0 0 auto; white-space: nowrap; }
.footer-bar .status .notice { color: var(--t-blue); }
.footer-bar .status .error { color: var(--t-amber); }

/* ---------------------------------- toast ---------------------------------- */

.toast {
  position: fixed;
  right: 18px;
  bottom: 42px;
  max-width: 70%;
  padding: 7px 12px;
  border-radius: 7px;
  background: var(--t-fg);
  color: var(--t-bg);
  font-size: 12px;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.18);
  opacity: 0;
  transform: translateY(4px);
  pointer-events: none;
  transition: opacity 180ms ease, transform 180ms ease;
}
.toast.show { opacity: 0.95; transform: translateY(0); }
.toast.error { background: var(--t-amber); color: #221a06; }
`;

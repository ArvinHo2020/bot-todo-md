// Just enough DOM for the editor module, so the real view can be driven in Node against the real
// frame shell (`mockEditorHost`): render, click a badge, type a title, press assign.
export type Listener = (event: FakeEvent) => void

export type FakeEvent = {
  type: string
  key?: string
  shiftKey?: boolean
  metaKey?: boolean
  ctrlKey?: boolean
  isComposing?: boolean
  preventDefault(): void
  stopPropagation(): void
  defaultPrevented: boolean
}

type Child = FakeElement | string

const VOID_STYLE = ''

export class FakeStyle {
  cssText = ''
}

export class FakeElement {
  tagName: string
  children: Child[] = []
  parent: FakeElement | null = null
  listeners = new Map<string, Listener[]>()
  attributes = new Map<string, string>()
  style = new FakeStyle()
  dataset: Record<string, string> = {}
  className = ''
  title = ''
  type = ''
  disabled = false
  spellcheck = true
  contentEditable = 'inherit'
  value = ''
  placeholder = ''
  /** `<aside hidden>`: the view keeps the panel out of layout until a task is opened. */
  hidden = false
  /** The same set `className` holds, with the methods real code expects. */
  get classList() {
    const owner = this
    const names = () => owner.className.split(/\s+/).filter(Boolean)
    return {
      add(...add: string[]) {
        owner.className = [...new Set([...names(), ...add])].join(' ')
      },
      remove(...drop: string[]) {
        owner.className = names().filter((n) => !drop.includes(n)).join(' ')
      },
      contains(name: string) {
        return names().includes(name)
      },
      toggle(name: string, force?: boolean) {
        const has = names().includes(name)
        const want = force === undefined ? !has : force
        if (want && !has) this.add(name)
        if (!want && has) this.remove(name)
        return want
      }
    }
  }
  private own = ''
  readOnly = false
  scrollTop = 0
  selectionStart = 0
  selectionEnd = 0

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase()
  }

  /** Text of this element alone, or of everything inside it when it has children. */
  get textContent(): string {
    if (this.children.length > 0) {
      return this.children.map((child) => (typeof child === 'string' ? child : child.textContent)).join('')
    }
    return this.own
  }

  set textContent(value: string) {
    this.children = []
    this.own = value
  }

  /** What a real element offers too; the view's title field reads it. */
  innerText = ''

  append(...nodes: Child[]): void {
    for (const node of nodes) {
      if (typeof node !== 'string') node.parent = this
      this.children.push(node)
    }
    this.own = ''
  }

  replaceChildren(...nodes: Child[]): void {
    this.children = []
    this.own = ''
    this.append(...nodes)
  }

  addEventListener(type: string, listener: Listener): void {
    const list = this.listeners.get(type) ?? []
    list.push(listener)
    this.listeners.set(type, list)
  }

  removeEventListener(): void {}

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value)
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name)
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null
  }

  focus(): void {
    activeElement = this
  }

  /** A real blur fires the event; the view ends its edit on that. */
  blur(): void {
    if (activeElement === this) activeElement = null
    this.fire('blur')
  }

  closest(selector: string): FakeElement | null {
    let node: FakeElement | null = this
    while (node) {
      if (matches(node, selector)) return node
      node = node.parent
    }
    return null
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null
  }

  querySelectorAll(selector: string): FakeElement[] {
    const found: FakeElement[] = []
    walk(this, (el) => {
      if (matches(el, selector)) found.push(el)
    })
    return found
  }

  /** Fires a listener as a real interaction would, and returns the event. */
  fire(type: string, event: Partial<FakeEvent> = {}): FakeEvent {
    const full: FakeEvent = {
      type,
      preventDefault() {
        full.defaultPrevented = true
      },
      stopPropagation() {},
      defaultPrevented: false,
      ...event
    }
    for (const listener of this.listeners.get(type) ?? []) listener(full)
    return full
  }

  /** What typing does: replace the text, then fire `input`. */
  typeText(text: string): void {
    this.textContent = text
    this.fire('input')
  }
}

export let activeElement: FakeElement | null = null

function walk(el: FakeElement, visit: (el: FakeElement) => void): void {
  for (const child of el.children) {
    if (typeof child === 'string') continue
    visit(child)
    walk(child, visit)
  }
}

/** One compound selector: `tag`, `.class`, `[attr="value"]`, or `tag.class[attr="value"]`. */
function matchesCompound(el: FakeElement, selector: string): boolean {
  const parsed = /^([a-zA-Z*]*)((?:\.[\w-]+)*)((?:\[[^\]]+\])*)$/.exec(selector.trim())
  if (!parsed) return false
  const [, tag, classes, attrs] = parsed
  if (tag && tag !== '*' && el.tagName !== tag.toUpperCase()) return false
  const wanted = classes.split('.').filter(Boolean)
  const have = el.className.split(/\s+/).filter(Boolean)
  if (!wanted.every((name) => have.includes(name))) return false
  const attrMatches = attrs.match(/\[[^\]]+\]/g) ?? []
  for (const attr of attrMatches) {
    const pair = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(attr)
    if (!pair) return false
    const [, name, value] = pair
    const actual = name === 'data-index' ? el.dataset.index : el.getAttribute(name)
    if (actual === null || actual === undefined) return false
    if (value !== undefined && String(actual) !== value) return false
  }
  return true
}

/** A comma-separated selector list matches when any one of its selectors does. */
function matches(el: FakeElement, selector: string): boolean {
  const options = selector.split(',').map((part) => part.trim()).filter(Boolean)
  if (options.length > 1) return options.some((option) => matches(el, option))
  const parts = selector.trim().split(/\s+/).filter(Boolean)
  const last = parts.pop()
  if (!last || !matchesCompound(el, last)) return false
  let node = el.parent
  for (let i = parts.length - 1; i >= 0; i--) {
    while (node && !matchesCompound(node, parts[i])) node = node.parent
    if (!node) return false
    node = node.parent
  }
  return true
}

export type FakeDocument = {
  head: FakeElement
  body: FakeElement
  createElement(tag: string): FakeElement
  createRange(): {
    selectNodeContents(el: FakeElement): void
    collapse(toEnd: boolean): void
  }
  querySelector(selector: string): FakeElement | null
  activeElement: FakeElement | null
}

export function installDom(): { document: FakeDocument; teardown(): void } {
  const head = new FakeElement('head')
  const body = new FakeElement('body')
  const doc: FakeDocument = {
    head,
    body,
    createElement: (tag) => new FakeElement(tag),
    createRange: () => ({
      selectNodeContents() {},
      collapse() {}
    }),
    querySelector: (selector) => body.querySelector(selector),
    get activeElement() {
      return activeElement
    }
  }
  const globals = globalThis as Record<string, unknown>
  const previous = {
    document: globals.document,
    window: globals.window,
    Event: globals.Event
  }
  globals.document = doc
  globals.window = {
    getSelection: () => ({ removeAllRanges() {}, addRange() {} }),
    setInterval: () => 0,
    clearInterval: () => undefined,
    setTimeout: (fn: () => void, ms: number) => {
      const id = setTimeout(fn, ms)
      return Number(id)
    },
    clearTimeout: (id: number) => clearTimeout(id)
  }
  globals.Event = class {
    type: string
    constructor(type: string) {
      this.type = type
    }
  }
  return {
    document: doc,
    teardown() {
      globals.document = previous.document
      globals.window = previous.window
      globals.Event = previous.Event
      activeElement = null
    }
  }
}

export const VOID = VOID_STYLE

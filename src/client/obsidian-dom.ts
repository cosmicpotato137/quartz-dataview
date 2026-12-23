/**
 * Obsidian adds helpers to the DOM and to built-in prototypes, and scripts written for
 * DataviewJS use them freely (`dv.container.createEl("div", { cls: "x" })`, `el.empty()`,
 * `"abc".contains("b")`). This installs the common ones — only where they are missing, and
 * as non-enumerable properties.
 */

export interface DomElementInfo {
  cls?: string | string[];
  text?: string | DocumentFragment;
  attr?: Record<string, string | number | boolean | null>;
  title?: string;
  parent?: Node;
  value?: string;
  type?: string;
  prepend?: boolean;
  placeholder?: string;
  href?: string;
}

type Callback<T> = (el: T) => void;

function define(target: object, name: string, value: unknown) {
  if (Object.prototype.hasOwnProperty.call(target, name) || name in target) return;
  Object.defineProperty(target, name, {
    value,
    configurable: true,
    writable: true,
    enumerable: false,
  });
}

function setText(el: Node, text: string | DocumentFragment) {
  if (typeof text === "string" || typeof text === "number") el.textContent = String(text);
  else {
    el.textContent = "";
    el.appendChild(text);
  }
}

function applyInfo(el: Element, o: DomElementInfo | string | undefined) {
  if (o === undefined || o === null) return;
  if (typeof o === "string") o = { cls: o };
  if (o.cls) el.className = Array.isArray(o.cls) ? o.cls.join(" ") : o.cls;
  if (o.text !== undefined && o.text !== null) setText(el, o.text);
  if (o.attr) {
    for (const [key, value] of Object.entries(o.attr)) {
      if (value === null || value === undefined) el.removeAttribute(key);
      else el.setAttribute(key, String(value));
    }
  }
  if (o.title !== undefined) el.setAttribute("title", o.title);
  const any = el as unknown as Record<string, unknown>;
  if (o.value !== undefined && "value" in el) any.value = o.value;
  if (o.type !== undefined && "type" in el) any.type = o.type;
  if (o.placeholder !== undefined && "placeholder" in el) any.placeholder = o.placeholder;
  if (o.href !== undefined && "href" in el) any.href = o.href;
  if (o.parent) {
    if (o.prepend) o.parent.insertBefore(el, o.parent.firstChild);
    else o.parent.appendChild(el);
  }
}

/** Obsidian's global `createEl`: build, apply info, attach to `o.parent`, then run the callback. */
function createElement<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  o?: DomElementInfo | string,
  callback?: Callback<HTMLElementTagNameMap[K]>,
  parent?: Node,
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  applyInfo(el, withParent(o, parent));
  callback?.(el);
  return el;
}

function createSvgElement(
  tag: string,
  o?: DomElementInfo | string,
  callback?: Callback<SVGElement>,
  parent?: Node,
) {
  const el = document.createElementNS("http://www.w3.org/2000/svg", tag) as SVGElement;
  applyInfo(el, withParent(o, parent));
  callback?.(el);
  return el;
}

/** `node.createEl(tag, o)` is `createEl(tag, { parent: node, ...o })`. */
function withParent(o: DomElementInfo | string | undefined, parent?: Node) {
  const info: DomElementInfo = typeof o === "string" ? { cls: o } : { ...(o ?? {}) };
  if (parent && !info.parent) info.parent = parent;
  return info;
}

/**
 * `onNodeInserted` relies on a CSS animation: browsers start it (and fire `animationstart`)
 * whenever an element with it gets rendered — when it is added to the page, and again when it
 * is shown after `display: none`. These are the names Obsidian uses.
 */
const INSERT_CLASS = "node-insert-event";
const INSERT_ANIMATION = "node-inserted";
let insertStyle: HTMLStyleElement | undefined;
/** Listeners per element, so removing one keeps the class for the others. */
const insertListeners = new WeakMap<Element, number>();

function ensureInsertStyle() {
  if (insertStyle?.isConnected) return;
  insertStyle ??= document.createElement("style");
  // Quartz's SPA navigation replaces <head> children unless they are marked spa-preserve.
  insertStyle.setAttribute("spa-preserve", "");
  insertStyle.textContent =
    `@keyframes ${INSERT_ANIMATION}{from{opacity:.99}to{opacity:1}}` +
    `.${INSERT_CLASS}{animation-duration:1ms;animation-name:${INSERT_ANIMATION}}`;
  document.head.appendChild(insertStyle);
}

/** Obsidian's `el.onNodeInserted(listener, once)`: returns a function that stops listening. */
function onNodeInserted(this: HTMLElement, listener: () => unknown, once = false): () => void {
  ensureInsertStyle();
  let active = true;
  const onStart = (ev: Event) => {
    if (ev.target !== this || (ev as AnimationEvent).animationName !== INSERT_ANIMATION) return;
    if (once) stop();
    listener();
  };
  const stop = () => {
    if (!active) return;
    active = false;
    this.removeEventListener("animationstart", onStart);
    const left = (insertListeners.get(this) ?? 1) - 1;
    if (left > 0) insertListeners.set(this, left);
    else {
      insertListeners.delete(this);
      this.classList.remove(INSERT_CLASS);
    }
  };
  this.addEventListener("animationstart", onStart);
  insertListeners.set(this, (insertListeners.get(this) ?? 0) + 1);
  this.classList.add(INSERT_CLASS);
  return stop;
}

let installed = false;

export function installObsidianShims() {
  if (installed || typeof window === "undefined") return;
  installed = true;

  // Builders on any node that can hold children (elements and fragments).
  {
    const proto = Node.prototype;
    define(
      proto,
      "createEl",
      function (this: Node, tag: string, o?: DomElementInfo | string, cb?: Callback<HTMLElement>) {
        return createElement(tag as "div", o, cb, this);
      },
    );
    define(
      proto,
      "createDiv",
      function (this: Node, o?: DomElementInfo | string, cb?: Callback<HTMLDivElement>) {
        return createElement("div", o, cb, this);
      },
    );
    define(
      proto,
      "createSpan",
      function (this: Node, o?: DomElementInfo | string, cb?: Callback<HTMLSpanElement>) {
        return createElement("span", o, cb, this);
      },
    );
    define(
      proto,
      "createSvg",
      function (this: Node, tag: string, o?: DomElementInfo | string, cb?: Callback<SVGElement>) {
        return createSvgElement(tag, o, cb, this);
      },
    );
    define(proto, "empty", function (this: Node) {
      while (this.firstChild) this.removeChild(this.firstChild);
    });
    define(proto, "detach", function (this: Node) {
      this.parentNode?.removeChild(this);
    });
    define(proto, "setText", function (this: Node, text: string | DocumentFragment) {
      setText(this, text);
    });
    define(proto, "appendText", function (this: Node, text: string) {
      this.appendChild(document.createTextNode(text));
    });
    define(proto, "instanceOf", function (this: Node, type: new (...args: never[]) => unknown) {
      return this instanceof type;
    });
    if (!("doc" in proto)) {
      Object.defineProperty(proto, "doc", {
        configurable: true,
        get(this: Node) {
          return this.ownerDocument ?? document;
        },
      });
    }
    if (!("win" in proto)) {
      Object.defineProperty(proto, "win", {
        configurable: true,
        get(this: Node) {
          return (this.ownerDocument ?? document).defaultView ?? window;
        },
      });
    }
  }

  const el = Element.prototype;
  define(el, "addClass", function (this: Element, ...classes: string[]) {
    this.classList.add(...classes.flat().filter(Boolean));
  });
  define(el, "addClasses", function (this: Element, classes: string[]) {
    this.classList.add(...classes.filter(Boolean));
  });
  define(el, "removeClass", function (this: Element, ...classes: string[]) {
    this.classList.remove(...classes.flat());
  });
  define(el, "removeClasses", function (this: Element, classes: string[]) {
    this.classList.remove(...classes);
  });
  define(el, "toggleClass", function (this: Element, classes: string | string[], value: boolean) {
    for (const c of Array.isArray(classes) ? classes : [classes]) this.classList.toggle(c, value);
  });
  define(el, "hasClass", function (this: Element, cls: string) {
    return this.classList.contains(cls);
  });
  define(
    el,
    "setAttr",
    function (this: Element, name: string, value: string | number | boolean | null) {
      if (value === null || value === undefined) this.removeAttribute(name);
      else this.setAttribute(name, String(value));
    },
  );
  define(
    el,
    "setAttrs",
    function (this: Element, attrs: Record<string, string | number | boolean | null>) {
      for (const [name, value] of Object.entries(attrs)) {
        if (value === null || value === undefined) this.removeAttribute(name);
        else this.setAttribute(name, String(value));
      }
    },
  );
  define(el, "getAttr", function (this: Element, name: string) {
    return this.getAttribute(name);
  });
  define(el, "getText", function (this: Element) {
    return this.textContent ?? "";
  });
  define(el, "find", function (this: Element, selector: string) {
    return this.querySelector(selector);
  });
  define(el, "findAll", function (this: Element, selector: string) {
    return Array.from(this.querySelectorAll(selector));
  });
  define(el, "findAllSelf", function (this: Element, selector: string) {
    const found = Array.from(this.querySelectorAll(selector));
    return this.matches(selector) ? [this, ...found] : found;
  });

  const html = HTMLElement.prototype;
  define(html, "show", function (this: HTMLElement) {
    this.style.removeProperty("display");
  });
  define(html, "hide", function (this: HTMLElement) {
    this.style.display = "none";
  });
  define(html, "toggle", function (this: HTMLElement, show: boolean) {
    if (show) this.style.removeProperty("display");
    else this.style.display = "none";
  });
  define(html, "toggleVisibility", function (this: HTMLElement, visible: boolean) {
    this.style.visibility = visible ? "" : "hidden";
  });
  define(html, "isShown", function (this: HTMLElement) {
    return this.style.display !== "none" && this.offsetParent !== null;
  });
  define(html, "setCssStyles", function (this: HTMLElement, styles: Partial<CSSStyleDeclaration>) {
    Object.assign(this.style, styles);
  });
  define(html, "setCssProps", function (this: HTMLElement, props: Record<string, string>) {
    for (const [name, value] of Object.entries(props)) this.style.setProperty(name, value);
  });
  define(html, "onClickEvent", function (this: HTMLElement, listener: (ev: MouseEvent) => unknown) {
    this.addEventListener("click", listener);
  });
  define(html, "onNodeInserted", onNodeInserted);
  // The site has a single window, so elements never move to another one.
  define(
    html,
    "onWindowMigrated",
    function (this: HTMLElement, _listener: (win: Window) => unknown) {
      return () => {};
    },
  );

  // Global builders: create detached elements.
  const g = window as unknown as Record<string, unknown>;
  define(g, "createEl", (tag: string, o?: DomElementInfo | string, cb?: Callback<HTMLElement>) =>
    createElement(tag as "div", o, cb),
  );
  define(g, "createDiv", (o?: DomElementInfo | string, cb?: Callback<HTMLDivElement>) =>
    createElement("div", o, cb),
  );
  define(g, "createSpan", (o?: DomElementInfo | string, cb?: Callback<HTMLSpanElement>) =>
    createElement("span", o, cb),
  );
  define(g, "createSvg", (tag: string, o?: DomElementInfo | string, cb?: Callback<SVGElement>) =>
    createSvgElement(tag, o, cb),
  );
  define(g, "createFragment", (cb?: Callback<DocumentFragment>) => {
    const fragment = document.createDocumentFragment();
    cb?.(fragment);
    return fragment;
  });
  define(g, "sleep", (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  define(g, "nextFrame", () => new Promise((resolve) => requestAnimationFrame(resolve)));
  define(g, "activeWindow", window);
  define(g, "activeDocument", document);
  define(g, "isBoolean", (obj: unknown) => typeof obj === "boolean");
  define(g, "fish", (selector: string) => document.querySelector(selector));
  define(g, "fishAll", (selector: string) => Array.from(document.querySelectorAll(selector)));

  // Built-in prototype extensions.
  define(String.prototype, "contains", function (this: string, target: string) {
    return this.includes(target);
  });
  define(String.prototype, "format", function (this: string, ...args: unknown[]) {
    return this.replace(/{(\d+)}/g, (match, index) =>
      args[Number(index)] !== undefined ? String(args[Number(index)]) : match,
    );
  });
  define(String, "isString", (obj: unknown) => typeof obj === "string");
  define(Number, "isNumber", (obj: unknown) => typeof obj === "number");
  define(Array.prototype, "contains", function (this: unknown[], target: unknown) {
    return this.includes(target);
  });
  define(Array.prototype, "first", function (this: unknown[]) {
    return this.length > 0 ? this[0] : undefined;
  });
  define(Array.prototype, "last", function (this: unknown[]) {
    return this.length > 0 ? this[this.length - 1] : undefined;
  });
  define(Array.prototype, "remove", function (this: unknown[], target: unknown) {
    for (let i = this.length - 1; i >= 0; i--) if (this[i] === target) this.splice(i, 1);
  });
  define(Array.prototype, "unique", function (this: unknown[]) {
    return Array.from(new Set(this));
  });
  define(Array.prototype, "shuffle", function (this: unknown[]) {
    for (let i = this.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [this[i], this[j]] = [this[j], this[i]];
    }
    return this;
  });
  define(Array, "combine", (arrays: unknown[][]) => ([] as unknown[]).concat(...arrays));
  define(Math, "clamp", (value: number, min: number, max: number) =>
    Math.min(Math.max(value, min), max),
  );
  define(Math, "square", (value: number) => value * value);
  define(Object, "isEmpty", (object: object) => Object.keys(object).length === 0);
  define(
    Object,
    "each",
    (object: Record<string, unknown>, cb: (value: unknown, key: string) => unknown) => {
      for (const key of Object.keys(object)) if (cb(object[key], key) === false) return false;
      return true;
    },
  );
}

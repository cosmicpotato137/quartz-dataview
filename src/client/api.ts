/**
 * The `dv` object DataviewJS code runs against, and the evaluation helpers.
 *
 * Ported from obsidian-dataview (MIT, Copyright (c) 2021 Michael Brenan): src/api/inline-api.ts,
 * src/api/plugin-api.ts, src/ui/views/js-view.ts. Obsidian's app, vault and DQL engine are not
 * available on a static site; those entry points explain that instead of failing obscurely.
 */
import * as Luxon from "luxon";
import type { DateTime, Duration } from "luxon";
import { DataArray } from "./data-array";
import { createFunctions } from "./functions";
import { canonicalizeVarName } from "./normalize";
import { parseFrontmatter, parseInlineValue } from "./parse";
import {
  renderErrorPre,
  renderListView,
  renderTableView,
  renderTaskView,
  renderValue,
  type RenderContext,
} from "./render";
import { Groupings, Link, Values, Widgets, settings, type DataObject, type Literal } from "./value";
import type { ObsidianApp } from "./obsidian-app";

/**
 * Names visible to evaluated code. In Obsidian, DataviewJS is `eval`'d inside Dataview's bundle,
 * so scripts can use the luxon classes and Dataview's helpers bundled there without importing
 * them (e.g. a bare `DateTime.now()`), plus Obsidian's global `app`. The same names are provided
 * here.
 */
const SCOPE_NAMES = [
  "DateTime",
  "Duration",
  "Interval",
  "Info",
  "Settings",
  "Zone",
  "FixedOffsetZone",
  "IANAZone",
  "SystemZone",
  "InvalidZone",
  "Luxon",
  "Link",
  "Values",
  "Widgets",
  "Groupings",
  "DataArray",
  "obsidian",
  "app",
] as const;

const scope: Record<(typeof SCOPE_NAMES)[number], unknown> = {
  DateTime: Luxon.DateTime,
  Duration: Luxon.Duration,
  Interval: Luxon.Interval,
  Info: Luxon.Info,
  Settings: Luxon.Settings,
  Zone: Luxon.Zone,
  FixedOffsetZone: Luxon.FixedOffsetZone,
  IANAZone: Luxon.IANAZone,
  SystemZone: Luxon.SystemZone,
  InvalidZone: Luxon.InvalidZone,
  Luxon,
  Link,
  Values,
  Widgets,
  Groupings,
  DataArray,
  obsidian: undefined,
  app: undefined,
};

/** Provide the Obsidian shims (`app`, `obsidian`) to evaluated code. */
export function setObsidianScope(app: unknown, obsidian: unknown) {
  scope.app = app;
  scope.obsidian = obsidian;
}

const evaluator = new Function(
  ...SCOPE_NAMES,
  "script",
  '"use strict"; return (function () { return eval(script); }).call(this);',
) as (this: unknown, ...args: unknown[]) => unknown;

/** Evaluate `script` with `this` bound to `context` (Dataview's evalInContext, in strict mode). */
export function evalInContext(script: string, context: unknown): unknown {
  const globals = globalThis as Record<string, unknown>;
  const values = SCOPE_NAMES.map((name) =>
    // Without the shims, don't hide a real global `app` / `obsidian`.
    scope[name] === undefined && (name === "app" || name === "obsidian")
      ? globals[name]
      : scope[name],
  );
  return evaluator.call(context, ...values, script);
}

/** Wrap scripts that use `await` in an async function first, as Dataview does. */
export async function asyncEvalInContext(script: string, context: unknown): Promise<unknown> {
  if (script.includes("await")) return evalInContext("(async () => { " + script + " })()", context);
  return Promise.resolve(evalInContext(script, context));
}

export const BLOCK_PREAMBLE = "const dataview = this;const dv = this;";
export const INLINE_PREAMBLE = "const dataview = this;const dv=this;";

/** Fetches published files once per page load. */
export class FileFetcher {
  private cache = new Map<string, Promise<string | undefined>>();

  constructor(private readonly urlOf: (path: string) => string) {}

  load(path: string): Promise<string | undefined> {
    let pending = this.cache.get(path);
    if (!pending) {
      pending = fetch(this.urlOf(path))
        .then((res) => (res.ok ? res.text() : undefined))
        .catch(() => undefined);
      this.cache.set(path, pending);
    }
    return pending;
  }
}

export interface ApiContext extends RenderContext {
  files: FileFetcher;
  /** Read-only Obsidian `app` stand-in (when `obsidianShims` is on). */
  app?: ObsidianApp;
}

/** Lifecycle stub for `dv.component`; cleaned up when Quartz navigates away. */
export class Component {
  private cleanups: (() => void)[] = [];
  private children: Component[] = [];

  load() {}
  onload() {}
  onunload() {}
  unload() {
    for (const child of this.children.splice(0)) child.unload?.();
    for (const fn of this.cleanups.splice(0)) {
      try {
        fn();
      } catch (e) {
        console.error(e);
      }
    }
    this.onunload();
  }
  register(cb: () => void) {
    this.cleanups.push(cb);
  }
  registerEvent(_ref: unknown) {}
  registerDomEvent(
    el: EventTarget,
    type: string,
    callback: EventListener,
    options?: AddEventListenerOptions | boolean,
  ) {
    el.addEventListener(type, callback, options);
    this.cleanups.push(() => el.removeEventListener(type, callback, options));
  }
  registerInterval(id: number) {
    this.cleanups.push(() => clearInterval(id));
    return id;
  }
  addChild<T extends Component>(child: T): T {
    this.children.push(child);
    child.load?.();
    return child;
  }
  removeChild<T extends Component>(child: T): T {
    this.children = this.children.filter((c) => c !== child);
    child.unload?.();
    return child;
  }
}

const NO_OBSIDIAN =
  "is the Obsidian app API; enable the plugin's obsidianShims option for a read-only stand-in";

/** `dv.app` without shims: fails with an explanation instead of "cannot read properties of undefined". */
const obsidianApp = new Proxy(
  {},
  {
    get(_target, prop) {
      if (typeof prop === "symbol" || prop === "then" || prop === "toJSON") return undefined;
      throw new Error(`dv.app.${String(prop)}: dv.app ${NO_OBSIDIAN}`);
    },
  },
);

const DQL_UNSUPPORTED =
  "Dataview: DQL queries are not supported on the published site; use the JavaScript API (dv.pages, dv.table, \u2026) instead.";

/** A failed Dataview `Result`. */
const failure = (error: string) => ({
  successful: false as const,
  error,
  orElseThrow() {
    throw new Error(error);
  },
});

export class DataviewInlineIOApi {
  constructor(private readonly api: DataviewInlineApi) {}

  /** Load a CSV as a data array of rows (with canonicalised keys added). */
  async csv(path: Link | string, originFile?: string): Promise<DataArray<DataObject> | undefined> {
    if (!Values.isLink(path) && !Values.isString(path)) {
      throw Error(
        `dv.io.csv only handles string or link paths; was provided type '${typeof path}'.`,
      );
    }
    const origin = originFile || this.api.currentFilePath;
    const resolved = this.normalize(path, origin);
    const text = this.api.ctx.vault.isFile(resolved)
      ? await this.api.ctx.files.load(resolved)
      : undefined;
    if (text === undefined) {
      throw Error(`Could not find CSV for path '${path}' (relative to origin '${origin ?? "/"}')`);
    }
    return DataArray.from(parseCsv(text), settings);
  }

  /** Load the contents of a published file (script, CSV, text…). */
  async load(path: Link | string, originFile?: string): Promise<string | undefined> {
    if (!Values.isLink(path) && !Values.isString(path)) {
      throw Error(
        `dv.io.load only handles string or link paths; was provided type '${typeof path}'.`,
      );
    }
    const resolved = this.normalize(path, originFile || this.api.currentFilePath);
    const { vault, files } = this.api.ctx;
    if (vault.isFile(resolved)) {
      const text = await files.load(resolved);
      if (text === undefined) console.warn(`dv.io.load: could not fetch '${resolved}'.`);
      return text;
    }
    console.warn(
      vault.isPage(resolved)
        ? `dv.io.load: '${resolved}' is a note; the markdown source of notes is not published.`
        : `dv.io.load: '${resolved}' is not among the published files (is it in ignorePatterns?).`,
    );
    return undefined;
  }

  /** Resolve a path relative to an origin file, like Dataview does. */
  normalize(path: Link | string, originFile?: string): string {
    const realPath = Values.isLink(path) ? path.path : path;
    return this.api.ctx.vault.resolveRelative(realPath, originFile || this.api.currentFilePath);
  }
}

export class DataviewInlineApi {
  public value = Values;
  public widget = Widgets;
  public luxon = Luxon;
  public settings: Record<string, unknown>;
  public index = undefined;
  public app: unknown;
  public io: DataviewInlineIOApi;
  public func: Record<string, (...args: any[]) => any>;
  /** The general API object (`dv.api`), with origin-taking signatures. */
  public api: Record<string, unknown>;

  constructor(
    public readonly ctx: ApiContext,
    public container: HTMLElement,
    public currentFilePath: string,
    public component: Component,
  ) {
    this.settings = {
      ...ctx.settings,
      enableDataviewJs: true,
      enableInlineDataviewJs: true,
      dataviewJsKeyword: "dataviewjs",
    };
    this.app = ctx.app ?? obsidianApp;
    this.io = new DataviewInlineIOApi(this);
    this.func = createFunctions(ctx.vault, currentFilePath);
    this.api = {
      page: (path: string | Link, origin?: string) =>
        ctx.vault.page(path, origin ?? currentFilePath),
      pages: (query?: string, origin?: string) =>
        ctx.vault.pagePaths(query, origin ?? currentFilePath).flatMap((p) => {
          const page = ctx.vault.page(p, origin ?? currentFilePath);
          return page ? [page] : [];
        }),
      pagePaths: (query?: string, origin?: string) =>
        ctx.vault.pagePaths(query, origin ?? currentFilePath),
      array: (raw: unknown) => this.array(raw),
      isArray: (raw: unknown) => this.isArray(raw),
      fileLink: (path: string, embed?: boolean, display?: string) =>
        this.fileLink(path, embed, display),
      date: (v: any) => this.date(v),
      duration: (v: any) => this.duration(v),
      parse: (v: string) => this.parse(v),
      literal: (v: unknown) => this.literal(v),
      compare: (a: unknown, b: unknown) => this.compare(a, b),
      equal: (a: unknown, b: unknown) => this.equal(a, b),
      io: this.io,
      value: Values,
      widget: Widgets,
      luxon: Luxon,
      settings: this.settings,
      func: this.func,
      renderValue: (
        value: Literal,
        el: HTMLElement,
        _component: unknown,
        path: string,
        inline = false,
      ) => renderValue(value, el, path, ctx, inline),
    };
  }

  // ---------------------------------------------------------------------------------- queries

  pagePaths(query?: string): DataArray<string> {
    return this.ctx.vault.pagePaths(query, this.currentFilePath);
  }

  page(path: string | Link): Record<string, any> | undefined {
    return this.ctx.vault.page(path, this.currentFilePath);
  }

  pages(query?: string): DataArray<any> {
    return this.pagePaths(query).flatMap((p) => {
      const result = this.page(p);
      return result ? [result] : [];
    });
  }

  current(): Record<string, any> | undefined {
    return this.page(this.currentFilePath);
  }

  async query(_source?: string, _originFile?: string, _settings?: unknown) {
    return failure(DQL_UNSUPPORTED);
  }

  async tryQuery(_source?: string, _originFile?: string, _settings?: unknown): Promise<never> {
    throw new Error(DQL_UNSUPPORTED);
  }

  async queryMarkdown(_source?: string, _originFile?: string, _settings?: unknown) {
    return failure(DQL_UNSUPPORTED);
  }

  async tryQueryMarkdown(
    _source?: string,
    _originFile?: string,
    _settings?: unknown,
  ): Promise<never> {
    throw new Error(DQL_UNSUPPORTED);
  }

  evaluate(_expression?: string, _context?: DataObject) {
    return failure(DQL_UNSUPPORTED);
  }

  tryEvaluate(_expression?: string, _context?: DataObject): never {
    throw new Error(DQL_UNSUPPORTED);
  }

  async execute(_source?: string) {
    renderErrorPre(this.container, DQL_UNSUPPORTED);
  }

  /** Run more DataviewJS in this container (which it clears first, as Dataview does). */
  async executeJs(code: string) {
    this.container.innerHTML = "";
    const api = new DataviewInlineApi(
      this.ctx,
      this.container,
      this.currentFilePath,
      this.component,
    );
    try {
      await asyncEvalInContext(BLOCK_PREAMBLE + code, api);
    } catch (e) {
      this.container.innerHTML = "";
      renderErrorPre(this.container, "Evaluation Error: " + errorText(e));
    }
  }

  // ---------------------------------------------------------------------------------- utility

  array(raw: unknown): DataArray<any> {
    if (DataArray.isDataArray(raw)) return raw;
    if (Array.isArray(raw)) return DataArray.wrap(raw, settings);
    return DataArray.wrap([raw], settings);
  }

  isArray(raw: unknown): raw is DataArray<any> | any[] {
    return DataArray.isDataArray(raw) || Array.isArray(raw);
  }

  isDataArray(raw: unknown): raw is DataArray<any> {
    return DataArray.isDataArray(raw);
  }

  fileLink(path: string, embed = false, display?: string): Link {
    return Link.file(path, embed, display);
  }

  sectionLink(path: string, section: string, embed = false, display?: string): Link {
    return Link.header(path, section, embed, display);
  }

  blockLink(path: string, blockId: string, embed = false, display?: string): Link {
    return Link.block(path, blockId, embed, display);
  }

  date(pathlike: string | Link | DateTime | Date): DateTime | null {
    return this.func.date!(pathlike);
  }

  duration(dur: string | Duration): Duration | null {
    return this.func.dur!(dur);
  }

  parse(value: string): Literal {
    return parseInlineValue(value);
  }

  literal(value: unknown): Literal {
    return parseFrontmatter(value);
  }

  clone(value: Literal): Literal {
    return Values.deepCopy(value);
  }

  compare(a: unknown, b: unknown): number {
    return Values.compareValue(a, b, (p) => this.ctx.vault.resolve(p, this.currentFilePath) ?? p);
  }

  equal(a: unknown, b: unknown): boolean {
    return this.compare(a, b) === 0;
  }

  // ---------------------------------------------------------------------------------- rendering

  el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    text: unknown,
    {
      container = this.container,
      ...options
    }: Record<string, any> & { container?: HTMLElement } = {},
  ): HTMLElementTagNameMap[K] {
    const element = document.createElement(tag);
    applyElementInfo(element, options);
    container.appendChild(element);
    const wrapped = Values.wrapValue(text);
    if (wrapped === null || wrapped === undefined) {
      if (text !== undefined && text !== null) element.textContent = String(text);
      return element;
    }
    renderValue(wrapped.value, element, this.currentFilePath, this.ctx, true);
    return element;
  }

  header(level: number, text: unknown, options?: Record<string, any>): HTMLHeadingElement {
    const tag = (
      { 1: "h1", 2: "h2", 3: "h3", 4: "h4", 5: "h5", 6: "h6" } as Record<number, string>
    )[level];
    if (!tag) throw Error(`Unrecognized level '${level}' (expected 1, 2, 3, 4, 5, or 6)`);
    return this.el(tag as "h1", text, options) as HTMLHeadingElement;
  }

  paragraph(text: unknown, options?: Record<string, any>): HTMLParagraphElement {
    return this.el("p", text, options);
  }

  span(text: unknown, options?: Record<string, any>): HTMLSpanElement {
    return this.el("span", text, options);
  }

  /** Render a view script `<name>.js` or `<name>/view.js` (+ `view.css`) from the vault. */
  async view(viewName: string, input: unknown) {
    const { vault, files } = this.ctx;
    const simpleViewPath = `${viewName}.js`;
    const complexViewPath = `${viewName}/view.js`;
    const isFile = (p?: string) => (p && vault.isFile(p) ? p : undefined);
    let checkForCss = false;
    let viewFile = isFile(vault.resolve(simpleViewPath, this.currentFilePath));
    if (!viewFile) {
      viewFile = isFile(vault.resolve(complexViewPath, this.currentFilePath));
      checkForCss = true;
    }
    if (!viewFile) {
      renderErrorPre(
        this.container,
        `Dataview: custom view not found for '${simpleViewPath}' or '${complexViewPath}'.`,
      );
      return;
    }

    let cssElement: HTMLStyleElement | undefined;
    if (checkForCss) {
      const cssFile = isFile(vault.resolve(`${viewName}/view.css`, this.currentFilePath));
      const css = cssFile ? await files.load(cssFile) : undefined;
      if (css !== undefined) {
        cssElement = document.createElement("style");
        cssElement.textContent = css;
        cssElement.setAttribute("scope", " ");
        this.container.appendChild(cssElement);
      }
    }

    let contents = await files.load(viewFile);
    if (contents === undefined) {
      renderErrorPre(this.container, `Dataview: could not load view '${viewFile}'.`);
      return;
    }
    if (contents.includes("await")) contents = "(async () => { " + contents + " })()";
    contents += `\n//# sourceURL=${viewFile}`;
    const func = new Function("dv", "input", contents);

    try {
      const result = await Promise.resolve(func(this, input));
      if (result) renderValue(result, this.container, this.currentFilePath, this.ctx, true);
    } catch (ex) {
      if (cssElement) this.container.removeChild(cssElement);
      renderErrorPre(this.container, `Dataview: Failed to execute view '${viewFile}'.\n\n${ex}`);
    }
  }

  list(values?: any[] | DataArray<any>) {
    if (!values) return;
    if (!Array.isArray(values) && !DataArray.isDataArray(values))
      values = Array.from(values as Iterable<any>);
    const sub = document.createElement("div");
    this.container.appendChild(sub);
    renderListView(sub, values, this.currentFilePath, this.ctx);
  }

  table(headers: string[] | DataArray<string>, values?: any[][] | DataArray<any>) {
    if (!headers) headers = [];
    if (!values) values = [];
    const sub = document.createElement("div");
    sub.className = "table-container";
    this.container.appendChild(sub);
    renderTableView(sub, headers, values, this.currentFilePath, this.ctx);
  }

  taskList(tasks: any, groupByFile = true) {
    const grouped =
      !Groupings.isGrouping(Array.from(tasks ?? [])) && groupByFile
        ? this.array(tasks).groupBy((t: any) => Link.file(t.path))
        : tasks;
    const sub = document.createElement("div");
    this.container.appendChild(sub);
    renderTaskView(sub, grouped, this.currentFilePath, this.ctx);
  }

  // ---------------------------------------------------------------------------------- markdown export

  markdownTable(headers: string[] | undefined, values?: any[][] | DataArray<any>): string {
    const head = Array.from(headers ?? []).map(escapeCell);
    const rows = Array.from(values ?? []).map((row) =>
      Array.from(row as Iterable<unknown>).map((v) => escapeCell(Values.toString(v, settings))),
    );
    const line = (cells: string[]) => "| " + cells.join(" | ") + " |";
    return [line(head), line(head.map(() => "---")), ...rows.map(line)].join("\n") + "\n";
  }

  markdownList(values?: any[] | DataArray<any>): string {
    return (
      Array.from(values ?? [])
        .map((v) => "- " + Values.toString(v, settings).replace(/\n/g, " "))
        .join("\n") + "\n"
    );
  }

  markdownTaskList(values: any): string {
    const lines: string[] = [];
    const walk = (items: Iterable<any>, indent: string) => {
      for (const item of items) {
        if (Groupings.isElementGroup(item)) {
          lines.push(`${indent}## ${Values.toString(item.key, settings)}`);
          walk(item.rows, indent);
          continue;
        }
        const box = item.task ? `[${item.status ?? " "}] ` : "";
        lines.push(
          `${indent}${item.symbol ?? "-"} ${box}${String(item.text ?? "").replace(/\n/g, " ")}`,
        );
        if (item.children?.length) walk(item.children, indent + "    ");
      }
    };
    walk(Array.from(values ?? []), "");
    return lines.join("\n") + "\n";
  }
}

function escapeCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\n/g, "<br>");
}

/** Apply Obsidian's DomElementInfo (`cls`, `attr`, `text`, …) to an element. */
function applyElementInfo(element: HTMLElement, o: Record<string, any>) {
  if (o.cls) element.className = Array.isArray(o.cls) ? o.cls.join(" ") : String(o.cls);
  if (o.attr) {
    for (const [key, value] of Object.entries(o.attr as Record<string, unknown>)) {
      if (value === null || value === undefined) element.removeAttribute(key);
      else element.setAttribute(key, String(value));
    }
  }
  if (o.title !== undefined) element.title = String(o.title);
  if (o.text !== undefined && o.text !== null) {
    if (typeof o.text === "string") element.textContent = o.text;
    else element.appendChild(o.text as Node);
  }
  const any = element as unknown as Record<string, unknown>;
  for (const key of ["value", "type", "placeholder", "href"]) {
    if (o[key] !== undefined && key in element) any[key] = o[key];
  }
}

/** Text for an evaluation error, including the stack when the browser provides one. */
export function errorText(e: unknown): string {
  if (e instanceof Error)
    return e.stack && e.stack.includes(e.message) ? e.stack : `${e}\n${e.stack ?? ""}`;
  return String(e);
}

/** Minimal RFC 4180 CSV parser (quoted fields, escaped quotes, CRLF); `#` lines are comments. */
export function parseCsv(content: string): DataObject[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < content.length; i++) {
    const ch = content[i]!;
    if (quoted) {
      if (ch === '"' && content[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && content[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  const data = rows.filter(
    (r) => !(r.length === 1 && r[0] === "") && !(r[0] ?? "").startsWith("#"),
  );
  const [header, ...body] = data;
  if (!header) return [];
  return body.map((cells) => {
    const result: DataObject = {};
    header.forEach((key, index) => {
      const raw = cells[index] ?? "";
      let value: Literal;
      if (raw === "") value = null;
      else if (/^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(raw.trim())) value = Number(raw);
      else if (/^(true|false)$/i.test(raw.trim())) value = raw.trim().toLowerCase() === "true";
      else value = parseFrontmatter(raw);
      result[key] = value;
      result[canonicalizeVarName(key)] = value;
    });
    return result;
  });
}

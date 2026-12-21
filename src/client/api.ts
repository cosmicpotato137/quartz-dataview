/**
 * The `dv` object DataviewJS code runs against, Dataview's plugin API (`DataviewAPI`), and the
 * evaluation helpers.
 *
 * Ported from obsidian-dataview (MIT, Copyright (c) 2021 Michael Brenan): src/api/inline-api.ts,
 * src/api/plugin-api.ts, src/ui/views/js-view.ts. Obsidian's app and vault are not available on
 * a static site; those entry points explain that instead of failing obscurely.
 */
import * as Luxon from "luxon";
import type { DateTime, Duration } from "luxon";
import type { QuerySettings, RuntimeOptions } from "../shared/types";
import { parseCsv } from "./csv";
import { DataArray } from "./data-array";
import { Context } from "./dql/context";
import {
  defaultLinkHandler,
  executeCalendar,
  executeList,
  executeTable,
  executeTask,
  queryContext,
  type IdentifierMeaning,
} from "./dql/engine";
import { markdownList, markdownTable, markdownTaskList, type ExportSettings } from "./dql/export";
import type { Query } from "./dql/field";
import { bindFunctions, type BoundFunctionImpl } from "./dql/functions";
import { parseField, parseQuery } from "./dql/parse";
import { Result } from "./dql/result";
import { renderInlineQuery, renderQuery } from "./dql/views";
import { parseFrontmatter, parseInlineValue } from "./parse";
import {
  renderErrorPre,
  renderListView,
  renderTableView,
  renderTaskView,
  renderValue,
  type RenderContext,
} from "./render";
import {
  Groupings,
  Link,
  Values,
  Widgets,
  settings,
  type DataObject,
  type Grouping,
  type Literal,
} from "./value";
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
  options: RuntimeOptions;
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

/** `app` without shims: fails with an explanation instead of "cannot read properties of undefined". */
export function unavailable(name: string) {
  return new Proxy(
    {},
    {
      get(_target, prop) {
        if (typeof prop === "symbol" || prop === "then" || prop === "toJSON") return undefined;
        throw new Error(`${name}.${String(prop)}: ${name} ${NO_OBSIDIAN}`);
      },
    },
  );
}

/** Text for an evaluation error, including the stack when the browser provides one. */
export function errorText(e: unknown): string {
  if (e instanceof Error)
    return e.stack && e.stack.includes(e.message) ? e.stack : `${e}\n${e.stack ?? ""}`;
  return String(e);
}

// ------------------------------------------------------------------------------------- results

export type TableResult = {
  type: "table";
  headers: string[];
  values: Literal[][];
  idMeaning: IdentifierMeaning;
};
export type ListResult = { type: "list"; values: Literal[]; primaryMeaning: IdentifierMeaning };
export type TaskResult = { type: "task"; values: Grouping<DataObject> };
export type CalendarResult = { type: "calendar"; values: { date: DateTime; link: Link }[] };
export type QueryResult = TableResult | ListResult | TaskResult | CalendarResult;
/** `forceId` overrides `WITHOUT ID`. */
export type QueryApiSettings = { forceId?: boolean };

// ------------------------------------------------------------------------------------- io

/** `dv.io` / `DataviewAPI.io`: loading published files. */
export class DataviewIOApi {
  constructor(private readonly ctx: ApiContext) {}

  /** Load a CSV as a data array of rows (with canonicalised keys added). */
  async csv(path: Link | string, originFile?: string): Promise<DataArray<DataObject> | undefined> {
    if (!Values.isLink(path) && !Values.isString(path)) {
      throw Error(
        `dv.io.csv only handles string or link paths; was provided type '${typeof path}'.`,
      );
    }
    const resolved = this.normalize(path, originFile);
    const text = this.ctx.vault.isFile(resolved) ? await this.ctx.files.load(resolved) : undefined;
    if (text === undefined) {
      throw Error(
        `Could not find CSV for path '${path}' (relative to origin '${originFile ?? "/"}')`,
      );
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
    const resolved = this.normalize(path, originFile);
    const { vault, files } = this.ctx;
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
    return this.ctx.vault.resolveRelative(realPath, originFile);
  }
}

/** `dv.io` bound to the current file. */
export class DataviewInlineIOApi {
  constructor(
    private readonly io: DataviewIOApi,
    private readonly currentFile: string,
  ) {}

  csv(path: Link | string, originFile?: string) {
    return this.io.csv(path, originFile || this.currentFile);
  }
  load(path: Link | string, originFile?: string) {
    return this.io.load(path, originFile || this.currentFile);
  }
  normalize(path: Link | string, originFile?: string) {
    return this.io.normalize(path, originFile || this.currentFile);
  }
}

// ------------------------------------------------------------------------------------- shared helpers

const toArray = (raw: unknown): DataArray<any> =>
  DataArray.isDataArray(raw)
    ? raw
    : Array.isArray(raw)
      ? DataArray.wrap(raw, settings)
      : DataArray.wrap([raw], settings);

const toDate = (value: unknown) =>
  value instanceof Date ? Luxon.DateTime.fromJSDate(value) : (value as Literal);

/** Dataview's settings object, as scripts see it (`dv.settings`). */
function settingsView(ctx: ApiContext): Record<string, unknown> {
  return { ...ctx.settings, ...ctx.options, allowHtml: true };
}

function renderListInto(container: HTMLElement, values: unknown, origin: string, ctx: ApiContext) {
  if (!values) return;
  const items =
    Array.isArray(values) || DataArray.isDataArray(values)
      ? (values as Iterable<Literal>)
      : Array.from(values as Iterable<Literal>);
  const sub = document.createElement("div");
  container.appendChild(sub);
  renderListView(sub, items, origin, ctx);
}

function renderTableInto(
  container: HTMLElement,
  headers: unknown,
  values: unknown,
  origin: string,
  ctx: ApiContext,
) {
  const sub = document.createElement("div");
  sub.className = "table-container";
  container.appendChild(sub);
  renderTableView(
    sub,
    Array.from((headers ?? []) as Iterable<string>),
    Array.from((values ?? []) as Iterable<unknown>),
    origin,
    ctx,
  );
}

function renderTasksInto(
  container: HTMLElement,
  tasks: unknown,
  groupByFile: boolean,
  origin: string,
  ctx: ApiContext,
) {
  const grouped =
    !Groupings.isGrouping(Array.from((tasks ?? []) as Iterable<any>)) && groupByFile
      ? toArray(tasks).groupBy((t: any) => Link.file(t.path))
      : tasks;
  const sub = document.createElement("div");
  container.appendChild(sub);
  renderTaskView(sub, grouped as Grouping<Record<string, any>>, origin, ctx);
}

/** Run a DQL query into a new element at the end of `container`. */
async function executeInto(
  container: HTMLElement,
  source: string,
  origin: string,
  ctx: ApiContext,
) {
  const sub = document.createElement("div");
  sub.className = "block-language-dataview";
  container.appendChild(sub);
  await renderQuery(sub, source, origin, ctx);
}

/** Run DataviewJS in `container` (cleared first, as Dataview does). */
async function executeJsIn(
  container: HTMLElement,
  code: string,
  origin: string,
  component: Component,
  ctx: ApiContext,
) {
  container.innerHTML = "";
  const api = new DataviewInlineApi(ctx, container, origin, component);
  try {
    await asyncEvalInContext(BLOCK_PREAMBLE + code, api);
  } catch (e) {
    container.innerHTML = "";
    renderErrorPre(container, "Evaluation Error: " + errorText(e));
  }
}

// ------------------------------------------------------------------------------------- plugin API

/**
 * Dataview's plugin API: `DataviewAPI`, `app.plugins.plugins.dataview.api` and `dv.api`.
 * Methods take an explicit origin file where the inline `dv` API uses the current file.
 */
export class DataviewApi {
  public value = Values;
  public widget = Widgets;
  public luxon = Luxon;
  public index = undefined;
  public settings: Record<string, unknown>;
  public io: DataviewIOApi;
  public evaluationContext: Context;
  public func: Record<string, BoundFunctionImpl>;
  public app: unknown;
  public version = {
    current: "0.5.70",
    compare: (op: string, version: string) => compareVersions("0.5.70", op, version),
  };

  constructor(public readonly ctx: ApiContext) {
    this.settings = settingsView(ctx);
    this.io = new DataviewIOApi(ctx);
    this.evaluationContext = new Context(defaultLinkHandler(ctx.vault, ""), ctx.settings);
    this.func = bindFunctions(this.evaluationContext);
    this.app = ctx.app ?? unavailable("app");
  }

  // ---------------------------------------------------------------------------------- queries

  pagePaths(query?: string, originFile?: string): DataArray<string> {
    return this.ctx.vault.pagePaths(query, originFile);
  }

  page(path: string | Link, originFile?: string): Record<string, any> | undefined {
    return this.ctx.vault.page(path, originFile);
  }

  pages(query?: string, originFile?: string): DataArray<Record<string, any>> {
    return this.pagePaths(query, originFile).flatMap((p) => {
      const page = this.page(p, originFile);
      return page ? [page] : [];
    });
  }

  async query(
    source: string | Query,
    originFile?: string,
    settings?: QueryApiSettings,
  ): Promise<Result<QueryResult, string>> {
    const parsed =
      typeof source === "string" ? parseQuery(source) : Result.success<Query, string>(source);
    if (!parsed.successful) return parsed.cast();
    const query = parsed.value;
    const origin = originFile ?? "";
    const header = query.header;
    if ((header.type === "list" || header.type === "table") && settings?.forceId !== undefined) {
      header.showId = settings.forceId;
    }
    switch (header.type) {
      case "calendar":
        return (await executeCalendar(query, this.ctx, origin)).map((r) => ({
          type: "calendar" as const,
          values: r.data,
        }));
      case "task":
        return (await executeTask(query, this.ctx, origin)).map((r) => ({
          type: "task" as const,
          values: r.tasks,
        }));
      case "list":
        return (await executeList(query, this.ctx, origin)).map((r) => ({
          type: "list" as const,
          values: r.data,
          primaryMeaning: r.primaryMeaning,
        }));
      case "table":
        return (await executeTable(query, this.ctx, origin)).map((r) => ({
          type: "table" as const,
          values: r.data,
          headers: r.names,
          idMeaning: r.idMeaning,
        }));
    }
  }

  async tryQuery(source: string | Query, originFile?: string, settings?: QueryApiSettings) {
    return (await this.query(source, originFile, settings)).orElseThrow();
  }

  async queryMarkdown(
    source: string | Query,
    originFile?: string,
    settings?: Partial<QueryApiSettings & ExportSettings>,
  ): Promise<Result<string, string>> {
    const result = await this.query(source, originFile, settings);
    if (!result.successful) return result.cast();
    const value = result.value;
    switch (value.type) {
      case "list":
        return Result.success(this.markdownList(value.values, settings));
      case "table":
        return Result.success(this.markdownTable(value.headers, value.values, settings));
      case "task":
        return Result.success(this.markdownTaskList(value.values, settings));
      case "calendar":
        return Result.failure("Cannot render calendar queries to markdown.");
    }
  }

  async tryQueryMarkdown(
    source: string | Query,
    originFile?: string,
    settings?: Partial<QueryApiSettings & ExportSettings>,
  ): Promise<string> {
    return (await this.queryMarkdown(source, originFile, settings)).orElseThrow();
  }

  /** Evaluate an expression such as `x + 6` with optional variables. */
  evaluate(expression: string, context?: DataObject, originFile?: string): Result<Literal, string> {
    const field = parseField(expression);
    if (!field.successful) return Result.failure(`Failed to parse expression "${expression}"`);
    const evaluation = originFile
      ? new Context(defaultLinkHandler(this.ctx.vault, originFile), this.ctx.settings)
      : this.evaluationContext;
    return evaluation.evaluate(field.value, context);
  }

  tryEvaluate(expression: string, context?: DataObject, originFile?: string): Literal {
    return this.evaluate(expression, context, originFile).orElseThrow();
  }

  /** Evaluate an expression in the context of a file (with `this`). */
  evaluateInline(expression: string, origin: string): Result<Literal, string> {
    const field = parseField(expression);
    if (!field.successful) return Result.failure(`Failed to parse expression "${expression}"`);
    return queryContext(this.ctx, origin).evaluate(field.value);
  }

  // ---------------------------------------------------------------------------------- utility

  array(raw: unknown): DataArray<any> {
    return toArray(raw);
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
    return this.func.date!(toDate(pathlike)) as DateTime | null;
  }

  duration(str: string | Duration): Duration | null {
    return this.func.dur!(str as Literal) as Duration | null;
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
    return Values.compareValue(a, b, this.evaluationContext.linkHandler.normalize);
  }

  equal(a: unknown, b: unknown): boolean {
    return this.compare(a, b) === 0;
  }

  // ---------------------------------------------------------------------------------- rendering

  async execute(source: string, container: HTMLElement, _component: unknown, filePath: string) {
    await executeInto(container, source, filePath, this.ctx);
  }

  async executeJs(code: string, container: HTMLElement, component: unknown, filePath: string) {
    const c = component instanceof Component ? component : new Component();
    await executeJsIn(container, code, filePath, c, this.ctx);
  }

  async list(values: unknown, container: HTMLElement, _component: unknown, filePath: string) {
    renderListInto(container, values, filePath, this.ctx);
  }

  async table(
    headers: string[],
    values: unknown,
    container: HTMLElement,
    _component: unknown,
    filePath: string,
  ) {
    renderTableInto(container, headers, values, filePath, this.ctx);
  }

  async taskList(
    tasks: unknown,
    groupByFile = true,
    container: HTMLElement,
    _component: unknown,
    filePath = "",
  ) {
    renderTasksInto(container, tasks, groupByFile, filePath, this.ctx);
  }

  async renderValue(
    value: unknown,
    container: HTMLElement,
    _component: unknown,
    filePath: string,
    inline = false,
  ) {
    renderValue(value as Literal, container, filePath, this.ctx, inline);
  }

  // ---------------------------------------------------------------------------------- export

  markdownTable(
    headers: string[] | undefined,
    values: unknown,
    exportSettings?: Partial<ExportSettings>,
  ): string {
    const rows = Array.from((values ?? []) as Iterable<unknown>).map((row) =>
      Array.from(row as Iterable<Literal>),
    );
    return markdownTable(Array.from(headers ?? []), rows, {
      ...this.ctx.settings,
      ...exportSettings,
    });
  }

  markdownList(values: unknown, _settings?: Partial<ExportSettings>): string {
    return markdownList(Array.from((values ?? []) as Iterable<Literal>));
  }

  markdownTaskList(values: unknown, _settings?: Partial<ExportSettings>): string {
    return markdownTaskList(Array.from((values ?? []) as Iterable<Record<string, any>>));
  }
}

/** Compare `a` with `b` using `op` (`>=`, `<`, …) as semantic versions. */
function compareVersions(a: string, op: string, b: string): boolean {
  const parts = (v: string) => v.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const [x, y] = [parts(a), parts(b)];
  let cmp = 0;
  for (let i = 0; i < Math.max(x.length, y.length) && cmp === 0; i++) {
    cmp = Math.sign((x[i] ?? 0) - (y[i] ?? 0));
  }
  switch (op) {
    case ">":
      return cmp > 0;
    case ">=":
      return cmp >= 0;
    case "<":
      return cmp < 0;
    case "<=":
      return cmp <= 0;
    case "!=":
      return cmp !== 0;
    default:
      return cmp === 0;
  }
}

const apis = new WeakMap<ApiContext, DataviewApi>();

/** The plugin API for a context (one per page index). */
export function dataviewApi(ctx: ApiContext): DataviewApi {
  let api = apis.get(ctx);
  if (!api) {
    api = new DataviewApi(ctx);
    apis.set(ctx, api);
  }
  return api;
}

// ------------------------------------------------------------------------------------- inline API

/** The `dv` object: the plugin API bound to the current file, container and component. */
export class DataviewInlineApi {
  public value = Values;
  public widget = Widgets;
  public luxon = Luxon;
  public index = undefined;
  public settings: Record<string, unknown>;
  public app: unknown;
  public api: DataviewApi;
  public io: DataviewInlineIOApi;
  /** Context with `this` set to the current page, for `dv.evaluate` and `dv.func`. */
  public evaluationContext: Context;
  public func: Record<string, BoundFunctionImpl>;

  constructor(
    public readonly ctx: ApiContext,
    public container: HTMLElement,
    public currentFilePath: string,
    public component: Component,
  ) {
    this.api = dataviewApi(ctx);
    this.settings = this.api.settings;
    this.app = this.api.app;
    this.io = new DataviewInlineIOApi(this.api.io, currentFilePath);
    this.evaluationContext = queryContext(ctx, currentFilePath);
    this.func = bindFunctions(this.evaluationContext);
  }

  // ---------------------------------------------------------------------------------- queries

  pagePaths(query?: string): DataArray<string> {
    return this.api.pagePaths(query, this.currentFilePath);
  }

  page(path: string | Link): Record<string, any> | undefined {
    return this.api.page(path, this.currentFilePath);
  }

  pages(query?: string): DataArray<any> {
    return this.api.pages(query, this.currentFilePath);
  }

  current(): Record<string, any> | undefined {
    return this.page(this.currentFilePath);
  }

  query(source: string | Query, originFile?: string, settings?: QueryApiSettings) {
    return this.api.query(source, originFile ?? this.currentFilePath, settings);
  }

  tryQuery(source: string | Query, originFile?: string, settings?: QueryApiSettings) {
    return this.api.tryQuery(source, originFile ?? this.currentFilePath, settings);
  }

  queryMarkdown(
    source: string | Query,
    originFile?: string,
    settings?: Partial<QueryApiSettings & ExportSettings>,
  ) {
    return this.api.queryMarkdown(source, originFile ?? this.currentFilePath, settings);
  }

  tryQueryMarkdown(
    source: string | Query,
    originFile?: string,
    settings?: Partial<QueryApiSettings & ExportSettings>,
  ) {
    return this.api.tryQueryMarkdown(source, originFile ?? this.currentFilePath, settings);
  }

  /** Evaluate a DQL expression; `this` is the current page. */
  evaluate(expression: string, context?: DataObject): Result<Literal, string> {
    const field = parseField(expression);
    if (!field.successful) return Result.failure(`Failed to parse expression "${expression}"`);
    return this.evaluationContext.evaluate(field.value, context);
  }

  tryEvaluate(expression: string, context?: DataObject): Literal {
    return this.evaluate(expression, context).orElseThrow();
  }

  /** Render a DQL query here. */
  async execute(source: string) {
    await executeInto(this.container, source, this.currentFilePath, this.ctx);
  }

  /** Run more DataviewJS in this container (which it clears first, as Dataview does). */
  async executeJs(code: string) {
    await executeJsIn(this.container, code, this.currentFilePath, this.component, this.ctx);
  }

  // ---------------------------------------------------------------------------------- utility

  array(raw: unknown): DataArray<any> {
    return toArray(raw);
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
    return this.func.date!(toDate(pathlike)) as DateTime | null;
  }

  duration(dur: string | Duration): Duration | null {
    return this.func.dur!(dur as Literal) as Duration | null;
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

  list(values?: unknown) {
    renderListInto(this.container, values, this.currentFilePath, this.ctx);
  }

  table(headers: unknown, values?: unknown) {
    renderTableInto(this.container, headers, values, this.currentFilePath, this.ctx);
  }

  taskList(tasks: unknown, groupByFile = true) {
    renderTasksInto(this.container, tasks, groupByFile, this.currentFilePath, this.ctx);
  }

  // ---------------------------------------------------------------------------------- export

  markdownTable(
    headers: string[] | undefined,
    values?: unknown,
    settings?: Partial<ExportSettings>,
  ) {
    return this.api.markdownTable(headers, values, settings);
  }

  markdownList(values?: unknown, settings?: Partial<ExportSettings>) {
    return this.api.markdownList(values, settings);
  }

  markdownTaskList(values: unknown, settings?: Partial<ExportSettings>) {
    return this.api.markdownTaskList(values, settings);
  }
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

/** Render a DQL block placeholder. */
export async function runDataviewBlock(
  el: HTMLElement,
  source: string,
  path: string,
  ctx: ApiContext,
) {
  el.replaceChildren();
  el.style.overflowX = "auto";
  await renderQuery(el, source, path, ctx);
}

/** Render an inline `= expression` placeholder. */
export function runDataviewInline(
  el: HTMLElement,
  expression: string,
  path: string,
  ctx: ApiContext,
) {
  el.replaceChildren();
  renderInlineQuery(el, expression, path, ctx);
}

export type { QuerySettings };

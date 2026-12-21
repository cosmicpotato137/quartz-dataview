/**
 * JS Engine (` ```js-engine ` blocks): the block runs as the body of an async function with
 * `app`, `engine`, `component`, `context`, `container` and `obsidian` in scope, and what it
 * returns is rendered in its place (markdown, an element, a message, a reactive component, or
 * text).
 *
 * Compatible with the API of the JS Engine Obsidian plugin
 * (https://github.com/mProjectsCode/obsidian-js-engine-plugin); written for quartz-dataview,
 * without code from that plugin.
 */
import { DateTime } from "luxon";
import { Component } from "../api";
import type { ApiContext } from "../api";
import { calloutHtml, escapeHtml } from "../markdown";
import { TFile, type ObsidianApp } from "../obsidian-app";
import { AbstractMarkdownElement, MarkdownAPI, MarkdownBuilder, MarkdownString } from "./markdown";
import { PromptAPI } from "./prompt";

type AsyncFunc = (...args: unknown[]) => Promise<unknown>;
const AsyncFunction = async function () {}.constructor as new (...args: string[]) => AsyncFunc;

/** Everything an execution needs from the runtime. */
export interface JsEngineEnv {
  ctx: ApiContext;
  /** The read-only `app` stand-in (always built; `engine.query` relies on it). */
  app: ObsidianApp;
  /** What scripts see as `app` and `obsidian` (explaining stand-ins without the shims). */
  appGlobal: unknown;
  obsidian: unknown;
  /** Track a component so it is unloaded on navigation. */
  track(component: Component): void;
}

const randomId = () =>
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2) + Date.now().toString(36);

export class InstanceId {
  constructor(
    public readonly name: string,
    public readonly id: string,
    public readonly executionContext?: ExecutionContext,
  ) {}

  toString(): string {
    return `plugin:js-engine:${this.name}:${this.id}`;
  }

  static create(name: string): InstanceId {
    return new InstanceId(name, randomId());
  }
}

export const ExecutionSource = {
  MarkdownCodeBlock: "markdown-code-block",
  MarkdownCallingJSFile: "markdown-calling-js-file",
  MarkdownOther: "markdown-other",
  JSFile: "js-file",
  Unknown: "unknown",
} as const;

export interface ExecutionContext {
  executionSource: (typeof ExecutionSource)[keyof typeof ExecutionSource];
  file?: TFile;
  metadata?: unknown;
  block?: unknown;
  jsFile?: TFile;
  [key: string]: unknown;
}

// ------------------------------------------------------------------------------------- messages

export const MessageType = {
  INFO: "info",
  TIP: "tip",
  SUCCESS: "success",
  WANING: "warning",
  WARNING: "warning",
  ERROR: "error",
} as const;

export class Message {
  constructor(
    public type: string,
    public title: string,
    public content: string,
    public code: string,
  ) {}
}

export class MessageWrapper {
  public readonly uuid = randomId();
  public readonly time = DateTime.now();

  constructor(
    public readonly message: Message,
    public readonly source: InstanceId,
  ) {}
}

/** Messages of this page view (JS Engine shows them in a status bar; here they go to the console). */
const messages: MessageWrapper[] = [];

export class MessageAPI {
  constructor(private readonly instanceId: InstanceId) {}

  createMessage(type: string, title: string, content: string, code = ""): MessageWrapper {
    const wrapper = new MessageWrapper(new Message(type, title, content, code), this.instanceId);
    messages.push(wrapper);
    const log = type === "error" ? console.error : type === "warning" ? console.warn : console.info;
    log(`JS Engine: ${title}${content ? ` - ${content}` : ""}`, code || "");
    return wrapper;
  }

  getMessageById(id: string): MessageWrapper | undefined {
    return messages.find((m) => m.uuid === id);
  }

  getMessagesForInstance(): MessageWrapper[] {
    return messages.filter((m) => m.source.id === this.instanceId.id);
  }
}

const MESSAGE_CALLOUT: Record<string, string> = {
  info: "info",
  tip: "tip",
  success: "success",
  warning: "warning",
  error: "danger",
};

/** A message as a Quartz callout. */
export function renderMessage(container: HTMLElement, wrapper: MessageWrapper) {
  const { type, title, content, code } = wrapper.message;
  const body =
    (content ? `<p>${escapeHtml(content)}</p>` : "") +
    (code ? `<pre class="language-none"><code>${escapeHtml(code)}</code></pre>` : "");
  const holder = document.createElement("div");
  holder.innerHTML = calloutHtml(MESSAGE_CALLOUT[type] ?? "note", escapeHtml(title), body);
  const callout = holder.firstElementChild as HTMLElement;
  callout.classList.add("js-engine-message", `js-engine-message-mod-${type}`);
  container.appendChild(callout);
}

// ------------------------------------------------------------------------------------- rendering

/** Renders what an execution returns into a container. */
export class ResultRenderer {
  constructor(
    private readonly env: JsEngineEnv,
    public readonly container: HTMLElement,
    public readonly sourcePath: string,
    public readonly component: Component,
  ) {}

  async render(value: unknown): Promise<void> {
    if (value === null || value === undefined) return;
    this.container.replaceChildren();

    if (typeof value === "string") {
      this.container.innerText = value;
      return;
    }
    if (value instanceof AbstractMarkdownElement) value = value.toMarkdown();
    if (value instanceof MarkdownString) {
      await new MarkdownString(value.content, this.env.ctx).render(
        this.env.app,
        this.container,
        this.sourcePath,
        this.component,
      );
      return;
    }
    if (value instanceof MessageWrapper) {
      renderMessage(this.container, value);
      return;
    }
    if (value instanceof ReactiveComponent) {
      value.setRenderer(this);
      value.initialRender();
      return;
    }
    if (value instanceof Node) {
      this.container.append(value);
      return;
    }
    let text: string;
    try {
      text = JSON.stringify(value) ?? String(value);
    } catch {
      text = String(value);
    }
    this.container.innerText = text;
  }

  /** A plain value for a result (markdown as text, elements as HTML). */
  convertToSimpleObject(value: unknown): unknown {
    if (value instanceof MarkdownBuilder) return value.toMarkdown().content;
    if (value instanceof MarkdownString) return value.content;
    if (value instanceof HTMLElement) return value.outerHTML;
    if (value instanceof MessageWrapper) return value.message;
    return value;
  }
}

/** A part of the page a script can re-render with `refresh(...args)`. */
export class ReactiveComponent {
  public renderer: ResultRenderer | undefined;

  constructor(
    private readonly api: JsEngineAPI,
    private readonly fn: AsyncFunc,
    private readonly initialArgs: unknown[],
  ) {}

  async refresh(...args: unknown[]): Promise<void> {
    let result: unknown;
    try {
      result = await this.fn(...args);
    } catch (e) {
      result = this.api.message.createMessage(
        MessageType.ERROR,
        "Failed to execute JS",
        `Failed to execute JS during reactive execution in execution "${this.api.instanceId.id}"`,
        e instanceof Error ? (e.stack ?? String(e)) : String(e),
      );
    }
    await this.renderer?.render(result);
  }

  initialRender(): void {
    void this.refresh(...this.initialArgs);
  }

  setRenderer(renderer: ResultRenderer): void {
    this.renderer = renderer;
  }
}

// ------------------------------------------------------------------------------------- links

const isUrl = (s: string) => {
  try {
    new URL(s);
    return true;
  } catch {
    return false;
  }
};

const WIKI_LINK = /^(!)?\[\[([^{}[\]#^|:?]*)(?:#([^[\]#|^:]*))?(?:\|([^[\]]*))?\]\]$/;
const MD_LINK = /^(!)?\[([^[\]]*)\]\(([^()]*)\)$/;

export class MarkdownLink {
  constructor(
    public isEmbed: boolean,
    public target: string,
    public block?: string,
    public alias?: string,
    public internal = true,
  ) {}

  static fromString(str: string): MarkdownLink | undefined {
    const wiki = WIKI_LINK.exec(str);
    if (wiki) return new MarkdownLink(!!wiki[1], wiki[2]!, wiki[3], wiki[4], true);
    const md = MD_LINK.exec(str);
    if (md) return new MarkdownLink(!!md[1], md[3]!, undefined, md[2], !isUrl(md[3]!));
    return undefined;
  }

  static fromUrl(url: URL): MarkdownLink {
    return new MarkdownLink(false, url.href, undefined, url.hostname, false);
  }

  fullTarget(): string {
    return this.block ? `${this.target}#${this.block}` : this.target;
  }

  toTFile(app: ObsidianApp, sourcePath: string): TFile | undefined {
    if (!this.internal) return undefined;
    return app.metadataCache.getFirstLinkpathDest(this.target, sourcePath) ?? undefined;
  }

  toString(): string {
    const embed = this.isEmbed ? "!" : "";
    if (this.internal) {
      return `${embed}[[${this.fullTarget()}${this.alias ? `|${this.alias}` : ""}]]`;
    }
    return `${embed}[${this.alias ?? this.fullTarget()}](${this.fullTarget()})`;
  }
}

// ------------------------------------------------------------------------------------- query

type FileCache = ReturnType<ObsidianApp["metadataCache"]["getFileCache"]>;

function tagsOf(cache: FileCache): { tags: string[]; frontmatterTags: string[] } {
  const fm = (cache?.frontmatter as { tags?: unknown } | undefined)?.tags;
  const frontmatterTags = (Array.isArray(fm) ? fm : fm ? [fm] : []).map(String);
  const tags = new Set<string>(frontmatterTags.map((t) => "#" + t.replace(/^#/, "")));
  for (const t of cache?.tags ?? []) tags.add(t.tag);
  return { tags: [...tags], frontmatterTags };
}

/** `engine.query`: run a function over every note. */
export class QueryAPI {
  constructor(private readonly app: ObsidianApp) {}

  private notes(): TFile[] {
    return this.app.vault.getMarkdownFiles() as TFile[];
  }

  files<T>(query: (file: TFile) => T | undefined): T[] {
    return this.notes()
      .map((file) => query(file))
      .filter((x): x is T => x !== undefined);
  }

  filesWithMetadata<T>(
    query: (
      file: TFile,
      cache: unknown,
      tags: string[],
      frontmatterTags: string[],
    ) => T | undefined,
  ): T[] {
    return this.notes()
      .map((file) => {
        const cache = this.app.metadataCache.getFileCache(file);
        const { tags, frontmatterTags } = tagsOf(cache);
        return query(file, cache ?? undefined, tags, frontmatterTags);
      })
      .filter((x): x is T => x !== undefined);
  }

  private describe(file: TFile) {
    const metadata = this.app.metadataCache.getFileCache(file);
    return { file, metadata: metadata ?? undefined, ...tagsOf(metadata) };
  }

  outgoingLinks(file: TFile) {
    const metadata = this.app.metadataCache.getFileCache(file);
    if (!metadata) return [];
    const targets = new Set<TFile>();
    for (const link of metadata.links ?? []) {
      const target = this.app.metadataCache.getFirstLinkpathDest(link.link, file.path);
      if (target) targets.add(target);
    }
    return [...targets].map((f) => this.describe(f));
  }

  incomingLinks(file: TFile) {
    return this.notes()
      .filter((note) =>
        (this.app.metadataCache.getFileCache(note)?.links ?? []).some(
          (link) =>
            this.app.metadataCache.getFirstLinkpathDest(link.link, note.path)?.path === file.path,
        ),
      )
      .map((note) => this.describe(note));
  }
}

/** `engine.lib`: the libraries JS Engine bundles are not shipped to the site. */
export class LibAPI {
  parsinom(): never {
    throw new Error(
      "engine.lib.parsinom() is not available on the published site (quartz-dataview)",
    );
  }
  itertools(): never {
    throw new Error(
      "engine.lib.itertools() is not available on the published site (quartz-dataview)",
    );
  }
}

// ------------------------------------------------------------------------------------- execution

export interface EngineExecutionParams {
  code: string;
  component: Component;
  container?: HTMLElement;
  context: ExecutionContext;
  contextOverrides?: Record<string, unknown>;
  expression?: boolean;
}

function buildFunction(code: string, names: string[], expression: boolean, sourceUrl: string) {
  const body = expression ? `return (\n${code}\n);` : code;
  return new AsyncFunction(...names, `${body}\n//# sourceURL=${encodeURIComponent(sourceUrl)}`);
}

const stackOf = (e: unknown) => (e instanceof Error ? (e.stack ?? String(e)) : String(e));

/** One run of some code: its globals, result and errors. */
export class JsExecution {
  public readonly uuid = randomId();
  public readonly code: string;
  public readonly expression: boolean;
  public readonly globals: Record<string, unknown>;
  public result: unknown;
  public functionBuildError: Error | undefined;
  public functionRunError: Error | undefined;
  public functionBuildTime: number | undefined;
  public functionRunTime: number | undefined;
  private readonly api: JsEngineAPI;
  private func: AsyncFunc | undefined;

  constructor(env: JsEngineEnv, params: EngineExecutionParams) {
    this.code = params.code;
    this.expression = params.expression ?? false;
    const context = { ...params.context, ...params.contextOverrides } as ExecutionContext;
    this.api = new JsEngineAPI(env, new InstanceId("JS_EXECUTION", this.uuid, params.context));
    this.globals = this.api.internal.createExecutionGlobals({
      component: params.component,
      context,
      container: params.container,
    });
  }

  buildFunction(): void {
    const start = performance.now();
    try {
      this.func = buildFunction(
        this.code,
        Object.keys(this.globals),
        this.expression,
        this.api.instanceId.toString(),
      );
    } catch (e) {
      this.functionBuildError = e instanceof Error ? e : new Error(String(e));
      this.result = this.api.message.createMessage(
        MessageType.ERROR,
        "Failed to parse JS",
        `Failed to parse JS during execution "${this.uuid}"`,
        stackOf(e),
      );
    }
    this.functionBuildTime = performance.now() - start;
  }

  async runFunction(): Promise<void> {
    if (!this.func) throw new Error("can not run function, function construction failed");
    const start = performance.now();
    try {
      this.result = await this.func(...Object.values(this.globals));
    } catch (e) {
      this.functionRunError = e instanceof Error ? e : new Error(String(e));
      this.result = this.api.message.createMessage(
        MessageType.ERROR,
        "Failed to execute JS",
        `Failed to execute JS during execution "${this.uuid}"`,
        stackOf(e),
      );
    }
    this.functionRunTime = performance.now() - start;
  }

  isSuccessful(): boolean {
    return !this.functionBuildError && !this.functionRunError;
  }

  getMessages(): MessageWrapper[] {
    return this.api.message.getMessagesForInstance();
  }

  openStatsModal(): void {}
}

/** Build and run code. */
export async function execute(
  env: JsEngineEnv,
  params: EngineExecutionParams,
): Promise<JsExecution> {
  const execution = new JsExecution(env, params);
  execution.buildFunction();
  if (!execution.functionBuildError) await execution.runFunction();
  return execution;
}

/** `engine.internal`. */
export class InternalAPI {
  constructor(
    private readonly env: JsEngineEnv,
    private readonly api: JsEngineAPI,
  ) {}

  execute(params: EngineExecutionParams): Promise<JsExecution> {
    return execute(this.env, params);
  }

  async executeCustom(code: string, globals: Record<string, unknown>, expression = false) {
    const func = buildFunction(
      code,
      Object.keys(globals),
      expression,
      `${this.api.instanceId.toString()}:custom`,
    );
    return await func(...Object.values(globals));
  }

  createRenderer(container: HTMLElement, sourcePath: string, component: Component): ResultRenderer {
    return new ResultRenderer(this.env, container, sourcePath, component);
  }

  private file(path: string): TFile {
    const file = this.env.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) throw new Error(`File ${path} not found.`);
    return file;
  }

  private fileWithExtension(path: string, extension: string, required: true): TFile;
  private fileWithExtension(path: string, extension: string, required: false): TFile | undefined;
  private fileWithExtension(path: string, extension: string, required: boolean) {
    const file = this.env.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile) || file.extension !== extension) {
      if (!required) return undefined;
      throw new Error(
        file instanceof TFile
          ? `File ${path} is not of the expected file type. Expected file extension to be ".${extension}".`
          : `File ${path} not found.`,
      );
    }
    return file;
  }

  private metadata(file: TFile | undefined) {
    return file ? (this.env.app.metadataCache.getFileCache(file) ?? undefined) : undefined;
  }

  async executeFile(
    path: string,
    params: Omit<EngineExecutionParams, "code" | "context"> & { context?: ExecutionContext },
  ): Promise<JsExecution> {
    const file = this.file(path);
    return this.execute({
      context: { executionSource: ExecutionSource.JSFile, file: undefined, jsFile: file },
      ...params,
      code: await this.env.app.vault.read(file),
    });
  }

  async executeFileSimple(
    path: string,
    params?: Omit<EngineExecutionParams, "code" | "context" | "component"> & {
      context?: ExecutionContext;
    },
  ): Promise<JsExecution> {
    const component = new Component();
    component.load();
    try {
      return await this.executeFile(path, { component, ...params });
    } finally {
      component.unload();
    }
  }

  async getContextForFile(path: string): Promise<ExecutionContext> {
    const file = this.file(path);
    return {
      executionSource: ExecutionSource.MarkdownCodeBlock,
      file,
      metadata: this.metadata(file),
      block: undefined,
    };
  }

  async getContextForMarkdownCodeBlock(path: string): Promise<ExecutionContext> {
    const file = this.fileWithExtension(path, "md", false);
    return {
      executionSource: ExecutionSource.MarkdownCodeBlock,
      file,
      metadata: this.metadata(file),
      block: undefined,
    };
  }

  async getContextForMarkdownCallingJSFile(markdownPath: string, jsPath: string) {
    const file = this.fileWithExtension(markdownPath, "md", false);
    return {
      executionSource: ExecutionSource.MarkdownCallingJSFile,
      file,
      metadata: this.metadata(file),
      jsFile: this.fileWithExtension(jsPath, "js", true),
    } as ExecutionContext;
  }

  async getContextForMarkdownOther(path: string): Promise<ExecutionContext> {
    const file = this.fileWithExtension(path, "md", false);
    return { executionSource: ExecutionSource.MarkdownOther, file, metadata: this.metadata(file) };
  }

  async getContextForJSFile(path: string): Promise<ExecutionContext> {
    return {
      executionSource: ExecutionSource.JSFile,
      file: undefined,
      jsFile: this.fileWithExtension(path, "js", true),
    };
  }

  async getContextForUnknown(path?: string): Promise<ExecutionContext> {
    return path
      ? { executionSource: ExecutionSource.Unknown, file: this.file(path) }
      : { executionSource: ExecutionSource.Unknown };
  }

  createExecutionGlobals(options: {
    engine?: JsEngineAPI;
    component: Component;
    context: ExecutionContext;
    container?: HTMLElement;
  }): Record<string, unknown> {
    return {
      app: this.env.appGlobal,
      engine: options.engine ?? this.api,
      component: options.component,
      context: options.context,
      container: options.container,
      obsidian: this.env.obsidian,
    };
  }

  async executeStartupScripts(): Promise<void> {}
}

/** The `engine` object. */
export class JsEngineAPI {
  public readonly app: unknown;
  public readonly markdown: MarkdownAPI;
  public readonly message: MessageAPI;
  public readonly lib = new LibAPI();
  public readonly query: QueryAPI;
  public readonly prompt = new PromptAPI();
  public readonly internal: InternalAPI;

  constructor(
    private readonly env: JsEngineEnv,
    public readonly instanceId: InstanceId,
  ) {
    this.app = env.appGlobal;
    this.markdown = new MarkdownAPI(env.ctx);
    this.message = new MessageAPI(instanceId);
    this.query = new QueryAPI(env.app);
    this.internal = new InternalAPI(env, this);
  }

  /** Import a published `.js` file from the vault (by its vault path) as an ES module. */
  async importJs(path: string): Promise<unknown> {
    const { vault } = this.env.ctx;
    const wanted = String(path).replace(/^\/+/, "");
    const resolved = vault.resolve(wanted);
    if (!resolved || resolved.toLowerCase() !== wanted.toLowerCase() || !vault.isFile(resolved)) {
      throw new Error(`engine.importJs: '${path}' is not among the published files.`);
    }
    return import(/* @vite-ignore */ new URL(vault.fileUrl(resolved), vault.root).href);
  }

  getPlugin(pluginId: string): unknown {
    return this.env.app.plugins.getPlugin(pluginId) ?? undefined;
  }

  getObsidianModule(): unknown {
    return this.env.obsidian;
  }

  reactive(fn: AsyncFunc, ...initialArgs: unknown[]): ReactiveComponent {
    if (typeof fn !== "function") throw new Error("engine.reactive expects a function");
    return new ReactiveComponent(this, fn, initialArgs);
  }

  resolveLinkToTFile(link: string, sourcePath: string): TFile | undefined {
    return MarkdownLink.fromString(link)?.toTFile(this.env.app, sourcePath);
  }

  parseLink(link: string): MarkdownLink | undefined {
    return MarkdownLink.fromString(link);
  }
}

/** Run a ` ```js-engine ` placeholder: execute the block and render what it returns. */
export async function runJsEngineBlock(
  env: JsEngineEnv,
  el: HTMLElement,
  code: string,
  path: string,
  component: Component,
): Promise<void> {
  el.replaceChildren();
  el.classList.add("js-engine-execution-render-child");
  try {
    const file = env.app.vault.getAbstractFileByPath(path);
    const tfile = file instanceof TFile ? file : undefined;
    const context: ExecutionContext = {
      executionSource: ExecutionSource.MarkdownCodeBlock,
      file: tfile,
      metadata: tfile ? (env.app.metadataCache.getFileCache(tfile) ?? undefined) : undefined,
      block: undefined,
    };
    const execution = await execute(env, { code, context, component, container: el });
    await new ResultRenderer(env, el, path, component).render(execution.result);
  } catch (e) {
    el.innerText = stackOf(e);
    el.classList.add("mod-warning");
  }
}

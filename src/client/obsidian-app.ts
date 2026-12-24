/**
 * A read-only stand-in for Obsidian's `app` and `obsidian` module, so DataviewJS scripts written
 * for the vault keep working on the published site.
 *
 * - The vault is the set of published notes and files. Reading a file fetches it; reading a note
 *   returns its published plain text (Quartz's search index), since note sources are not
 *   published.
 * - `app.vault.adapter.write` keeps data in the visitor's localStorage, so script settings and
 *   caches persist per browser. Writing notes is not possible: `fileManager.processFrontMatter`
 *   runs the callback on a copy and discards it; `vault.create/modify/…` reject.
 * - `workspace.openFile` / `openLinkText` navigate to the page.
 * - `plugins.getPlugin("dataview")` and `getPlugin("js-engine")` return the APIs this plugin
 *   provides; other plugins are absent.
 */
import moment from "moment";
import { Component } from "./api";
import { renderMarkdownBlock } from "./markdown";
import { getExtension, getFileName, getFileTitle, getParentFolder, hashTag } from "./normalize";
import { Values } from "./value";
import type { Vault } from "./vault";
import type { FileFetcher } from "./api";

const READ_ONLY = "the vault is read-only on the published site (quartz-dataview)";

export class TAbstractFile {
  public parent: TFolder | null = null;
  constructor(
    public vault: unknown,
    public path: string,
    public name: string,
  ) {}
}

export class TFile extends TAbstractFile {
  public basename: string;
  public extension: string;
  public stat: { ctime: number; mtime: number; size: number };
  constructor(vault: unknown, path: string, stat?: Partial<TFile["stat"]>) {
    super(vault, path, getFileName(path));
    this.extension = getExtension(path);
    this.basename = this.extension ? this.name.slice(0, -(this.extension.length + 1)) : this.name;
    this.stat = { ctime: stat?.ctime ?? 0, mtime: stat?.mtime ?? 0, size: stat?.size ?? 0 };
  }
}

export class TFolder extends TAbstractFile {
  public children: TAbstractFile[] = [];
  isRoot(): boolean {
    return this.path === "/" || this.path === "";
  }
}

/** Obsidian's toast. */
export class Notice {
  public noticeEl: HTMLElement;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(message: string | DocumentFragment, duration?: number) {
    let container = document.querySelector<HTMLElement>(".notice-container");
    if (!container) {
      container = document.createElement("div");
      container.className = "notice-container";
      document.body.appendChild(container);
    }
    this.noticeEl = document.createElement("div");
    this.noticeEl.className = "notice";
    this.noticeEl.addEventListener("click", () => this.hide());
    this.setMessage(message);
    container.appendChild(this.noticeEl);
    if (duration !== 0) this.timer = setTimeout(() => this.hide(), duration ?? 5000);
  }

  setMessage(message: string | DocumentFragment): this {
    this.noticeEl.replaceChildren(
      typeof message === "string" ? document.createTextNode(message) : message,
    );
    return this;
  }

  hide(): void {
    if (this.timer) clearTimeout(this.timer);
    this.noticeEl.remove();
  }
}

/** Obsidian's `normalizePath`. */
export function normalizePath(path: string): string {
  return (
    path
      .replace(/[\\/]+/g, "/")
      .replace(/^\/+|\/+$/g, "")
      .replace(/\u00A0|\u202F/g, " ")
      .normalize() || "/"
  );
}

const ms = (iso?: string) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : 0;
};

/** In-memory fallback when localStorage is unavailable (private mode, sandboxed frames). */
const memoryStore = new Map<string, string>();
const STORE_PREFIX = "quartz-dataview:";

const store = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(STORE_PREFIX + key);
    } catch {
      return memoryStore.get(key) ?? null;
    }
  },
  set(key: string, value: string) {
    try {
      localStorage.setItem(STORE_PREFIX + key, value);
    } catch {
      memoryStore.set(key, value);
    }
  },
  remove(key: string) {
    try {
      localStorage.removeItem(STORE_PREFIX + key);
    } catch {
      memoryStore.delete(key);
    }
  },
};

/** Plain text of published notes, from Quartz's search index (`static/contentIndex.json`). */
class PageTexts {
  private texts: Promise<Map<string, string>> | undefined;

  constructor(private readonly vault: Vault) {}

  private load(): Promise<Map<string, string>> {
    this.texts ??= (async () => {
      // Quartz defines `fetchData` (a global lexical binding, so not on window) on every page.
      const quartzIndex = new Function(
        "return typeof fetchData !== 'undefined' ? fetchData : undefined",
      )() as Promise<unknown> | undefined;
      const data = (await (quartzIndex ??
        fetch(this.vault.absoluteUrl("static/contentIndex.json")).then((r) => r.json()))) as Record<
        string,
        any
      >;
      const entries =
        (data?.content && typeof data.content === "object" ? data.content : data) ?? {};
      const texts = new Map<string, string>();
      for (const [slug, entry] of Object.entries<any>(entries)) {
        const path =
          typeof entry?.filePath === "string" ? entry.filePath : this.vault.pathForSlug(slug);
        if (path && typeof entry?.content === "string") texts.set(path, entry.content);
      }
      return texts;
    })();
    return this.texts;
  }

  async get(path: string): Promise<string | undefined> {
    try {
      return (await this.load()).get(path);
    } catch {
      return undefined;
    }
  }
}

/** Build the `app` object for a page's vault. */
export function createApp(vault: Vault, files: FileFetcher) {
  const texts = new PageTexts(vault);
  const byPath = new Map<string, TAbstractFile>();
  const byLower = new Map<string, TAbstractFile>();
  const rootFolder = new TFolder(null, "/", "");
  let built = false;

  const vaultApi: Record<string, any> = {};
  rootFolder.vault = vaultApi;

  const register = (file: TAbstractFile) => {
    byPath.set(file.path, file);
    byLower.set(file.path.toLocaleLowerCase(), file);
  };

  const folderFor = (path: string): TFolder => {
    if (path === "" || path === "/") return rootFolder;
    const existing = byPath.get(path);
    if (existing instanceof TFolder) return existing;
    const folder = new TFolder(vaultApi, path, getFileName(path));
    folder.parent = folderFor(getParentFolder(path));
    folder.parent.children.push(folder);
    register(folder);
    return folder;
  };

  const addFile = (path: string): TFile => {
    const record = vault.pageRecord(path);
    const file = new TFile(vaultApi, path, {
      ctime: ms(record?.ctime),
      mtime: ms(record?.mtime ?? record?.ctime),
      size: record?.size ?? 0,
    });
    file.parent = folderFor(getParentFolder(path));
    file.parent.children.push(file);
    register(file);
    return file;
  };

  const build = () => {
    if (built) return;
    built = true;
    for (const path of vault.allPaths()) addFile(path);
    for (const path of vault.filePaths()) addFile(path);
  };

  const lookup = (raw: string): TAbstractFile | null => {
    build();
    const path = normalizePath(raw);
    if (path === "/") return rootFolder;
    const found = byPath.get(path) ?? byLower.get(path.toLocaleLowerCase());
    if (found) return found;
    // Pages known only from the current page (e.g. unlisted) are added on demand.
    return vault.isPage(path) ? addFile(path) : null;
  };

  const asFile = (file: TAbstractFile | string | null | undefined): TFile => {
    const found = typeof file === "string" ? lookup(file) : file;
    if (!(found instanceof TFile))
      throw new Error(`ENOENT: no such file '${typeof file === "string" ? file : file?.path}'`);
    return found;
  };

  const readFile = async (file: TAbstractFile | string): Promise<string> => {
    const f = asFile(file);
    if (f.extension === "md") return (await texts.get(f.path)) ?? "";
    const text = await files.load(f.path);
    if (text === undefined) throw new Error(`could not read '${f.path}'`);
    return text;
  };

  const urlOf = (file: TAbstractFile | string) => {
    const path = typeof file === "string" ? file : file.path;
    return vault.absoluteUrl(vault.isPage(path) ? vault.pageUrl(path) : vault.fileUrl(path));
  };

  const navigate = (path: string, subpath?: string) => {
    const url = new URL(vault.absoluteUrl(vault.pageUrl(path, subpath)));
    const spa = (window as any).spaNavigate as
      ((url: URL, isBack?: boolean) => unknown) | undefined;
    if (typeof spa === "function") void spa(url, false);
    else window.location.assign(url.href);
  };

  const events = {
    on: (..._args: unknown[]) => ({ __eventRef: true }),
    off: () => {},
    offref: () => {},
    trigger: () => {},
    tryTrigger: () => {},
  };

  const readOnly = async (): Promise<never> => {
    throw new Error(READ_ONLY);
  };

  Object.assign(vaultApi, {
    ...events,
    adapter: {
      basePath: "",
      getName: () => window.location.hostname,
      async exists(path: string) {
        return store.get(normalizePath(path)) !== null || lookup(path) !== null;
      },
      async stat(path: string) {
        const file = lookup(path);
        if (file instanceof TFile) return { type: "file", ...file.stat };
        if (file instanceof TFolder) return { type: "folder", ctime: 0, mtime: 0, size: 0 };
        const stored = store.get(normalizePath(path));
        return stored === null ? null : { type: "file", ctime: 0, mtime: 0, size: stored.length };
      },
      async read(path: string) {
        const stored = store.get(normalizePath(path));
        if (stored !== null) return stored;
        return readFile(path);
      },
      async write(path: string, data: string) {
        store.set(normalizePath(path), String(data));
      },
      async append(path: string, data: string) {
        const key = normalizePath(path);
        const current = store.get(key) ?? (lookup(key) ? await readFile(key).catch(() => "") : "");
        store.set(key, current + String(data));
      },
      async remove(path: string) {
        store.remove(normalizePath(path));
      },
      async list(path: string) {
        const folder = lookup(path);
        const children = folder instanceof TFolder ? folder.children : [];
        return {
          files: children.filter((c) => c instanceof TFile).map((c) => c.path),
          folders: children.filter((c) => c instanceof TFolder).map((c) => c.path),
        };
      },
      async mkdir() {},
      getResourcePath: (path: string) => urlOf(path),
    },
    configDir: ".obsidian",
    config: {},
    getName: () => window.location.hostname,
    getConfig: () => undefined,
    getRoot: () => rootFolder,
    getAbstractFileByPath: (path: string) => lookup(path),
    getFileByPath: (path: string) => {
      const f = lookup(path);
      return f instanceof TFile ? f : null;
    },
    getFolderByPath: (path: string) => {
      const f = lookup(path);
      return f instanceof TFolder ? f : null;
    },
    getMarkdownFiles: () => {
      build();
      return [...byPath.values()].filter(
        (f): f is TFile => f instanceof TFile && f.extension === "md",
      );
    },
    getFiles: () => {
      build();
      return [...byPath.values()].filter((f): f is TFile => f instanceof TFile);
    },
    getAllLoadedFiles: () => {
      build();
      return [rootFolder, ...byPath.values()];
    },
    getAllFolders: (includeRoot = false) => {
      build();
      const folders = [...byPath.values()].filter((f): f is TFolder => f instanceof TFolder);
      return includeRoot ? [rootFolder, ...folders] : folders;
    },
    read: (file: TFile) => readFile(file),
    cachedRead: (file: TFile) => readFile(file),
    async readBinary(file: TFile) {
      const res = await fetch(urlOf(asFile(file)));
      if (!res.ok) throw new Error(`could not read '${file.path}'`);
      return res.arrayBuffer();
    },
    getResourcePath: (file: TFile) => urlOf(file),
    create: readOnly,
    createBinary: readOnly,
    createFolder: readOnly,
    modify: readOnly,
    modifyBinary: readOnly,
    append: readOnly,
    process: readOnly,
    delete: readOnly,
    trash: readOnly,
    rename: readOnly,
    copy: readOnly,
  });

  const fileCache = (file: TAbstractFile | null) => {
    if (!(file instanceof TFile) || file.extension !== "md") return null;
    const record = vault.pageRecord(file.path);
    if (!record) return null;
    const frontmatter = Values.deepCopy(
      record.frontmatter ?? (record.title ? { title: record.title } : {}),
    ) as Record<string, unknown>;
    const position = { start: { line: 0, col: 0, offset: 0 }, end: { line: 0, col: 0, offset: 0 } };
    return {
      frontmatter,
      tags: (record.tags ?? []).map((tag) => ({ tag: hashTag(tag), position })),
      links: (record.links ?? []).flatMap((slug) => {
        const path = vault.pathForSlug(slug);
        if (!path && slug.startsWith("tags/")) return [];
        const link = path ? getFileTitle(path) : slug;
        return [{ link, original: `[[${link}]]`, displayText: link, position }];
      }),
      listItems: (record.lists ?? []).map((item) => ({
        parent: item.parent ?? -(item.list + 1),
        ...(item.status !== undefined ? { task: item.status } : {}),
        position: {
          start: { line: item.line, col: 0, offset: 0 },
          end: { line: item.line + item.lineCount - 1, col: 0, offset: 0 },
        },
      })),
    };
  };

  let resolvedLinks: { version: number; links: Record<string, Record<string, number>> } | undefined;

  const linktext = (file: TFile, _sourcePath?: string, omitMdExtension = true) => {
    const name = omitMdExtension && file.extension === "md" ? file.basename : file.name;
    const sameName = (vaultApi.getFiles() as TFile[]).filter((f) => f.name === file.name);
    if (sameName.length <= 1) return name;
    return omitMdExtension && file.extension === "md" ? file.path.slice(0, -3) : file.path;
  };

  const metadataCache = {
    ...events,
    resolved: true,
    getFileCache: (file: TFile) => fileCache(file),
    getCache: (path: string) => fileCache(lookup(path)),
    getFirstLinkpathDest(linkpath: string, sourcePath = "") {
      const resolved = vault.resolve(linkpath, sourcePath);
      const file = resolved ? lookup(resolved) : null;
      return file instanceof TFile ? file : null;
    },
    fileToLinktext: (file: TFile, sourcePath?: string, omitMdExtension?: boolean) =>
      linktext(file, sourcePath, omitMdExtension),
    getTags() {
      const counts: Record<string, number> = {};
      for (const path of vault.allPaths()) {
        for (const tag of vault.pageRecord(path)?.tags ?? []) {
          const key = hashTag(tag);
          counts[key] = (counts[key] ?? 0) + 1;
        }
      }
      return counts;
    },
    /** Built once (scripts read it in loops over every file), again if the vault changes. */
    get resolvedLinks() {
      if (resolvedLinks?.version === vault.version) return resolvedLinks.links;
      const links: Record<string, Record<string, number>> = {};
      for (const path of vault.allPaths()) {
        const targets: Record<string, number> = {};
        for (const slug of vault.pageRecord(path)?.links ?? []) {
          const target = vault.pathForSlug(slug);
          if (target) targets[target] = (targets[target] ?? 0) + 1;
        }
        links[path] = targets;
      }
      resolvedLinks = { version: vault.version, links };
      return links;
    },
    unresolvedLinks: {},
  };

  const leaf = {
    view: null,
    async openFile(file: TFile) {
      navigate(asFile(file).path);
    },
    async openLinkText(linktext: string, sourcePath = "") {
      workspace.openLinkText(linktext, sourcePath);
    },
    async setViewState() {},
    detach() {},
  };

  const workspace = {
    ...events,
    layoutReady: true,
    containerEl: document.body,
    activeLeaf: null,
    onLayoutReady: (cb: () => unknown) => void cb(),
    getActiveFile() {
      const path = vault.pathForSlug(document.body?.dataset.slug ?? "");
      const file = path ? lookup(path) : null;
      return file instanceof TFile ? file : null;
    },
    getLeaf: (_newLeaf?: unknown) => leaf,
    getMostRecentLeaf: () => leaf,
    getActiveViewOfType: () => null,
    getLeavesOfType: () => [],
    iterateAllLeaves: () => {},
    openLinkText(linktext: string, sourcePath = "") {
      const [target, subpath] = linktext.split("#");
      const resolved = vault.resolve(target ?? "", sourcePath);
      if (resolved && vault.isPage(resolved)) navigate(resolved, subpath);
      else if (resolved) window.location.assign(urlOf(resolved));
    },
  };

  const pluginRegistry: Record<string, unknown> = {};

  const fileManager = {
    /** Runs the callback on a copy of the frontmatter; nothing is saved on the published site. */
    async processFrontMatter(file: TFile, fn: (fm: Record<string, unknown>) => void) {
      fn((fileCache(asFile(file))?.frontmatter as Record<string, unknown>) ?? {});
    },
    generateMarkdownLink: (file: TFile, sourcePath: string) => `[[${linktext(file, sourcePath)}]]`,
    getNewFileParent: () => rootFolder,
    renameFile: readOnly,
    trashFile: readOnly,
  };

  return {
    vault: vaultApi,
    metadataCache,
    workspace,
    fileManager,
    plugins: {
      plugins: pluginRegistry,
      manifests: {} as Record<string, unknown>,
      enabledPlugins: new Set<string>(),
      getPlugin: (id: string) => pluginRegistry[id] ?? null,
    },
    internalPlugins: {
      plugins: {} as Record<string, unknown>,
      getPluginById: () => null,
      getEnabledPluginById: () => null,
    },
    commands: { commands: {}, executeCommandById: () => false },
    setting: { open() {}, close() {}, openTabById() {} },
    keymap: {},
    scope: {},
    title: document.title,
    isMobile: window.matchMedia?.("(max-width: 800px)").matches ?? false,
    loadLocalStorage: (key: string) => {
      const value = store.get("app:" + key);
      try {
        return value === null ? null : JSON.parse(value);
      } catch {
        return value;
      }
    },
    saveLocalStorage: (key: string, value: unknown) => {
      if (value === null || value === undefined) store.remove("app:" + key);
      else store.set("app:" + key, JSON.stringify(value));
    },
  };
}

export type ObsidianApp = ReturnType<typeof createApp>;

/** Make a plugin the site provides (Dataview, JS Engine) visible to `app.plugins`. */
export function registerPlugin(app: ObsidianApp, id: string, plugin: Record<string, unknown>) {
  app.plugins.plugins[id] = plugin;
  app.plugins.enabledPlugins.add(id);
  app.plugins.manifests[id] = { id, name: plugin.name ?? id, version: plugin.version ?? "" };
}

/** Obsidian's base class for components that own a container element. */
export class MarkdownRenderChild extends Component {
  constructor(public containerEl: HTMLElement) {
    super();
  }
}

/** The subset of the `obsidian` module that scripts commonly reach for. */
/** Obsidian's `getAllTags`: frontmatter tags (with '#'), then the note's inline tags. */
export function getAllTags(
  cache: { tags?: { tag: string }[]; frontmatter?: { tags?: unknown } } | null,
): string[] | null {
  if (!cache) return null;
  const fm = cache.frontmatter?.tags;
  const fmTags = (Array.isArray(fm) ? fm : fm ? [fm] : []).map((t) => hashTag(String(t)));
  return [...fmTags, ...(cache.tags ?? []).map((t) => t.tag)];
}

export function createObsidianModule(getVault: () => Vault | undefined) {
  const renderMarkdown = async (
    markdown: string,
    el: HTMLElement,
    sourcePath = "",
    _component?: unknown,
  ) => {
    const vault = getVault();
    if (vault) renderMarkdownBlock(markdown, el, vault, sourcePath);
  };

  const mobile = window.matchMedia?.("(max-width: 800px)").matches ?? false;
  const ua = navigator.userAgent;
  return {
    Notice,
    TAbstractFile,
    TFile,
    TFolder,
    Component,
    MarkdownRenderChild,
    MarkdownRenderer: {
      render: (
        _app: unknown,
        markdown: string,
        el: HTMLElement,
        sourcePath?: string,
        component?: unknown,
      ) => renderMarkdown(markdown, el, sourcePath, component),
      renderMarkdown,
    },
    Platform: {
      isDesktop: !mobile,
      isMobile: mobile,
      isDesktopApp: false,
      isMobileApp: false,
      isIosApp: false,
      isAndroidApp: false,
      isPhone: mobile,
      isTablet: false,
      isMacOS: /Mac/.test(ua),
      isWin: /Win/.test(ua),
      isLinux: /Linux/.test(ua) && !/Android/.test(ua),
      isSafari: /^((?!chrome|android).)*safari/i.test(ua),
    },
    normalizePath,
    /** Obsidian re-exports moment.js (and also makes it a global, see runtime.ts). */
    moment,
    setIcon: () => {},
    debounce<T extends (...args: any[]) => unknown>(fn: T, timeout = 0) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const debounced = (...args: Parameters<T>) => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => fn(...args), timeout);
      };
      debounced.cancel = () => timer && clearTimeout(timer);
      return debounced;
    },
    sanitizeHTMLToDom(html: string) {
      const template = document.createElement("template");
      template.innerHTML = html;
      template.content.querySelectorAll("script").forEach((s) => s.remove());
      return template.content;
    },
    getAllTags,
    async requestUrl(
      request:
        | string
        | { url: string; method?: string; headers?: Record<string, string>; body?: BodyInit },
    ) {
      const req = typeof request === "string" ? { url: request } : request;
      const res = await fetch(req.url, {
        method: req.method,
        headers: req.headers,
        body: req.body,
      });
      const buffer = await res.arrayBuffer();
      const text = new TextDecoder().decode(buffer);
      return {
        status: res.status,
        headers: Object.fromEntries(res.headers.entries()),
        arrayBuffer: buffer,
        text,
        get json() {
          return JSON.parse(text);
        },
      };
    },
  };
}

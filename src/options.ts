import { DEFAULT_QUERY_SETTINGS, type QuerySettings, type RuntimeOptions } from "./shared/types";

export interface DataviewOptions extends Partial<QuerySettings> {
  /** Run ` ```dataview ` (DQL) blocks. Default: true. */
  enableDataview?: boolean;
  /** Evaluate inline DQL queries (inline code starting with the prefix below). Default: true. */
  enableInlineDataview?: boolean;
  /** Prefix of inline DQL queries. Default: `=`. */
  inlineQueryPrefix?: string;
  /** Run DataviewJS blocks. Default: true. */
  enableDataviewJs?: boolean;
  /** Code block language that marks a DataviewJS block. Default: `dataviewjs`. */
  dataviewJsKeyword?: string;
  /** Evaluate inline JS queries (inline code starting with the prefix below). Default: true. */
  enableInlineDataviewJs?: boolean;
  /** Prefix of inline JS queries. Default: `$=`. */
  inlineJsQueryPrefix?: string;
  /** Run ` ```js-engine ` blocks (the JS Engine plugin). Default: true. */
  enableJsEngine?: boolean;
  /** List pages marked `unlisted` in `dv.pages()`. Default: false. */
  includeUnlisted?: boolean;
  /**
   * Frontmatter properties never written to the public page index. `password` (the
   * encrypted-pages field) is always excluded on top of these.
   */
  excludeProperties?: string[];
  /** Index list items and tasks (`file.lists`, `file.tasks`). Default: true. */
  indexLists?: boolean;
  /** Index inline fields (`key:: value`). Default: true. */
  indexInlineFields?: boolean;
  /**
   * Obsidian compatibility for scripts: DOM helpers (`createEl`, `el.empty()`, …), a read-only
   * `app` (vault, metadataCache, workspace), `Notice` and the `obsidian` module. Default: true.
   */
  obsidianShims?: boolean;
}

export interface ResolvedOptions extends RuntimeOptions {
  includeUnlisted: boolean;
  excludeProperties: Set<string>;
  indexLists: boolean;
  indexInlineFields: boolean;
  obsidianShims: boolean;
  settings: QuerySettings;
}

/** Frontmatter keys that never leave the build. */
const ALWAYS_EXCLUDED = ["password"];

export function resolveOptions(opts: DataviewOptions | undefined): ResolvedOptions {
  const o = opts ?? {};
  const settings = { ...DEFAULT_QUERY_SETTINGS };
  for (const key of Object.keys(DEFAULT_QUERY_SETTINGS) as (keyof QuerySettings)[]) {
    if (o[key] !== undefined && o[key] !== null) {
      (settings as Record<string, unknown>)[key] = o[key];
    }
  }

  return {
    enableDataview: o.enableDataview ?? true,
    enableInlineDataview: o.enableInlineDataview ?? true,
    inlineQueryPrefix: o.inlineQueryPrefix ?? "=",
    enableDataviewJs: o.enableDataviewJs ?? true,
    dataviewJsKeyword: o.dataviewJsKeyword ?? "dataviewjs",
    enableInlineDataviewJs: o.enableInlineDataviewJs ?? true,
    inlineJsQueryPrefix: o.inlineJsQueryPrefix ?? "$=",
    enableJsEngine: o.enableJsEngine ?? true,
    includeUnlisted: o.includeUnlisted ?? false,
    excludeProperties: new Set([...ALWAYS_EXCLUDED, ...(o.excludeProperties ?? [])]),
    indexLists: o.indexLists ?? true,
    indexInlineFields: o.indexInlineFields ?? true,
    obsidianShims: o.obsidianShims ?? true,
    settings,
  };
}

/** The options the browser runtime needs. */
export function runtimeOptions(opts: ResolvedOptions): RuntimeOptions {
  return {
    enableDataview: opts.enableDataview,
    enableInlineDataview: opts.enableInlineDataview,
    inlineQueryPrefix: opts.inlineQueryPrefix,
    enableDataviewJs: opts.enableDataviewJs,
    dataviewJsKeyword: opts.dataviewJsKeyword,
    enableInlineDataviewJs: opts.enableInlineDataviewJs,
    inlineJsQueryPrefix: opts.inlineJsQueryPrefix,
    enableJsEngine: opts.enableJsEngine,
  };
}

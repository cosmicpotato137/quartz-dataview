/**
 * Data that crosses from the Quartz build (Node) to the browser runtime.
 * Everything here must be JSON-serialisable.
 */

export const INDEX_VERSION = 1;

/** Where the plugin writes its files, relative to the site root. */
export const STATIC_DIR = "static/dataview";
export const INDEX_FILE = `${STATIC_DIR}/index.json`;

/** What runs a placeholder: DataviewJS, DQL (` ```dataview `) or JS Engine. */
export type PlaceholderKind = "dataviewjs" | "dataview" | "js-engine";

/**
 * Placeholders the transformer (or markdown rendered in the browser) leaves in the page carry
 * `data-dv-kind`; inline ones (`` `$= …` ``, `` `= …` ``) also carry `data-dv-inline`.
 */
export const PLACEHOLDER_SELECTOR = "[data-dv-kind]";

/** Placeholders the runtime has not picked up yet (it sets `data-dv-state` on the rest). */
export const PENDING_SELECTOR = `${PLACEHOLDER_SELECTOR}:not([data-dv-state])`;

/**
 * Element and CSS classes of a placeholder, named as Obsidian names code block containers
 * (`dataview-block block-language-dataview`) and inline queries (`dataview-inline dataview`).
 */
export function placeholderShape(kind: PlaceholderKind, inline: boolean, lang: string) {
  return inline
    ? { tag: "span" as const, classes: [`${kind}-inline`, "dataview"] }
    : { tag: "div" as const, classes: [`${kind}-block`, `block-language-${lang}`] };
}

/** Code block languages JS Engine handles. */
export const JS_ENGINE_LANGUAGES = ["js-engine", "js-engine-debug"];

/** Which languages and inline prefixes run, and how (mirrors the plugin options). */
export interface RuntimeOptions {
  /** ```dataview blocks. */
  enableDataview: boolean;
  /** `= …` inline queries. */
  enableInlineDataview: boolean;
  inlineQueryPrefix: string;
  /** ```dataviewjs blocks. */
  enableDataviewJs: boolean;
  dataviewJsKeyword: string;
  /** `$= …` inline queries. */
  enableInlineDataviewJs: boolean;
  inlineJsQueryPrefix: string;
  /** ```js-engine blocks. */
  enableJsEngine: boolean;
}

/** Dataview rendering settings (a subset of Dataview's own QuerySettings). */
export interface QuerySettings {
  /** What to render null values as (markdown). */
  renderNullAs: string;
  /** Show a "no results" box for empty tables and task lists. */
  warnOnEmptyResult: boolean;
  /** Luxon format for dates without a time. */
  defaultDateFormat: string;
  /** Luxon format for dates with a time. */
  defaultDateTimeFormat: string;
  /** How deep nested values are expanded when rendered. */
  maxRecursiveRenderDepth: number;
  /** Show the row count next to the first table header / task group. */
  showResultCount: boolean;
  /** Name of the id column ('File'). */
  tableIdColumnName: string;
  /** Name of the group column ('Group'). */
  tableGroupColumnName: string;
}

export const DEFAULT_QUERY_SETTINGS: QuerySettings = {
  renderNullAs: "\\-",
  warnOnEmptyResult: true,
  defaultDateFormat: "MMMM dd, yyyy",
  defaultDateTimeFormat: "h:mm a - MMMM dd, yyyy",
  maxRecursiveRenderDepth: 4,
  showResultCount: true,
  tableIdColumnName: "File",
  tableGroupColumnName: "Group",
};

/** A list item or task, as extracted at build time. Values stay raw; the browser parses them. */
export interface ListRecord {
  /** 0-based line the item starts on. */
  line: number;
  lineCount: number;
  /** Line of the first item of the list block this item belongs to. */
  list: number;
  /** Line of the parent list item, if nested. */
  parent?: number;
  /** '-', '*', '+', '1.' … */
  symbol: string;
  /** Item text without the bullet and checkbox (may span lines). */
  text: string;
  /** Checkbox character; present only for tasks (' ' for an open task). */
  status?: string;
  /** Heading the item sits under. */
  section?: string;
  /** Block id (`^id`) at the end of the item. */
  blockId?: string;
  /** Raw inline field values (`[key:: value]`, emoji task dates, …). */
  fields?: Record<string, string[]>;
}

/** One markdown page in the index. */
export interface PageRecord {
  /** Vault-relative path, e.g. `Projects/My Project.md`. */
  path: string;
  /** Quartz full slug, e.g. `projects/my-project`. */
  slug: string;
  title?: string;
  /** Frontmatter as written (minus excluded properties). Absent for restricted pages. */
  frontmatter?: Record<string, unknown>;
  /** Tags without '#', including inline tags. */
  tags?: string[];
  aliases?: string[];
  /** Outgoing internal links, as Quartz slugs. */
  links?: string[];
  /** ISO timestamps. */
  ctime?: string;
  mtime?: string;
  size?: number;
  /** Raw page-level inline field values. */
  fields?: Record<string, string[]>;
  lists?: ListRecord[];
  /** Set for encrypted pages: only name, tags, aliases, links and dates are published. */
  restricted?: boolean;
}

/** `static/dataview/index.json` */
export interface IndexFile {
  version: number;
  pages: PageRecord[];
  /** Vault paths of the published non-markdown files (scripts, CSVs, images…). */
  files: string[];
}

/** Configuration the inline loader receives (window.__quartzDataview). */
export interface ClientConfig {
  /** Runtime module path, relative to the site root. */
  runtime: string;
  /** Index path, relative to the site root. */
  index: string;
  locale: string;
  settings: QuerySettings;
  options: RuntimeOptions;
  obsidianShims: boolean;
}

/** What the loader hands to the runtime. */
export interface RuntimeConfig extends ClientConfig {
  /** Absolute URL of the site root, ending in '/'. */
  root: string;
  /** The index, already requested by the loader (first run only). */
  indexResponse?: Promise<Response>;
}

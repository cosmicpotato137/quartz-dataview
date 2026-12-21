import { QuartzEmitterPlugin, QuartzTransformerPlugin } from '@quartz-community/types';

/** Dataview rendering settings (a subset of Dataview's own QuerySettings). */
interface QuerySettings {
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
/** A list item or task, as extracted at build time. Values stay raw; the browser parses them. */
interface ListRecord {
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
interface PageRecord {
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
interface IndexFile {
    version: number;
    pages: PageRecord[];
    /** Vault paths of the published non-markdown files (scripts, CSVs, images…). */
    files: string[];
}

interface DataviewOptions extends Partial<QuerySettings> {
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

/**
 * Transformer half: turns ```dataviewjs, ```dataview and ```js-engine blocks and `$= …` / `= …`
 * inline queries into placeholders, indexes inline fields and tasks, and adds the small loader
 * script and the styles.
 *
 * Quartz instantiates this plugin once per category it declares, so the transformer and the
 * emitter are separate factories; only this one contributes page resources.
 */
declare const DataviewTransformer: QuartzTransformerPlugin<DataviewOptions>;
/** Emitter half: writes the public page index and the browser runtime. */
declare const DataviewEmitter: QuartzEmitterPlugin<DataviewOptions>;

export { DataviewEmitter, type DataviewOptions, DataviewTransformer, type IndexFile, type ListRecord, type PageRecord, type QuerySettings };

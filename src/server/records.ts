import type { QuartzPluginData } from "@quartz-community/types";
import type { ResolvedOptions } from "../options";
import type { ListRecord, PageRecord } from "../shared/types";

/** Data this plugin stores on each vfile during the markdown phase. */
export interface DataviewFileData {
  fields?: Record<string, string[]>;
  lists?: ListRecord[];
  /** Size of the markdown source in bytes. */
  size?: number;
  /** The page contains at least one placeholder (DataviewJS, DQL or JS Engine). */
  hasQueries?: boolean;
}

declare module "vfile" {
  interface DataMap {
    dataview: DataviewFileData;
    /** Set by the unlisted-pages / encrypted-pages plugins. */
    unlisted: boolean;
    encrypted: boolean;
    stealth: boolean;
  }
}

/** Frontmatter keys Quartz plugins use internally. */
const INTERNAL_KEYS = new Set([
  "quartz-properties",
  "quartzProperties",
  "quartz-properties-collapse",
  "quartzPropertiesCollapse",
]);

const toStringArray = (value: unknown): string[] => {
  if (value === undefined || value === null) return [];
  const list = Array.isArray(value) ? value : [value];
  return list.filter((v) => v !== null && v !== undefined && v !== "").map((v) => String(v));
};

const toIso = (value: unknown): string | undefined => {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  if (typeof value === "string" && value.length > 0) return value;
  return undefined;
};

/** Make frontmatter JSON-safe: dates become ISO strings, functions and undefined are dropped. */
function jsonSafe(value: unknown): unknown {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (Array.isArray(value)) return value.map(jsonSafe);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined || typeof v === "function") continue;
      out[k] = jsonSafe(v);
    }
    return out;
  }
  if (typeof value === "bigint") return value.toString();
  return value;
}

/** Vault-relative path of a page (`Folder/Note.md`). */
export function pagePath(data: QuartzPluginData): string | undefined {
  const rel = data.relativePath as string | undefined;
  if (rel) return rel.replace(/\\/g, "/");
  return undefined;
}

/**
 * Turn a processed page into its index record.
 *
 * `restricted` (used for encrypted pages) publishes only what Quartz already makes public
 * about such a page: name, tags, aliases, links and dates.
 */
export function buildPageRecord(
  data: QuartzPluginData,
  opts: ResolvedOptions,
  restricted: boolean,
): PageRecord | undefined {
  const path = pagePath(data);
  const slug = data.slug as string | undefined;
  if (!path || !slug) return undefined;

  const fm = (data.frontmatter ?? {}) as Record<string, unknown>;
  const record: PageRecord = { path, slug };
  if (typeof fm.title === "string") record.title = fm.title;

  const tags = toStringArray(fm.tags);
  if (tags.length) record.tags = tags;
  const aliases = toStringArray(fm.aliases);
  if (aliases.length) record.aliases = aliases;
  const links = (data.links ?? []) as string[];
  if (links.length) record.links = [...new Set(links)];

  const dates = data.dates as { created?: unknown; modified?: unknown } | undefined;
  const ctime = toIso(dates?.created);
  const mtime = toIso(dates?.modified);
  if (ctime) record.ctime = ctime;
  if (mtime) record.mtime = mtime;

  if (restricted) {
    record.restricted = true;
    return record;
  }

  const frontmatter: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fm)) {
    if (opts.excludeProperties.has(key) || INTERNAL_KEYS.has(key) || value === undefined) continue;
    frontmatter[key] = jsonSafe(value);
  }
  record.frontmatter = frontmatter;

  const dv = data.dataview;
  if (dv?.size !== undefined) record.size = dv.size;
  if (dv?.fields) record.fields = dv.fields;
  if (dv?.lists) record.lists = dv.lists;
  return record;
}

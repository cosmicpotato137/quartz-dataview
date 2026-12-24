/**
 * The browser-side stand-in for Obsidian's vault + Dataview's index: page lookup, link
 * resolution, source queries and page objects (`dv.page()`), built from `index.json`.
 *
 * Page serialisation follows obsidian-dataview (MIT, Copyright (c) 2021 Michael Brenan):
 * src/data-model/markdown.ts, src/data-import/markdown-file.ts, src/data-index/resolver.ts.
 */
import { DateTime } from "luxon";
import { slugifyFilePath } from "@quartz-community/utils/path";
import { slug as slugHeading } from "github-slugger";
import type { IndexFile, PageRecord } from "../shared/types";
import { DataArray } from "./data-array";
import {
  canonicalizeVarName,
  extractDate,
  extractSubtags,
  getExtension,
  getFileName,
  getFileTitle,
  getParentFolder,
  hashTag,
  stripTime,
} from "./normalize";
import { extractLinks, extractTags, parseFrontmatter, parseInlineValue } from "./parse";
import type { Source } from "./dql/field";
import { parseSource } from "./dql/parse";
import { Link, Values, type Literal } from "./value";

type FieldMap = Map<string, Literal[]>;

function addField(map: FieldMap, key: string, value: Literal) {
  const existing = map.get(key);
  if (existing) existing.push(value);
  else map.set(key, [value]);
}

function addToIndex(index: Map<string, Set<string>>, key: string, value: string) {
  let values = index.get(key);
  if (!values) index.set(key, (values = new Set()));
  values.add(value);
}

/** Add canonical keys ("Due Date" → "due-date") and collapse single values. */
function finalizeFields(fields: FieldMap): Map<string, Literal> {
  const normalized: FieldMap = new Map();
  for (const [key, values] of fields) {
    const normKey = canonicalizeVarName(key);
    if (normKey === "" || fields.has(normKey)) continue;
    normalized.set(normKey, (normalized.get(normKey) ?? []).concat(values));
  }
  const result = new Map<string, Literal>();
  for (const [key, values] of [...fields, ...normalized]) {
    const existing = result.get(key);
    const all = existing === undefined ? values : ([] as Literal[]).concat(existing, values);
    result.set(key, all.length === 1 ? all[0]! : all);
  }
  return result;
}

const lower = (s: string) => s.toLocaleLowerCase();
const withMd = (p: string) => (getExtension(p) === "" ? p + ".md" : p);

/** Comparable form of a Quartz slug: no surrounding slashes, no trailing `index`. */
const slugKey = (slug: string) =>
  slug
    .replace(/^\/+/, "")
    .replace(/(^|\/)index$/, "")
    .replace(/\/+$/, "");

/** Join `folder` and a relative `path`, resolving `.` and `..`. */
function joinPath(folder: string, path: string): string {
  const out: string[] = folder ? folder.split("/") : [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
}

export class Vault {
  private pages = new Map<string, PageRecord>();
  /** Pages known only from the page being viewed (unlisted pages, full copies of encrypted pages). */
  private local = new Map<string, PageRecord>();
  private pathByLower = new Map<string, string>();
  private pathBySlug = new Map<string, string>();
  private files = new Set<string>();
  private fileByLower = new Map<string, string>();
  /** Lowercased page and file paths by lowercased file name, to resolve links by name. */
  private pagesByName = new Map<string, Set<string>>();
  private filesByName = new Map<string, Set<string>>();
  private inlinkIndex = new Map<string, Set<string>>();
  private tagIndex = new Map<string, Set<string>>();
  /** Changes whenever pages are added, so derived data knows to rebuild. */
  version = 0;

  constructor(
    index: IndexFile,
    /** Absolute URL of the site root. */
    public readonly root: URL,
  ) {
    for (const file of index.files ?? []) {
      this.files.add(file);
      this.fileByLower.set(lower(file), file);
      addToIndex(this.filesByName, lower(getFileName(file)), lower(file));
    }
    for (const page of index.pages ?? []) this.addPage(page);
    this.rebuildLinks();
  }

  /** Make a page findable by path and by slug. */
  private addPagePath(record: PageRecord) {
    this.version++;
    this.pathByLower.set(lower(record.path), record.path);
    this.pathBySlug.set(slugKey(record.slug), record.path);
    addToIndex(this.pagesByName, lower(getFileName(record.path)), lower(record.path));
  }

  private addPage(record: PageRecord) {
    this.pages.set(record.path, record);
    this.addPagePath(record);
    for (const tag of record.tags ?? []) {
      for (const sub of extractSubtags("#" + lower(tag)))
        addToIndex(this.tagIndex, sub, record.path);
    }
  }

  private rebuildLinks() {
    this.inlinkIndex.clear();
    for (const record of this.pages.values()) {
      for (const target of this.outlinkPaths(record)) {
        addToIndex(this.inlinkIndex, target, record.path);
      }
    }
  }

  /** Register the page being viewed from its embedded record. */
  addLocal(record: PageRecord) {
    if (this.pages.has(record.path)) {
      if (this.pages.get(record.path)!.restricted && !record.restricted) {
        this.addPage(record);
        this.rebuildLinks();
      }
      return;
    }
    this.local.set(record.path, record);
    this.addPagePath(record);
  }

  /** The index record of a page (listed, or known from the page being viewed). */
  pageRecord(path: string): PageRecord | undefined {
    return this.pages.get(path) ?? this.local.get(path);
  }

  /** All published markdown page paths. */
  allPaths(): string[] {
    return [...this.pages.keys()];
  }

  /** All published non-markdown file paths. */
  filePaths(): string[] {
    return [...this.files];
  }

  /** Page path for a Quartz slug, if it is a known page. */
  pathForSlug(slug: string): string | undefined {
    return this.pathBySlug.get(slugKey(slug));
  }

  // ------------------------------------------------------------------------------------------
  // Resolution
  // ------------------------------------------------------------------------------------------

  /** Obsidian's getFirstLinkpathDest over markdown pages and published files. */
  resolve(linkpath: string, origin = ""): string | undefined {
    let target = linkpath.split("#")[0]!.trim();
    if (target === "") return this.pageRecord(origin) ? origin : undefined;
    if (target.startsWith("/")) target = target.substring(1);

    const candidates = getExtension(target) === "" ? [target + ".md", target] : [target];
    for (const candidate of candidates) {
      const exact = this.exact(candidate);
      if (exact) return exact;
      const relative = this.exact(joinPath(getParentFolder(origin), candidate));
      if (relative) return relative;
    }
    for (const candidate of candidates) {
      const suffix = "/" + lower(candidate);
      const name = lower(getFileName(candidate));
      let best: string | undefined;
      for (const known of [
        ...(this.pagesByName.get(name) ?? []),
        ...(this.filesByName.get(name) ?? []),
      ]) {
        if (!known.endsWith(suffix)) continue;
        const real = this.pathByLower.get(known) ?? this.fileByLower.get(known)!;
        if (!best || real.length < best.length) best = real;
      }
      if (best) return best;
    }
    return undefined;
  }

  private exact(path: string): string | undefined {
    if (this.pageRecord(path) || this.files.has(path)) return path;
    const key = lower(path);
    return this.pathByLower.get(key) ?? this.fileByLower.get(key);
  }

  /** Dataview's `index.prefix.resolveRelative`: relative to the origin's folder if that exists. */
  resolveRelative(path: string, origin?: string): string {
    if (!origin) return path;
    if (path.startsWith("/")) return path.substring(1);
    const relative = joinPath(getParentFolder(origin), path);
    return this.exact(relative) ?? this.exact(path) ?? path;
  }

  isPage(path: string): boolean {
    return this.pageRecord(path) !== undefined;
  }

  isFile(path: string): boolean {
    return this.files.has(path);
  }

  /** Normalise a link to the full path of its target, when it resolves. */
  normalizeLink(link: Link, origin: string): Link {
    const resolved = this.resolve(link.path, origin);
    return resolved && resolved !== link.path ? link.withPath(resolved) : link;
  }

  // ------------------------------------------------------------------------------------------
  // URLs
  // ------------------------------------------------------------------------------------------

  /** URL (path + anchor) of a slug path relative to the site root. */
  siteUrl(slugPath: string, anchor = ""): string {
    const url = slugPath === "" ? new URL(this.root.href) : new URL(slugPath, this.root);
    return url.pathname + anchor;
  }

  /** URL of a page (by vault path), with an optional heading / block anchor. */
  pageUrl(path: string, subpath?: string): string {
    const record = this.pageRecord(path);
    const slug = record ? record.slug : slugifyFilePath(withMd(path) as never);
    const simple = slug === "index" ? "" : slug.endsWith("/index") ? slug.slice(0, -5) : slug;
    return this.siteUrl(simple, subpath ? "#" + slugHeading(subpath.replace(/^\^/, "")) : "");
  }

  /** Absolute form of a URL from `siteUrl`, `pageUrl` or `fileUrl`. */
  absoluteUrl(url: string): string {
    return new URL(url, this.root).href;
  }

  /** URL of a published non-markdown file. */
  fileUrl(path: string): string {
    return this.siteUrl(slugifyFilePath(path as never));
  }

  /** Full slug for a page path (for `data-slug`). */
  slugOf(path: string): string {
    return this.pageRecord(path)?.slug ?? slugifyFilePath(withMd(path) as never);
  }

  // ------------------------------------------------------------------------------------------
  // Sources
  // ------------------------------------------------------------------------------------------

  /** Paths matching a Dataview source string (empty = every page). */
  pagePaths(query?: string, origin = ""): DataArray<string> {
    let source: Source;
    try {
      source = !query || query.trim() === "" ? { type: "folder", folder: "" } : parseSource(query);
    } catch (ex) {
      throw new Error(`Failed to parse query in 'pagePaths': ${ex}`);
    }
    return DataArray.from(this.sourcePaths(source, origin));
  }

  /** Paths (pages, or a CSV file for `csv(…)`) matching a parsed source; throws on a bad link. */
  sourcePaths(source: Source, origin: string): Set<string> {
    switch (source.type) {
      case "empty":
        return new Set();
      case "tag":
        return new Set(this.tagIndex.get(lower(source.tag)) ?? []);
      case "csv":
        return new Set([this.resolveRelative(source.path, origin)]);
      case "folder": {
        const folder = lower(source.folder.replace(/\/$/, ""));
        if (folder === "") return new Set(this.pages.keys());
        const inFolder = [...this.pages.keys()].filter((p) => lower(p).startsWith(folder + "/"));
        if (inFolder.length > 0) return new Set(inFolder);
        const file = this.pathByLower.get(folder) ?? this.pathByLower.get(folder + ".md");
        return new Set(file && this.pages.has(file) ? [file] : []);
      }
      case "link": {
        const target = this.resolve(source.file, origin);
        if (!target) {
          // A link to a page that does not exist: match the slug Quartz gave the dangling link.
          const wanted = slugKey(slugifyFilePath(withMd(source.file) as never));
          return new Set(
            [...this.pages.values()]
              .filter((r) => (r.links ?? []).some((l) => slugKey(l) === wanted))
              .map((r) => r.path),
          );
        }
        if (source.direction === "incoming") return new Set(this.inlinkIndex.get(target) ?? []);
        const record = this.pageRecord(target);
        if (!record)
          throw new Error(
            `Could not find file "${source.file}" during link lookup - does it exist?`,
          );
        return new Set(this.outlinkPaths(record).filter((p) => this.pages.has(p)));
      }
      case "binaryop": {
        const left = this.sourcePaths(source.left, origin);
        const right = this.sourcePaths(source.right, origin);
        if (source.op === "&") return new Set([...right].filter((e) => left.has(e)));
        return new Set([...left, ...right]);
      }
      case "negate": {
        const child = this.sourcePaths(source.child, origin);
        return new Set([...this.pages.keys()].filter((p) => !child.has(p)));
      }
    }
  }

  // ------------------------------------------------------------------------------------------
  // Page objects
  // ------------------------------------------------------------------------------------------

  /** Outgoing links of a page as vault paths (or slugs, for links to missing pages). */
  private outlinkPaths(record: PageRecord): string[] {
    const paths: string[] = [];
    for (const slug of record.links ?? []) {
      const path = this.pathBySlug.get(slugKey(slug));
      if (path) paths.push(path);
      // Inline #tags are links to Quartz tag pages; Dataview does not count them as links.
      else if (!slug.startsWith("tags/")) paths.push(slug);
    }
    return paths;
  }

  /** `dv.page(path)`: a fresh Dataview page object, or undefined. */
  page(path: string | Link, origin = ""): Record<string, any> | undefined {
    if (typeof path !== "string" && !Values.isLink(path)) {
      throw Error(
        "dv.page only handles string and link paths; was provided type '" + typeof path + "'",
      );
    }
    const raw = Values.isLink(path) ? path.path : path;
    const resolved = this.resolve(raw, origin);
    if (!resolved) return undefined;
    const record = this.pageRecord(resolved);
    return record ? this.serialize(record, true) : undefined;
  }

  /**
   * A page as DQL queries see it (plain arrays, where `dv.page` has data arrays), by exact path.
   */
  pageData(path: string): Record<string, any> | undefined {
    const record = this.pageRecord(path);
    return record ? this.serialize(record, false) : undefined;
  }

  private parseValue(value: Literal, path: string): Literal {
    return Values.mapLeaves(value, (t) => (Values.isLink(t) ? this.normalizeLink(t, path) : t));
  }

  private serialize(record: PageRecord, dataArrays: boolean): Record<string, any> {
    const path = record.path;
    const frontmatter = record.frontmatter ?? (record.title ? { title: record.title } : {});

    const fields: FieldMap = new Map();
    for (const [key, value] of Object.entries(frontmatter)) {
      if (key === "position") continue;
      addField(fields, key, this.parseValue(parseFrontmatter(value), path));
    }
    this.addInlineFields(fields, record.fields, path);
    const finalized = finalizeFields(fields);

    const etags = (record.tags ?? []).map(hashTag);
    const tags = new Set<string>();
    for (const tag of etags) for (const sub of extractSubtags(tag)) tags.add(sub);

    const ctime = record.ctime ? DateTime.fromISO(record.ctime) : null;
    const mtime = record.mtime ? DateTime.fromISO(record.mtime) : null;
    const lists = this.listItems(record);

    const file: Record<string, any> = {
      path,
      folder: getParentFolder(path),
      name: getFileTitle(path),
      link: Link.file(path),
      outlinks: this.outlinkPaths(record).map((p) => Link.file(p)),
      inlinks: [...(this.inlinkIndex.get(path) ?? [])].map((p) => Link.file(p)),
      etags,
      tags: [...tags],
      aliases: [...(record.aliases ?? [])],
      lists,
      tasks: lists.filter((l) => l.task),
      ctime,
      cday: ctime ? stripTime(ctime) : null,
      mtime,
      mday: mtime ? stripTime(mtime) : null,
      size: record.size ?? 0,
      starred: false,
      frontmatter: Values.deepCopy(frontmatter),
      ext: getExtension(path),
    };
    const day = findDate(path, finalized);
    if (day) file.day = day;

    if (dataArrays) {
      for (const [key, value] of Object.entries(file)) {
        if (Array.isArray(value)) file[key] = DataArray.wrap(value);
      }
    }

    const result: Record<string, any> = { file };
    for (const [key, value] of finalized) {
      if (key in result) continue;
      result[key] = value;
    }
    return result;
  }

  /** `file.lists` items, with children linked up and task completion propagated. */
  private listItems(record: PageRecord): Record<string, any>[] {
    const path = record.path;
    const byLine = new Map<number, Record<string, any>>();
    const rawFields = new Map<number, FieldMap>();

    for (const item of record.lists ?? []) {
      const fields: FieldMap = new Map();
      this.addInlineFields(fields, item.fields, path);
      rawFields.set(item.line, fields);
      const section =
        item.section !== undefined ? Link.header(path, item.section) : Link.file(path);
      const link = item.blockId ? Link.block(path, item.blockId) : section;
      const textNoNewline = item.text.split("\n").join(" ");
      const children: Record<string, any>[] = [];
      const isTask = item.status !== undefined;

      const result: Record<string, any> = {
        symbol: item.symbol,
        link,
        section,
        text: item.text,
        tags: [...extractTags(textNoNewline)],
        line: item.line,
        lineCount: item.lineCount,
        list: item.list,
        outlinks: extractLinks(item.text).map((l) => this.normalizeLink(l, path)),
        path,
        children,
        task: isTask,
        annotated: fields.size > 0,
        position: {
          start: { line: item.line, col: 0, offset: 0 },
          end: { line: item.line + item.lineCount - 1, col: 0, offset: 0 },
        },
        subtasks: children,
        real: isTask,
        header: section,
      };
      if (item.parent !== undefined) result.parent = item.parent;
      if (item.blockId) result.blockId = item.blockId;
      for (const [key, values] of fields) {
        if (key in result) continue;
        result[key] = values.length === 1 ? values[0] : values;
      }
      if (isTask) {
        const status = item.status!;
        result.status = status;
        result.checked = status !== "" && status !== " ";
        result.completed = status === "x" || status === "X";
        result.fullyCompleted = result.completed;
        const first = (...keys: string[]) => {
          for (const key of keys) if (fields.has(key)) return fields.get(key)![0];
          return undefined;
        };
        const dates: [string, Literal | undefined][] = [
          ["created", first("created", "ctime", "cday")],
          ["due", first("due", "duetime", "dueday")],
          ["completion", first("completion", "comptime", "compday")],
          ["start", first("start")],
          ["scheduled", first("scheduled")],
        ];
        for (const [key, value] of dates)
          if (value !== undefined) result[key] = Values.deepCopy(value);
      }
      byLine.set(item.line, result);
    }

    for (const item of byLine.values()) {
      if (item.parent !== undefined && byLine.has(item.parent)) {
        byLine.get(item.parent)!.children.push(item);
      }
      if (item.task) {
        let current: Record<string, any> | undefined = item;
        while (current) {
          if (current.task) current.fullyCompleted = current.fullyCompleted && item.completed;
          current = current.parent !== undefined ? byLine.get(current.parent) : undefined;
        }
      }
    }
    return [...byLine.values()];
  }

  /** Parse raw inline field values (`key:: value`) into `fields`. */
  private addInlineFields(
    fields: FieldMap,
    raw: Record<string, string[]> | undefined,
    path: string,
  ) {
    for (const [key, values] of Object.entries(raw ?? {})) {
      for (const value of values)
        addField(fields, key, this.parseValue(parseInlineValue(value), path));
    }
  }
}

/** A page's `file.day`: a `date`/`day` field, else a date in the file name. */
function findDate(path: string, fields: Map<string, Literal>): DateTime | undefined {
  for (const [key, value] of fields) {
    const k = key.toLocaleLowerCase();
    if (k !== "date" && k !== "day") continue;
    if (Values.isDate(value)) return value;
    if (Values.isArray(value) && value.length > 0 && Values.isDate(value[0])) return value[0];
    if (Values.isLink(value)) {
      const date =
        extractDate(value.path) ??
        extractDate(value.subpath ?? "") ??
        extractDate(value.display ?? "");
      if (date) return date;
    }
  }
  return extractDate(getFileTitle(path));
}

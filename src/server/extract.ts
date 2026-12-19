/**
 * Build-time extraction of the page metadata Dataview reads from the markdown body:
 * inline fields (`key:: value`) and list items / tasks.
 *
 * Ported from obsidian-dataview (MIT, Copyright (c) 2021 Michael Brenan):
 * src/data-import/inline-field.ts and src/data-import/markdown-file.ts.
 * Obsidian's metadata cache is replaced by the mdast tree Quartz already parsed.
 */
import type { Heading, List, ListItem, Nodes, Root } from "mdast";
import { toString } from "mdast-util-to-string";
import type { ListRecord } from "../shared/types";

export interface InlineField {
  key: string;
  value: string;
  start: number;
  end: number;
}

const WRAPPERS: Record<string, string> = { "[": "]", "(": ")" };

/** Find the matching close bracket at or after `start`, respecting nesting and escapes. */
function findClosing(line: string, start: number, open: string, close: string) {
  let nesting = 0;
  let escaped = false;
  for (let index = start; index < line.length; index++) {
    const char = line.charAt(index);
    if (char === "\\") {
      escaped = !escaped;
      continue;
    }
    if (escaped) {
      escaped = false;
      continue;
    }
    if (char === open) nesting++;
    else if (char === close) nesting--;
    if (nesting < 0) return { value: line.substring(start, index).trim(), endIndex: index + 1 };
    escaped = false;
  }
  return undefined;
}

function findSeparator(line: string, start: number) {
  const sep = line.indexOf("::", start);
  if (sep < 0) return undefined;
  return { key: line.substring(start, sep).trim(), valueIndex: sep + 2 };
}

function findSpecificInlineField(line: string, start: number): InlineField | undefined {
  const open = line.charAt(start);
  const key = findSeparator(line, start + 1);
  if (key === undefined) return undefined;
  for (const sep of [...Object.keys(WRAPPERS), ...Object.values(WRAPPERS)]) {
    if (key.key.includes(sep)) return undefined;
  }
  const value = findClosing(line, key.valueIndex, open, WRAPPERS[open]!);
  if (value === undefined) return undefined;
  return { key: key.key, value: value.value, start, end: value.endIndex };
}

const EMOJI_TASK_FIELDS: { regex: RegExp; key: string }[] = [
  { regex: /\u{2795}\s*(\d{4}-\d{2}-\d{2})/u, key: "created" },
  { regex: /\u{1F6EB}\s*(\d{4}-\d{2}-\d{2})/u, key: "start" },
  { regex: /[\u{23F3}\u{231B}]\s*(\d{4}-\d{2}-\d{2})/u, key: "scheduled" },
  { regex: /(?:\u{1F4C5}|\u{1F4C6}|\u{1F5D3}\u{FE0F}?)\s*(\d{4}-\d{2}-\d{2})/u, key: "due" },
  { regex: /\u{2705}\s*(\d{4}-\d{2}-\d{2})/u, key: "completion" },
];

function extractSpecialTaskFields(line: string): InlineField[] {
  const results: InlineField[] = [];
  for (const { regex, key } of EMOJI_TASK_FIELDS) {
    const match = regex.exec(line);
    if (!match) continue;
    results.push({
      key,
      value: match[1]!,
      start: match.index,
      end: match.index + match[0].length,
    });
  }
  return results;
}

/** Extract `[key:: value]` and `(key:: value)` fields from a line. */
export function extractInlineFields(line: string, includeTaskFields = false): InlineField[] {
  let fields: InlineField[] = [];
  for (const wrapper of Object.keys(WRAPPERS)) {
    let foundIndex = line.indexOf(wrapper);
    while (foundIndex >= 0) {
      const parsed = findSpecificInlineField(line, foundIndex);
      if (!parsed) {
        foundIndex = line.indexOf(wrapper, foundIndex + 1);
        continue;
      }
      fields.push(parsed);
      foundIndex = line.indexOf(wrapper, parsed.end);
    }
  }
  if (includeTaskFields) fields = fields.concat(extractSpecialTaskFields(line));
  fields.sort((a, b) => a.start - b.start);

  const filtered: InlineField[] = [];
  for (const field of fields) {
    const last = filtered[filtered.length - 1];
    if (!last || last.end < field.start) filtered.push(field);
  }
  return filtered;
}

/** Key of a full-line field: optional leading markup, the name, optional trailing markup. */
const FULL_LINE_KEY = /^[^0-9\w\p{L}]*((?:\p{Extended_Pictographic}|[0-9\p{L}\w\s_/-])+)[_*~`]*$/u;

/** Extract a `Key:: Value` field that takes up the whole line. */
export function extractFullLineField(text: string): InlineField | undefined {
  const sep = findSeparator(text, 0);
  if (!sep) return undefined;
  const match = FULL_LINE_KEY.exec(sep.key);
  if (!match || match[1]!.trim() === "") return undefined;
  return {
    key: match[1]!,
    value: text.substring(sep.valueIndex).trim(),
    start: 0,
    end: text.length,
  };
}

type FieldMap = Map<string, string[]>;

function addField(map: FieldMap, key: string, value: string) {
  const existing = map.get(key);
  if (existing) existing.push(value);
  else map.set(key, [value]);
}

function mergeFields(target: FieldMap, source: FieldMap) {
  for (const [key, values] of source) {
    for (const value of values) addField(target, key, value);
  }
}

const toRecord = (map: FieldMap): Record<string, string[]> | undefined =>
  map.size === 0 ? undefined : Object.fromEntries(map);

const LIST_ITEM_REGEX = /^[\s>]*(\d+\.|\d+\)|\*|-|\+)\s*(\[.{0,1}\])?\s*(.*)$/u;
const BLOCK_ID_REGEX = /(?:^|\s)\^([A-Za-z0-9-]+)\s*$/;

/** 0-based line of a node's start / end. */
const startLine = (node: Nodes) => (node.position?.start.line ?? 1) - 1;
const endLine = (node: Nodes) => (node.position?.end.line ?? 1) - 1;

export interface ExtractOptions {
  lists: boolean;
  fields: boolean;
}

export interface ExtractedMetadata {
  fields?: Record<string, string[]>;
  lists?: ListRecord[];
}

/** Extract inline fields and list items from a parsed markdown page. */
export function extractMetadata(
  tree: Root,
  source: string,
  opts: ExtractOptions,
): ExtractedMetadata {
  const lines = source.split(/\r?\n/);
  const headings: { line: number; text: string }[] = [];
  const skip = new Set<number>();
  const rawItems: { node: ListItem; parent?: number; list: number }[] = [];

  const markSkipped = (node: Nodes) => {
    for (let l = startLine(node); l <= endLine(node); l++) skip.add(l);
  };

  const walk = (node: Nodes, parentItem: number | undefined, listStart: number | undefined) => {
    switch (node.type) {
      case "heading":
        headings.push({ line: startLine(node), text: toString(node as Heading) });
        return;
      case "code":
      case "yaml":
      case "html":
      case "thematicBreak":
        markSkipped(node);
        return;
      case "list": {
        markSkipped(node);
        const start = listStart ?? startLine(node);
        for (const child of (node as List).children) walk(child, parentItem, start);
        return;
      }
      case "listItem": {
        const item = node as ListItem;
        rawItems.push({ node: item, parent: parentItem, list: listStart ?? startLine(node) });
        for (const child of item.children) walk(child, startLine(node), listStart);
        return;
      }
      default:
        if ("children" in node) {
          for (const child of node.children) walk(child as Nodes, parentItem, listStart);
        } else if ((node.type as string) === "math" || (node.type as string) === "toml") {
          markSkipped(node);
        }
    }
  };
  walk(tree, undefined, undefined);

  const sectionOf = (line: number): string | undefined => {
    let found: string | undefined;
    for (const heading of headings) {
      if (heading.line > line) break;
      found = heading.text;
    }
    return found;
  };

  // List items and tasks.
  const items = new Map<number, ListRecord & { fieldMap: FieldMap }>();
  for (const { node, parent, list } of rawItems) {
    const line = startLine(node);
    const firstLine = lines[line];
    if (firstLine === undefined) continue;
    const match = LIST_ITEM_REGEX.exec(firstLine);
    if (!match) continue;

    // An item's own lines stop where its first nested list starts.
    const nested = node.children.find((c) => c.type === "list");
    const ownEnd = Math.max(line, nested ? startLine(nested) - 1 : endLine(node));
    const textParts = [match[3] ?? "", ...lines.slice(line + 1, ownEnd + 1)].map((t) => t.trim());
    while (textParts.length > 1 && textParts[textParts.length - 1] === "") textParts.pop();
    const text = textParts.join("\n");
    const textNoNewline = textParts.join(" ");

    const checkbox = match[2];
    const status = checkbox && checkbox.length === 3 ? checkbox.charAt(1) : undefined;

    const fieldMap: FieldMap = new Map();
    for (const field of extractInlineFields(textNoNewline, true)) {
      addField(fieldMap, field.key, field.value);
    }
    if (status === undefined && fieldMap.size === 0) {
      const full = extractFullLineField(textNoNewline);
      if (full) addField(fieldMap, full.key, full.value);
    }

    const record: ListRecord & { fieldMap: FieldMap } = {
      line,
      lineCount: textParts.length,
      list,
      symbol: match[1]!,
      text,
      fieldMap,
    };
    if (parent !== undefined && parent !== line) record.parent = parent;
    if (status !== undefined) record.status = status;
    const section = sectionOf(line);
    if (section !== undefined) record.section = section;
    const blockId = BLOCK_ID_REGEX.exec(textNoNewline)?.[1];
    if (blockId) record.blockId = blockId;
    items.set(line, record);
  }

  // Page-level inline fields: paragraphs and headings, plus fields of non-task list items.
  const pageFields: FieldMap = new Map();
  if (opts.fields) {
    for (let index = 0; index < lines.length; index++) {
      if (skip.has(index)) continue;
      let line = lines[index]!;
      if (line.length > 32768 || !line.includes("::")) continue;
      line = line.trim();
      const inline = extractInlineFields(line);
      if (inline.length > 0) {
        for (const field of inline) addField(pageFields, field.key, field.value);
      } else {
        const full = extractFullLineField(line);
        if (full) addField(pageFields, full.key, full.value);
      }
    }
    for (const item of items.values()) {
      if (item.status === undefined) mergeFields(pageFields, item.fieldMap);
    }
  }

  const result: ExtractedMetadata = {};
  const fields = toRecord(pageFields);
  if (fields) result.fields = fields;
  if (opts.lists && items.size > 0) {
    result.lists = [...items.values()]
      .sort((a, b) => a.line - b.line)
      .map(({ fieldMap, ...record }) => {
        const itemFields = opts.fields ? toRecord(fieldMap) : undefined;
        return itemFields ? { ...record, fields: itemFields } : record;
      });
  }
  return result;
}

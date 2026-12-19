/**
 * Parsers for Dataview literals (dates, durations, links, inline values) and for query sources
 * (`#tag`, `"folder"`, `[[link]]`, `outgoing([[link]])`, `and`, `or`, `-`).
 *
 * Behaviour follows obsidian-dataview's parsimmon grammar (MIT, Copyright (c) 2021 Michael Brenan):
 * src/expression/parse.ts, src/data-import/markdown-file.ts, src/data-import/common.ts.
 */
import { DateTime, Duration } from "luxon";
import { Link, Values, type Literal } from "./value";
import { normalizeDuration } from "./normalize";

const DURATION_TYPES: Record<string, Duration> = {
  year: Duration.fromObject({ years: 1 }),
  years: Duration.fromObject({ years: 1 }),
  yr: Duration.fromObject({ years: 1 }),
  yrs: Duration.fromObject({ years: 1 }),
  month: Duration.fromObject({ months: 1 }),
  months: Duration.fromObject({ months: 1 }),
  mo: Duration.fromObject({ months: 1 }),
  mos: Duration.fromObject({ months: 1 }),
  week: Duration.fromObject({ weeks: 1 }),
  weeks: Duration.fromObject({ weeks: 1 }),
  wk: Duration.fromObject({ weeks: 1 }),
  wks: Duration.fromObject({ weeks: 1 }),
  w: Duration.fromObject({ weeks: 1 }),
  day: Duration.fromObject({ days: 1 }),
  days: Duration.fromObject({ days: 1 }),
  d: Duration.fromObject({ days: 1 }),
  hour: Duration.fromObject({ hours: 1 }),
  hours: Duration.fromObject({ hours: 1 }),
  hr: Duration.fromObject({ hours: 1 }),
  hrs: Duration.fromObject({ hours: 1 }),
  h: Duration.fromObject({ hours: 1 }),
  minute: Duration.fromObject({ minutes: 1 }),
  minutes: Duration.fromObject({ minutes: 1 }),
  min: Duration.fromObject({ minutes: 1 }),
  mins: Duration.fromObject({ minutes: 1 }),
  m: Duration.fromObject({ minutes: 1 }),
  second: Duration.fromObject({ seconds: 1 }),
  seconds: Duration.fromObject({ seconds: 1 }),
  sec: Duration.fromObject({ seconds: 1 }),
  secs: Duration.fromObject({ seconds: 1 }),
  s: Duration.fromObject({ seconds: 1 }),
};

export const DATE_SHORTHANDS: Record<string, () => DateTime> = {
  now: () => DateTime.local(),
  today: () => DateTime.local().startOf("day"),
  yesterday: () => DateTime.local().startOf("day").minus({ days: 1 }),
  tomorrow: () => DateTime.local().startOf("day").plus({ days: 1 }),
  sow: () => DateTime.local().startOf("week"),
  "start-of-week": () => DateTime.local().startOf("week"),
  eow: () => DateTime.local().endOf("week"),
  "end-of-week": () => DateTime.local().endOf("week"),
  soy: () => DateTime.local().startOf("year"),
  "start-of-year": () => DateTime.local().startOf("year"),
  eoy: () => DateTime.local().endOf("year"),
  "end-of-year": () => DateTime.local().endOf("year"),
  som: () => DateTime.local().startOf("month"),
  "start-of-month": () => DateTime.local().startOf("month"),
  eom: () => DateTime.local().endOf("month"),
  "end-of-month": () => DateTime.local().endOf("month"),
};

/** Matches like the grammar's `date` parser: each part is only tried once the previous one matched. */
const DATE_REGEX =
  /^(\d{4})-(\d{2})(?:-(\d{2})(?:T(\d{2})(?::(\d{2})(?::(\d{2})(?:\.(\d{3}))?(?:([+-]\d{1,2}(?::\d{2})?)|(Z)|\[([0-9A-Za-z+\-/_]+)\])?)?)?)?)?/;

/** Parse a date prefix of `text`; returns the date and how many characters it used. */
function parseDatePrefix(text: string): { value: DateTime; length: number } | undefined {
  const m = DATE_REGEX.exec(text);
  if (!m) return undefined;
  let dt = DateTime.fromObject({ year: Number(m[1]), month: Number(m[2]) });
  if (m[3] !== undefined) dt = dt.set({ day: Number(m[3]) });
  if (m[4] !== undefined) dt = dt.set({ hour: Number(m[4]) });
  if (m[5] !== undefined) dt = dt.set({ minute: Number(m[5]) });
  if (m[6] !== undefined) dt = dt.set({ second: Number(m[6]) });
  if (m[7] !== undefined) dt = dt.set({ millisecond: Number(m[7]) });
  if (m[8] !== undefined) dt = dt.setZone("UTC" + m[8], { keepLocalTime: true });
  else if (m[9] !== undefined) dt = dt.setZone("utc", { keepLocalTime: true });
  else if (m[10] !== undefined) dt = dt.setZone(m[10], { keepLocalTime: true });
  if (!dt.isValid) return undefined;
  return { value: dt, length: m[0].length };
}

/** A full `YYYY-MM[-DD[THH[:mm[:ss[.SSS][zone]]]]]` date, or undefined. */
export function parseDate(text: string): DateTime | undefined {
  const res = parseDatePrefix(text);
  return res && res.length === text.length ? res.value : undefined;
}

/** A date or a shorthand like `today`, `eom`. */
export function parseDatePlus(text: string): DateTime | undefined {
  const shorthand = DATE_SHORTHANDS[text.trim()];
  if (shorthand) return shorthand();
  return parseDate(text.trim());
}

const DURATION_UNITS = Object.keys(DURATION_TYPES).sort((a, b) => b.length - a.length);
const DURATION_PART = new RegExp(`(-?[0-9]+(?:\\.[0-9]+)?)\\s*(${DURATION_UNITS.join("|")})`, "y");
const DURATION_SEP = /\s*,\s*|\s*/y;

/** Parse a duration prefix like `4hr2min` or `1 day, 3 hours`. */
function parseDurationPrefix(text: string): { value: Duration; length: number } | undefined {
  let pos = 0;
  let total: Duration | undefined;
  let consumed = 0;
  for (;;) {
    DURATION_PART.lastIndex = pos;
    const m = DURATION_PART.exec(text);
    if (!m) break;
    const part = DURATION_TYPES[m[2]!]!.mapUnits((x) => x * Number.parseFloat(m[1]!));
    total = total ? total.plus(part) : part;
    pos = DURATION_PART.lastIndex;
    consumed = pos;
    DURATION_SEP.lastIndex = pos;
    DURATION_SEP.exec(text);
    pos = DURATION_SEP.lastIndex;
  }
  return total ? { value: total, length: consumed } : undefined;
}

export function parseDuration(text: string): Duration | undefined {
  const res = parseDurationPrefix(text);
  return res && res.length === text.length ? res.value : undefined;
}

/** Split on unescaped pipes in an inner link. */
function splitOnUnescapedPipe(link: string): [string, string | undefined] {
  let pipe = -1;
  while ((pipe = link.indexOf("|", pipe + 1)) >= 0) {
    if (pipe > 0 && link[pipe - 1] === "\\") continue;
    return [link.substring(0, pipe).replace(/\\\|/g, "|"), link.substring(pipe + 1)];
  }
  return [link.replace(/\\\|/g, "|"), undefined];
}

/** Parse the inside of `[[…]]` into a link (path, subpath and display). */
export function parseInnerLink(rawlink: string): Link {
  const [link, display] = splitOnUnescapedPipe(rawlink);
  return Link.infer(link, false, display);
}

const EMBED_LINK = /^(!?)\[\[([^[\]]*?)\]\]/u;

function parseEmbedLinkPrefix(text: string): { value: Link; length: number } | undefined {
  const m = EMBED_LINK.exec(text);
  if (!m) return undefined;
  const link = parseInnerLink(m[2]!);
  if (m[1]) link.embed = true;
  return { value: link, length: m[0].length };
}

/** A full `[[link]]` or `![[embed]]`. */
export function parseEmbedLink(text: string): Link | undefined {
  const res = parseEmbedLinkPrefix(text);
  return res && res.length === text.length ? res.value : undefined;
}

const TAG_CHARS = "[^\\u2000-\\u206F\\u2E00-\\u2E7F'!\"#$%&()*+,.:;<=>?@^`{|}~\\[\\]\\\\\\s]";
const TAG = new RegExp(`^#${TAG_CHARS}*`, "u");
const POTENTIAL_TAG = /#[^\s,;.:!?'"`()[\]{}]+/gu;

/** All tags in a piece of text (`#tag/sub`), with the '#'. */
export function extractTags(source: string): Set<string> {
  const result = new Set<string>();
  for (const match of source.matchAll(POTENTIAL_TAG)) {
    const parsed = TAG.exec(match[0]);
    if (parsed && parsed[0] === match[0]) result.add(parsed[0]);
  }
  return result;
}

/** All `[[wikilinks]]` (and embeds) in a piece of text. */
export function extractLinks(source: string): Link[] {
  const result: Link[] = [];
  for (const m of source.matchAll(/(!?)\[\[([^[\]]*?)\]\]/gu)) {
    const link = parseInnerLink(m[2]!);
    if (m[1]) link.embed = true;
    result.push(link);
  }
  return result;
}

type Atom = { value: Literal; length: number };

/** One inline-field atom at the start of `text` (grammar: `atomInlineField`). */
function parseAtomPrefix(text: string): Atom | undefined {
  const date = parseDatePrefix(text);
  if (date) return date;
  const dur = parseDurationPrefix(text);
  if (dur) return { value: normalizeDuration(dur.value), length: dur.length };

  if (text.startsWith('"')) {
    let out = "";
    for (let i = 1; i < text.length; i++) {
      const ch = text[i]!;
      if (ch === "\\" && i + 1 < text.length) {
        const next = text[++i]!;
        out += next === '"' || next === "\\" ? next : "\\" + next;
      } else if (ch === '"') {
        return { value: out, length: i + 1 };
      } else {
        out += ch;
      }
    }
  }

  const tag = TAG.exec(text);
  if (tag) return { value: tag[0], length: tag[0].length };
  const link = parseEmbedLinkPrefix(text);
  if (link) return link;
  const bool = /^(true|false|True|False)/.exec(text);
  if (bool) return { value: bool[1]!.toLowerCase() === "true", length: bool[0].length };
  const num = /^-?[0-9]+(\.[0-9]+)?/.exec(text);
  if (num) return { value: Number.parseFloat(num[0]), length: num[0].length };
  if (text.startsWith("null")) return { value: null, length: 4 };
  return undefined;
}

/**
 * Parse an inline field value: a single atom or a comma-separated list of atoms. Anything that
 * is not entirely made of atoms stays a string; empty values are null.
 */
export function parseInlineValue(value: string): Literal {
  if (value.trim() === "") return null;
  const first = parseAtomPrefix(value);
  if (!first) return value;
  if (first.length === value.length) return first.value;

  const list: Literal[] = [first.value];
  let pos = first.length;
  while (pos < value.length) {
    const sep = /^\s*,\s*/.exec(value.substring(pos));
    if (!sep) return value;
    const atom = parseAtomPrefix(value.substring(pos + sep[0].length));
    if (!atom) return value;
    list.push(atom.value);
    pos += sep[0].length + atom.length;
  }
  return list;
}

/** Convert raw frontmatter (or any plain JS value) into Dataview values. */
export function parseFrontmatter(value: any): Literal {
  if (value === null || value === undefined) return null;
  if (typeof value === "object") {
    if (Array.isArray(value)) return value.map((child) => parseFrontmatter(child));
    if (value instanceof Date) return DateTime.fromJSDate(value);
    if (Values.isDate(value) || Values.isDuration(value) || Values.isLink(value)) return value;
    const result: Record<string, Literal> = {};
    for (const key in value) result[key] = parseFrontmatter(value[key]);
    return result;
  }
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") {
    const date = parseDate(value);
    if (date) return date;
    const dur = parseDuration(value);
    if (dur) return dur;
    const link = parseEmbedLink(value);
    if (link) return link;
    return value;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Sources
// ---------------------------------------------------------------------------------------------

export type Source =
  | { type: "tag"; tag: string }
  | { type: "csv"; path: string }
  | { type: "folder"; folder: string }
  | { type: "link"; file: string; direction: "incoming" | "outgoing" }
  | { type: "empty" }
  | { type: "negate"; child: Source }
  | { type: "binaryop"; op: "&" | "|"; left: Source; right: Source };

/** Parse a query source such as `#tag and -"Archive"` or `[[Note]] or outgoing([[Other]])`. */
export function parseSource(input: string): Source {
  let pos = 0;
  const fail = (msg: string): never => {
    throw new Error(`${msg} at position ${pos} in '${input}'`);
  };
  const ws = () => {
    while (pos < input.length && /\s/.test(input[pos]!)) pos++;
  };

  const parseString = (): string => {
    if (input[pos] !== '"') fail("Expected a string");
    let out = "";
    for (pos++; pos < input.length; pos++) {
      const ch = input[pos]!;
      if (ch === "\\" && pos + 1 < input.length) {
        const next = input[++pos]!;
        out += next === '"' || next === "\\" ? next : "\\" + next;
      } else if (ch === '"') {
        pos++;
        return out;
      } else {
        out += ch;
      }
    }
    return fail("Unterminated string");
  };

  const parseLink = (): Link => {
    const m = /^\[\[([^[\]]*?)\]\]/u.exec(input.substring(pos));
    if (!m) fail("Expected a [[link]]");
    pos += m![0].length;
    return parseInnerLink(m![1]!);
  };

  const parseAtom = (): Source => {
    ws();
    const rest = input.substring(pos);
    if (rest.startsWith("(")) {
      pos++;
      const inner = parseExpr();
      ws();
      if (input[pos] !== ")") fail("Expected ')'");
      pos++;
      return inner;
    }
    if (rest.startsWith("-") || rest.startsWith("!")) {
      pos++;
      return { type: "negate", child: parseAtom() };
    }
    if (/^outgoing\(/.test(rest)) {
      pos += "outgoing(".length;
      ws();
      const link = parseLink();
      ws();
      if (input[pos] !== ")") fail("Expected ')'");
      pos++;
      return { type: "link", file: link.path, direction: "outgoing" };
    }
    if (rest.startsWith("[[")) {
      return { type: "link", file: parseLink().path, direction: "incoming" };
    }
    if (rest.startsWith('"')) return { type: "folder", folder: parseString() };
    if (rest.startsWith("#")) {
      const tag = TAG.exec(rest);
      pos += tag![0].length;
      return { type: "tag", tag: tag![0] };
    }
    if (/^csv\(/.test(rest)) {
      pos += "csv(".length;
      ws();
      const path = parseString();
      ws();
      if (input[pos] !== ")") fail("Expected ')'");
      pos++;
      return { type: "csv", path };
    }
    return fail("Expected a tag, folder, link, or csv");
  };

  const parseExpr = (): Source => {
    let left = parseAtom();
    for (;;) {
      ws();
      const m = /^(and|or|&|\|)/i.exec(input.substring(pos));
      if (!m) return left;
      pos += m[0].length;
      const op = m[1]!.toLowerCase() === "and" || m[1] === "&" ? "&" : "|";
      left = { type: "binaryop", op, left, right: parseAtom() };
    }
  };

  const result = parseExpr();
  ws();
  if (pos < input.length) fail("Unexpected input");
  return result;
}

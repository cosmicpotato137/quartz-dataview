/**
 * DQL's function library (`dateformat`, `contains`, `filter`, …), also exposed as `dv.func`.
 *
 * Ported from obsidian-dataview (MIT, Copyright (c) 2021 Michael Brenan):
 * src/expression/functions.ts. Functions check argument types, dispatch to the first matching
 * variant, and "vectorize" over arrays where Dataview does.
 */
import { DateTime } from "luxon";
import { DataArray } from "../data-array";
import { parseDate, parseDatePlus, parseDuration } from "../parse";
import { Link, Values, Widgets, type Literal, type LiteralType } from "../value";
import type { Context } from "./context";
import { Fields } from "./field";

export type FunctionImpl = (context: Context, ...rest: Literal[]) => Literal;
export type BoundFunctionImpl = (...args: Literal[]) => Literal;

type TypeOrAll = LiteralType | "*";

interface Variant {
  args: TypeOrAll[];
  varargs: boolean;
  impl: FunctionImpl;
}

/** Locale used by `dateformat` and `currencyformat` (the site's locale). */
let locale: string | undefined;
export function setFunctionLocale(value: string | undefined) {
  locale = value;
}
const currentLocale = () =>
  locale ?? (typeof navigator !== "undefined" ? navigator.language : undefined) ?? "en-US";

/** Data arrays (from DataviewJS) behave as plain arrays inside functions. */
const plain = (value: Literal): Literal =>
  DataArray.isDataArray(value) ? (value.array() as Literal[]) : value;

class FunctionBuilder {
  private variants: Variant[] = [];
  private vectorized: Record<number, number[]> = {};

  constructor(private readonly name: string) {}

  vararg(impl: FunctionImpl): this {
    this.variants.push({ args: [], varargs: true, impl });
    return this;
  }

  add1(arg: TypeOrAll, impl: (a: any, context: Context) => Literal): this {
    this.variants.push({ args: [arg], varargs: false, impl: (c, ...r) => impl(r[0], c) });
    return this;
  }

  add2(a1: TypeOrAll, a2: TypeOrAll, impl: (a: any, b: any, context: Context) => Literal): this {
    this.variants.push({ args: [a1, a2], varargs: false, impl: (c, ...r) => impl(r[0], r[1], c) });
    return this;
  }

  add3(
    a1: TypeOrAll,
    a2: TypeOrAll,
    a3: TypeOrAll,
    impl: (a: any, b: any, c: any, context: Context) => Literal,
  ): this {
    this.variants.push({
      args: [a1, a2, a3],
      varargs: false,
      impl: (c, ...r) => impl(r[0], r[1], r[2], c),
    });
    return this;
  }

  /** Calls with `numArgs` arguments map over arrays at `positions`. */
  vectorize(numArgs: number, positions: number[]): this {
    this.vectorized[numArgs] = positions;
    return this;
  }

  build(): FunctionImpl {
    const self: FunctionImpl = (context, ...rawArgs) => {
      const args = rawArgs.map(plain);
      const types: LiteralType[] = [];
      for (const arg of args) {
        const type = Values.typeOf(arg);
        if (!type) throw Error(`Unrecognized argument type for argument '${arg}'`);
        types.push(type);
      }

      const vectorized = this.vectorized[types.length];
      if (vectorized) {
        const positions = vectorized.filter((k) => types[k] === "array");
        if (positions.length > 0) {
          const minLength = positions
            .map((p) => (args[p] as Literal[]).length)
            .reduce((p, c) => Math.min(p, c));
          const result: Literal[] = [];
          for (let v = 0; v < minLength; v++) {
            const sub = args.map((arg, index) =>
              positions.includes(index) ? (arg as Literal[])[v]! : arg,
            );
            result.push(self(context, ...sub));
          }
          return result;
        }
      }

      outer: for (const variant of this.variants) {
        if (variant.varargs) return variant.impl(context, ...args);
        if (variant.args.length !== types.length) continue;
        for (let i = 0; i < variant.args.length; i++) {
          if (variant.args[i] !== "*" && variant.args[i] !== types[i]) continue outer;
        }
        return variant.impl(context, ...args);
      }

      throw Error(`No implementation of '${this.name}' found for arguments: ${types.join(", ")}`);
    };
    return self;
  }
}

const NUMBER_REGEX = /-?[0-9]+(\.[0-9]+)?/;

const escapeRegex = (str: string) => str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Approximation of the `remove-markdown` package Dataview uses for `display()`. */
function stripMarkdown(text: string): string {
  return text
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`{3}[^\n]*\n?([\s\S]*?)`{3}/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/(\*|_)(.*?)\1/g, "$2")
    .replace(/~~(.*?)~~/g, "$1")
    .replace(/==(.*?)==/g, "$1")
    .replace(/<[^>]+>/g, "");
}

/** Dataview's normalizeMarkdown: link text instead of `[[links]]`, no markdown formatting. */
function normalizeMarkdown(str: string): string {
  let interim = str.replace(/\[\[([^|]*?)\]\]/g, "$1");
  interim = interim.replace(/\[\[.*?\|(.*?)\]\]/, "$1");
  return stripMarkdown(interim);
}

/** cyrb53 (c) 2018 bryc (github.com/bryc), public domain: the hash behind `hash()`. */
function cyrb53(str: string, seed = 0): number {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/** `a <op> b` with the context's operator table. */
const binary = (context: Context, a: Literal, op: "<" | "=" | "+" | "*" | "/", b: Literal) =>
  context.evaluate(Fields.binaryOp(Fields.literal(a), op, Fields.literal(b))).orElseThrow();

const typeOf = new FunctionBuilder("type")
  .add1("array", () => "array")
  .add1("boolean", () => "boolean")
  .add1("date", () => "date")
  .add1("duration", () => "duration")
  .add1("function", () => "function")
  .add1("widget", () => "widget")
  .add1("link", () => "link")
  .add1("null", () => "null")
  .add1("number", () => "number")
  .add1("object", () => "object")
  .add1("string", () => "string")
  .add1("*", () => "unknown")
  .build();

const length = new FunctionBuilder("length")
  .add1("array", (a) => a.length)
  .add1("object", (a) => Object.keys(a).length)
  .add1("string", (a) => a.length)
  .add1("null", () => 0)
  .build();

const list: FunctionImpl = (_context, ...args) => args.map(plain);

const object: FunctionImpl = (_context, ...args) => {
  if (args.length % 2 !== 0) throw Error("object() requires an even number of arguments");
  const result: Record<string, Literal> = {};
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index];
    if (!Values.isString(key))
      throw Error("keys should be of type string for object(key1, value1, ...)");
    result[key] = args[index + 1]!;
  }
  return result;
};

const link: FunctionImpl = new FunctionBuilder("link")
  .add1("string", (a, c) => Link.file(c.linkHandler.normalize(a), false))
  .add1("link", (a) => a)
  .add1("null", () => null)
  .vectorize(1, [0])
  .add2("string", "string", (t, d, c) => Link.file(c.linkHandler.normalize(t), false, d))
  .add3("string", "string", "boolean", (t, d, e, c) => Link.file(c.linkHandler.normalize(t), e, d))
  .add2("link", "string", (t, d) => t.withDisplay(d))
  .add2("null", "*", () => null)
  .add2("*", "null", (t, _n, c) => link(c, t))
  .vectorize(2, [0, 1])
  .build();

const embed: FunctionImpl = new FunctionBuilder("embed")
  .add1("link", (l) => l.toEmbed())
  .vectorize(1, [0])
  .add2("link", "boolean", (l, e) => (e ? l.toEmbed() : l.fromEmbed()))
  .add1("null", () => null)
  .add2("null", "*", () => null)
  .add2("*", "null", () => null)
  .vectorize(2, [0, 1])
  .build();

const elink: FunctionImpl = new FunctionBuilder("elink")
  .add2("string", "string", (a, d) => Widgets.externalLink(a, d))
  .add2("string", "null", (s, _n, c) => elink(c, s, s))
  .add2("null", "*", () => null)
  .vectorize(2, [0])
  .add1("string", (a, c) => elink(c, a, a))
  .add1("null", () => null)
  .vectorize(1, [0])
  .build();

const date = new FunctionBuilder("date")
  .add1("string", (str) => parseDatePlus(str) ?? null)
  .add1("date", (d) => d)
  .add1("link", (l: Link, c) => {
    if (l.display) {
      const fromDisplay = parseDate(l.display);
      if (fromDisplay) return fromDisplay;
    }
    const fromPath = parseDate(l.path);
    if (fromPath) return fromPath;
    const resolved = c.linkHandler.resolve(l.path) as { file?: { day?: DateTime } } | null;
    return resolved?.file?.day ?? null;
  })
  .add2("string", "string", (d: string, f: string) => {
    if (f === "x" || f === "X") {
      const match = NUMBER_REGEX.exec(d);
      if (match) return DateTime.fromMillis(Number.parseInt(match[0]) * (f === "X" ? 1000 : 1));
      throw Error(`Not a number for format (${f}): ${d}`);
    }
    const parsed = DateTime.fromFormat(d, f);
    if (parsed.isValid) return parsed;
    throw Error(`Can't handle format (${f}) on date string (${d})`);
  })
  .add2("null", "string", () => null)
  .add1("null", () => null)
  .vectorize(1, [0])
  .build();

const dur = new FunctionBuilder("dur")
  .add1("string", (str: string) => parseDuration(str.trim()) ?? null)
  .add1("duration", (d) => d)
  .add1("null", (d) => d)
  .vectorize(1, [0])
  .build();

const dateformat = new FunctionBuilder("dateformat")
  .add2("date", "string", (d: DateTime, format: string) =>
    d.toFormat(format, { locale: currentLocale() }),
  )
  .add2("null", "string", () => null)
  .vectorize(2, [0])
  .build();

const durationformat = new FunctionBuilder("durationformat")
  .add2("duration", "string", (d, format) => d.toFormat(format))
  .add2("null", "string", () => null)
  .vectorize(2, [0])
  .build();

const localtime = new FunctionBuilder("localtime")
  .add1("date", (d) => d.toLocal())
  .add1("null", () => null)
  .vectorize(1, [0])
  .build();

const number = new FunctionBuilder("number")
  .add1("number", (a) => a)
  .add1("string", (str) => {
    const match = NUMBER_REGEX.exec(str);
    return match ? Number.parseFloat(match[0]) : null;
  })
  .add1("null", () => null)
  .vectorize(1, [0])
  .build();

const currencyformat = new FunctionBuilder("currencyformat")
  .add2("number", "string", (num, format) =>
    Intl.NumberFormat(currentLocale(), { style: "currency", currency: format }).format(num),
  )
  .add2("null", "string", () => null)
  .add1("number", (num) =>
    Intl.NumberFormat(currentLocale(), { style: "currency", currency: "USD" }).format(num),
  )
  .add1("null", () => null)
  .vectorize(2, [0])
  .build();

const string = new FunctionBuilder("string")
  .add1("*", (a, ctx) => Values.toString(a, ctx.settings))
  .build();

const round = new FunctionBuilder("round")
  .add1("number", (n) => Math.round(n))
  .add1("null", () => null)
  .vectorize(1, [0])
  .add2("number", "number", (n: number, p: number) =>
    p <= 0 ? Math.round(n) : parseFloat(n.toFixed(p)),
  )
  .add2("number", "null", (n) => Math.round(n))
  .add2("null", "*", () => null)
  .vectorize(2, [0])
  .build();

const unaryNumber = (name: string, f: (n: number) => number) =>
  new FunctionBuilder(name)
    .add1("number", f)
    .add1("null", () => null)
    .vectorize(1, [0])
    .build();

const min: FunctionImpl = new FunctionBuilder("min")
  .add2("*", "null", (a) => a)
  .add2("null", "*", (_n, a) => a)
  .add2("*", "*", (a, b, ctx) =>
    Values.compareValue(a, b, ctx.linkHandler.normalize) <= 0 ? a : b,
  )
  .add1("array", (a, ctx) => min(ctx, ...a))
  .vararg((ctx, ...args) => (args.length === 0 ? null : args.reduce((p, c) => min(ctx, p, c))))
  .build();

const max: FunctionImpl = new FunctionBuilder("max")
  .add2("*", "null", (a) => a)
  .add2("null", "*", (_n, a) => a)
  .add2("*", "*", (a, b, ctx) => (Values.compareValue(a, b, ctx.linkHandler.normalize) > 0 ? a : b))
  .add1("array", (a, ctx) => max(ctx, ...a))
  .vararg((ctx, ...args) => (args.length === 0 ? null : args.reduce((p, c) => max(ctx, p, c))))
  .build();

const extremeBy = (name: string, better: (cmp: number) => boolean): FunctionImpl =>
  new FunctionBuilder(name)
    .add2("array", "function", (arr: Literal[], func, ctx) => {
      if (arr.length === 0) return null;
      const values = arr.map((v) => ({ value: v, mapped: func(ctx, v) }));
      const filtered = values.filter((v) => !Values.isNull(v.mapped));
      if (filtered.length === 0) return arr[0]!;
      return filtered.reduce((p, c) =>
        better(Values.compareValue(p.mapped, c.mapped, ctx.linkHandler.normalize)) ? p : c,
      ).value;
    })
    .add2("null", "function", () => null)
    .build();

const striptime = new FunctionBuilder("striptime")
  .add1("date", (d: DateTime) => DateTime.fromObject({ year: d.year, month: d.month, day: d.day }))
  .add1("null", () => null)
  .vectorize(1, [0])
  .build();

const equalTo = (context: Context, a: Literal, b: Literal) => binary(context, a, "=", b);

const contains: FunctionImpl = new FunctionBuilder("contains")
  .add2("array", "*", (l: Literal[], elem, context) => l.some((e) => contains(context, e, elem)))
  .add2("string", "string", (haystack: string, needle: string) => haystack.includes(needle))
  .add2("object", "string", (obj, key) => key in obj)
  .add2("*", "*", (a, b, context) => equalTo(context, a, b))
  .vectorize(2, [1])
  .build();

const icontains: FunctionImpl = new FunctionBuilder("icontains")
  .add2("array", "*", (l: Literal[], elem, context) => l.some((e) => icontains(context, e, elem)))
  .add2("string", "string", (haystack: string, needle: string) =>
    haystack.toLocaleLowerCase().includes(needle.toLocaleLowerCase()),
  )
  .add2("object", "string", (obj, key) => key in obj)
  .add2("*", "*", (a, b, context) => equalTo(context, a, b))
  .vectorize(2, [1])
  .build();

const econtains: FunctionImpl = new FunctionBuilder("econtains")
  .add2("array", "*", (l: Literal[], elem, context) => l.some((e) => equalTo(context, elem, e)))
  .add2("string", "string", (haystack: string, needle: string) => haystack.includes(needle))
  .add2("object", "string", (obj, key) => key in obj)
  .add2("*", "*", (a, b, context) => equalTo(context, a, b))
  .vectorize(2, [1])
  .build();

const containsword: FunctionImpl = new FunctionBuilder("containsword")
  .add2(
    "string",
    "string",
    (hay: string, needle: string) =>
      !!hay.match(new RegExp(".*\\b" + escapeRegex(needle) + "\\b.*", "i")),
  )
  .add2("null", "*", () => null)
  .add2("*", "null", () => null)
  .vectorize(2, [0, 1])
  .build();

const extract: FunctionImpl = (context, ...rawArgs) => {
  const args = rawArgs.map(plain);
  if (args.length === 0) return "extract(object, key1, ...) requires at least 1 argument";
  const target = args[0]!;
  if (Values.isArray(target)) return target.map((v) => extract(context, v, ...args.slice(1)));
  const result: Record<string, Literal> = {};
  for (let index = 1; index < args.length; index++) {
    const key = args[index];
    if (!Values.isString(key))
      throw Error("extract(object, key1, ...) must be called with string keys");
    result[key] = context
      .evaluate(Fields.index(Fields.literal(target), Fields.literal(key)))
      .orElseThrow();
  }
  return result;
};

const reverse = new FunctionBuilder("reverse")
  .add1("array", (l: Literal[]) => [...l].reverse())
  .add1("string", (l: string) => {
    let result = "";
    for (let c = 0; c < l.length; c++) result += l[l.length - c - 1];
    return result;
  })
  .add1("*", (e) => e)
  .build();

const sort: FunctionImpl = new FunctionBuilder("sort")
  .add1("array", (l, context) => sort(context, l, (_ctx: Context, a: Literal) => a))
  .add2("array", "function", (l: Literal[], key, context) => {
    const result = ([] as Literal[]).concat(l);
    result.sort((a, b) => {
      const akey = key(context, a);
      const bkey = key(context, b);
      if (Values.isTruthy(binary(context, akey, "<", bkey))) return -1;
      if (Values.isTruthy(binary(context, akey, "=", bkey))) return 0;
      return 1;
    });
    return result;
  })
  .add1("*", (e) => e)
  .build();

const regextest = new FunctionBuilder("regextest")
  .add2("string", "string", (pattern: string, field: string) => RegExp(pattern).test(field))
  .add2("null", "*", () => false)
  .add2("*", "null", () => false)
  .vectorize(2, [0, 1])
  .build();

const regexmatch = new FunctionBuilder("regexmatch")
  .add2("string", "string", (pattern: string, field: string) => {
    if (!pattern.startsWith("^") && !pattern.endsWith("$")) pattern = "^" + pattern + "$";
    return !!field.match(pattern);
  })
  .add2("null", "*", () => false)
  .add2("*", "null", () => false)
  .vectorize(2, [0, 1])
  .build();

const regexreplace = new FunctionBuilder("regexreplace")
  .add3("string", "string", "string", (field: string, pat: string, rep: string) => {
    let reg: RegExp;
    try {
      reg = new RegExp(pat, "g");
    } catch {
      throw Error(`Invalid regexp '${pat}' in regexreplace`);
    }
    return field.replace(reg, rep);
  })
  .add3("null", "*", "*", () => null)
  .add3("*", "null", "*", () => null)
  .add3("*", "*", "null", () => null)
  .vectorize(3, [0, 1, 2])
  .build();

const stringCase = (name: string, f: (s: string) => string) =>
  new FunctionBuilder(name)
    .add1("string", f)
    .add1("null", () => null)
    .vectorize(1, [0])
    .build();

const replace = new FunctionBuilder("replace")
  .add3("string", "string", "string", (str: string, pat: string, repr: string) =>
    str.split(pat).join(repr),
  )
  .add3("null", "*", "*", () => null)
  .add3("*", "null", "*", () => null)
  .add3("*", "*", "null", () => null)
  .vectorize(3, [0, 1, 2])
  .build();

const splitImpl = (str: string, delim: string, limit?: number): string[] =>
  str.split(new RegExp(delim), limit).map((s) => s || "");

const split: FunctionImpl = new FunctionBuilder("split")
  .add2("string", "string", (s, splitter) => splitImpl(s, splitter))
  .add3("string", "string", "number", (s, splitter, limit) => splitImpl(s, splitter, limit))
  .add2("null", "*", () => null)
  .add2("*", "null", () => null)
  .add3("*", "*", "null", () => null)
  .add3("*", "null", "*", () => null)
  .add3("null", "*", "*", () => null)
  .build();

const stringTest = (name: string, f: (a: string, b: string) => boolean) =>
  new FunctionBuilder(name)
    .add2("string", "string", f)
    .add2("null", "*", () => null)
    .add2("*", "null", () => null)
    .vectorize(2, [0, 1])
    .build();

const pad = (name: string, f: (s: string, len: number, padding: string) => string) =>
  new FunctionBuilder(name)
    .add2("string", "number", (s, len) => f(s, len, " "))
    .add3("string", "number", "string", f)
    .add2("null", "*", () => null)
    .add2("*", "null", () => null)
    .add3("null", "*", "*", () => null)
    .add3("*", "null", "*", () => null)
    .add3("*", "*", "null", () => null)
    .vectorize(2, [0, 1])
    .vectorize(3, [0, 1, 2])
    .build();

const substring: FunctionImpl = new FunctionBuilder("substring")
  .add2("string", "number", (s: string, start: number) => s.substring(start))
  .add3("string", "number", "number", (s: string, start: number, end: number) =>
    s.substring(start, end),
  )
  .add2("null", "*", () => null)
  .add2("*", "null", () => null)
  .add3("null", "*", "*", () => null)
  .add3("*", "null", "*", () => null)
  .add3("*", "*", "null", () => null)
  .vectorize(2, [0, 1])
  .vectorize(3, [0, 1, 2])
  .build();

const truncate: FunctionImpl = new FunctionBuilder("truncate")
  .add3("string", "number", "string", (s: string, len: number, suffix: string) =>
    s.length > len - suffix.length ? s.substring(0, Math.max(0, len - suffix.length)) + suffix : s,
  )
  .add2("string", "number", (s, len, ctx) => truncate(ctx, s, len, "..."))
  .add2("null", "*", () => null)
  .add2("*", "null", () => null)
  .add3("null", "*", "*", () => null)
  .add3("*", "null", "*", () => null)
  .add3("*", "*", "null", () => null)
  .vectorize(2, [0, 1])
  .vectorize(3, [0, 1, 2])
  .build();

const fdefault = new FunctionBuilder("default")
  .add2("*", "*", (v, bk) => (Values.isNull(v) ? bk : v))
  .vectorize(2, [0, 1])
  .build();

const ldefault = new FunctionBuilder("ldefault")
  .add2("*", "*", (v, bk) => (Values.isNull(v) ? bk : v))
  .build();

const display: FunctionImpl = new FunctionBuilder("display")
  .add1("null", () => "")
  .add1("array", (a: Literal[], ctx) => a.map((e) => display(ctx, e)).join(", "))
  .add1("string", (str: string) => normalizeMarkdown(str))
  .add1("link", (a: Link, ctx) =>
    a.display
      ? display(ctx, a.display)
      : Values.toString(a, ctx.settings).replace(/\[\[.*\|(.*)\]\]/, "$1"),
  )
  .add1("*", (a, ctx) => Values.toString(a, ctx.settings))
  .build();

const choice = new FunctionBuilder("choice")
  .add3("*", "*", "*", (b, left, right) => (Values.isTruthy(b) ? left : right))
  .vectorize(3, [0])
  .build();

const hash = new FunctionBuilder("hash")
  .add2("string", "number", (seed, variant) => cyrb53(seed, variant))
  .add2("string", "string", (seed, text) => cyrb53(seed + text))
  .add3("string", "string", "number", (seed, text, variant) => cyrb53(seed + text, variant))
  .build();

const reduce: FunctionImpl = new FunctionBuilder("reduce")
  .add2("array", "string", (lis: Literal[], op: string, context) => {
    if (lis.length === 0) return null;
    if (!["+", "-", "*", "/", "&", "|"].includes(op))
      throw Error("reduce(array, op) supports '+', '-', '/', '*', '&', and '|'");
    let value: Literal = lis[0] ?? null;
    for (let index = 1; index < lis.length; index++) {
      value = context
        .evaluate(Fields.binaryOp(Fields.literal(value), op as "+", Fields.literal(lis[index]!)))
        .orElseThrow();
    }
    return value;
  })
  .add2("array", "function", (lis: Literal[], op, context) => {
    if (lis.length === 0) return null;
    let value = lis[0]!;
    for (let index = 1; index < lis.length; index++) {
      if (Values.isNull(lis[index])) continue;
      value = op(context, value, lis[index]);
    }
    return value;
  })
  .add2("null", "*", () => null)
  .add2("*", "null", () => null)
  .vectorize(2, [1])
  .build();

const sum = new FunctionBuilder("sum")
  .add1("array", (arr, c) => reduce(c, arr, "+"))
  .add1("*", (e) => e)
  .build();

const average = new FunctionBuilder("average")
  .add1("array", (array: Literal[], context) => {
    if (array.length === 0) return null;
    const add = sum(context, array);
    if (add === null || add === undefined) return null;
    return binary(context, add, "/", array.length);
  })
  .add1("*", (e) => e)
  .build();

const product = new FunctionBuilder("product")
  .add1("array", (arr, c) => reduce(c, arr, "*"))
  .add1("*", (e) => e)
  .build();

const join: FunctionImpl = new FunctionBuilder("join")
  .add2("array", "string", (arr: Literal[], sep: string, ctx) =>
    arr.map((e) => Values.toString(e, ctx.settings)).join(sep),
  )
  .add2("array", "null", (arr, _s, context) => join(context, arr, ", "))
  .add2("*", "string", (elem, _sep, ctx) => Values.toString(elem, ctx.settings))
  .add1("array", (arr, context) => join(context, arr, ", "))
  .add1("*", (e, ctx) => Values.toString(e, ctx.settings))
  .vectorize(2, [1])
  .build();

const truthy = (name: string, test: (values: Literal[], f: (v: Literal) => boolean) => boolean) =>
  new FunctionBuilder(name)
    .add1("array", (arr: Literal[]) => test(arr, Values.isTruthy))
    .add2("array", "function", (arr: Literal[], f, ctx) =>
      test(arr, (v) => Values.isTruthy(f(ctx, v))),
    )
    .vararg((_ctx, ...args) => test(args, Values.isTruthy))
    .build();

const filter = new FunctionBuilder("filter")
  .add2("array", "function", (arr: Literal[], f, ctx) =>
    arr.filter((v) => Values.isTruthy(f(ctx, v))),
  )
  .add2("null", "*", () => null)
  .build();

const unique = new FunctionBuilder("unique")
  .add1("array", (arr, ctx) => DataArray.wrap(arr, ctx.settings).distinct().array() as Literal[])
  .add1("null", () => null)
  .build();

const map = new FunctionBuilder("map")
  .add2("array", "function", (arr: Literal[], f, ctx) => arr.map((v) => f(ctx, v)))
  .add2("null", "*", () => null)
  .build();

const nonnull = new FunctionBuilder("nonnull")
  .add1("array", (arr: Literal[]) => arr.filter((v) => Values.typeOf(v) !== "null"))
  .vararg((_ctx, ...args) => args.filter((v) => Values.typeOf(v) !== "null"))
  .build();

const meta: FunctionImpl = new FunctionBuilder("meta")
  .add1("link", (l: Link) => ({
    display: l.display ?? null,
    embed: l.embed,
    path: l.path,
    subpath: l.subpath ?? null,
    type: l.type,
  }))
  .build();

const flat = new FunctionBuilder("flat")
  .add1("array", (a: any[]) => a.flat() as Literal[])
  .add2("array", "number", (a: any[], n: number) => a.flat(n) as Literal[])
  .add1("null", () => null)
  .build();

const slice = new FunctionBuilder("slice")
  .add1("array", (a: Literal[]) => a.slice())
  .add2("array", "number", (a: Literal[], start: number) => a.slice(start))
  .add3("array", "number", "number", (a: Literal[], start: number, end: number) =>
    a.slice(start, end),
  )
  .add1("null", () => null)
  .build();

const firstvalue = new FunctionBuilder("firstvalue")
  .add1("array", (a: Literal[]) => a.find((v) => Values.typeOf(v) !== "null") ?? null)
  .add1("null", () => null)
  .build();

/** Every DQL function, by name. */
export const DEFAULT_FUNCTIONS: Record<string, FunctionImpl> = {
  // Constructors
  object,
  list,
  array: list,
  date,
  dur,
  number,
  string,
  link,
  embed,
  elink,
  typeof: typeOf,

  // Numeric operations
  round,
  trunc: unaryNumber("trunc", Math.trunc),
  floor: unaryNumber("floor", Math.floor),
  ceil: unaryNumber("ceil", Math.ceil),
  min,
  max,
  sum,
  product,
  average,
  minby: extremeBy("minby", (cmp) => cmp <= 0),
  maxby: extremeBy("maxby", (cmp) => cmp > 0),

  // Objects, arrays and strings
  contains,
  icontains,
  econtains,
  containsword,
  extract,
  sort,
  reverse,
  length,
  nonnull,
  firstvalue,
  all: truthy("all", (values, f) => values.every(f)),
  any: truthy("any", (values, f) => values.some(f)),
  none: truthy("none", (values, f) => !values.some(f)),
  join,
  filter,
  map,
  flat,
  slice,
  unique,
  reduce,

  // Strings
  regextest,
  regexmatch,
  regexreplace,
  replace,
  lower: stringCase("lower", (s) => s.toLocaleLowerCase()),
  upper: stringCase("upper", (s) => s.toLocaleUpperCase()),
  split,
  startswith: stringTest("startswith", (s, start) => s.startsWith(start)),
  endswith: stringTest("endswith", (s, end) => s.endsWith(end)),
  padleft: pad("padleft", (s, len, padding) => s.padStart(len, padding)),
  padright: pad("padright", (s, len, padding) => s.padEnd(len, padding)),
  substring,
  truncate,

  // Utilities
  default: fdefault,
  ldefault,
  display,
  choice,
  striptime,
  dateformat,
  durationformat,
  currencyformat,
  localtime,
  hash,
  meta,
};

/** Bind every function to a context, for `dv.func`. */
export function bindFunctions(context: Context): Record<string, BoundFunctionImpl> {
  const result: Record<string, BoundFunctionImpl> = {};
  for (const [name, func] of Object.entries(DEFAULT_FUNCTIONS)) {
    result[name] = (...args: Literal[]) => func(context, ...args);
  }
  return result;
}

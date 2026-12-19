/**
 * A subset of Dataview's query functions for `dv.func.*`. Unsupported names throw a clear error.
 * Semantics follow obsidian-dataview's src/expression/functions.ts (MIT).
 */
import { DateTime, Duration } from "luxon";
import { DataArray } from "./data-array";
import { stripTime } from "./normalize";
import { parseDatePlus, parseDuration } from "./parse";
import { Link, Values, type Literal } from "./value";
import type { Vault } from "./vault";

const list = (value: any): any[] =>
  Values.isNull(value) ? [] : Values.isArray(value) ? Array.from(value as any[]) : [value];

const str = (value: any) => (Values.isNull(value) ? "" : Values.toString(value));

export function createFunctions(
  vault: Vault,
  origin: string,
): Record<string, (...args: any[]) => any> {
  const date = (value: any, format?: string): DateTime | null => {
    if (Values.isNull(value)) return null;
    if (Values.isDate(value)) return value;
    if (value instanceof Date) return DateTime.fromJSDate(value);
    if (Values.isLink(value)) {
      const page = vault.page(value, origin);
      return (page?.file?.day as DateTime | undefined) ?? null;
    }
    if (Values.isString(value)) {
      if (format) {
        const parsed = DateTime.fromFormat(value, format);
        return parsed.isValid ? parsed : null;
      }
      return parseDatePlus(value) ?? null;
    }
    return null;
  };

  const dur = (value: any): Duration | null => {
    if (Values.isDuration(value)) return value;
    if (Values.isString(value)) return parseDuration(value.trim()) ?? null;
    return null;
  };

  const contains = (haystack: any, needle: any, insensitive: boolean, exact: boolean): boolean => {
    if (Values.isString(haystack)) {
      const h = insensitive ? haystack.toLocaleLowerCase() : haystack;
      const n = insensitive ? str(needle).toLocaleLowerCase() : str(needle);
      return h.includes(n);
    }
    if (Values.isArray(haystack)) {
      return list(haystack).some((item) =>
        exact || !Values.isString(item) || !Values.isString(needle)
          ? Values.compareValue(item, needle) === 0
          : contains(item, needle, insensitive, exact),
      );
    }
    if (Values.isObject(haystack)) return Object.keys(haystack).includes(str(needle));
    if (Values.isLink(haystack)) return haystack.path.includes(str(needle));
    return false;
  };

  const fns: Record<string, (...args: any[]) => any> = {
    date,
    dur,
    number: (value: any) => {
      if (Values.isNumber(value)) return value;
      const m = /-?[0-9]+(\.[0-9]+)?/.exec(str(value));
      return m ? Number.parseFloat(m[0]) : null;
    },
    string: (value: any) => Values.toString(value),
    link: (path: any, display?: string) => {
      if (Values.isLink(path)) return display ? path.withDisplay(display) : path;
      if (!Values.isString(path)) return null;
      const resolved = vault.resolve(path, origin) ?? path;
      return Link.file(resolved, false, display);
    },
    embed: (link: any, embed = true) =>
      Values.isLink(link) ? (embed ? link.toEmbed() : link.fromEmbed()) : null,
    typeof: (value: any) => Values.typeOf(value),
    length: (value: any) =>
      Values.isNull(value)
        ? 0
        : Values.isObject(value)
          ? Object.keys(value).length
          : (value.length ?? 0),
    contains: (h: any, n: any) => contains(h, n, false, false),
    icontains: (h: any, n: any) => contains(h, n, true, false),
    econtains: (h: any, n: any) => contains(h, n, false, true),
    containsword: (h: any, n: any) =>
      new RegExp(`\\b${str(n).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(str(h)),
    lower: (value: any) => str(value).toLocaleLowerCase(),
    upper: (value: any) => str(value).toLocaleUpperCase(),
    default: (value: any, fallback: any) => (Values.isNull(value) ? fallback : value),
    choice: (cond: any, a: any, b: any) => (Values.isTruthy(cond) ? a : b),
    round: (value: number, digits = 0) =>
      Number(Math.round(Number(value + "e" + digits)) + "e-" + digits),
    floor: (value: number) => Math.floor(value),
    ceil: (value: number) => Math.ceil(value),
    min: (...args: any[]) => {
      const values = args.length === 1 ? list(args[0]) : args;
      return values.reduce((a, b) => (Values.compareValue(a, b) <= 0 ? a : b), values[0] ?? null);
    },
    max: (...args: any[]) => {
      const values = args.length === 1 ? list(args[0]) : args;
      return values.reduce((a, b) => (Values.compareValue(a, b) >= 0 ? a : b), values[0] ?? null);
    },
    sum: (values: any) => list(values).reduce((a, b) => a + b, 0),
    average: (values: any) => {
      const items = list(values);
      return items.length ? items.reduce((a, b) => a + b, 0) / items.length : null;
    },
    reverse: (value: any) =>
      Values.isString(value) ? [...value].reverse().join("") : list(value).reverse(),
    sort: (value: any) => list(value).sort(Values.compareValue),
    unique: (value: any) => DataArray.wrap(list(value)).distinct().array(),
    flat: (value: any, depth = 1) => list(value).flat(depth),
    nonnull: (value: any) => list(value).filter((v) => !Values.isNull(v)),
    join: (value: any, sep = ", ") => list(value).map(str).join(sep),
    split: (value: any, sep: string, limit?: number) => str(value).split(new RegExp(sep), limit),
    replace: (value: any, pattern: string, replacement: string) =>
      str(value).split(pattern).join(replacement),
    regextest: (pattern: string, value: any) => new RegExp(pattern).test(str(value)),
    regexmatch: (pattern: string, value: any) => new RegExp(`^(?:${pattern})$`).test(str(value)),
    regexreplace: (value: any, pattern: string, replacement: string) =>
      str(value).replace(new RegExp(pattern, "g"), replacement),
    startswith: (value: any, prefix: string) => str(value).startsWith(prefix),
    endswith: (value: any, suffix: string) => str(value).endsWith(suffix),
    padleft: (value: any, length: number, padding = " ") => str(value).padStart(length, padding),
    padright: (value: any, length: number, padding = " ") => str(value).padEnd(length, padding),
    substring: (value: any, start: number, end?: number) => str(value).substring(start, end),
    truncate: (value: any, length: number, suffix = "...") => {
      const s = str(value);
      return s.length > length ? s.substring(0, Math.max(0, length - suffix.length)) + suffix : s;
    },
    striptime: (value: any) => (Values.isDate(value) ? stripTime(value) : null),
    dateformat: (value: any, format: string) =>
      Values.isDate(value) ? value.toFormat(format) : null,
    durationformat: (value: any, format: string) =>
      Values.isDuration(value) ? value.toFormat(format) : null,
    localtime: (value: any) => (Values.isDate(value) ? value.toLocal() : null),
    list: (...args: any[]) => args,
    array: (...args: any[]) => args,
    object: (...args: any[]) => {
      const result: Record<string, Literal> = {};
      for (let i = 0; i + 1 < args.length; i += 2) result[str(args[i])] = args[i + 1];
      return result;
    },
    meta: (link: any) =>
      Values.isLink(link)
        ? {
            display: link.display ?? null,
            embed: link.embed,
            path: link.path,
            subpath: link.subpath ?? null,
            type: link.type,
          }
        : null,
    any: (...args: any[]) => (args.length === 1 ? list(args[0]) : args).some(Values.isTruthy),
    all: (...args: any[]) => (args.length === 1 ? list(args[0]) : args).every(Values.isTruthy),
    none: (...args: any[]) => !(args.length === 1 ? list(args[0]) : args).some(Values.isTruthy),
    filter: (value: any, f: (v: any) => any) => list(value).filter(f),
    map: (value: any, f: (v: any) => any) => list(value).map(f),
  };

  return new Proxy(fns, {
    get(target, prop) {
      if (typeof prop === "symbol" || prop in target || prop === "then" || prop === "toJSON") {
        return target[prop as string];
      }
      throw new Error(`dv.func.${prop} is not available in quartz-dataview`);
    },
  });
}

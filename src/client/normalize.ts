/**
 * Path, date and name helpers.
 *
 * Ported from obsidian-dataview (MIT, Copyright (c) 2021 Michael Brenan): src/util/normalize.ts.
 * The parsimmon-based canonicalizers are rewritten as regular expressions.
 */
import { DateTime, Duration } from "luxon";
import type { QuerySettings } from "../shared/types";

export function normalizeDuration(dur: Duration): Duration {
  if (dur === undefined || dur === null) return dur;
  return dur.shiftToAll().normalize();
}

export function stripTime(dt: DateTime): DateTime {
  if (dt === null || dt === undefined) return dt;
  return DateTime.fromObject({ year: dt.year, month: dt.month, day: dt.day });
}

/** Try to extract a YYYY-MM-DD or YYYYMMDD date from a string. */
export function extractDate(str: string): DateTime | undefined {
  let match = /(\d{4})-(\d{2})-(\d{2})/.exec(str);
  if (!match) match = /(\d{4})(\d{2})(\d{2})/.exec(str);
  if (match) {
    const dt = DateTime.fromObject({
      year: Number.parseInt(match[1]!),
      month: Number.parseInt(match[2]!),
      day: Number.parseInt(match[3]!),
    });
    return dt.isValid ? dt : undefined;
  }
  return undefined;
}

export function getParentFolder(path: string): string {
  return path.split("/").slice(0, -1).join("/");
}

export function getFileName(path: string): string {
  return path.includes("/") ? path.substring(path.lastIndexOf("/") + 1) : path;
}

export function getFileTitle(path: string): string {
  if (path.includes("/")) path = path.substring(path.lastIndexOf("/") + 1);
  if (path.endsWith(".md")) path = path.substring(0, path.length - 3);
  return path;
}

/** A tag with its leading '#'. */
export const hashTag = (tag: string) => (tag.startsWith("#") ? tag : "#" + tag);

export function getExtension(path: string): string {
  const name = getFileName(path);
  if (!name.includes(".")) return "";
  return name.substring(name.lastIndexOf(".") + 1);
}

/** `#hello/i/am` → [`#hello/i/am`, `#hello/i`, `#hello`]. */
export function extractSubtags(tag: string): string[] {
  const result = [tag];
  while (tag.includes("/")) {
    tag = tag.substring(0, tag.lastIndexOf("/"));
    result.push(tag);
  }
  return result;
}

export const EMOJI = "\\p{Extended_Pictographic}(?:\\uFE0F|\\u200D\\p{Extended_Pictographic})*";
/** Emoji, word characters, whitespace or anything else (`matchAll` copies it per call). */
const NAME_PARTS = new RegExp(`(${EMOJI})|([0-9\\p{L}_-]+)|(\\s+)|.`, "gsu");

/** Convert an arbitrary variable name into something JS/query friendly ("Due Date" → "due-date"). */
export function canonicalizeVarName(name: string): string {
  let out = "";
  for (const m of name.matchAll(NAME_PARTS)) {
    if (m[1]) out += m[1];
    else if (m[2]) out += m[2].toLocaleLowerCase();
    else if (m[3]) out += "-";
  }
  return out;
}

/** Normalise header text the way Obsidian does for links. */
export function normalizeHeaderForLink(header: string): string {
  let out = "";
  for (const m of header.matchAll(NAME_PARTS)) {
    if (m[1]) out += m[1];
    else if (m[2]) out += m[2];
    else out += " ";
  }
  return out.split(/\s+/).join(" ").trim();
}

export function renderMinimalDate(time: DateTime, settings: QuerySettings, locale: string): string {
  if (time.second === 0 && time.minute === 0 && time.hour === 0) {
    return time.toLocal().toFormat(settings.defaultDateFormat, { locale });
  }
  return time.toLocal().toFormat(settings.defaultDateTimeFormat, { locale });
}

export function renderMinimalDuration(dur: Duration): string {
  dur = normalizeDuration(dur);
  dur = Duration.fromObject(
    Object.fromEntries(Object.entries(dur.toObject()).filter(([, quantity]) => quantity !== 0)),
  );
  return dur.toHuman();
}

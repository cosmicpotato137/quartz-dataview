/**
 * Dataview's value model: links, widgets, type checks and the total ordering used for sorting.
 *
 * Ported from obsidian-dataview (MIT, Copyright (c) 2021 Michael Brenan):
 * src/data-model/value.ts.
 */
import { DateTime, Duration } from "luxon";
import { DEFAULT_QUERY_SETTINGS, type QuerySettings } from "../shared/types";
import { getFileTitle, normalizeHeaderForLink, renderMinimalDuration } from "./normalize";

export type DataObject = { [key: string]: Literal };
export type Literal =
  | boolean
  | number
  | string
  | DateTime
  | Duration
  | Link
  | Array<Literal>
  | DataObject
  | ((...args: any[]) => any)
  | null
  | HTMLElement
  | Widget;

export type LiteralType =
  | "boolean"
  | "number"
  | "string"
  | "date"
  | "duration"
  | "link"
  | "array"
  | "object"
  | "function"
  | "null"
  | "html"
  | "widget";

export type WrappedLiteral = { type: LiteralType; value: any };

/** Settings used when values are turned into strings; replaced by the runtime on start. */
export const settings: QuerySettings = { ...DEFAULT_QUERY_SETTINGS };

export class Link {
  /** The file path this link points to. */
  public path!: string;
  /** The display name associated with the link. */
  public display?: string;
  /** The block ID or header this link points to within a file, if relevant. */
  public subpath?: string;
  /** Is this link an embedded link (!)? */
  public embed!: boolean;
  /** The type of this link, which determines what 'subpath' refers to, if anything. */
  public type!: "file" | "header" | "block";

  public static file(path: string, embed = false, display?: string): Link {
    return new Link({ path, embed, display, subpath: undefined, type: "file" });
  }

  public static infer(linkpath: string, embed = false, display?: string): Link {
    if (linkpath.includes("#^")) {
      const [path, block] = linkpath.split("#^");
      return Link.block(path!, block!, embed, display);
    } else if (linkpath.includes("#")) {
      const [path, header] = linkpath.split("#");
      return Link.header(path!, header!, embed, display);
    }
    return Link.file(linkpath, embed, display);
  }

  public static header(path: string, header: string, embed?: boolean, display?: string): Link {
    return new Link({
      path,
      embed: !!embed,
      display,
      subpath: normalizeHeaderForLink(header),
      type: "header",
    });
  }

  public static block(path: string, blockId: string, embed?: boolean, display?: string): Link {
    return new Link({ path, embed: !!embed, display, subpath: blockId, type: "block" });
  }

  public static fromObject(object: Record<string, any>): Link {
    return new Link(object);
  }

  private constructor(fields: Partial<Link>) {
    Object.assign(this, fields);
  }

  public equals(other: Link): boolean {
    if (other === undefined || other === null) return false;
    return this.path === other.path && this.type === other.type && this.subpath === other.subpath;
  }

  public toString(): string {
    return this.markdown();
  }

  public toObject(): Record<string, any> {
    return {
      path: this.path,
      type: this.type,
      subpath: this.subpath,
      display: this.display,
      embed: this.embed,
    };
  }

  public withPath(path: string): Link {
    return new Link(Object.assign({}, this, { path }));
  }

  public withDisplay(display?: string): Link {
    return new Link(Object.assign({}, this, { display }));
  }

  public withHeader(header: string): Link {
    return Link.header(this.path, header, this.embed, this.display);
  }

  public toFile(): Link {
    return Link.file(this.path, this.embed, this.display);
  }

  public toEmbed(): Link {
    if (this.embed) return this;
    const link = new Link(this);
    link.embed = true;
    return link;
  }

  public fromEmbed(): Link {
    if (!this.embed) return this;
    const link = new Link(this);
    link.embed = false;
    return link;
  }

  public markdown(): string {
    let result = (this.embed ? "!" : "") + "[[" + this.obsidianLink();
    if (this.display) {
      result += "|" + this.display;
    } else {
      result += "|" + getFileTitle(this.path);
      if (this.type === "header" || this.type === "block") result += " > " + this.subpath;
    }
    return result + "]]";
  }

  public obsidianLink(): string {
    const escaped = this.path.replaceAll("|", "\\|");
    if (this.type === "header") return escaped + "#" + this.subpath?.replaceAll("|", "\\|");
    if (this.type === "block") return escaped + "#^" + this.subpath?.replaceAll("|", "\\|");
    return escaped;
  }

  public fileName(): string {
    return getFileTitle(this.path).replace(".md", "");
  }
}

export abstract class Widget {
  public constructor(public $widget: string) {}
  public abstract markdown(): string;
}

export class ListPairWidget extends Widget {
  public constructor(
    public key: Literal,
    public value: Literal,
  ) {
    super("dataview:list-pair");
  }
  public override markdown(): string {
    return `${Values.toString(this.key)}: ${Values.toString(this.value)}`;
  }
}

export class ExternalLinkWidget extends Widget {
  public constructor(
    public url: string,
    public display?: string,
  ) {
    super("dataview:external-link");
  }
  public override markdown(): string {
    return `[${this.display ?? this.url}](${this.url})`;
  }
}

export const Widgets = {
  listPair: (key: Literal, value: Literal) => new ListPairWidget(key, value),
  externalLink: (url: string, display?: string) => new ExternalLinkWidget(url, display),
  isListPair: (widget: Widget): widget is ListPairWidget => widget.$widget === "dataview:list-pair",
  isExternalLink: (widget: Widget): widget is ExternalLinkWidget =>
    widget.$widget === "dataview:external-link",
  isBuiltin: (widget: Widget) =>
    widget.$widget === "dataview:list-pair" || widget.$widget === "dataview:external-link",
};

function isHtml(val: any): val is HTMLElement {
  return typeof HTMLElement !== "undefined" && val instanceof HTMLElement;
}

export const Values = {
  toString(field: any, setting: QuerySettings = settings, recursive = false): string {
    const wrapped = Values.wrapValue(field);
    if (!wrapped) return setting.renderNullAs;

    switch (wrapped.type) {
      case "null":
        return setting.renderNullAs;
      case "string":
        return wrapped.value;
      case "number":
      case "boolean":
        return "" + wrapped.value;
      case "html":
        return wrapped.value.outerHTML;
      case "widget":
      case "link":
        return wrapped.value.markdown();
      case "function":
        return "<function>";
      case "array": {
        let result = recursive ? "[" : "";
        result += (wrapped.value as any[]).map((f) => Values.toString(f, setting, true)).join(", ");
        return recursive ? result + "]" : result;
      }
      case "object":
        return (
          "{ " +
          Object.entries(wrapped.value)
            .map((e) => e[0] + ": " + Values.toString(e[1], setting, true))
            .join(", ") +
          " }"
        );
      case "date": {
        const dt = wrapped.value as DateTime;
        if (dt.second === 0 && dt.hour === 0 && dt.minute === 0) {
          return dt.toFormat(setting.defaultDateFormat);
        }
        return dt.toFormat(setting.defaultDateTimeFormat);
      }
      case "duration":
        return renderMinimalDuration(wrapped.value);
    }
  },

  wrapValue(val: any): WrappedLiteral | undefined {
    if (Values.isNull(val)) return { type: "null", value: val };
    else if (Values.isNumber(val)) return { type: "number", value: val };
    else if (Values.isString(val)) return { type: "string", value: val };
    else if (Values.isBoolean(val)) return { type: "boolean", value: val };
    else if (Values.isDuration(val)) return { type: "duration", value: val };
    else if (Values.isDate(val)) return { type: "date", value: val };
    else if (Values.isWidget(val)) return { type: "widget", value: val };
    else if (Values.isArray(val)) return { type: "array", value: val };
    else if (Values.isLink(val)) return { type: "link", value: val };
    else if (Values.isFunction(val)) return { type: "function", value: val };
    else if (Values.isHtml(val)) return { type: "html", value: val };
    else if (Values.isObject(val)) return { type: "object", value: val };
    return undefined;
  },

  mapLeaves(val: any, func: (t: any) => any): any {
    if (Values.isObject(val)) {
      const result: DataObject = {};
      for (const [key, value] of Object.entries(val)) result[key] = Values.mapLeaves(value, func);
      return result;
    } else if (Values.isArray(val)) {
      const result: any[] = [];
      for (const value of val) result.push(Values.mapLeaves(value, func));
      return result;
    }
    return func(val);
  },

  compareValue(val1: any, val2: any, linkNormalizer?: (link: string) => string): number {
    if (val1 === undefined) val1 = null;
    if (val2 === undefined) val2 = null;
    if (val1 === null && val2 === null) return 0;
    else if (val1 === null) return -1;
    else if (val2 === null) return 1;

    const wrap1 = Values.wrapValue(val1);
    const wrap2 = Values.wrapValue(val2);
    if (wrap1 === undefined && wrap2 === undefined) return 0;
    else if (wrap1 === undefined) return -1;
    else if (wrap2 === undefined) return 1;

    if (wrap1.type !== wrap2.type) return wrap1.type.localeCompare(wrap2.type);
    if (wrap1.value === wrap2.value) return 0;

    switch (wrap1.type) {
      case "string":
        return (wrap1.value as string).localeCompare(wrap2.value);
      case "number":
        if (wrap1.value < wrap2.value) return -1;
        else if (wrap1.value === wrap2.value) return 0;
        return 1;
      case "null":
        return 0;
      case "boolean":
        if (wrap1.value === wrap2.value) return 0;
        return wrap1.value ? 1 : -1;
      case "link": {
        const link1 = wrap1.value as Link;
        const link2 = wrap2.value as Link;
        const normalize = linkNormalizer ?? ((x: string) => x);
        const pathCompare = normalize(link1.path).localeCompare(normalize(link2.path));
        if (pathCompare !== 0) return pathCompare;
        const typeCompare = link1.type.localeCompare(link2.type);
        if (typeCompare !== 0) return typeCompare;
        if (link1.subpath && !link2.subpath) return 1;
        if (!link1.subpath && link2.subpath) return -1;
        if (!link1.subpath && !link2.subpath) return 0;
        return (link1.subpath ?? "").localeCompare(link2.subpath ?? "");
      }
      case "date":
        return wrap1.value < wrap2.value
          ? -1
          : (wrap1.value as DateTime).equals(wrap2.value)
            ? 0
            : 1;
      case "duration":
        return wrap1.value < wrap2.value
          ? -1
          : (wrap1.value as Duration).equals(wrap2.value)
            ? 0
            : 1;
      case "array": {
        const f1 = wrap1.value as any[];
        const f2 = wrap2.value as any[];
        for (let index = 0; index < Math.min(f1.length, f2.length); index++) {
          const comp = Values.compareValue(f1[index], f2[index]);
          if (comp !== 0) return comp;
        }
        return f1.length - f2.length;
      }
      case "object": {
        const o1 = wrap1.value as Record<string, any>;
        const o2 = wrap2.value as Record<string, any>;
        const k1 = Object.keys(o1).sort();
        const k2 = Object.keys(o2).sort();
        const keyCompare = Values.compareValue(k1, k2);
        if (keyCompare !== 0) return keyCompare;
        for (const key of k1) {
          const comp = Values.compareValue(o1[key], o2[key]);
          if (comp !== 0) return comp;
        }
        return 0;
      }
      case "widget":
      case "html":
      case "function":
        return 0;
    }
  },

  typeOf(val: any): LiteralType | undefined {
    return Values.wrapValue(val)?.type;
  },

  isTruthy(field: any): boolean {
    const wrapped = Values.wrapValue(field);
    if (!wrapped) return false;
    switch (wrapped.type) {
      case "number":
        return wrapped.value !== 0;
      case "string":
        return wrapped.value.length > 0;
      case "boolean":
        return wrapped.value;
      case "link":
        return !!wrapped.value.path;
      case "date":
        return wrapped.value.toMillis() !== 0;
      case "duration":
        return wrapped.value.as("seconds") !== 0;
      case "object":
        return Object.keys(wrapped.value).length > 0;
      case "array":
        return wrapped.value.length > 0;
      case "null":
        return false;
      case "html":
      case "widget":
      case "function":
        return true;
    }
  },

  deepCopy<T>(field: T): T {
    if (field === null || field === undefined) return field;
    if (Values.isArray(field)) {
      return ([] as any[]).concat((field as any[]).map((v) => Values.deepCopy(v))) as T;
    } else if (Values.isObject(field)) {
      const result: Record<string, any> = {};
      for (const [key, value] of Object.entries(field as object)) {
        result[key] = Values.deepCopy(value);
      }
      return result as T;
    }
    return field;
  },

  isString: (val: any): val is string => typeof val === "string",
  isNumber: (val: any): val is number => typeof val === "number",
  isDate: (val: any): val is DateTime => val instanceof DateTime,
  isDuration: (val: any): val is Duration => val instanceof Duration,
  isNull: (val: any): val is null | undefined => val === null || val === undefined,
  isArray: (val: any): val is any[] => Array.isArray(val),
  isBoolean: (val: any): val is boolean => typeof val === "boolean",
  isLink: (val: any): val is Link => val instanceof Link,
  isWidget: (val: any): val is Widget => val instanceof Widget,
  isHtml,
  isObject(val: any): val is Record<string, any> {
    return (
      typeof val === "object" &&
      !isHtml(val) &&
      !Values.isWidget(val) &&
      !Values.isArray(val) &&
      !Values.isDuration(val) &&
      !Values.isDate(val) &&
      !Values.isLink(val) &&
      val !== undefined &&
      !Values.isNull(val)
    );
  },
  isFunction: (val: any): val is (...args: any[]) => any => typeof val === "function",
};

export type GroupElement<T> = { key: Literal; rows: Grouping<T> };
export type Grouping<T> = T[] | GroupElement<T>[];

export const Groupings = {
  isElementGroup<T>(entry: T | GroupElement<T>): entry is GroupElement<T> {
    return (
      Values.isObject(entry) &&
      Object.keys(entry).length === 2 &&
      "key" in (entry as object) &&
      "rows" in (entry as object)
    );
  },
  isGrouping<T>(entry: Iterable<T | GroupElement<T>>): entry is GroupElement<T>[] {
    for (const element of entry) if (!Groupings.isElementGroup(element)) return false;
    return true;
  },
  count<T>(elements: Grouping<T>): number {
    if (Groupings.isGrouping(elements)) {
      let result = 0;
      for (const subgroup of elements as GroupElement<T>[])
        result += Groupings.count(subgroup.rows);
      return result;
    }
    return (elements as T[]).length;
  },
};

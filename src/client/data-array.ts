/**
 * Dataview's DataArray: an immutable array wrapper with swizzling (`pages.file.name`).
 *
 * Ported from obsidian-dataview (MIT, Copyright (c) 2021 Michael Brenan): src/api/data-array.ts.
 */
import type { QuerySettings } from "../shared/types";
import { Groupings, Values, settings as defaultSettings } from "./value";

export type ArrayFunc<T, O> = (elem: T, index: number, arr: T[]) => O;
export type ArrayComparator<T> = (a: T, b: T) => number;

export interface DataArray<T> {
  length: number;
  where(predicate: ArrayFunc<T, boolean>): DataArray<T>;
  filter(predicate: ArrayFunc<T, boolean>): DataArray<T>;
  map<U>(f: ArrayFunc<T, U>): DataArray<U>;
  flatMap<U>(f: ArrayFunc<T, U[]>): DataArray<U>;
  mutate(f: ArrayFunc<T, void>): DataArray<T>;
  limit(count: number): DataArray<T>;
  slice(start?: number, end?: number): DataArray<T>;
  concat(other: Iterable<T>): DataArray<T>;
  indexOf(element: T, fromIndex?: number): number;
  find(pred: ArrayFunc<T, boolean>): T | undefined;
  findIndex(pred: ArrayFunc<T, boolean>, fromIndex?: number): number;
  includes(element: T): boolean;
  join(sep?: string): string;
  sort<U>(
    key?: ArrayFunc<T, U>,
    direction?: "asc" | "desc",
    comparator?: ArrayComparator<U>,
  ): DataArray<T>;
  sortInPlace<U>(
    key?: (v: T) => U,
    direction?: "asc" | "desc",
    comparator?: ArrayComparator<U>,
  ): DataArray<T>;
  groupBy<U>(
    key: ArrayFunc<T, U>,
    comparator?: ArrayComparator<U>,
  ): DataArray<{ key: U; rows: DataArray<T> }>;
  groupIn<U>(key: ArrayFunc<any, U>, comparator?: ArrayComparator<U>): DataArray<any>;
  distinct<U>(key?: ArrayFunc<T, U>, comparator?: ArrayComparator<U>): DataArray<T>;
  every(f: ArrayFunc<T, boolean>): boolean;
  some(f: ArrayFunc<T, boolean>): boolean;
  none(f: ArrayFunc<T, boolean>): boolean;
  first(): T;
  last(): T;
  to(key: string): DataArray<any>;
  into(key: string): DataArray<any>;
  expand(key: string): DataArray<any>;
  forEach(f: ArrayFunc<T, void>): void;
  sum(): number;
  avg(): number;
  min(): number;
  max(): number;
  array(): T[];
  values: T[];
  [Symbol.iterator](): Iterator<T>;
  [index: number]: any;
  [field: string]: any;
}

const ARRAY_FUNCTIONS = new Set([
  "where",
  "filter",
  "map",
  "flatMap",
  "mutate",
  "slice",
  "concat",
  "indexOf",
  "limit",
  "find",
  "findIndex",
  "includes",
  "join",
  "sort",
  "sortInPlace",
  "groupBy",
  "groupIn",
  "distinct",
  "every",
  "some",
  "none",
  "first",
  "last",
  "to",
  "into",
  "lwrap",
  "expand",
  "forEach",
  "length",
  "values",
  "array",
  "defaultComparator",
  "toString",
  "settings",
  "sum",
  "avg",
  "min",
  "max",
]);

const ARRAY_PROXY: ProxyHandler<DataArrayImpl<any>> = {
  get(target, prop) {
    if (typeof prop === "symbol") return (target as any)[prop];
    else if (typeof prop === "number") return target.values[prop];
    else if (prop === "constructor") return target.values.constructor;
    else if (!isNaN(parseInt(prop))) return target.values[parseInt(prop)];
    else if (ARRAY_FUNCTIONS.has(prop.toString())) return (target as any)[prop.toString()];
    return target.to(prop);
  },
};

class DataArrayImpl<T> {
  public static wrap<T>(
    arr: T[],
    settings: QuerySettings,
    defaultComparator: ArrayComparator<any> = Values.compareValue,
  ): DataArray<T> {
    return new Proxy<DataArrayImpl<T>>(
      new DataArrayImpl<T>(arr, settings, defaultComparator),
      ARRAY_PROXY,
    ) as unknown as DataArray<T>;
  }

  public length: number;

  private constructor(
    public values: any[],
    public settings: QuerySettings,
    public defaultComparator: ArrayComparator<any> = Values.compareValue,
  ) {
    this.length = values.length;
  }

  private lwrap<U>(values: U[]): DataArray<U> {
    return DataArrayImpl.wrap(values, this.settings, this.defaultComparator);
  }

  public where(predicate: ArrayFunc<T, boolean>): DataArray<T> {
    return this.lwrap(this.values.filter(predicate));
  }

  public filter(predicate: ArrayFunc<T, boolean>): DataArray<T> {
    return this.where(predicate);
  }

  public map<U>(f: ArrayFunc<T, U>): DataArray<U> {
    return this.lwrap(this.values.map(f));
  }

  public flatMap<U>(f: ArrayFunc<T, U[]>): DataArray<U> {
    const result: U[] = [];
    for (let index = 0; index < this.length; index++) {
      const value = f(this.values[index], index, this.values);
      if (!value || value.length === 0) continue;
      for (const r of value) result.push(r);
    }
    return this.lwrap(result);
  }

  public mutate(f: ArrayFunc<T, void>): DataArray<T> {
    for (let index = 0; index < this.values.length; index++) {
      f(this.values[index], index, this.values);
    }
    return this as any;
  }

  public limit(count: number): DataArray<T> {
    return this.lwrap(this.values.slice(0, count));
  }

  public slice(start?: number, end?: number): DataArray<T> {
    return this.lwrap(this.values.slice(start, end));
  }

  public concat(other: Iterable<T>): DataArray<T> {
    const values = DataArray.isDataArray(other) ? other.values : Array.from(other ?? []);
    return this.lwrap(this.values.concat(values));
  }

  public indexOf(element: T, fromIndex?: number): number {
    return this.findIndex((e) => this.defaultComparator(e, element) === 0, fromIndex);
  }

  public find(pred: ArrayFunc<T, boolean>): T | undefined {
    const index = this.findIndex(pred);
    return index === -1 ? undefined : this.values[index];
  }

  public findIndex(pred: ArrayFunc<T, boolean>, fromIndex?: number): number {
    for (let index = fromIndex ?? 0; index < this.length; index++) {
      if (pred(this.values[index], index, this.values)) return index;
    }
    return -1;
  }

  public includes(element: T): boolean {
    return this.indexOf(element, 0) !== -1;
  }

  public join(sep?: string): string {
    return this.map((s) => Values.toString(s, this.settings))
      .array()
      .join(sep ?? ", ");
  }

  public sort<U>(
    key?: ArrayFunc<T, U>,
    direction?: "asc" | "desc",
    comparator?: ArrayComparator<U>,
  ): DataArray<T> {
    if (this.values.length === 0) return this as any;
    const realComparator = comparator ?? this.defaultComparator;
    const realKey = key ?? ((l: T) => l as any as U);

    const copy = ([] as any[]).concat(this.array()).map((elem, index) => ({ index, value: elem }));
    copy.sort((a, b) => {
      const aKey = realKey(a.value, a.index, this.values);
      const bKey = realKey(b.value, b.index, this.values);
      return direction === "desc" ? -realComparator(aKey, bKey) : realComparator(aKey, bKey);
    });
    return this.lwrap(copy.map((e) => e.value));
  }

  public sortInPlace<U>(
    key?: (value: T) => U,
    direction?: "asc" | "desc",
    comparator?: ArrayComparator<U>,
  ): DataArray<T> {
    if (this.values.length === 0) return this as any;
    const realComparator = comparator ?? this.defaultComparator;
    const realKey = key ?? ((l: T) => l as any as U);
    this.values.sort((a, b) => {
      const aKey = realKey(a);
      const bKey = realKey(b);
      return direction === "desc" ? -realComparator(aKey, bKey) : realComparator(aKey, bKey);
    });
    return this as any;
  }

  public groupBy<U>(
    key: ArrayFunc<T, U>,
    comparator?: ArrayComparator<U>,
  ): DataArray<{ key: U; rows: DataArray<T> }> {
    if (this.values.length === 0) return this.lwrap([]);

    // Sort, then group adjacent elements with equal keys.
    const intermediate = this.sort(key, "asc", comparator);
    comparator = comparator ?? this.defaultComparator;

    const result: { key: U; rows: DataArray<T> }[] = [];
    let currentRow = [intermediate[0]];
    let current = key(intermediate[0], 0, intermediate.values);
    for (let index = 1; index < intermediate.length; index++) {
      const newKey = key(intermediate[index], index, intermediate.values);
      if (comparator(current, newKey) !== 0) {
        result.push({ key: current, rows: this.lwrap(currentRow) });
        current = newKey;
        currentRow = [intermediate[index]];
      } else {
        currentRow.push(intermediate[index]);
      }
    }
    result.push({ key: current, rows: this.lwrap(currentRow) });
    return this.lwrap(result);
  }

  public groupIn<U>(key: ArrayFunc<any, U>, comparator?: ArrayComparator<U>): DataArray<any> {
    if (Groupings.isGrouping(this.values)) {
      return this.map((v: any) => ({
        key: v.key,
        rows: DataArray.wrap(v.rows, this.settings).groupIn(key, comparator),
      }));
    }
    return this.groupBy(key as any, comparator);
  }

  public distinct<U>(key?: ArrayFunc<T, U>, comparator?: ArrayComparator<U>): DataArray<T> {
    if (this.values.length === 0) return this as any;
    const realKey = key ?? ((x: T) => x as any as U);

    const intermediate = this.map((x, index) => ({
      key: realKey(x, index, this.values),
      value: x,
    })).sort((x) => x.key, "asc", comparator);
    comparator = comparator ?? this.defaultComparator;

    const result: T[] = [intermediate[0].value];
    for (let index = 1; index < intermediate.length; index++) {
      if (comparator(intermediate[index - 1].key, intermediate[index].key) !== 0) {
        result.push(intermediate[index].value);
      }
    }
    return this.lwrap(result);
  }

  public every(f: ArrayFunc<T, boolean>): boolean {
    return this.values.every(f);
  }

  public some(f: ArrayFunc<T, boolean>): boolean {
    return this.values.some(f);
  }

  public none(f: ArrayFunc<T, boolean>): boolean {
    return this.values.every((v, i, a) => !f(v, i, a));
  }

  public first(): T {
    return (this.values.length > 0 ? this.values[0] : undefined) as T;
  }

  public last(): T {
    return (this.values.length > 0 ? this.values[this.values.length - 1] : undefined) as T;
  }

  public to(key: string): DataArray<any> {
    const result: any[] = [];
    for (const child of this.values) {
      const value = child?.[key];
      if (value === undefined || value === null) continue;
      if (Array.isArray(value) || DataArray.isDataArray(value)) {
        (value as any[]).forEach((v: any) => result.push(v));
      } else {
        result.push(value);
      }
    }
    return this.lwrap(result);
  }

  public into(key: string): DataArray<any> {
    const result: any[] = [];
    for (const child of this.values) {
      const value = child?.[key];
      if (value === undefined || value === null) continue;
      result.push(value);
    }
    return this.lwrap(result);
  }

  public expand(key: string): DataArray<any> {
    const result: any[] = [];
    const queue: any[] = ([] as any[]).concat(this.values);
    while (queue.length > 0) {
      const next = queue.pop();
      const value = next[key];
      if (value === undefined || value === null) continue;
      if (Array.isArray(value)) value.forEach((v) => queue.push(v));
      else if (value instanceof DataArrayImpl) value.forEach((v) => queue.push(v));
      else queue.push(value);
      result.push(next);
    }
    return this.lwrap(result);
  }

  public forEach(f: ArrayFunc<T, void>) {
    for (let index = 0; index < this.values.length; index++) {
      f(this.values[index], index, this.values);
    }
  }

  public sum() {
    return this.values.reduce((a, b) => a + b, 0);
  }

  public avg() {
    return this.sum() / this.values.length;
  }

  public min() {
    return Math.min(...this.values);
  }

  public max() {
    return Math.max(...this.values);
  }

  public array(): T[] {
    return ([] as any[]).concat(this.values);
  }

  public [Symbol.iterator](): Iterator<T> {
    return this.values[Symbol.iterator]();
  }

  public toString(): string {
    return "[" + this.values.join(", ") + "]";
  }
}

export const DataArray = {
  wrap<T>(raw: T[] | DataArray<T>, settings: QuerySettings = defaultSettings): DataArray<T> {
    if (DataArray.isDataArray(raw)) return raw as DataArray<T>;
    return DataArrayImpl.wrap(raw as T[], settings);
  },
  from<T>(raw: Iterable<T>, settings: QuerySettings = defaultSettings): DataArray<T> {
    if (DataArray.isDataArray(raw)) return raw as DataArray<T>;
    return DataArrayImpl.wrap(Array.from(raw), settings);
  },
  isDataArray(obj: unknown): obj is DataArray<any> {
    return obj instanceof DataArrayImpl;
  },
};

/**
 * Dataview makes `Array.isArray` accept data arrays so they interoperate with plain arrays;
 * scripts written for Obsidian rely on it.
 */
export function patchArrayIsArray() {
  const original = Array.isArray as typeof Array.isArray & { __dataview?: boolean };
  if (original.__dataview) return;
  const patched = ((arg: unknown): arg is any[] =>
    original(arg) || DataArray.isDataArray(arg)) as typeof Array.isArray & { __dataview?: boolean };
  patched.__dataview = true;
  Array.isArray = patched;
}

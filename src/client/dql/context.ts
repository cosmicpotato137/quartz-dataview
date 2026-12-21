/**
 * Evaluation of DQL expressions: variables, indexing, function calls, lambdas and the binary
 * operator table.
 *
 * Ported from obsidian-dataview (MIT, Copyright (c) 2021 Michael Brenan):
 * src/expression/context.ts and src/expression/binaryop.ts.
 */
import type { DateTime, Duration } from "luxon";
import type { QuerySettings } from "../../shared/types";
import { normalizeDuration } from "../normalize";
import { Values, type DataObject, type Literal, type LiteralType } from "../value";
import { Fields, type BinaryOp, type Field } from "./field";
import { DEFAULT_FUNCTIONS, type FunctionImpl } from "./functions";
import { Result } from "./result";

/** Resolves links for an evaluation context (relative to the query's file). */
export interface LinkHandler {
  /** The page data a link points to, or null. */
  resolve(path: string): Record<string, Literal> | null;
  /** The full path of a link target, or the input when it does not resolve. */
  normalize(path: string): string;
  /** Whether a link target exists. */
  exists(path: string): boolean;
}

type TypeOrAll = LiteralType | "*";
type BinaryOpImpl = (first: any, second: any, ctx: Context) => Literal;

export class BinaryOpHandler {
  private map = new Map<string, BinaryOpImpl>();

  private static repr(op: BinaryOp, left: TypeOrAll, right: TypeOrAll) {
    return `${left},${op},${right}`;
  }

  register(left: TypeOrAll, op: BinaryOp, right: TypeOrAll, func: BinaryOpImpl): this {
    this.map.set(BinaryOpHandler.repr(op, left, right), func);
    return this;
  }

  registerComm(left: TypeOrAll, op: BinaryOp, right: TypeOrAll, func: BinaryOpImpl): this {
    return this.register(left, op, right, func).register(right, op, left, (a, b, ctx) =>
      func(b, a, ctx),
    );
  }

  /** Define all comparison operators from a comparator. */
  compare(type: TypeOrAll, compare: (a: any, b: any, ctx: Context) => number): this {
    return this.register(type, "<", type, (a, b, ctx) => compare(a, b, ctx) < 0)
      .register(type, "<=", type, (a, b, ctx) => compare(a, b, ctx) <= 0)
      .register(type, ">", type, (a, b, ctx) => compare(a, b, ctx) > 0)
      .register(type, ">=", type, (a, b, ctx) => compare(a, b, ctx) >= 0)
      .register(type, "=", type, (a, b, ctx) => compare(a, b, ctx) === 0)
      .register(type, "!=", type, (a, b, ctx) => compare(a, b, ctx) !== 0);
  }

  evaluate(op: BinaryOp, left: Literal, right: Literal, ctx: Context): Result<Literal, string> {
    const leftType = Values.typeOf(left);
    const rightType = Values.typeOf(right);
    if (!leftType) return Result.failure(`Unrecognized value '${left}'`);
    if (!rightType) return Result.failure(`Unrecognized value '${right}'`);

    const handler =
      this.map.get(BinaryOpHandler.repr(op, leftType, rightType)) ??
      this.map.get(BinaryOpHandler.repr(op, leftType, "*")) ??
      this.map.get(BinaryOpHandler.repr(op, "*", rightType)) ??
      this.map.get(BinaryOpHandler.repr(op, "*", "*"));
    if (handler) return Result.success(handler(left, right, ctx));
    return Result.failure(`No implementation found for '${leftType} ${op} ${rightType}'`);
  }
}

export function createBinaryOps(linkNormalizer: (x: string) => string): BinaryOpHandler {
  return new BinaryOpHandler()
    .compare("*", (a, b) => Values.compareValue(a, b, linkNormalizer))
    .register("*", "&", "*", (a, b) => Values.isTruthy(a) && Values.isTruthy(b))
    .register("*", "|", "*", (a, b) => Values.isTruthy(a) || Values.isTruthy(b))
    .register("number", "+", "number", (a, b) => a + b)
    .register("number", "-", "number", (a, b) => a - b)
    .register("number", "*", "number", (a, b) => a * b)
    .register("number", "/", "number", (a, b) => a / b)
    .register("number", "%", "number", (a, b) => a % b)
    .register("string", "+", "*", (a, b, ctx) => a + Values.toString(b, ctx.settings))
    .register("*", "+", "string", (a, b, ctx) => Values.toString(a, ctx.settings) + b)
    .registerComm("string", "*", "number", (a: string, b: number) => (b < 0 ? "" : a.repeat(b)))
    .register("date", "-", "date", (a: DateTime, b: DateTime) =>
      normalizeDuration(
        a.diff(b, ["years", "months", "days", "hours", "minutes", "seconds", "milliseconds"]),
      ),
    )
    .register("date", "-", "duration", (a: DateTime, b: Duration) => a.minus(b))
    .registerComm("date", "+", "duration", (a: DateTime, b: Duration) => a.plus(b))
    .register("duration", "+", "duration", (a: Duration, b: Duration) =>
      normalizeDuration(a.plus(b)),
    )
    .register("duration", "-", "duration", (a: Duration, b: Duration) =>
      normalizeDuration(a.minus(b)),
    )
    .register("duration", "/", "number", (a: Duration, b: number) =>
      normalizeDuration(a.mapUnits((x) => x / b)),
    )
    .registerComm("duration", "*", "number", (a: Duration, b: number) =>
      normalizeDuration(a.mapUnits((x) => x * b)),
    )
    .register("array", "+", "array", (a, b) => ([] as Literal[]).concat(a).concat(b))
    .register("object", "+", "object", (a, b) => Object.assign({}, a, b))
    .register("null", "+", "null", () => null)
    .register("null", "-", "null", () => null)
    .register("null", "*", "null", () => null)
    .register("null", "/", "null", () => null)
    .register("null", "%", "null", () => null)
    .register("date", "+", "null", () => null)
    .register("null", "+", "date", () => null)
    .register("date", "-", "null", () => null)
    .register("null", "-", "date", () => null);
}

const DATE_PARTS: Record<string, (d: DateTime) => number> = {
  year: (d) => d.year,
  month: (d) => d.month,
  weekyear: (d) => d.weekNumber,
  week: (d) => Math.floor(d.day / 7) + 1,
  weekday: (d) => d.weekday,
  day: (d) => d.day,
  hour: (d) => d.hour,
  minute: (d) => d.minute,
  second: (d) => d.second,
  millisecond: (d) => d.millisecond,
};

const DURATION_UNITS: Record<string, string> = {
  year: "years",
  years: "years",
  month: "months",
  months: "months",
  weeks: "weeks",
  day: "days",
  days: "days",
  hour: "hours",
  hours: "hours",
  minute: "minutes",
  minutes: "minutes",
  second: "seconds",
  seconds: "seconds",
  millisecond: "milliseconds",
  milliseconds: "milliseconds",
};

/** Evaluation context: globals (`this`), functions, the operator table and link resolution. */
export class Context {
  constructor(
    public linkHandler: LinkHandler,
    public settings: QuerySettings,
    public globals: Record<string, Literal> = {},
    public binaryOps: BinaryOpHandler = createBinaryOps(linkHandler.normalize),
    public functions: Record<string, FunctionImpl> = DEFAULT_FUNCTIONS,
  ) {}

  set(name: string, value: Literal): this {
    this.globals[name] = value;
    return this;
  }

  get(name: string): Literal {
    return this.globals[name] ?? null;
  }

  tryEvaluate(field: Field, data: Record<string, Literal> = {}): Literal {
    return this.evaluate(field, data).orElseThrow();
  }

  evaluate(field: Field, data: Record<string, Literal> = {}): Result<Literal, string> {
    switch (field.type) {
      case "literal":
        return Result.success(field.value);
      case "variable":
        if (field.name in data) return Result.success(data[field.name]!);
        if (field.name in this.globals) return Result.success(this.globals[field.name]!);
        return Result.success(null);
      case "negated":
        return this.evaluate(field.child, data).map((s) => !Values.isTruthy(s));
      case "binaryop":
        return Result.flatMap2(
          this.evaluate(field.left, data),
          this.evaluate(field.right, data),
          (a, b) => this.binaryOps.evaluate(field.op, a, b, this),
        );
      case "list": {
        const result: Literal[] = [];
        for (const child of field.values) {
          const sub = this.evaluate(child, data);
          if (!sub.successful) return sub;
          result.push(sub.value);
        }
        return Result.success(result);
      }
      case "object": {
        const result: DataObject = {};
        for (const [key, child] of Object.entries(field.values)) {
          const sub = this.evaluate(child, data);
          if (!sub.successful) return sub;
          result[key] = sub.value;
        }
        return Result.success(result);
      }
      case "lambda":
        return Result.success((ctx: Context, ...args: Literal[]) => {
          const copy: Record<string, Literal> = Object.assign({}, data);
          for (let i = 0; i < Math.min(args.length, field.arguments.length); i++) {
            copy[field.arguments[i]!] = args[i]!;
          }
          return ctx.evaluate(field.value, copy).orElseThrow();
        });
      case "function": {
        const rawFunc: Result<Literal, string> =
          field.func.type === "variable"
            ? Result.success(field.func.name)
            : this.evaluate(field.func, data);
        if (!rawFunc.successful) return rawFunc;
        const func = rawFunc.value;

        const args: Literal[] = [];
        for (const arg of field.arguments) {
          const resolved = this.evaluate(arg, data);
          if (!resolved.successful) return resolved;
          args.push(resolved.value);
        }

        let call: FunctionImpl;
        if (Values.isFunction(func)) call = func as FunctionImpl;
        else if (Values.isString(func) && hasOwn(this.functions, func))
          call = this.functions[func]!;
        else if (Values.isString(func))
          return Result.failure(`Unrecognized function name '${func}'`);
        else return Result.failure(`Cannot call type '${Values.typeOf(func)}' as a function`);

        try {
          return Result.success(call(this, ...args));
        } catch (e) {
          return Result.failure(e instanceof Error ? e.message : String(e));
        }
      }
      case "index":
        return this.evaluateIndex(field.object, field.index, data);
    }
  }

  private evaluateIndex(
    objectField: Field,
    indexField: Field,
    data: Record<string, Literal>,
  ): Result<Literal, string> {
    const literalIndex = this.evaluate(indexField, data);
    if (!literalIndex.successful) return literalIndex;
    const index = literalIndex.value;
    if (!Values.isString(index) && !Values.isNumber(index) && !Values.isNull(index)) {
      return Result.failure("Can only index with a string or number");
    }
    if (Values.isNull(index)) return Result.success(null);

    const checkedObject =
      objectField.type === "variable" && objectField.name === "row"
        ? Result.success<Literal, string>(Object.assign({}, this.globals, data))
        : this.evaluate(objectField, data);
    if (!checkedObject.successful) return checkedObject;

    const object = Values.wrapValue(checkedObject.value);
    if (!object) return Result.failure("Unrecognized object to index into: " + object);

    switch (object.type) {
      case "object":
        if (!Values.isString(index))
          return Result.failure('can only index into objects with strings (a.b or a["b"])');
        return Result.success(ownValue(object.value, index));
      case "link": {
        if (!Values.isString(index))
          return Result.failure('can only index into links with strings (a.b or a["b"])');
        const linkValue = this.linkHandler.resolve(object.value.path);
        if (Values.isNull(linkValue)) return Result.success(null);
        return Result.success(ownValue(linkValue, index));
      }
      case "array":
        if (Values.isNumber(index)) {
          if (index >= object.value.length || index < 0) return Result.success(null);
          return Result.success(object.value[index]);
        } else if (Values.isString(index)) {
          const result: Literal[] = [];
          for (const value of object.value) {
            const next = this.evaluate(Fields.index(Fields.literal(value), Fields.literal(index)));
            if (!next.successful) continue;
            result.push(next.value);
          }
          return Result.success(result);
        }
        return Result.failure(
          "Array indexing requires either a number (to get a specific element), or a string (to map all elements inside the array)",
        );
      case "string":
        if (!Values.isNumber(index))
          return Result.failure("string indexing requires a numeric index (string[index])");
        if (index >= object.value.length || index < 0) return Result.success(null);
        return Result.success(object.value[index]);
      case "date": {
        if (!Values.isString(index))
          return Result.failure("date indexing requires a string representing the unit");
        const part = DATE_PARTS[index];
        return Result.success(part ? part(object.value) : null);
      }
      case "duration": {
        if (!Values.isString(index))
          return Result.failure("duration indexing requires a string representing the unit");
        const unit = DURATION_UNITS[index];
        if (!unit) return Result.success(null);
        const shifted = (object.value as Duration).shiftTo(unit as "days");
        return Result.success((shifted as unknown as Record<string, number>)[unit]!);
      }
      default:
        return Result.success(null);
    }
  }
}

const hasOwn = (object: object, key: string) => Object.prototype.hasOwnProperty.call(object, key);

/** `object[key] ?? null`, without reaching into the prototype (`{}.constructor`). */
function ownValue(object: Record<string, Literal>, key: string): Literal {
  return hasOwn(object, key) ? (object[key] ?? null) : null;
}

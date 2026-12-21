/**
 * Dataview's `Result` type: what `dv.query`, `dv.evaluate` and the query engine return.
 *
 * Ported from obsidian-dataview (MIT, Copyright (c) 2021 Michael Brenan): src/api/result.ts.
 */

export class Success<T, E> {
  public readonly successful = true as const;
  public constructor(public value: T) {}

  map<U>(f: (a: T) => U): Result<U, E> {
    return new Success(f(this.value));
  }
  flatMap<U>(f: (a: T) => Result<U, E>): Result<U, E> {
    return f(this.value);
  }
  mapErr<U>(_f: (e: E) => U): Result<T, U> {
    return this as unknown as Result<T, U>;
  }
  bimap<T2, E2>(succ: (a: T) => T2, _fail: (b: E) => E2): Result<T2, E2> {
    return this.map(succ) as unknown as Result<T2, E2>;
  }
  orElse(_value: T): T {
    return this.value;
  }
  cast<U>(): Result<U, E> {
    return this as unknown as Result<U, E>;
  }
  orElseThrow(_message?: (e: E) => string): T {
    return this.value;
  }
}

export class Failure<T, E> {
  public readonly successful = false as const;
  public constructor(public error: E) {}

  map<U>(_f: (a: T) => U): Result<U, E> {
    return this as unknown as Result<U, E>;
  }
  flatMap<U>(_f: (a: T) => Result<U, E>): Result<U, E> {
    return this as unknown as Result<U, E>;
  }
  mapErr<U>(f: (e: E) => U): Result<T, U> {
    return new Failure(f(this.error));
  }
  bimap<T2, E2>(_succ: (a: T) => T2, fail: (b: E) => E2): Result<T2, E2> {
    return this.mapErr(fail) as unknown as Result<T2, E2>;
  }
  orElse(value: T): T {
    return value;
  }
  cast<U>(): Result<U, E> {
    return this as unknown as Result<U, E>;
  }
  orElseThrow(message?: (e: E) => string): T {
    throw new Error(message ? message(this.error) : String(this.error));
  }
}

export type Result<T, E> = Success<T, E> | Failure<T, E>;

export const Result = {
  success<T, E>(value: T): Result<T, E> {
    return new Success<T, E>(value);
  },
  failure<T, E>(error: E): Result<T, E> {
    return new Failure<T, E>(error);
  },
  flatMap2<T1, T2, O, E>(
    first: Result<T1, E>,
    second: Result<T2, E>,
    f: (a: T1, b: T2) => Result<O, E>,
  ): Result<O, E> {
    if (!first.successful) return new Failure<O, E>(first.error);
    if (!second.successful) return new Failure<O, E>(second.error);
    return f(first.value, second.value);
  },
  map2<T1, T2, O, E>(
    first: Result<T1, E>,
    second: Result<T2, E>,
    f: (a: T1, b: T2) => O,
  ): Result<O, E> {
    return Result.flatMap2(first, second, (a, b) => new Success<O, E>(f(a, b)));
  },
};

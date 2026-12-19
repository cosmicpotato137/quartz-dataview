import { describe, expect, it } from "vitest";
import { DataArray, patchArrayIsArray } from "../src/client/data-array";

const pages = () =>
  DataArray.wrap([
    { file: { name: "b", tags: ["#x"] }, rating: 2, group: "two" },
    { file: { name: "a", tags: ["#x", "#y"] }, rating: 5, group: "one" },
    { file: { name: "c", tags: [] }, rating: null, group: "two" },
  ]);

describe("DataArray", () => {
  it("swizzles fields and flattens arrays", () => {
    expect(pages().file.name.array()).toEqual(["b", "a", "c"]);
    expect(pages().file.tags.array()).toEqual(["#x", "#x", "#y"]);
    expect(pages().into("group").length).toBe(3);
    expect(pages()[1].file.name).toBe("a");
  });

  it("sorts with Dataview's comparator (nulls first)", () => {
    expect(
      pages()
        .sort((p) => p.rating)
        .map((p) => p.file.name)
        .array(),
    ).toEqual(["c", "b", "a"]);
    expect(
      pages()
        .sort((p) => p.file.name, "desc")
        .file.name.array(),
    ).toEqual(["c", "b", "a"]);
  });

  it("groups by key, sorted", () => {
    const groups = pages().groupBy((p) => p.group);
    expect(groups.key.array()).toEqual(["one", "two"]);
    expect(groups[1].rows.file.name.array()).toEqual(["b", "c"]);
  });

  it("supports the rest of the API", () => {
    const arr = DataArray.wrap([3, 1, 2, 3]);
    expect(arr.distinct().array()).toEqual([1, 2, 3]);
    expect(arr.sum()).toBe(9);
    expect(arr.first()).toBe(3);
    expect(arr.last()).toBe(3);
    expect(arr.limit(2).array()).toEqual([3, 1]);
    expect(arr.includes(2)).toBe(true);
    expect(arr.join(" + ")).toBe("3 + 1 + 2 + 3");
    expect(arr.none((x) => x > 3)).toBe(true);
    expect(DataArray.wrap([{ c: [{ c: [] }] }]).expand("c").length).toBe(2);
  });

  it("makes Array.isArray accept data arrays, like Dataview", () => {
    patchArrayIsArray();
    expect(Array.isArray(pages())).toBe(true);
    expect(Array.isArray([])).toBe(true);
    expect(Array.isArray({})).toBe(false);
  });
});

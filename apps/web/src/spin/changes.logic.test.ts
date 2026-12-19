import { describe, expect, it } from "vite-plus/test";

import { type KeyPlace, keyStep, readFileStep, stepFile } from "./changes.logic";

const files = ["a", "b", "c"].map((name) => ({ fileKey: `key-${name}`, filePath: `${name}.ts` }));

describe("stepFile", () => {
  it.each([
    ["the next of the marked", "key-a", "next", "b.ts"],
    ["the previous of the marked", "key-b", "previous", "a.ts"],
    ["none past the last", "key-c", "next", undefined],
    ["none before the first", "key-a", "previous", undefined],
    ["the first from none", null, "next", "a.ts"],
    ["the last from none", null, "previous", "c.ts"],
    ["the first from a file the diff no longer has", "key-gone", "next", "a.ts"],
  ] as const)("lands on %s", (_, marked, step, path) => {
    expect(stepFile(files, marked, step)?.filePath).toBe(path);
  });

  it("lands on none in a diff with no files", () => {
    expect(stepFile([], null, "next")).toBeUndefined();
  });
});

describe("readFileStep", () => {
  it("reads the page's next and previous, and nothing else", () => {
    expect(readFileStep({ file: "next" })).toBe("next");
    expect(readFileStep({ file: "previous" })).toBe("previous");
    for (const detail of [undefined, null, "next", { file: "first" }, { to: "next" }]) {
      expect(readFileStep(detail), JSON.stringify(detail)).toBeUndefined();
    }
  });
});

describe("keyStep", () => {
  const free: KeyPlace = { inField: false, t3Open: false };
  const pressed = (key: string, extra: Partial<KeyboardEvent> = {}) => ({
    key,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    isComposing: false,
    ...extra,
  });

  it("is j for the next file and k for the previous", () => {
    expect(keyStep(pressed("j"), free)).toBe("next");
    expect(keyStep(pressed("k"), free)).toBe("previous");
  });

  it("is no other key, nor j or k with a modifier, in a field, in a composition or under T3's", () => {
    for (const key of ["J", "K", "g", "ArrowDown"]) {
      expect(keyStep(pressed(key), free), key).toBeUndefined();
    }
    for (const extra of [
      { metaKey: true },
      { ctrlKey: true },
      { altKey: true },
      { isComposing: true },
    ]) {
      expect(keyStep(pressed("j", extra), free), JSON.stringify(extra)).toBeUndefined();
    }
    expect(keyStep(pressed("j"), { ...free, inField: true })).toBeUndefined();
    expect(keyStep(pressed("j"), { ...free, t3Open: true })).toBeUndefined();
  });
});

// @effect-diagnostics nodeBuiltinImport:off - reads two source files; the unit project empties CSS imports.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { followSpinbox, type SpinboxTheme } from "./framed";

const source = (path: string) =>
  NodeFS.readFileSync(NodePath.join(import.meta.dirname, path), "utf8");

function framedBy(told: unknown) {
  const frame = Object.assign(new EventTarget(), { spinboxTheme: told });
  const root = { dataset: {} as DOMStringMap };
  const drawn: SpinboxTheme[] = [];
  const undo = followSpinbox(frame, root, (theme) => drawn.push(theme));
  const tell = (theme: unknown) => {
    frame.spinboxTheme = theme;
    frame.dispatchEvent(new CustomEvent("spinbox:theme", { detail: theme }));
  };
  return { root, drawn, undo, tell };
}

describe("followSpinbox", () => {
  it("draws the theme told before it started, and each one told after", () => {
    const { drawn, tell } = framedBy("dark");
    tell("light");
    tell("dark");
    expect(drawn).toEqual(["dark", "light", "dark"]);
  });

  it("draws nothing before the page tells a theme", () => {
    expect(framedBy(undefined).drawn).toEqual([]);
  });

  it("takes light or dark alone: the system's choice and T3's palettes are not the page's", () => {
    const { drawn, tell } = framedBy("system");
    for (const told of ["t3-chat", "Dark", "", null, 1, { theme: "dark" }]) tell(told);
    expect(drawn).toEqual([]);
  });

  it("marks the page framed until undone, and then draws no more", () => {
    const { root, drawn, undo, tell } = framedBy("light");
    expect(root.dataset.spinboxFramed).toBe("");
    undo();
    tell("dark");
    expect(root.dataset.spinboxFramed).toBeUndefined();
    expect(drawn).toEqual(["light"]);
  });
});

// A rename upstream merges cleanly and shows the header again; this says so when the stack moves.
it("what framed.css hides is still named upstream", () => {
  const chatView = source("../components/ChatView.tsx");
  const hidden = [...source("framed.css").matchAll(/\[(data-[\w-]+)\]/g)]
    .map(([, attribute]) => attribute!)
    .filter((attribute) => attribute !== "data-spinbox-framed");
  expect(hidden).not.toEqual([]);
  for (const attribute of hidden) {
    expect(chatView, `ChatView marks nothing ${attribute} any more`).toContain(attribute);
  }
});

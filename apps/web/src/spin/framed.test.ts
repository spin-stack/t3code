import { describe, expect, it } from "vite-plus/test";

import { followSpinbox, type SpinboxTheme } from "./framed";

function framedBy(told: unknown) {
  const frame = Object.assign(new EventTarget(), { spinboxTheme: told });
  const drawn: SpinboxTheme[] = [];
  const undo = followSpinbox(frame, (theme) => drawn.push(theme));
  const tell = (theme: unknown) => {
    frame.spinboxTheme = theme;
    frame.dispatchEvent(new CustomEvent("spinbox:theme", { detail: theme }));
  };
  return { drawn, undo, tell };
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

  it("draws no more once undone", () => {
    const { drawn, undo, tell } = framedBy("light");
    undo();
    tell("dark");
    expect(drawn).toEqual(["light"]);
  });
});

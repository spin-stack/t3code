// Framed by Spinbox's dashboard, the client is drawn as part of the page: the page draws the thread
// list and the thread's header (framed.css), and the client draws in the page's theme, which the
// shim hands over as window.spinboxTheme and a "spinbox:theme" event.
import { useLayoutEffect } from "react";

import { setAppearanceMode, setTheme } from "../hooks/useTheme";
import "./framed.css";

export type SpinboxTheme = "light" | "dark";

declare global {
  interface Window {
    spinboxPair?: (workspaceId: string) => Promise<string>;
    spinboxTheme?: unknown;
  }
}

/** The page's theme as this client takes it: light or dark, never the system's or a T3 palette. */
function readSpinboxTheme(told: unknown): SpinboxTheme | undefined {
  return told === "light" || told === "dark" ? told : undefined;
}

type Frame = Pick<Window, "spinboxTheme" | "addEventListener" | "removeEventListener">;

/** Marks root as framed and draws each theme the page tells, now and on each change, until undone. */
export function followSpinbox(
  frame: Frame,
  root: Pick<HTMLElement, "dataset">,
  draw: (theme: SpinboxTheme) => void,
): () => void {
  root.dataset.spinboxFramed = "";
  const told = () => {
    const theme = readSpinboxTheme(frame.spinboxTheme);
    if (theme !== undefined) draw(theme);
  };
  told();
  frame.addEventListener("spinbox:theme", told);
  return () => {
    frame.removeEventListener("spinbox:theme", told);
    delete root.dataset.spinboxFramed;
  };
}

// The stored preference, not a class: the theme hook re-applies what is stored, and brand.css loses
// to a palette's data-theme-id, so both the mode and the theme name the page's appearance.
function drawIn(theme: SpinboxTheme): void {
  setAppearanceMode(theme);
  setTheme(theme);
}

/** Whether the dashboard frames this client: its shim, loaded first, is how the client pairs. */
export function useSpinboxFrame(): boolean {
  const framed = typeof window.spinboxPair === "function";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps <html>'s framed mark and the shim's theme listener in step with the mounted shell, before its first paint.
  useLayoutEffect(
    () => (framed ? followSpinbox(window, document.documentElement, drawIn) : undefined),
    [framed],
  );
  return framed;
}

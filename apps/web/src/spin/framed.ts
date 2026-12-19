// Framed by Spinbox's dashboard, the client is drawn as part of the page: in the page's theme, which
// the shim hands over as window.spinboxTheme and a "spinbox:theme" event, and whole, with its own
// thread list and header, except where the page asked for a thread in a view of its own.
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

/** Draws each theme the page tells, now and on each change, until undone. */
export function followSpinbox(frame: Frame, draw: (theme: SpinboxTheme) => void): () => void {
  const told = () => {
    const theme = readSpinboxTheme(frame.spinboxTheme);
    if (theme !== undefined) draw(theme);
  };
  told();
  frame.addEventListener("spinbox:theme", told);
  return () => frame.removeEventListener("spinbox:theme", told);
}

// The stored preference, not a class: the theme hook re-applies what is stored, and brand.css loses
// to a palette's data-theme-id, so both the mode and the theme name the page's appearance.
function drawIn(theme: SpinboxTheme): void {
  setAppearanceMode(theme);
  setTheme(theme);
}

/**
 * Follows the page framing this client - its shim, loaded first, is how the client pairs - and
 * answers whether the thread is drawn alone, without the list and header: the page names the view.
 */
export function useSpinboxFrame(view: unknown): { readonly alone: boolean } {
  const framed = typeof window.spinboxPair === "function";
  const alone = framed && view !== undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the shim's theme from the mounted shell, before its first paint
  useLayoutEffect(() => (framed ? followSpinbox(window, drawIn) : undefined), [framed]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps <html>'s mark in step with the view, for framed.css
  useLayoutEffect(() => {
    document.documentElement.toggleAttribute("data-spinbox-alone", alone);
  }, [alone]);
  return { alone };
}

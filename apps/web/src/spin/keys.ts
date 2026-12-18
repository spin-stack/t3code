// Framed by Spinbox's dashboard, the client hands the page the keys that are the page's, through
// the shim's window.spinboxKey, which posts them as spin-agent-key (spin's
// dashboard/src/agents/bridge-protocol.ts): ⌘K, the page's palette rather than T3's, and each
// key T3 leaves alone.
import { TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR } from "../components/chat/composerFocusRedirect";
import { isEditableFocused } from "../lib/editableFocus";
import { registerCommands } from "../shortcuts/dispatcher";

/** A keydown as the page dispatches it again. */
export interface SpinboxKeyPress {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}

declare global {
  interface Window {
    spinboxPair?: (workspaceId: string) => Promise<string>;
    spinboxKey?: (press: SpinboxKeyPress) => void;
  }
}

/** Whether the dashboard frames this client: its shim, loaded first, is how the client pairs. */
export const isSpinboxFramed = (): boolean => typeof window.spinboxPair === "function";

// Deny and comment, in T3's panel (spin-stack/spin#1962).
const T3_KEYS: ReadonlySet<string> = new Set(["d", "m"]);
// While one is open T3 has the keyboard: Escape closes it, a letter picks in a menu.
const T3_OPEN = `${TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR},[data-thread-find-bar]`;

/** Where T3 ran a keydown: whether it used it, a field had focus, or something of T3's was open. */
export interface KeyPlace {
  readonly consumed: boolean;
  readonly inField: boolean;
  readonly t3Open: boolean;
}

/**
 * Whether a keydown T3 ran is the page's: a character or Escape T3 left alone. The named keys stay
 * in the frame, whose browser moves focus, scrolls and presses buttons with them.
 */
export function isPageKey(
  event: Pick<KeyboardEvent, "key" | "isComposing">,
  place: KeyPlace,
): boolean {
  if (place.consumed || place.inField || place.t3Open || event.isComposing) return false;
  if (event.key === "Escape") return true;
  return event.key.length === 1 && event.key !== " " && !T3_KEYS.has(event.key.toLowerCase());
}

const pressOf = ({ key, metaKey, ctrlKey, altKey, shiftKey }: KeyboardEvent): SpinboxKeyPress => ({
  key,
  metaKey,
  ctrlKey,
  altKey,
  shiftKey,
});

export function startSpinboxKeys(): () => void {
  // Captured, so the palette's key is the page's before any of T3's handlers hears it.
  const disposePalette = registerCommands(
    {
      "commandPalette.toggle": (event) => {
        if (!isSpinboxFramed()) return false;
        event.preventDefault();
        event.stopPropagation();
        window.spinboxKey?.(pressOf(event));
      },
    },
    { capture: true },
  );
  const disposeRest = registerCommands(
    {},
    {
      observe: (event, consumed) => {
        if (!isSpinboxFramed()) return;
        const place = {
          consumed,
          inField: isEditableFocused(event.target),
          t3Open: document.querySelector(T3_OPEN) !== null,
        };
        if (isPageKey(event, place)) window.spinboxKey?.(pressOf(event));
      },
    },
  );
  return () => {
    disposePalette();
    disposeRest();
  };
}

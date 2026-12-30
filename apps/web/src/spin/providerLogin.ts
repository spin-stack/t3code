// Spinbox holds Claude Code's and Codex's credentials as its teams' model keys and sets them on the
// CLIs' requests: the client offers no sign-in or account setup of its own for a provider, and where
// it asks for one it sends the person to Spinbox's model keys (window.spinboxModelKeys).
import type { EnvironmentCatalogState } from "@t3tools/client-runtime/state/connections";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";

declare global {
  interface Window {
    spinboxModelKeys?: (httpBaseUrl: string) => void;
  }
}

export const SHOW_PROVIDER_LOGIN = false;

/** Whether the page framing this client holds its providers' model keys: read once, as it loads. */
export const SPINBOX_MODEL_KEYS =
  typeof window !== "undefined" && typeof window.spinboxModelKeys === "function";

/**
 * openSpinboxModelKeys asks the page where environmentId's CLIs get a model key, naming it by the
 * address this client paired it at, and is whether it asked. Outside Spinbox, and for an
 * environment not paired through it, T3's own provider settings are the way.
 */
export function openSpinboxModelKeys(
  catalog: EnvironmentCatalogState,
  environmentId: EnvironmentId,
): boolean {
  const modelKeys = typeof window === "undefined" ? undefined : window.spinboxModelKeys;
  const entry = catalog.entries.get(environmentId);
  const profile = entry === undefined ? undefined : Option.getOrUndefined(entry.profile);
  if (modelKeys === undefined || profile?._tag !== "BearerConnectionProfile") return false;
  modelKeys(profile.httpBaseUrl);
  return true;
}

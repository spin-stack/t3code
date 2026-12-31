import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { framed } from "./hidden";

// Every server told that the client is in front checks its agents' CLIs every few minutes and says
// what it found, which a workspace's runner counts as use of it. Framed by Spinbox, the client is
// connected to the workspaces of the whole list, so only the one on screen is told.

let shown: EnvironmentId | undefined;
const listeners = new Set<() => void>();

/** Whether the client is in front for an environment: outside Spinbox it is for all. */
export function inFront(environmentId: EnvironmentId): boolean {
  return !framed() || environmentId === shown;
}

/** Says whose chat is on screen: none's on a page without one. */
export function setShown(environmentId: EnvironmentId | undefined): void {
  if (environmentId === shown) return;
  shown = environmentId;
  for (const listener of listeners) listener();
}

/** Calls listener each time another environment's chat, or none's, is on screen. */
export function onShown(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

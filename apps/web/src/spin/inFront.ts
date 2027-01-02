import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useEffect } from "react";

import { framed } from "./hidden";
import { isServerId } from "./serverId";

// Every server told that the client is in front checks its agents' CLIs every few minutes and says
// what it found, which a workspace's runner counts as use of it. Framed by Spinbox, the client is
// connected to the workspaces of the whole list, so only the one on screen is told.

type Page = "chat" | "settings";

const shown: Record<Page, EnvironmentId | undefined> = { chat: undefined, settings: undefined };
const listeners = new Set<() => void>();
/** The environment on screen: settings open over the chat. */
export const front = () => shown.settings ?? shown.chat;

/** Whether the client is in front for an environment: outside Spinbox it is for all. */
export function inFront(environmentId: EnvironmentId): boolean {
  return !framed() || environmentId === front();
}

const LAST = "spinbox:last-workspace";

/**
 * Keeps which workspace's chat was last on screen, past a reload where the browser stores it. A new chat
 * of a project with no workspace yet names an environment that is no server's, and keeps the one before.
 */
function keepLast(environmentId: EnvironmentId): void {
  if (!isServerId(environmentId)) return;
  try {
    window.localStorage.setItem(LAST, environmentId);
  } catch {}
}

/** projects, where framed those of the workspace last on screen come before the others. */
export function lastShownFirst<P extends { readonly environmentId: EnvironmentId }>(
  projects: ReadonlyArray<P>,
): ReadonlyArray<P> {
  if (!framed()) return projects;
  let last: string | null = null;
  try {
    last = window.localStorage.getItem(LAST);
  } catch {}
  const isLast = (project: P) => Number(project.environmentId === last);
  return projects.toSorted((a, b) => isLast(b) - isLast(a));
}

/** Says whose chat, or whose settings, are on screen: undefined where they are no one's. */
export function setShown(environmentId: EnvironmentId | undefined, page: Page = "chat"): void {
  const before = front();
  shown[page] = environmentId;
  if (page === "chat" && environmentId !== undefined && framed()) keepLast(environmentId);
  if (!framed() || front() === before) return;
  for (const listener of listeners) listener();
}

/** Calls listener each time another environment, or none, is the one in front. */
export function onShown(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Says it (setShown) while the page is on screen. */
export function useInFront(environmentId: EnvironmentId | undefined, page?: Page): void {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the activity reporter, which runs outside React
  useEffect(() => {
    setShown(environmentId, page);
    return () => setShown(undefined, page);
  }, [environmentId, page]);
}

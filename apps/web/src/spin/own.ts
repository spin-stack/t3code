// Framed by Spinbox, one tab is connected to the servers of many workspaces. Each of those has its
// word over its own workspace.
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import type { ServerConfig } from "@t3tools/contracts/server";
import { mergeWithDefaultKeybindings } from "@t3tools/shared/keybindings";
import * as Atom from "effect/reactivity/Atom";

import { framed } from "./hidden";
import { front, onShown } from "./inFront";

type Keybindings = ServerConfig["keybindings"];

/** The environment on screen, undefined where none is. */
const shownEnvironmentIdAtom = Atom.make((get): EnvironmentId | undefined => {
  get.addFinalizer(onShown(() => get.setSelf(front())));
  return front();
}).pipe(Atom.withLabel("spinbox-shown-environment-id"));

/**
 * Upstream's key bindings outside Spinbox. Framed, those of the workspace on screen, and T3's own
 * where none is on screen or its config has not arrived.
 */
export const ofShownWorkspace =
  (configAtom: (environmentId: EnvironmentId) => Atom.Atom<ServerConfig | null>) =>
  (upstreamAtom: Atom.Atom<Keybindings>): Atom.Atom<Keybindings> => {
    // Selected before merging, as upstream's: unrelated config updates keep the merged array.
    const customAtom = Atom.make((get) => {
      const environmentId = get(shownEnvironmentIdAtom);
      return environmentId === undefined ? null : get(configAtom(environmentId))?.keybindings;
    });
    const shownAtom = Atom.make((get) => mergeWithDefaultKeybindings(get(customAtom) ?? []));
    return Atom.make((get) => get(framed() ? shownAtom : upstreamAtom));
  };

/** The environment whose settings are shown where no one is chosen: framed, the one on screen. */
export const useSettingsEnvironmentId = (upstream: EnvironmentId | null): EnvironmentId | null => {
  const shown = useAtomValue(shownEnvironmentIdAtom);
  return framed() ? (shown ?? null) : upstream;
};

/** What is known of each environment: framed, of the one on screen. */
export function useOfShownWorkspace<A>(
  byEnvironment: ReadonlyMap<EnvironmentId, A>,
): ReadonlyMap<EnvironmentId, A> {
  const shown = useAtomValue(shownEnvironmentIdAtom);
  if (!framed()) return byEnvironment;
  return new Map([...byEnvironment].filter(([environmentId]) => environmentId === shown));
}

/** snapshotAtom, where framed each chat is listed, and asks, in its own workspace. */
export function withOwnParents(
  snapshotAtom: (environmentId: EnvironmentId) => Atom.Atom<OrchestrationV2ShellSnapshot | null>,
) {
  // One copy for each chat, so that rows keep their identity between snapshots.
  const copies = new WeakMap<OrchestrationV2ThreadShell, OrchestrationV2ThreadShell>();
  const parentless = (thread: OrchestrationV2ThreadShell) => {
    let copy = copies.get(thread);
    if (copy === undefined) {
      const { delegatedFrom: _, ...own } = thread;
      copies.set(thread, (copy = own));
    }
    return copy;
  };
  return Atom.family((environmentId: EnvironmentId) => {
    const elsewhere = ({ delegatedFrom }: OrchestrationV2ThreadShell) =>
      delegatedFrom != null && delegatedFrom.environmentId !== environmentId;
    return Atom.make((get) => {
      const snapshot = get(snapshotAtom(environmentId));
      if (!framed() || snapshot === null || !snapshot.threads.some(elsewhere)) return snapshot;
      const threads = snapshot.threads.map((t) => (elsewhere(t) ? parentless(t) : t));
      return { ...snapshot, threads };
    }).pipe(Atom.withLabel(`spinbox-own-parents:${environmentId}`));
  });
}

/** Where what one environment is told of the client is stored: framed, each has a place of its own. */
export const ownKey = (key: string, environmentId: EnvironmentId): string =>
  framed() ? `${key}:${environmentId}` : key;

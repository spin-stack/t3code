// Spinbox's projects in "New thread in...". One that a workspace open here is of has Spinbox ensure its
// workspace (window.spinboxEnsure), which this client opens with a new chat in its checkout. Any other
// opens a chat with no server behind it yet (standIn), which sending gives a workspace.
import { type M, msg, useGT } from "gt-react";
import { useAtomValue } from "@effect/atom-react";
import { useRouter } from "@tanstack/react-router";
import { scopedProjectKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentCatalogState } from "@t3tools/client-runtime/state/connections";
import * as Atom from "effect/reactivity/Atom";
import { FolderGit2Icon } from "lucide-react";
import { useEffect, useRef } from "react";

import { ITEM_ICON_CLASS, type CommandPaletteActionItem } from "../components/CommandPalette.logic";
import { type DraftId, useComposerDraftStore } from "../composerDraftStore";
import { environmentCatalog } from "../connection/catalog";
import { toastManager } from "../components/ui/toast";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useStableCallback } from "../hooks/useStableCallback";
import {
  savedEnvironmentId,
  type SpinboxEnvironment,
  useOpenSpinboxEnvironment,
  useSpinboxEnvironments,
} from "./environments";
import { type SpinboxProject, spinboxProjectsAtom, standInRef } from "./standIn";

declare global {
  interface Window {
    spinboxEnsure?: (projectId: string) => Promise<unknown>;
    spinboxEnsurePreview?: (projectId: string) => Promise<unknown>;
    /** The project the page asks for a chat on, announced by "spinbox:start", until it has begun. */
    spinboxStarting?: unknown;
  }
}

const text = (v: unknown): v is string => typeof v === "string" && v !== "";

/**
 * ensuredWorkspace is the workspace the page answered a project picked with: another origin's
 * word, refused when it names none. Its dir is the environment's, which the opening reads.
 */
export function ensuredWorkspace(told: unknown): string {
  const r = typeof told === "object" && told !== null ? (told as Record<string, unknown>) : {};
  if (!text(r.workspaceId)) throw new Error("Spinbox answered no workspace for the project.");
  return r.workspaceId;
}

export function useSpinboxProjects(): ReadonlyArray<SpinboxProject> {
  return useAtomValue(spinboxProjectsAtom);
}

/** The projects that no workspace saved in this client is of, so that no list of T3's has them. */
export function projectsWithoutWorkspace(
  projects: ReadonlyArray<SpinboxProject>,
  environments: ReadonlyArray<SpinboxEnvironment>,
  catalog: EnvironmentCatalogState,
): ReadonlyArray<SpinboxProject> {
  const saved = new Set(
    environments
      .filter((e) => savedEnvironmentId(catalog, e) !== undefined)
      .map((e) => e.projectId),
  );
  return projects.filter((p) => !saved.has(p.id));
}
export function useProjectsWithoutWorkspace(): ReadonlyArray<SpinboxProject> {
  return projectsWithoutWorkspace(
    useSpinboxProjects(),
    useSpinboxEnvironments(),
    useAtomValue(environmentCatalog.catalogValueAtom),
  );
}

/** How many threads were asked for on a project: the last one asked for is the one the person waits for. */
let asked = 0;

/**
 * useStartSpinboxThread opens a new thread on a Spinbox project. Where no workspace open here is of it,
 * the thread is written first, and a draft named takes its words there. Else its workspace is ensured,
 * then opened as any workspace is, with a new chat in its checkout: theirs that runs, where they have one.
 * That can take long, and a person who asked for another meanwhile, or went elsewhere, is left there.
 */
export function useStartSpinboxThread() {
  const router = useRouter();
  const open = useOpenSpinboxEnvironment();
  const without = useProjectsWithoutWorkspace();
  const newThread = useNewThreadHandler();
  return async (projectId: string, draftId: DraftId | null = null) => {
    const mine = ++asked;
    const shown = () => router.state.location.pathname;
    let at = shown();
    const wanted = () => mine === asked && shown() === at;
    if (without.some((p) => p.id === projectId)) {
      const ref = standInRef(projectId);
      const drafts = useComposerDraftStore.getState();
      if (draftId === null || !drafts.getDraftSession(draftId)) {
        await newThread(ref);
        return;
      }
      drafts.setLogicalProjectDraftThreadId(scopedProjectKey(ref), ref, draftId, {
        environmentSelection: "auto",
        loadBalancedEnvironmentId: null,
      });
      return;
    }
    if (!window.spinboxEnsure) throw new Error("this client is not framed by Spinbox");
    const workspaceId = ensuredWorkspace(await window.spinboxEnsure(projectId));
    if (!wanted()) return;
    // One whose saved pairing is refused lands again, over where it landed.
    await open(workspaceId, { to: "new", wanted, landed: () => void (at = shown()) });
  };
}

/**
 * spinboxStartingAtom is the start the page asks for (window.spinboxStarting), a new one each time it asks.
 * While there is one, no other chat is begun where none is open.
 */
export const spinboxStartingAtom = Atom.make((get): unknown => {
  if (typeof window === "undefined") return undefined;
  const page = window;
  const asked = () => get.setSelf(page.spinboxStarting);
  page.addEventListener("spinbox:start", asked);
  get.addFinalizer(() => page.removeEventListener("spinbox:start", asked));
  return page.spinboxStarting;
}).pipe(Atom.withLabel("spinbox-starting"));

/**
 * SpinboxStart begins the chat the page asks for on a project, as "New thread in..." does, once the
 * page has told the project and the environments saved here are read. It draws nothing.
 */
export function SpinboxStart() {
  const starting = useAtomValue(spinboxStartingAtom);
  const projects = useSpinboxProjects();
  const { isReady } = useAtomValue(environmentCatalog.catalogValueAtom);
  const startNow = useStableCallback(useStartSpinboxThread());
  const gt = useGT();
  const failed = useStableCallback((error: unknown) => {
    toastManager.add({
      type: "error",
      title: gt`Could not open the project`,
      description: error instanceof Error ? error.message : String(error),
    });
  });
  const begun = useRef<unknown>(undefined);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- takes what the page framing this client asked, once what it needs is read
  useEffect(() => {
    if (starting === undefined || starting === begun.current) return;
    if (!isReady || projects.length === 0) return;
    begun.current = starting;
    const ends = () => {
      if (window.spinboxStarting !== starting) return;
      window.spinboxStarting = undefined;
      window.dispatchEvent(new Event("spinbox:start"));
    };
    const id = (starting as { readonly projectId?: unknown } | null)?.projectId;
    if (!text(id) || !projects.some((p) => p.id === id)) return ends();
    void startNow(id).catch(failed).finally(ends);
  }, [starting, isReady, projects, startNow, failed]);
  return null;
}

/** The "New thread in..." rows for Spinbox's projects, each run by start. */
export function buildSpinboxProjectItems(
  projects: ReadonlyArray<SpinboxProject>,
  start: (projectId: string) => Promise<void>,
  m: M,
): CommandPaletteActionItem[] {
  return projects.map((p) => ({
    kind: "action",
    value: `new-thread-in-spinbox:${p.id}`,
    searchTerms: [p.name, "Spinbox"],
    title: p.name,
    description: m(msg("Spinbox project")),
    icon: <FolderGit2Icon className={ITEM_ICON_CLASS} />,
    run: () => start(p.id),
  }));
}

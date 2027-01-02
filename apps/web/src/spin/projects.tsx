// Spinbox's projects in "New thread in...". One that a workspace open here is of has Spinbox ensure its
// workspace (window.spinboxEnsure), which this client opens with a new chat in its checkout. Any other
// opens a chat with no server behind it yet (standIn), which sending gives a workspace.
import { type M, msg } from "gt-react";
import { useAtomValue } from "@effect/atom-react";
import { scopedProjectKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentCatalogState } from "@t3tools/client-runtime/state/connections";
import { FolderGit2Icon } from "lucide-react";

import { ITEM_ICON_CLASS, type CommandPaletteActionItem } from "../components/CommandPalette.logic";
import { type DraftId, useComposerDraftStore } from "../composerDraftStore";
import { environmentCatalog } from "../connection/catalog";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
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

/**
 * useStartSpinboxThread opens a new thread on a Spinbox project. Where no workspace open here is of it,
 * the thread is written first, and a draft named takes its words there. Else its workspace is ensured,
 * then opened as any workspace is, with a new chat in its checkout: theirs that runs, where they have one.
 */
export function useStartSpinboxThread() {
  const open = useOpenSpinboxEnvironment();
  const without = useProjectsWithoutWorkspace();
  const newThread = useNewThreadHandler();
  return async (projectId: string, draftId: DraftId | null = null) => {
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
    await open(workspaceId, { to: "new" });
  };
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

// Spinbox's projects: every one of the person's is in T3's own lists of projects, with a workspace or none,
// and a chat begun on one is in a new workspace (standIn), which sending makes (window.spinboxEnsure).
import { useAtomValue } from "@effect/atom-react";
import { scopedProjectKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentCatalogState } from "@t3tools/client-runtime/state/connections";
import { derivePhysicalProjectKey } from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Atom from "effect/reactivity/Atom";
import { useGT } from "gt-react";
import { useEffect, useRef } from "react";

import { toastManager } from "../components/ui/toast";
import { environmentCatalog } from "../connection/catalog";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useStableCallback } from "../hooks/useStableCallback";
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import { serverEnvironment } from "../state/server";
import { type SpinboxEnvironment, spinboxProjectAt, useSpinboxEnvironments } from "./environments";
import { framed } from "./hidden";
import {
  isStandIn,
  type SpinboxProject,
  spinboxProjectsAtom,
  standInProject,
  standInRef,
} from "./standIn";

declare global {
  interface Window {
    spinboxEnsure?: (projectId: string, fresh: true) => Promise<unknown>;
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

/**
 * useToldRuntimeMode is how much the agent of a draft not sent yet does unasked, where the draft's server
 * is not read to say it: what Spinbox told of its project, null where nobody has said. Undefined where the
 * server's own settings say it. T3's default would be shown there, which no workspace starts in.
 */
export function useToldRuntimeMode(
  environmentId: EnvironmentId,
  projectId: ProjectId | null,
): RuntimeMode | null | undefined {
  const told = useSpinboxProjects().find((p) => p.id === projectId)?.runtimeMode;
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  if (isStandIn(environmentId)) return told ?? null;
  return framed() && settings === null ? null : undefined;
}

/**
 * groups with every project of Spinbox's as one, in the order Spinbox tells them, each in place of the
 * checkouts T3 has of it; then what T3 has of no project told. A chat begun on one is in a new workspace.
 */
export function withSpinboxProjects(
  groups: ReadonlyArray<SidebarProjectSnapshot>,
  projects: ReadonlyArray<SpinboxProject>,
  environments: ReadonlyArray<SpinboxEnvironment>,
  catalog: EnvironmentCatalogState,
): ReadonlyArray<SidebarProjectSnapshot> {
  const of = (group: SidebarProjectSnapshot) =>
    group.memberProjects
      .map((p) => spinboxProjectAt(p.environmentId, p.workspaceRoot, environments, catalog))
      .find((id) => projects.some((p) => p.id === id));
  const theirs = projects.map((told): SidebarProjectSnapshot => {
    const project = standInProject(told);
    const ref = standInRef(told.id);
    return {
      ...project,
      projectKey: scopedProjectKey(ref),
      displayName: told.name,
      groupedProjectCount: 1,
      environmentPresence: "remote-only",
      allRemoteMembersAreDesktopLocal: false,
      allRemoteMembersAreWsl: false,
      memberProjects: [
        {
          ...project,
          physicalProjectKey: derivePhysicalProjectKey(project),
          environmentLabel: null,
        },
      ],
      memberProjectRefs: [
        ref,
        ...groups.filter((g) => of(g) === told.id).flatMap((g) => g.memberProjectRefs),
      ],
      remoteEnvironmentLabels: [],
      pinned: false,
      archived: false,
    };
  });
  return [...theirs, ...groups.filter((g) => of(g) === undefined)];
}

/** useSpinboxProjectGroups is withSpinboxProjects, as Spinbox tells them. */
export function useSpinboxProjectGroups(groups: ReadonlyArray<SidebarProjectSnapshot>) {
  const projects = useSpinboxProjects();
  const environments = useSpinboxEnvironments();
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  return withSpinboxProjects(groups, projects, environments, catalog);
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
 * SpinboxStart begins the chat the page asks for on a project, once the page has told the project. It
 * draws nothing.
 */
export function SpinboxStart() {
  const starting = useAtomValue(spinboxStartingAtom);
  const projects = useSpinboxProjects();
  const newThread = useStableCallback(useNewThreadHandler());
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
    if (projects.length === 0) return;
    begun.current = starting;
    const ends = () => {
      if (window.spinboxStarting !== starting) return;
      window.spinboxStarting = undefined;
      window.dispatchEvent(new Event("spinbox:start"));
    };
    const id = (starting as { readonly projectId?: unknown } | null)?.projectId;
    if (!text(id) || !projects.some((p) => p.id === id)) return ends();
    void newThread(standInRef(id)).catch(failed).finally(ends);
  }, [starting, projects, newThread, failed]);
  return null;
}

// A new chat of a project begins with no server behind it. Its draft names the stand-in, the id of an
// environment the catalog never holds, and never connected to. T3 saves that id with the draft and as the
// last project used, as it does any. What is read by id answers for it: the project here, the models in
// standInEnvironment. Sending has Spinbox make a workspace (draftWorkspace).
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { AuthSessionState } from "@t3tools/contracts/auth";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2ShellSnapshot } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import manifest from "../../../server/src/provider/model-manifest.json" with { type: "json" };

/** A project of the person's, as Spinbox tells it. */
export interface SpinboxProject {
  readonly id: string;
  readonly name: string;
  /** The agent its chats start on, by T3's id, where Spinbox knows one to have a credential. */
  readonly agent?: string;
  /** How much the agent of its next workspace does unasked, where Spinbox has read it. */
  readonly runtimeMode?: RuntimeMode;
}

declare global {
  interface Window {
    spinboxProjects?: unknown;
  }
}

const isRuntimeMode = Schema.is(RuntimeMode);
const text = (v: unknown): v is string => typeof v === "string" && v !== "";

/** readSpinboxProjects is what the page told, each entry whole or dropped: another origin's word. */
export function readSpinboxProjects(told: unknown): SpinboxProject[] {
  if (!Array.isArray(told)) return [];
  return told.flatMap((p): SpinboxProject[] => {
    if (typeof p !== "object" || p === null) return [];
    const r = p as Record<string, unknown>;
    if (!text(r.id) || !text(r.name)) return [];
    return [
      {
        id: r.id,
        name: r.name,
        ...(text(r.agent) ? { agent: r.agent } : {}),
        ...(isRuntimeMode(r.runtimeMode) ? { runtimeMode: r.runtimeMode } : {}),
      },
    ];
  });
}

/** What is told before the page has read the person's projects, which is not that they have none. */
export const UNTOLD: ReadonlyArray<SpinboxProject> = [];

/** The projects Spinbox tells. The same list while it tells the same: the page tells it often. */
export const spinboxProjectsAtom = Atom.make((get): ReadonlyArray<SpinboxProject> => {
  if (typeof window === "undefined") return UNTOLD;
  const page = window;
  const read = () =>
    page.spinboxProjects === undefined ? UNTOLD : readSpinboxProjects(page.spinboxProjects);
  const told = () => {
    const next = read();
    const kept = Option.getOrUndefined(get.self<ReadonlyArray<SpinboxProject>>()) ?? UNTOLD;
    const same =
      kept !== UNTOLD &&
      kept.length === next.length &&
      kept.every(
        (p, i) =>
          p.id === next[i]?.id &&
          p.name === next[i]?.name &&
          p.agent === next[i]?.agent &&
          p.runtimeMode === next[i]?.runtimeMode,
      );
    if (!same) get.setSelf(next);
  };
  page.addEventListener("spinbox:projects", told);
  get.addFinalizer(() => page.removeEventListener("spinbox:projects", told));
  return read();
}).pipe(Atom.withLabel("spinbox-projects"));

/** No server's id: T3 makes each of those a UUID. */
export const STAND_IN = EnvironmentId.make("spinbox-stand-in");

export const isStandIn = (environmentId: EnvironmentId) => environmentId === STAND_IN;

/** Where a chat of a Spinbox project begins while it has no workspace. */
export const standInRef = (projectId: string): ScopedProjectRef =>
  scopeProjectRef(STAND_IN, ProjectId.make(projectId));

/**
 * The model a chat of agent's starts on: the first current one of T3 Code's own list that no version of
 * the agent is too old for. The list's default may need a newer one than the workspace has, which nobody
 * knows before there is one.
 */
export const startsOnModel = (agent: "claudeAgent" | "codex"): string => {
  const { defaults, models } = manifest.providers[agent];
  return models.find((m) => m.status === "current" && !("adapter" in m))?.slug ?? defaults.chat;
};

/** Claude Code for an agent this client does not know, and where Spinbox names none, since Spinbox starts
 * a task on it where the task names no model. */
const startsOn = (agent: string | undefined): ModelSelection => {
  const known = agent === "codex" ? agent : "claudeAgent";
  return { instanceId: ProviderInstanceId.make(known), model: startsOnModel(known) };
};

/** A project of Spinbox's as T3 has its own: of the stand-in. */
export const standInProject = ({ id, name, agent }: SpinboxProject): EnvironmentProject => ({
  environmentId: STAND_IN,
  id: ProjectId.make(id),
  title: name,
  // No directory: what reads one is not asked before the workspace is there. T3 keeps a project's one
  // unsent draft by this, as it does by the id of a project it has no more of.
  workspaceRoot: id,
  repositoryIdentity: null,
  defaultModelSelection: startsOn(agent),
  scripts: [],
  createdAt: "1970-01-01T00:00:00.000Z",
  updatedAt: "1970-01-01T00:00:00.000Z",
});

/** Each one told, with a workspace or none: a draft kept since is still of its project. */
export const standInProjectsAtom = Atom.make((get) =>
  get(spinboxProjectsAtom).map(standInProject),
).pipe(Atom.withLabel("spinbox-stand-in-projects"));

const standInSnapshotAtom = Atom.make((get): OrchestrationV2ShellSnapshot => ({
  schemaVersion: 1,
  snapshotSequence: 0,
  projects: get(standInProjectsAtom),
  threads: [],
  archivedThreads: [],
})).pipe(Atom.withLabel("spinbox-stand-in-snapshot"));

/** snapshotAtom, which answers for the stand-in with the projects Spinbox tells. */
export function withStandIn(
  snapshotAtom: (environmentId: EnvironmentId) => Atom.Atom<OrchestrationV2ShellSnapshot | null>,
): typeof snapshotAtom {
  return (environmentId) =>
    isStandIn(environmentId) ? standInSnapshotAtom : snapshotAtom(environmentId);
}

const NO_SESSION = Atom.make(AsyncResult.initial<AuthSessionState>()).pipe(
  Atom.withLabel("spinbox-stand-in-session"),
);

/** sessions, with none for the stand-in: a file or a name written there is asked of no server. */
export const withoutStandIn = <
  S extends {
    readonly sessionStateAtom: (
      environmentId: EnvironmentId,
    ) => Atom.Atom<AsyncResult.AsyncResult<AuthSessionState, unknown>>;
  },
>(
  sessions: S,
): S => ({
  ...sessions,
  sessionStateAtom: (environmentId: EnvironmentId) =>
    isStandIn(environmentId) ? NO_SESSION : sessions.sessionStateAtom(environmentId),
});

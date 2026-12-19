// A new thread starts in a new workspace. A draft is written before it has one: sending it asks
// Spinbox for a workspace of the draft's project (window.spinboxEnsure, which decides whether there
// is one to give), moves the draft there and sends. A workspace chosen for a thread - picked in the
// composer, or named by what opened it - is kept: T3's "manual" choice of an environment.
import { msg } from "gt-react";
import { m } from "../i18n/messages";
import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentCatalogState } from "@t3tools/client-runtime/state/connections";
import { sessionDeniesScope } from "@t3tools/client-runtime/state/session";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ScopedProjectRef,
} from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { flushSync } from "react-dom";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { type DraftId, type DraftSessionState, useComposerDraftStore } from "../composerDraftStore";
import { environmentCatalog } from "../connection/catalog";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useProject } from "../state/entities";
import { environmentSession, sessionHasScope } from "../state/session";
import { waitForAtomValue } from "../state/waitForAtomValue";
import {
  projectAt,
  savedEnvironmentId,
  type SpinboxEnvironment,
  useOpenSpinboxEnvironment,
  useSpinboxEnvironments,
} from "./environments";
import { carryFanoutSelections } from "../components/chat/useDraftEnvironmentRouting";
import { chooseWorkspace } from "./newThread";
import { ensuredWorkspace } from "./projects";

type Draft = Pick<
  DraftSessionState,
  "environmentId" | "environmentSelection" | "worktreePath" | "group" | "promotedTo"
>;

/**
 * The Spinbox project whose checkout is at dir in a saved environment: undefined for a workspace of
 * no project, and for another folder of the workspace, which a new one would not have.
 */
export function spinboxProjectAt(
  environmentId: EnvironmentId,
  dir: string | undefined,
  environments: ReadonlyArray<SpinboxEnvironment>,
  catalog: EnvironmentCatalogState,
): string | undefined {
  return environments.find((e) => e.dir === dir && savedEnvironmentId(catalog, e) === environmentId)
    ?.projectId;
}

/**
 * Whether an unsent draft starts in a new workspace: not where the one it shows was chosen, nor
 * where the thread is on a worktree or in a group of that one.
 */
export function startsInNewWorkspace(draft: Draft): boolean {
  return (
    !draft.promotedTo &&
    draft.environmentSelection !== "manual" &&
    draft.worktreePath === null &&
    draft.group === undefined
  );
}

/**
 * createNewWorkspaces makes the workspace a draft is sent to, one per draft: a draft sent again
 * after its workspace did not open opens that one, and makes no second.
 */
export function createNewWorkspaces(deps: {
  readonly ensure: (projectId: string) => Promise<string>;
  /** Pairs the workspace and answers the T3 project of its checkout. */
  readonly open: (workspaceId: string) => Promise<ScopedProjectRef>;
}) {
  return async (draftId: DraftId, projectId: string): Promise<ScopedProjectRef> => {
    const workspaceId = made.get(draftId) ?? (await deps.ensure(projectId));
    made.set(draftId, workspaceId);
    const ref = await deps.open(workspaceId);
    made.delete(draftId);
    return ref;
  };
}
// Beside the hook: the layout remounts between two sends of a draft.
const made = new Map<DraftId, string>();

const why = (error: unknown) => (error instanceof Error ? error.message : String(error));

export interface SpinboxNewWorkspace {
  /** Takes the draft to a new workspace: the composer's choice of one. Undefined where Spinbox
   * makes none: a sent thread, or a workspace of no project. */
  readonly choose: (() => void) | undefined;
  /** What the composer says in place of a workspace's name while the draft is for a new one. */
  readonly label: string | undefined;
  readonly making: boolean;
  /** Makes the draft's workspace and moves the draft there, answering whether to send it now. */
  readonly make: (() => Promise<boolean>) | undefined;
}

/**
 * Settles once the environment's T3 has granted this client the right to operate its threads or
 * said it does not, or after 30 s: T3's check then says which.
 */
async function sessionAnswered(environmentId: EnvironmentId) {
  await waitForAtomValue({
    registry: appAtomRegistry,
    atom: environmentSession.sessionStateAtom(environmentId),
    predicate: (session) =>
      sessionHasScope(session, AuthOrchestrationOperateScope) ||
      sessionDeniesScope(session, AuthOrchestrationOperateScope),
    timeoutMs: 30_000,
  });
}

/** useSpinboxNewWorkspace is the new workspace an unsent draft starts in (createNewWorkspaces). */
export function useSpinboxNewWorkspace(
  draftId: DraftId | null,
  draft: DraftSessionState | null,
): SpinboxNewWorkspace {
  const environments = useSpinboxEnvironments();
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const open = useOpenSpinboxEnvironment();
  const router = useRouter();
  const [makingFor, setMakingFor] = useState<DraftId | null>(null);
  const dir = useProject(
    draft ? scopeProjectRef(draft.environmentId, draft.projectId) : null,
  )?.workspaceRoot;
  const projectId =
    draft && draftId && !draft.promotedTo
      ? spinboxProjectAt(draft.environmentId, dir, environments, catalog)
      : undefined;
  if (draftId === null || draft === null || projectId === undefined) {
    return { choose: undefined, label: undefined, making: false, make: undefined };
  }
  const making = makingFor === draftId;
  const onScreen = () =>
    router.state.matches.some(
      (match) => (match.params as { draftId?: string }).draftId === draftId,
    );
  const newWorkspace = createNewWorkspaces({
    ensure: async (id) => ensuredWorkspace(await window.spinboxEnsure?.(id, true)),
    open: async (workspaceId) => {
      const opened = await open(workspaceId, { to: "here" });
      if ("error" in opened) throw new Error(opened.error);
      const project = await projectAt(opened.environmentId, opened.environment.dir);
      await sessionAnswered(opened.environmentId);
      return scopeProjectRef(project.environmentId, project.id);
    },
  });
  const make = async () => {
    setMakingFor(draftId);
    try {
      const projectRef = await newWorkspace(draftId, projectId);
      const store = useComposerDraftStore.getState();
      const current = store.getDraftSession(draftId);
      if (!current || current.promotedTo) return false;
      carryFanoutSelections(current, projectRef.environmentId);
      // The send reads the new workspace's composer, so it is drawn before this answers.
      flushSync(() => {
        setMakingFor(null);
        store.setDraftThreadContext(draftId, {
          projectRef,
          environmentSelection: "manual",
          loadBalancedEnvironmentId: null,
          envMode: "local",
          startFromOrigin: false,
          branch: null,
          worktreePath: null,
        });
      });
      if (onScreen()) return true;
      toastManager.add(
        stackedThreadToast({
          type: "info",
          title: m(msg("The new workspace is ready")),
          description: m(msg("You left before your message was sent. Open the draft to send it.")),
          actionProps: {
            children: m(msg("Open draft")),
            onClick: () => void router.navigate({ to: "/draft/$draftId", params: { draftId } }),
          },
        }),
      );
      return false;
    } catch (error) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: m(msg("No new workspace for this thread")),
          description: why(error),
        }),
      );
      return false;
    } finally {
      setMakingFor((current) => (current === draftId ? null : current));
    }
  };
  const starts = startsInNewWorkspace(draft);
  return {
    choose: () => {
      useComposerDraftStore.getState().setDraftThreadContext(draftId, {
        branch: null,
        worktreePath: null,
        envMode: "local",
      });
      chooseWorkspace(draftId, "auto");
    },
    label: starts ? (making ? m(msg("Starting a workspace")) : m(msg("New workspace"))) : undefined,
    making,
    make: starts ? make : undefined,
  };
}

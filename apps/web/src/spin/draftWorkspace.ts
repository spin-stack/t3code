// A new thread starts in the workspace Spinbox picks by the server's rule: the draft names it
// (window.spinboxEnsurePreview), and sending asks for it (window.spinboxEnsure), moves the draft
// there and sends. A workspace chosen for a thread - in the composer, or by what opened it - is
// kept: T3's "manual" choice of an environment.
import { msg, useMessages } from "gt-react";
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
import { useEffect, useState } from "react";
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
 * Whether an unsent draft starts where Spinbox picks: not where the workspace it shows was chosen,
 * nor where the thread is on a worktree or in a group of that one.
 */
export function startsWhereSpinboxPicks(draft: Draft): boolean {
  return (
    !draft.promotedTo &&
    draft.environmentSelection !== "manual" &&
    draft.worktreePath === null &&
    draft.group === undefined
  );
}

/**
 * createDraftWorkspaces has Spinbox pick the workspace a draft is sent to, once per draft: a draft
 * sent again after its workspace did not open opens that one, and has none made a second time.
 */
export function createDraftWorkspaces(deps: {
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

/**
 * previewedWorkspace is the workspace the page answered a preview with: another origin's word.
 * null where Spinbox would make one, undefined for an answer that says neither.
 */
export function previewedWorkspace(told: unknown): string | null | undefined {
  if (typeof told !== "object" || told === null) return undefined;
  const workspaceId = (told as Record<string, unknown>).workspaceId;
  if (workspaceId === undefined) return null;
  return typeof workspaceId === "string" && workspaceId !== "" ? workspaceId : undefined;
}

export interface SpinboxDraftWorkspace {
  /** Has Spinbox pick the draft's workspace: the composer's choice. Undefined where Spinbox picks
   * none: a sent thread, or a workspace of no project. */
  readonly choose: (() => void) | undefined;
  /** What the composer says in place of a workspace's name while Spinbox picks the draft's. */
  readonly label: string | undefined;
  readonly making: boolean;
  /** Has Spinbox give the draft its workspace and moves the draft there, answering whether to send
   * it now. */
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

/** useSpinboxDraftWorkspace is the workspace Spinbox picks for an unsent draft (createDraftWorkspaces). */
export function useSpinboxDraftWorkspace(
  draftId: DraftId | null,
  draft: DraftSessionState | null,
): SpinboxDraftWorkspace {
  const m = useMessages();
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
  const starts = draft !== null && startsWhereSpinboxPicks(draft);
  const [picked, setPicked] = useState<{
    readonly projectId: string;
    readonly workspaceId: string | null | undefined;
  } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the page for the server's pick, and again each time it tells the workspaces, since one stopping or starting changes it
  useEffect(() => {
    const preview = window.spinboxEnsurePreview;
    if (projectId === undefined || !starts || !preview) return;
    let current = true;
    const ask = () =>
      void preview(projectId).then(
        (told) => {
          if (current) setPicked({ projectId, workspaceId: previewedWorkspace(told) });
        },
        () => {},
      );
    ask();
    window.addEventListener("spinbox:environments", ask);
    return () => {
      current = false;
      window.removeEventListener("spinbox:environments", ask);
    };
  }, [projectId, starts]);
  if (draftId === null || draft === null || projectId === undefined) {
    return { choose: undefined, label: undefined, making: false, make: undefined };
  }
  const making = makingFor === draftId;
  const onScreen = () =>
    router.state.matches.some(
      (match) => (match.params as { draftId?: string }).draftId === draftId,
    );
  const draftWorkspace = createDraftWorkspaces({
    ensure: async (id) => ensuredWorkspace(await window.spinboxEnsure?.(id)),
    open: async (workspaceId) => {
      const opened = await open(workspaceId, { to: "here" });
      if ("error" in opened) throw new Error(opened.error);
      const project = await projectAt(opened.environmentId, opened.environment.dir);
      await sessionAnswered(opened.environmentId);
      return scopeProjectRef(project.environmentId, project.id);
    },
  });
  const move = async () => {
    const projectRef = await draftWorkspace(draftId, projectId);
    const store = useComposerDraftStore.getState();
    const current = store.getDraftSession(draftId);
    if (!current || current.promotedTo) return false;
    carryFanoutSelections(current, projectRef.environmentId);
    // The send reads its workspace's composer, so it is drawn before this answers.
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
        title: m(msg("The thread's workspace is ready")),
        description: m(msg("You left before your message was sent. Open the draft to send it.")),
        actionProps: {
          children: m(msg("Open draft")),
          onClick: () => void router.navigate({ to: "/draft/$draftId", params: { draftId } }),
        },
      }),
    );
    return false;
  };
  const make = () => {
    setMakingFor(draftId);
    return move()
      .catch((error: unknown) => {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: m(msg("No workspace for this thread")),
            description: why(error),
          }),
        );
        return false;
      })
      .finally(() => setMakingFor((current) => (current === draftId ? null : current)));
  };
  const pick = picked?.projectId === projectId ? picked.workspaceId : undefined;
  const pickedLabel =
    pick === null
      ? making
        ? m(msg("Starting a workspace"))
        : m(msg("New workspace"))
      : environments.find((e) => e.workspaceId === pick)?.label;
  return {
    choose: () => {
      useComposerDraftStore.getState().setDraftThreadContext(draftId, {
        branch: null,
        worktreePath: null,
        envMode: "local",
      });
      chooseWorkspace(draftId, "auto");
    },
    label: starts ? (pickedLabel ?? m(msg("Workspace Spinbox picks"))) : undefined,
    making,
    make: starts ? make : undefined,
  };
}

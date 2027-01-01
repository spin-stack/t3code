// A new thread starts in the workspace Spinbox picks: the draft names it (window.spinboxEnsurePreview), and
// sending asks for it (window.spinboxEnsure), moves the draft there, from a stand-in too (standIn), and
// sends. Beside another thread it has a worktree of its own (window.spinboxThreadBase). A workspace chosen,
// in the composer or by what opened it, is kept, and so is its checkout: T3's "manual" environment.
import { msg, useMessages } from "gt-react";
import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentCatalogState } from "@t3tools/client-runtime/state/connections";
import { sessionDeniesScope } from "@t3tools/client-runtime/state/session";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { flushSync } from "react-dom";

import { optimisticMessageAttachments } from "../components/ChatView.logic";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import {
  type ComposerThreadDraftState,
  type DraftId,
  type DraftSessionState,
  useComposerDraftStore,
} from "../composerDraftStore";
import { environmentCatalog } from "../connection/catalog";
import { newMessageId } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useProject } from "../state/entities";
import { environmentSession, sessionHasScope } from "../state/session";
import { waitForAtomValue } from "../state/waitForAtomValue";
import type { ChatMessage } from "../types";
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
import { isStandIn } from "./standIn";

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
export function createDraftWorkspaces<Place>(deps: {
  readonly ensure: (projectId: string) => Promise<string>;
  /** Pairs the workspace and answers where a thread starts there. */
  readonly open: (workspaceId: string) => Promise<Place>;
}) {
  return async (draftId: DraftId, projectId: string): Promise<Place> => {
    const workspaceId = made.get(draftId) ?? (await deps.ensure(projectId));
    made.set(draftId, workspaceId);
    const place = await deps.open(workspaceId);
    made.delete(draftId);
    return place;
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

declare global {
  interface Window {
    spinboxThreadBase?: (workspaceId: string) => Promise<unknown>;
  }
}

/** What a thread's own worktree starts from, null for one in the workspace's checkout, and what its
 * person is told of that, if anything. */
interface ThreadBase {
  readonly base: string | null;
  readonly amiss: string | null;
}

/** Longer than Spinbox waits for the workspace, which it then answers without (30 seconds). */
const basedWithin = 45_000;

/**
 * threadBase is what the page answers of a new thread in workspaceId. A page that refuses, or never
 * answers, as one older than this client does not, costs nobody their thread: it starts in the
 * workspace's checkout, and they are told why.
 */
export async function threadBase(workspaceId: string): Promise<ThreadBase> {
  const ask = window.spinboxThreadBase;
  if (!ask) return { base: null, amiss: null };
  const word = (v: unknown) => (typeof v === "string" && v !== "" ? v : null);
  let late: ReturnType<typeof setTimeout> | undefined;
  try {
    const answer = await Promise.race([
      ask(workspaceId),
      new Promise((_, reject) => {
        late = setTimeout(() => reject(new Error("Spinbox did not answer")), basedWithin);
      }),
    ]);
    const told = (answer ?? {}) as Record<string, unknown>;
    return { base: word(told.base), amiss: word(told.amiss) };
  } catch (error) {
    return { base: null, amiss: `It works in the workspace's own checkout: ${why(error)}.` };
  } finally {
    clearTimeout(late);
  }
}

/** A message sent from a draft, in its thread while its workspace is on its way. */
export interface SentAhead {
  readonly message: ChatMessage;
  /** What it waits for, in a few words. */
  readonly waitsFor: string;
}

/** The message a draft is sent with. A video in it has no preview: nothing here would release it. */
function messageOf({ prompt, images, files }: ComposerThreadDraftState): ChatMessage {
  const now = new Date().toISOString();
  return {
    id: newMessageId(),
    role: "user",
    text: prompt.trim(),
    attachments: optimisticMessageAttachments([
      ...images,
      ...files.map((file) => ({ ...file, file: null })),
    ]),
    runId: null,
    createdAt: now,
    updatedAt: now,
    streaming: false,
  };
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
  /** The message that waits for make, from then until settle. */
  readonly sent: SentAhead | undefined;
  /** The send make was asked for has ended: T3 shows its message, or it is in the composer alone. */
  readonly settle: () => void;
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
  const [ahead, setAhead] = useState<{
    readonly draftId: DraftId;
    readonly message: ChatMessage;
    readonly workspaceId?: string;
  } | null>(null);
  const project = useProject(draft ? scopeProjectRef(draft.environmentId, draft.projectId) : null);
  const standsIn = draft !== null && isStandIn(draft.environmentId);
  const projectId =
    draft && draftId && !draft.promotedTo
      ? standsIn
        ? project?.id
        : spinboxProjectAt(draft.environmentId, project?.workspaceRoot, environments, catalog)
      : undefined;
  const starts = draft !== null && (standsIn || startsWhereSpinboxPicks(draft));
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
  const settle = () => setAhead((current) => (current?.draftId === draftId ? null : current));
  const sentTo = environments.find((e) => e.workspaceId === ahead?.workspaceId);
  const sent =
    ahead === null || ahead.draftId !== draftId
      ? undefined
      : {
          message: ahead.message,
          waitsFor:
            sentTo?.state === "ready"
              ? m(msg("Starting the agent"))
              : m(msg("Starting your workspace")),
        };
  if (draftId === null || draft === null || projectId === undefined) {
    return { choose: undefined, label: undefined, making: false, make: undefined, sent, settle };
  }
  const making = makingFor === draftId;
  const onScreen = () =>
    router.state.matches.some(
      (match) => (match.params as { draftId?: string }).draftId === draftId,
    );
  const draftWorkspace = createDraftWorkspaces({
    ensure: async (id) => ensuredWorkspace(await window.spinboxEnsure?.(id)),
    open: async (workspaceId) => {
      setAhead((current) => (current?.draftId === draftId ? { ...current, workspaceId } : current));
      const opened = await open(workspaceId, { to: "here" });
      if ("error" in opened) throw new Error(opened.error);
      const project = await projectAt(opened.environmentId, opened.environment.dir);
      const from = await threadBase(workspaceId);
      await sessionAnswered(opened.environmentId);
      return { projectRef: scopeProjectRef(project.environmentId, project.id), ...from };
    },
  });
  const move = async () => {
    const { projectRef, base, amiss } = await draftWorkspace(draftId, projectId);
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
        envMode: base === null ? "local" : "worktree",
        // Spinbox fetched it, with credentials this workspace's T3 may not have.
        startFromOrigin: false,
        branch: base,
        worktreePath: null,
      });
    });
    if (amiss !== null) {
      toastManager.add(
        stackedThreadToast({
          type: "info",
          title: m(msg("What this thread starts from")),
          description: amiss,
        }),
      );
    }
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
    // What the composer shows is what the thread runs on, whatever the workspace's T3 would pick. Now,
    // since a model set while the send waits is an edit, which stops it (watchComposerSendEdits).
    const { getComposerDraft, setModelSelection } = useComposerDraftStore.getState();
    const composer = getComposerDraft(draftId);
    if (composer) setAhead({ draftId, message: messageOf(composer) });
    if (standsIn && project && !composer?.activeProvider) {
      setModelSelection(draftId, project.defaultModelSelection);
    }
    // One that failed will not start, asked again: Spinbox picks another.
    const before = made.get(draftId);
    if (environments.some((e) => e.workspaceId === before && e.state === "failed")) {
      made.delete(draftId);
    }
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
    sent,
    settle,
  };
}

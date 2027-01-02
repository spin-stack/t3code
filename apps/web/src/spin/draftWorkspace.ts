// A new thread starts in the workspace Spinbox picks: the draft names it (window.spinboxEnsurePreview), and
// sending asks for it (window.spinboxEnsure), moves the draft there, from a stand-in too (standIn), and
// sends. Beside another thread it has a worktree of its own (window.spinboxThreadBase). A workspace chosen,
// in the composer or by what opened it, is kept, and so is its checkout: T3's "manual" environment.
import { msg, useMessages } from "gt-react";
import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentCatalogState } from "@t3tools/client-runtime/state/connections";
import type { ComposerDispatchMode } from "@t3tools/client-runtime/state/composer-dispatch";
import { sessionDeniesScope } from "@t3tools/client-runtime/state/session";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PreviewAnnotationPayload } from "@t3tools/contracts/ipc";
import { useRouter } from "@tanstack/react-router";
import * as Atom from "effect/reactivity/Atom";
import { useEffect, useState } from "react";

import { countPreparingComposerImages } from "../components/chat/preparingComposerImages";
import { optimisticMessageAttachments } from "../components/ChatView.logic";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import type { ComposerSubmissionIntent } from "../composer-logic";
import {
  composerDraftHasUserContent,
  type ComposerImageAttachment,
  type ComposerThreadDraftState,
  type DraftId,
  type DraftSessionState,
  useComposerDraftStore,
} from "../composerDraftStore";
import { environmentCatalog } from "../connection/catalog";
import { newMessageId } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useProject } from "../state/entities";
import { environmentSession, readEnvironmentScope, sessionHasScope } from "../state/session";
import { answersWithin, neverSaid, onlyReads } from "./earlySend";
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

/** How T3 was asked to send a message: what its own send takes after the event. */
type HowSent = readonly [
  dispatchMode?: ComposerDispatchMode,
  submissionIntent?: ComposerSubmissionIntent,
  annotation?: { annotation: PreviewAnnotationPayload; image: ComposerImageAttachment | null },
];

/**
 * What a draft asked Spinbox for, from Enter until T3 sends it, or until its person is told that it does
 * not. Kept beside the chat view, which goes as they look at another thread: whichever shows the draft
 * draws the wait, and sends the message once its workspace is there.
 */
interface Ask {
  /** The workspace Spinbox answered. One that did not open stays, to be opened by the next Enter. */
  readonly workspaceId?: string | undefined;
  readonly wait?: {
    readonly message: ChatMessage | undefined;
    readonly how: HowSent;
    /** moved: the draft is in its workspace, and no view has taken its message to send yet. */
    readonly step: "asked" | "moved" | "sending";
  };
}
const asksAtom = Atom.make<ReadonlyMap<DraftId, Ask>>(new Map()).pipe(
  Atom.keepAlive,
  Atom.withLabel("spinbox-draft-asks"),
);
const askOf = (draftId: DraftId): Ask | undefined => appAtomRegistry.get(asksAtom).get(draftId);
function useAsk(draftId: DraftId | null): Ask | undefined {
  const asks = useAtomValue(asksAtom);
  return draftId === null ? undefined : asks.get(draftId);
}
function setAsk(draftId: DraftId, ask: Ask | undefined): void {
  const asks = new Map(appAtomRegistry.get(asksAtom));
  if (ask) asks.set(draftId, ask);
  else asks.delete(draftId);
  appAtomRegistry.set(asksAtom, asks);
}

/**
 * The workspace a draft asked for before, where a message of projectId may still go to it: the page tells
 * it, as one of that project, and it did not fail. Not the one of another project the draft was in then,
 * nor one deleted since.
 */
export function opensAgain(
  workspaceId: string | undefined,
  projectId: string,
  environments: ReadonlyArray<SpinboxEnvironment>,
): string | undefined {
  return environments.find(
    (e) => e.workspaceId === workspaceId && e.projectId === projectId && e.state !== "failed",
  )?.workspaceId;
}

/**
 * useSendInWorkspace has T3 send the message of the draft on screen once its workspace is there: by send,
 * and by one view alone.
 */
export function useSendInWorkspace(
  draftId: DraftId | null,
  send: (event: undefined, ...how: HowSent) => Promise<void>,
): void {
  const moved = useAsk(draftId)?.wait?.step === "moved";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sends what the person sent before, from whichever view shows its draft as its workspace is ready
  useEffect(() => {
    if (draftId === null || !moved) return;
    const wait = askOf(draftId)?.wait;
    if (wait?.step !== "moved") return; // another view took it
    setAsk(draftId, { wait: { ...wait, step: "sending" } });
    void send(undefined, ...wait.how).finally(() => setAsk(draftId, undefined));
  }, [draftId, moved, send]);
}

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
  /** Has Spinbox give the draft its workspace, moves the draft there, and has it sent
   * (useSendInWorkspace). Nothing, for a draft with nothing to send. */
  readonly make: ((...how: HowSent) => void) | undefined;
  /** The message that waits for that, until T3 shows it or it is in the composer alone. */
  readonly sent: SentAhead | undefined;
}

/**
 * Settles once the environment's T3 has granted this client the right to operate its threads. What it
 * says instead, or not at all in 30 s, is thrown: T3's own check lets go of such a message with no word.
 */
async function mayWriteIn(environmentId: EnvironmentId, m: ReturnType<typeof useMessages>) {
  const answered = await waitForAtomValue({
    registry: appAtomRegistry,
    atom: environmentSession.sessionStateAtom(environmentId),
    predicate: (session) =>
      sessionHasScope(session, AuthOrchestrationOperateScope) ||
      sessionDeniesScope(session, AuthOrchestrationOperateScope),
    timeoutMs: answersWithin,
  });
  if (!answered) throw new Error(m(neverSaid));
  if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) {
    throw new Error(m(onlyReads));
  }
}

/** useSpinboxDraftWorkspace is the workspace Spinbox picks for an unsent draft. */
export function useSpinboxDraftWorkspace(
  draftId: DraftId | null,
  draft: DraftSessionState | null,
): SpinboxDraftWorkspace {
  const m = useMessages();
  const environments = useSpinboxEnvironments();
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const open = useOpenSpinboxEnvironment();
  const router = useRouter();
  const asked = useAsk(draftId);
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
  const message = asked?.wait?.message;
  const sentTo = environments.find((e) => e.workspaceId === asked?.workspaceId);
  const sent = message && {
    message,
    waitsFor:
      sentTo?.state === "ready" || asked?.wait?.step !== "asked"
        ? m(msg("Starting the agent"))
        : m(msg("Starting your workspace")),
  };
  if (draftId === null || draft === null || projectId === undefined) {
    return { choose: undefined, label: undefined, making: false, make: undefined, sent };
  }
  const making = asked?.wait?.step === "asked";
  const onScreen = () =>
    router.state.matches.some(
      (match) => (match.params as { draftId?: string }).draftId === draftId,
    );
  // To a person elsewhere, this alone says that their message was not sent: it stays.
  const untilOpened = {
    timeout: 0,
    actionProps: {
      children: m(msg("Open draft")),
      onClick: () => void router.navigate({ to: "/draft/$draftId", params: { draftId } }),
    },
  };
  const move = async (wait: NonNullable<Ask["wait"]>, before: string | undefined) => {
    const workspaceId = before ?? ensuredWorkspace(await window.spinboxEnsure?.(projectId));
    setAsk(draftId, { workspaceId, wait });
    const opened = await open(workspaceId, { to: "here" });
    if ("error" in opened) throw new Error(opened.error);
    const { environmentId, id } = await projectAt(opened.environmentId, opened.environment.dir);
    const { base, amiss } = await threadBase(workspaceId);
    await mayWriteIn(environmentId, m);
    const store = useComposerDraftStore.getState();
    const current = store.getDraftSession(draftId);
    if (!current || current.promotedTo) return setAsk(draftId, undefined);
    carryFanoutSelections(current, environmentId);
    store.setDraftThreadContext(draftId, {
      projectRef: scopeProjectRef(environmentId, id),
      environmentSelection: "manual",
      loadBalancedEnvironmentId: null,
      envMode: base === null ? "local" : "worktree",
      // Spinbox fetched it, with credentials this workspace's T3 may not have.
      startFromOrigin: false,
      branch: base,
      worktreePath: null,
    });
    // After the draft moved: the view that sends it reads its workspace's composer.
    const shown = onScreen();
    setAsk(draftId, shown ? { wait: { ...wait, step: "moved" } } : undefined);
    if (amiss !== null) {
      toastManager.add(
        stackedThreadToast({
          type: "info",
          title: m(msg("What this thread starts from")),
          description: amiss,
        }),
      );
    }
    if (shown) return;
    toastManager.add(
      stackedThreadToast({
        type: "info",
        title: m(msg("The thread's workspace is ready")),
        description: m(msg("You left before your message was sent. Open the draft to send it.")),
        ...untilOpened,
      }),
    );
  };
  const make = (...how: HowSent) => {
    const { getComposerDraft, setModelSelection } = useComposerDraftStore.getState();
    const composer = getComposerDraft(draftId);
    const ask = askOf(draftId);
    const [, , annotation] = how;
    const says =
      annotation ||
      composerDraftHasUserContent(composer) ||
      countPreparingComposerImages(draftId) > 0;
    if (ask?.wait || !says) return;
    // What the composer shows is what the thread runs on, whatever the workspace's T3 would pick.
    if (standsIn && project && !composer?.activeProvider) {
      setModelSelection(draftId, project.defaultModelSelection);
    }
    const before = opensAgain(ask?.workspaceId, projectId, environments);
    const wait = {
      message: composer ? messageOf(composer) : undefined,
      how,
      step: "asked",
    } as const;
    setAsk(draftId, { workspaceId: before, wait });
    move(wait, before).catch((error: unknown) => {
      setAsk(draftId, { workspaceId: askOf(draftId)?.workspaceId });
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: m(msg("Message not sent")),
          description: why(error),
          ...(onScreen() ? {} : untilOpened),
        }),
      );
    });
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
  };
}

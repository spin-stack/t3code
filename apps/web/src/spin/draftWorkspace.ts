// Where an unsent draft of a Spinbox project runs: a workspace of the project's that runs, or the stand-in of
// one not made yet (standIn), where every new chat begins (newThread). Sending has the page make a workspace
// where there is none (spinboxEnsure) and, where its person chose no checkout, say which it works in
// (spinboxThreadBase), since two agents in one write over each other. Then it moves the draft, and sends it.
import { msg, useMessages } from "gt-react";
import { useAtomValue } from "@effect/atom-react";
import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentCatalogState } from "@t3tools/client-runtime/state/connections";
import type { ComposerDispatchMode } from "@t3tools/client-runtime/state/composer-dispatch";
import { sessionDeniesScope } from "@t3tools/client-runtime/state/session";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { PreviewAnnotationPayload } from "@t3tools/contracts/ipc";
import { useRouter } from "@tanstack/react-router";
import * as Atom from "effect/reactivity/Atom";
import { useEffect, useRef, useState } from "react";

import type { EnvironmentOption } from "../components/BranchToolbar.logic";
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
import { seedDraftModelSelection } from "../lib/seedDraftModelSelection";
import { useStableCallback } from "../hooks/useStableCallback";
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
  spinboxProjectAt,
  useOpenSpinboxEnvironment,
  useSpinboxEnvironments,
} from "./environments";
import { carryFanoutSelections } from "../components/chat/useDraftEnvironmentRouting";
import { ensuredWorkspace } from "./projects";
import { isStandIn, type SpinboxProject, STAND_IN, standInRef } from "./standIn";

declare global {
  interface Window {
    spinboxThreadBase?: (workspaceId: string) => Promise<unknown>;
  }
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
  keepWaiting(asks);
}

/**
 * The last message that waits for its workspace, kept by the tab: a page loaded again while the person is
 * asked for their passkey forgets what its drafts asked for, and sends this one again.
 */
const WAITS = "spinbox-waits";
interface Waited {
  readonly draftId: DraftId;
  readonly workspaceId?: string | undefined;
}
function keepWaiting(asks: ReadonlyMap<DraftId, Ask>): void {
  const waiting = [...asks].findLast(([, ask]) => ask.wait?.step === "asked");
  if (!waiting) return sessionStorage.removeItem(WAITS);
  const [draftId, { workspaceId }] = waiting;
  sessionStorage.setItem(WAITS, JSON.stringify({ draftId, workspaceId } satisfies Waited));
}
/** What a page of this tab left waiting: not what waits in this one. */
function leftWaiting(): Waited | undefined {
  const kept = sessionStorage.getItem(WAITS);
  const left = kept === null ? undefined : (JSON.parse(kept) as Waited);
  return left && !askOf(left.draftId)?.wait ? left : undefined;
}

/** The draft whose message a page of this tab left waiting, where it can still be sent in one of projects. */
export function draftLeftWaiting(projects: ReadonlyArray<SpinboxProject>): DraftId | undefined {
  const draftId = leftWaiting()?.draftId;
  const draft = draftId && useComposerDraftStore.getState().getDraftSession(draftId);
  if (!draft || draft.promotedTo || !isStandIn(draft.environmentId)) return undefined;
  return projects.some((p) => p.id === draft.projectId) ? draftId : undefined;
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
 * and by one view alone. One that a page of this tab left waiting asks for its workspace again, by make.
 */
export function useSendInWorkspace(
  draftId: DraftId | null,
  send: (event: undefined, ...how: HowSent) => Promise<void>,
  make: SpinboxDraftWorkspace["make"],
): void {
  const asks = make !== undefined;
  const ask = useStableCallback(() => make?.());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks for what the person asked of the page this one was loaded over
  useEffect(() => {
    if (draftId === null || !asks) return;
    const left = leftWaiting();
    if (left?.draftId !== draftId) return;
    setAsk(draftId, { workspaceId: left.workspaceId });
    ask();
  }, [draftId, asks, ask]);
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

export interface OwnCheckout {
  readonly chosen: boolean;
  readonly choose: () => void;
}

export interface SpinboxDraftWorkspace {
  /** Where the draft can run: a new workspace, and each of its project's that runs. Undefined for what is
   * not a draft of a Spinbox project. */
  readonly environments: ReadonlyArray<EnvironmentOption> | undefined;
  /** Has the draft run in one of those, with what is written in it. */
  readonly choose: ((environmentId: EnvironmentId) => void) | undefined;
  /** In a workspace that is there: whether the page is to say which checkout the draft works in, and what
   * leaves it to the page again. */
  readonly ownCheckout: OwnCheckout | undefined;
  /** What the draft waits for before it can be sent, in a few words. */
  readonly waitsFor: string | undefined;
  /** Has Spinbox make the draft's workspace where there is none, and say its checkout there, moves the draft
   * there, and has it sent (useSendInWorkspace). Nothing, for a draft with nothing to send. */
  readonly make: ((...how: HowSent) => void) | undefined;
  /** The message that waits for that, until T3 shows it or it is in the composer alone. */
  readonly sent: SentAhead | undefined;
}

/** A place a draft can run, with its workspace: none for one not made yet. */
type Place = EnvironmentOption & { readonly workspaceId: string | undefined };

/**
 * placesOf is where a draft of projectId can run: a new workspace, and each of the project's that runs or
 * that the draft is in. One never opened here has no environment yet, and goes by its own id.
 */
export function placesOf(
  projectId: string,
  isIn: EnvironmentId,
  environments: ReadonlyArray<SpinboxEnvironment>,
  catalog: EnvironmentCatalogState,
  newWorkspace: string,
): ReadonlyArray<Place> {
  const place = (environmentId: EnvironmentId, label: string, workspaceId?: string): Place => ({
    environmentId,
    projectId: null,
    label,
    isPrimary: false,
    machine: "cloud",
    workspaceId,
  });
  const theirs = environments.flatMap((e) => {
    if (e.projectId !== projectId) return [];
    const saved = savedEnvironmentId(catalog, e);
    if (e.state !== "ready" && e.state !== "waking" && saved !== isIn) return [];
    return [place(saved ?? EnvironmentId.make(e.workspaceId), e.label, e.workspaceId)];
  });
  return [place(STAND_IN, newWorkspace), ...theirs];
}

/** In the checkout of a workspace, and not in a worktree beside it, which its person has not chosen. */
const ROOT = {
  environmentSelection: "manual",
  loadBalancedEnvironmentId: null,
  envMode: "local",
  // Spinbox fetched what a worktree starts from, with credentials the workspace's T3 may not have.
  startFromOrigin: false,
  branch: null,
  worktreePath: null,
  workspaceExplicit: false,
  checkoutPullRequest: null,
} as const;

/** Puts an unsent draft, and what is written in it, in another place: in a worktree from base, if any. */
function placeDraft(
  draftId: DraftId,
  projectRef: ScopedProjectRef,
  base: string | null = null,
): void {
  const { getDraftSession, setDraftThreadContext } = useComposerDraftStore.getState();
  const draft = getDraftSession(draftId);
  if (!draft) return;
  carryFanoutSelections(draft, projectRef.environmentId);
  setDraftThreadContext(draftId, {
    projectRef,
    ...ROOT,
    envMode: base === null ? "local" : "worktree",
    branch: base,
  });
}
/** Moves an unsent draft, with what is written in it, to a new workspace of projectId's. */
export function moveDraftToNewWorkspace(draftId: DraftId, projectId: string): void {
  const store = useComposerDraftStore.getState();
  const draft = store.getDraftSession(draftId);
  if (!draft || draft.promotedTo) return;
  const ref = standInRef(projectId);
  carryFanoutSelections(draft, ref.environmentId);
  store.setLogicalProjectDraftThreadId(scopedProjectKey(ref), ref, draftId, ROOT);
  seedDraftModelSelection(draftId, ref);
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

/** useSpinboxDraftWorkspace is where an unsent draft of a Spinbox project runs. */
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
  const chosen = useRef<object | null>(null);
  const [opening, setOpening] = useState<{ readonly of: DraftId; readonly label: string } | null>(
    null,
  );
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
    return {
      environments: undefined,
      choose: undefined,
      ownCheckout: undefined,
      waitsFor: undefined,
      make: undefined,
      sent,
    };
  }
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
  /** The checkout of a workspace's, once the workspace is open here. */
  const checkoutOf = async (workspaceId: string): Promise<ScopedProjectRef> => {
    const opened = await open(workspaceId, { to: "here" });
    if ("error" in opened) throw new Error(opened.error);
    const { environmentId, id } = await projectAt(opened.environmentId, opened.environment.dir);
    return scopeProjectRef(environmentId, id);
  };
  const move = async (wait: NonNullable<Ask["wait"]>, before: string | undefined) => {
    const workspaceId = before ?? ensuredWorkspace(await window.spinboxEnsure?.(projectId, true));
    setAsk(draftId, { workspaceId, wait });
    const ref = await checkoutOf(workspaceId);
    await mayWriteIn(ref.environmentId, m);
    const { base, amiss } = await threadBase(workspaceId);
    const current = useComposerDraftStore.getState().getDraftSession(draftId);
    if (!current || current.promotedTo) return setAsk(draftId, undefined);
    placeDraft(draftId, ref, base);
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
    if (ask?.wait || opening?.of === draftId || !says) return;
    // What the composer shows is what the thread runs on, whatever the workspace's T3 would pick.
    if (standsIn && project && !composer?.activeProvider) {
      setModelSelection(draftId, project.defaultModelSelection);
    }
    const before = standsIn
      ? opensAgain(ask?.workspaceId, projectId, environments)
      : places.find((p) => p.environmentId === draft.environmentId)?.workspaceId;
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
  const places = placesOf(
    projectId,
    draft.environmentId,
    environments,
    catalog,
    m(msg("New workspace")),
  );
  const choose = (to: EnvironmentId) => {
    const place = places.find((p) => p.environmentId === to);
    if (!place || askOf(draftId)?.wait) return;
    // The last one chosen is where the draft goes, whichever opens first.
    const mine = {};
    chosen.current = mine;
    setOpening(null);
    if (place.workspaceId === undefined) return moveDraftToNewWorkspace(draftId, projectId);
    setOpening({ of: draftId, label: place.label });
    checkoutOf(place.workspaceId)
      .then((ref) => {
        const now = useComposerDraftStore.getState().getDraftSession(draftId);
        // Another project was chosen for it meanwhile, or it was sent.
        if (chosen.current !== mine || now?.promotedTo || now?.projectId !== draft.projectId)
          return;
        placeDraft(draftId, ref);
        seedDraftModelSelection(draftId, ref);
      })
      .catch((error: unknown) => {
        if (chosen.current !== mine) return;
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: m(msg("Could not open the workspace")),
            description: why(error),
          }),
        );
      })
      .finally(() => {
        if (chosen.current === mine) setOpening(null);
      });
  };
  const own =
    !standsIn &&
    !draft.workspaceExplicit &&
    draft.worktreePath === null &&
    draft.checkoutPullRequest === undefined;
  // Once it was asked for, T3 sends.
  const settled = asked?.wait !== undefined && asked.wait.step !== "asked";
  return {
    environments: places,
    choose,
    ownCheckout: standsIn
      ? undefined
      : {
          chosen: own,
          choose: () => useComposerDraftStore.getState().setDraftThreadContext(draftId, ROOT),
        },
    waitsFor:
      asked?.wait?.step === "asked"
        ? standsIn
          ? m(msg("Starting a workspace"))
          : m(msg("Starting the agent"))
        : opening?.of === draftId
          ? m(msg`Opening ${{ workspace: opening.label }}`)
          : undefined,
    make: standsIn || (own && !settled) ? make : undefined,
    sent,
  };
}

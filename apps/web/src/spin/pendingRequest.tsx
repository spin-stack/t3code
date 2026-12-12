import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type RuntimeRequestId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useEffect, useRef, useState } from "react";

import type { ChatComposerHandle } from "../components/chat/ChatComposer";
import { ComposerBanner } from "../components/chat/ComposerBanner";
import { ComposerPendingApprovalActions } from "../components/chat/ComposerPendingApprovalActions";
import { ComposerPendingUserInputPanel } from "../components/chat/ComposerPendingUserInputPanel";
import {
  usePendingThreadRequests,
  usePendingUserInputDraft,
} from "../components/chat/usePendingThreadRequests";
import { Button } from "../components/ui/button";
import { SidebarInset } from "../components/ui/sidebar";
import { Textarea } from "../components/ui/textarea";
import { useComposerDraftStore } from "../composerDraftStore";
import { useStableCallback } from "../hooks/useStableCallback";
import type { PendingApproval, PendingUserInput } from "../session-logic";
import { useQuietThreadProjection } from "../state/entities";
import { useEnvironmentScope } from "../state/session";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { useSpinboxEnvironments } from "./environments";
import {
  acceptCommandId,
  approvalToAccept,
  oldestRequest,
  readApprove,
  type ShownRequest,
  showingOf,
  type SpinboxChat,
} from "./pendingRequest.logic";

type Requests = ReturnType<typeof usePendingThreadRequests>;

/**
 * The thread's oldest pending approval or question, and nothing else of the chat: the Inbox's side
 * panel. It tells the page what it shows, accepts the page's approve of it, and tells the page each
 * answer T3 committed to it.
 */
export function SpinboxPendingRequest({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const projection = useQuietThreadProjection(threadRef)?.projection ?? null;
  const canOperate = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const setComposerDraftPrompt = useComposerDraftStore((store) => store.setPrompt);
  const promptRef = useRef("");
  const composerRef = useRef<ChatComposerHandle | null>(null);
  const [error, setError] = useState<string | null>(null);
  const requests = usePendingThreadRequests({
    environmentId: threadRef.environmentId,
    activeThreadId: threadRef.threadId,
    serverProjection: projection,
    supportsQuestionAttachments: false,
    // The thread's own draft: text an option displaces waits in the whole chat's composer.
    composerDraftTarget: threadRef,
    setComposerDraftPrompt,
    promptRef,
    composerRef,
    setThreadError: (_threadId, message) => setError(message),
  });
  const shown = oldestRequest(requests.activePendingApproval, requests.activePendingUserInput);
  // An error is about the request it was given for; another on screen starts clean.
  const [errorFor, setErrorFor] = useState(shown?.requestId);
  if (errorFor !== shown?.requestId) {
    setErrorFor(shown?.requestId);
    setError(null);
  }
  const workspaceId = useSpinboxEnvironments().find(
    (e) => e.environmentId !== "" && e.environmentId === threadRef.environmentId,
  )?.workspaceId;
  const accepting = useSpinboxPage({
    chat: workspaceId === undefined ? undefined : { workspaceId, thread: threadRef.threadId },
    threadRef,
    projection,
    shown,
    count: requests.pendingApprovals.length + requests.pendingUserInputs.length,
    setError,
  });
  return (
    <SidebarInset
      aria-label="Pending request"
      aria-busy={projection === null}
      className="h-dvh overflow-y-auto"
    >
      {shown === null && error === null ? null : (
        <div className="flex flex-col gap-3 p-3 text-sm">
          {shown === null ? null : "questions" in shown ? (
            <Question
              threadRef={threadRef}
              input={shown}
              requests={requests}
              disabled={!canOperate}
            />
          ) : (
            <Approval
              approval={shown}
              requests={requests}
              disabled={!canOperate}
              accepting={accepting === shown.requestId}
            />
          )}
          {error === null ? null : (
            <p role="alert" className="text-destructive text-xs">
              {error}
            </p>
          )}
        </div>
      )}
    </SidebarInset>
  );
}

/**
 * The page framing the panel, through the shim: told each change of what the panel shows once the
 * thread has loaded, heard for its approve, and told each answer T3 committed to a request the
 * panel showed. Answers the request the page's approve is accepting, while it does.
 */
function useSpinboxPage(input: {
  readonly chat: SpinboxChat | undefined;
  readonly threadRef: ScopedThreadRef;
  readonly projection: ThreadStructure | null;
  readonly shown: ShownRequest | null;
  readonly count: number;
  readonly setError: (message: string) => void;
}): RuntimeRequestId | null {
  const { chat, threadRef, projection, shown, count, setError } = input;
  const respond = useOrchestrationCommand(threadEnvironment.respondToApproval, {
    reportFailure: false,
  });
  const [accepting, setAccepting] = useState<RuntimeRequestId | null>(null);
  const told = useRef<string | undefined>(undefined);
  const onScreen = useRef<RuntimeRequestId | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the page framing this client what the panel shows, and each answer T3 committed to what it showed
  useEffect(() => {
    if (projection === null) return;
    const left = onScreen.current;
    onScreen.current = shown?.requestId ?? null;
    if (left !== null && left !== onScreen.current) {
      const resolved = projection.runtimeRequests.some(
        (request) => request.id === left && request.status === "resolved",
      );
      if (resolved) window.spinboxAnswered?.(left);
    }
    const showing = chat === undefined ? undefined : showingOf(chat, shown, count);
    const said = showing === undefined ? undefined : JSON.stringify(showing);
    if (said === told.current) return;
    told.current = said;
    if (showing !== undefined) window.spinboxShowing?.(showing);
  });
  const approve = useStableCallback(async (asked: unknown) => {
    const request = readApprove(asked);
    const approval = request && chat && approvalToAccept(request, chat, shown);
    if (!approval) return;
    setAccepting(approval.requestId);
    const result = await respond({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        requestId: approval.requestId,
        decision: "accept",
        commandId: acceptCommandId(approval.requestId),
      },
    });
    setAccepting(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      const message = failure instanceof Error ? failure.message : "Failed to approve.";
      setError(message);
      window.spinboxAnswered?.(approval.requestId, message);
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for the page's approve, which the shim hands this window as a "spinbox:approve" event
  useEffect(() => {
    const heard = (event: Event) => void approve((event as CustomEvent<unknown>).detail);
    window.addEventListener("spinbox:approve", heard);
    return () => window.removeEventListener("spinbox:approve", heard);
  }, [approve]);
  return accepting;
}

function Approval(props: {
  readonly approval: PendingApproval;
  readonly requests: Requests;
  readonly disabled: boolean;
  readonly accepting: boolean;
}) {
  const { approval, requests } = props;
  return (
    <section aria-label="Approval" className="flex flex-col gap-2">
      <pre className="max-h-60 overflow-auto whitespace-pre-wrap wrap-anywhere font-mono text-xs">
        {approval.detail || approval.requestKind}
      </pre>
      {approval.reason ? <p className="text-muted-foreground">{approval.reason}</p> : null}
      {approval.responseCapability === "live" ? null : (
        <p className="text-warning">Provider process is gone. Open the chat to restart the run.</p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <ComposerPendingApprovalActions
          requestId={approval.requestId}
          isResponding={
            props.accepting || requests.respondingRequestIds.includes(approval.requestId)
          }
          canRespond={approval.responseCapability === "live"}
          disabled={props.disabled}
          options={approval.options}
          onRespondToApproval={requests.onRespondToApproval}
        />
      </div>
    </section>
  );
}

// The panel shows the question and its options; in the chat the composer holds the typed answer.
function Question(props: {
  readonly threadRef: ScopedThreadRef;
  readonly input: PendingUserInput;
  readonly requests: Requests;
  readonly disabled: boolean;
}) {
  const { threadRef, input, requests } = props;
  const draft = usePendingUserInputDraft({
    environmentId: threadRef.environmentId,
    activeThreadId: threadRef.threadId,
    activePendingUserInput: input,
    supportsQuestionAttachments: false,
  });
  const progress = draft.activePendingProgress;
  const active = progress?.activeQuestion ?? null;
  if (progress === null || active === null) return null;
  const busy = props.disabled || requests.activePendingIsResponding;
  return (
    <section aria-label="Question" className="flex flex-col gap-2">
      <ComposerBanner.Root variant="info">
        <ComposerPendingUserInputPanel
          pendingUserInputs={requests.pendingUserInputs}
          cwd={undefined}
          threadRef={threadRef}
          disabled={props.disabled}
          respondingRequestIds={requests.activePendingIsResponding ? [input.requestId] : []}
          answers={draft.activePendingDraftAnswers}
          questionIndex={draft.activePendingQuestionIndex}
          onToggleOption={requests.onSelectActivePendingUserInputOption}
          onAdvance={requests.onAdvanceActivePendingUserInputStable}
          onDismiss={requests.onDismissUserInput}
        />
      </ComposerBanner.Root>
      <form
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          requests.onAdvanceActivePendingUserInput();
        }}
      >
        {active.allowCustomAnswer === false ? null : (
          <Textarea
            aria-label="Your answer"
            placeholder="Type your answer"
            value={progress.customAnswer}
            disabled={busy}
            onChange={(event) =>
              requests.onChangeActivePendingUserInputCustomAnswer(active.id, event.target.value)
            }
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.shiftKey) return;
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }}
          />
        )}
        <div className="flex justify-end">
          <Button type="submit" size="sm" disabled={busy || !progress.canAdvance}>
            {progress.isLastQuestion ? "Submit" : "Next"}
          </Button>
        </div>
      </form>
    </section>
  );
}

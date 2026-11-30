import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import { useRef, useState } from "react";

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
import type { PendingApproval, PendingUserInput } from "../session-logic";
import { useQuietThreadProjection } from "../state/entities";
import { useEnvironmentScope } from "../state/session";

type Requests = ReturnType<typeof usePendingThreadRequests>;

/** The thread's oldest pending approval or question, and nothing else of the chat. */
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
    composerDraftTarget: threadRef,
    setComposerDraftPrompt,
    promptRef,
    composerRef,
    setThreadError: (_threadId, message) => setError(message),
  });
  const approval = requests.activePendingApproval;
  const question = requests.activePendingUserInput;
  // Each list is oldest first (session-logic), so the older of the two heads is the oldest request.
  const shown =
    approval !== null && (question === null || approval.createdAt <= question.createdAt)
      ? approval
      : question;
  return (
    <SidebarInset aria-label="Pending request" className="h-dvh overflow-y-auto">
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
            <Approval approval={shown} requests={requests} disabled={!canOperate} />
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

function Approval(props: {
  readonly approval: PendingApproval;
  readonly requests: Requests;
  readonly disabled: boolean;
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
          isResponding={requests.respondingRequestIds.includes(approval.requestId)}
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

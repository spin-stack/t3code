import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { deriveWorkspaceMutationId } from "@t3tools/client-runtime/state/threads";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { lazy, Suspense, useEffect, useRef, useState } from "react";

import { TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR } from "../components/chat/composerFocusRedirect";
import { SidebarInset } from "../components/ui/sidebar";
import { useStableCallback } from "../hooks/useStableCallback";
import { isEditableFocused } from "../lib/editableFocus";
import { registerCommands } from "../shortcuts/dispatcher";
import { useQuietThreadVisibleTurnItems, useThreadCheckpointSummaries } from "../state/entities";
import { type ChangedFiles, type FileStep, keyStep, readFileStep, stepFile } from "./changes.logic";

const DiffPanel = lazy(() => import("../components/DiffPanel"));

const T3_OPEN = `${TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR},[data-thread-find-bar]`;

/**
 * The thread's diff panel, and nothing else of the chat: a task page's Changes tab. A comment on a
 * line goes to the thread's own composer draft, as from the panel beside the whole chat, and the
 * next message sent there carries it. j and k, and the page's word for them, show the next and the
 * previous file, which the panel scrolls to and marks.
 */
export function SpinboxChanges({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  // The whole chat's refresh: the diff is read again after each change the agent may have made.
  const items = useQuietThreadVisibleTurnItems(threadRef);
  const turns = useThreadCheckpointSummaries(threadRef);
  const workspaceMutationId = deriveWorkspaceMutationId(items, turns.at(-1)?.completedAt ?? null);
  const threadKey = scopedThreadKey(threadRef);
  const diff = useRef<ChangedFiles>(null);
  const [mark, setMark] = useState<{ readonly threadKey: string; readonly fileKey: string }>();
  const marked = mark?.threadKey === threadKey ? mark.fileKey : null;
  const step = useStableCallback((to: FileStep) => {
    const shown = diff.current;
    const file = shown && stepFile(shown.files, marked, to);
    if (file && shown.reveal(file.filePath)) setMark({ threadKey, fileKey: file.fileKey });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hears the page's step, which the shim hands this window as a "spinbox:show-file" event, and j and k pressed here, which then never reach the page
  useEffect(() => {
    const heard = (event: Event) => {
      const to = readFileStep((event as CustomEvent<unknown>).detail);
      if (to) step(to);
    };
    window.addEventListener("spinbox:show-file", heard);
    const disposeKeys = registerCommands(
      {},
      {
        onKeyDown: (event) => {
          const to = keyStep(event, {
            inField: isEditableFocused(event.target),
            t3Open: document.querySelector(T3_OPEN) !== null,
          });
          if (!to) return false;
          event.preventDefault();
          step(to);
        },
      },
    );
    return () => {
      window.removeEventListener("spinbox:show-file", heard);
      disposeKeys();
    };
  }, [step]);
  return (
    // oxlint-disable-next-line t3code/no-untranslated-copy -- Spinbox's own copy, in English as its dashboard is
    <SidebarInset aria-label="Changes" className="h-dvh min-h-0 overflow-hidden">
      {/* The file's own toggle in its header: the one element of a header outside the viewer's shadow root. */}
      {marked ? (
        <style>{`[data-diff-file-key="${CSS.escape(marked)}"]{background-color:var(--primary)}[data-diff-file-key="${CSS.escape(marked)}"] svg{color:var(--primary-foreground)}`}</style>
      ) : null}
      <Suspense fallback={null}>
        <DiffPanel
          key={threadKey}
          mode="embedded"
          threadRef={threadRef}
          composerDraftTarget={threadRef}
          workspaceMutationId={workspaceMutationId}
          visible
          filesRef={diff}
        />
      </Suspense>
    </SidebarInset>
  );
}

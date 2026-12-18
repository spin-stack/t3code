import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { deriveWorkspaceMutationId } from "@t3tools/client-runtime/state/threads";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { lazy, Suspense } from "react";

import { SidebarInset } from "../components/ui/sidebar";
import { useQuietThreadVisibleTurnItems, useThreadCheckpointSummaries } from "../state/entities";

const DiffPanel = lazy(() => import("../components/DiffPanel"));

/**
 * The thread's diff panel, and nothing else of the chat: a task page's Changes tab. A comment on a
 * line goes to the thread's own composer draft, as from the panel beside the whole chat, and the
 * next message sent there carries it.
 */
export function SpinboxChanges({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  // The whole chat's refresh: the diff is read again after each change the agent may have made.
  const items = useQuietThreadVisibleTurnItems(threadRef);
  const turns = useThreadCheckpointSummaries(threadRef);
  const workspaceMutationId = deriveWorkspaceMutationId(items, turns.at(-1)?.completedAt ?? null);
  return (
    // oxlint-disable-next-line t3code/no-untranslated-copy -- Spinbox's own copy, in English as its dashboard is
    <SidebarInset aria-label="Changes" className="h-dvh min-h-0 overflow-hidden">
      <Suspense fallback={null}>
        <DiffPanel
          key={scopedThreadKey(threadRef)}
          mode="embedded"
          threadRef={threadRef}
          composerDraftTarget={threadRef}
          workspaceMutationId={workspaceMutationId}
          visible
        />
      </Suspense>
    </SidebarInset>
  );
}

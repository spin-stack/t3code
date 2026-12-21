// What a new thread's draft says of its workspace, for spin/draftWorkspace: T3's choice of an
// environment, "manual" for one chosen and "auto" for the one Spinbox picks.
import type { DraftId } from "../composerDraftStore";
import { useComposerDraftStore } from "../composerDraftStore";
import { framed } from "./hidden";

interface InPlace {
  readonly branch?: string | null;
  readonly worktreePath?: string | null;
  readonly group?: unknown;
}

/**
 * whereSpinboxPicks is T3's new-thread handler whose draft starts where Spinbox picks, whatever the
 * one it reused was left at; but for a thread asked on a branch, a worktree or a group, which are
 * some workspace's. Outside Spinbox, the handler.
 */
export function whereSpinboxPicks<
  P,
  O extends InPlace,
  R extends { readonly draftId: DraftId } | null,
>(handler: (project: P, options?: O) => Promise<R>): (project: P, options?: O) => Promise<R> {
  return async (project, options) => {
    const opened = await handler(project, options);
    const inPlace =
      options !== undefined &&
      (options.branch != null || options.worktreePath != null || options.group !== undefined);
    if (opened !== null && framed() && !inPlace) {
      chooseWorkspace(opened.draftId, "auto");
    }
    return opened;
  };
}

/** Whether the draft starts in the workspace it shows ("manual"), or where Spinbox picks ("auto"). */
export function chooseWorkspace(draftId: DraftId, environmentSelection: "auto" | "manual"): void {
  useComposerDraftStore.getState().setDraftThreadContext(draftId, { environmentSelection });
}

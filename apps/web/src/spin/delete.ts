// The Undo of a task's start, where T3 may have made its thread: the dashboard framing this client
// asks it to delete that thread. The shim keeps each delete the page sends (spin-agent-delete-thread)
// in window.spinboxDeletes until this client takes it, and says so with "spinbox:delete"; the client
// answers each by window.spinboxDeleted (spin-agent-deleted-thread).
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { CommandId, type EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useEffect } from "react";

import { useStableCallback } from "../hooks/useStableCallback";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readThreadShell } from "../state/entities";
import { environmentShell } from "../state/shell";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { waitForAtomValue } from "../state/waitForAtomValue";
import { useOpenSpinboxEnvironment } from "./environments";
import { launchUnderWay } from "./launch";

/** A delete as the page sends it: the bridge's DeleteThreadRequest. */
interface Delete {
  readonly taskId: string;
  readonly workspaceId: string;
  readonly thread: string;
}

/** The bridge's DeleteThreadAnswer: T3 has no thread for the task, or why it may. */
export type SpinboxDeleted =
  | { readonly taskId: string }
  | { readonly taskId: string; readonly error: string };

declare global {
  interface Window {
    spinboxDeletes?: unknown[];
    spinboxDeleted?: (answer: SpinboxDeleted) => void;
  }
}

const isText = (v: unknown): v is string => typeof v === "string" && v !== "";
const fieldsOf = (v: unknown) =>
  typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;

/** readSpinboxDelete is a delete the page sent, whole, or undefined. */
export function readSpinboxDelete(told: unknown): Delete | undefined {
  const r = fieldsOf(told);
  if (!r || !isText(r.taskId) || !isText(r.workspaceId) || !isText(r.thread)) return undefined;
  return { taskId: r.taskId, workspaceId: r.workspaceId, thread: r.thread };
}

/**
 * createSpinboxDeleter runs T3's thread.delete for each delete the page sent, under the command id
 * spin-delete:<taskId> - T3 replays a command id it has committed, so a delete sent again deletes
 * once - after the task's launch this client has under way, and answers the page
 * (window.spinboxDeleted).
 */
export function createSpinboxDeleter(deps: {
  /** The task's launch this client has not answered yet (launchUnderWay). */
  readonly launching: (taskId: string) => Promise<void> | undefined;
  /** Opens the workspace where it is (createSpinboxOpener): paired where it has to be. */
  readonly open: (
    workspaceId: string,
  ) => Promise<{ readonly environmentId: EnvironmentId } | { readonly error: string }>;
  /** T3's thread.delete. */
  readonly remove: (
    environmentId: EnvironmentId,
    input: { readonly commandId: CommandId; readonly threadId: ThreadId },
  ) => Promise<void>;
  /** Whether T3 has the thread, as far as the environment's threads say. */
  readonly has: (environmentId: EnvironmentId, threadId: ThreadId) => Promise<boolean>;
}) {
  const deleted = async (d: Delete): Promise<SpinboxDeleted> => {
    await deps.launching(d.taskId);
    const opened = await deps.open(d.workspaceId);
    if ("error" in opened) return { taskId: d.taskId, error: opened.error };
    const threadId = ThreadId.make(d.thread);
    try {
      await deps.remove(opened.environmentId, {
        commandId: CommandId.make(`spin-delete:${d.taskId}`),
        threadId,
      });
    } catch (error) {
      // T3 refuses to delete a thread it never made, and says only that it found none.
      if (await deps.has(opened.environmentId, threadId)) throw error;
    }
    return { taskId: d.taskId };
  };
  return async (told: unknown): Promise<void> => {
    const remove = readSpinboxDelete(told);
    const taskId = remove?.taskId ?? fieldsOf(told)?.taskId;
    if (!isText(taskId)) return;
    const answer: SpinboxDeleted =
      remove === undefined
        ? { taskId, error: "The delete is not one this client reads." }
        : await deleted(remove).catch((error: unknown) => ({
            taskId,
            error: error instanceof Error ? error.message : String(error),
          }));
    window.spinboxDeleted?.(answer);
  };
}

/** Whether the environment's threads, once its server has said them, have the thread. Not said in
 * time, it may. */
async function hasThread(environmentId: EnvironmentId, threadId: ThreadId) {
  const said = await waitForAtomValue({
    registry: appAtomRegistry,
    atom: environmentShell.hasSnapshotAtom(environmentId),
    predicate: (has) => has,
    timeoutMs: 30_000,
  });
  return !said || readThreadShell(scopeThreadRef(environmentId, threadId)) !== null;
}

/**
 * SpinboxDelete deletes the threads the page asks this client to (window.spinboxDeletes,
 * "spinbox:delete"), each taken once. It draws nothing.
 */
export function SpinboxDelete() {
  const open = useOpenSpinboxEnvironment();
  const deleteThread = useOrchestrationCommand(threadEnvironment.delete, { reportFailure: false });
  const take = useStableCallback(
    createSpinboxDeleter({
      launching: launchUnderWay,
      open: (workspaceId) => open(workspaceId, { to: "here" }),
      remove: async (environmentId, input) => {
        const deleted = await deleteThread({ environmentId, input });
        if (deleted._tag === "Failure") throw squashAtomCommandFailure(deleted);
      },
      has: hasThread,
    }),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- takes what the page framing this client asked to delete, outside React, and what it asked before this mounted
  useEffect(() => {
    const takeAll = () => {
      for (const told of window.spinboxDeletes?.splice(0) ?? []) void take(told);
    };
    window.addEventListener("spinbox:delete", takeAll);
    takeAll();
    return () => window.removeEventListener("spinbox:delete", takeAll);
  }, [take]);
  return null;
}

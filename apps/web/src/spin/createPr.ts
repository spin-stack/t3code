// Open PR on a task's page: the dashboard framing this client asks it to open the pull request of a
// thread's checkout. The shim keeps each request the page sends (spin-agent-create-pr) in
// window.spinboxCreatePrs until this client takes it, and says so with "spinbox:create-pr"; the
// client answers each by window.spinboxCreatedPr (spin-agent-created-pr).
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { type EnvironmentId, type GitRunStackedActionResult, ThreadId } from "@t3tools/contracts";
import { projectScriptCwd } from "@t3tools/shared/projectScripts";
import { useEffect } from "react";

import { useStableCallback } from "../hooks/useStableCallback";
import { randomUUID } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readProject, readThreadShell } from "../state/entities";
import { environmentShell } from "../state/shell";
import { vcsActionManager } from "../state/vcs";
import { waitForAtomValue } from "../state/waitForAtomValue";
import { useOpenSpinboxEnvironment } from "./environments";

/** A request as the page sends it: the bridge's CreatePrRequest. */
interface CreatePr {
  readonly workspaceId: string;
  readonly thread: string;
}

/** The bridge's CreatePrAnswer: the pull request of the thread's checkout, or why there is none. */
export type SpinboxCreatedPr =
  | (CreatePr & { readonly number: number; readonly url: string })
  | (CreatePr & { readonly error: string });

declare global {
  interface Window {
    spinboxCreatePrs?: unknown[];
    spinboxCreatedPr?: (answer: SpinboxCreatedPr) => void;
  }
}

const isText = (v: unknown): v is string => typeof v === "string" && v !== "";

/** readSpinboxCreatePr is a request the page sent, whole, or undefined. */
export function readSpinboxCreatePr(told: unknown): CreatePr | undefined {
  if (typeof told !== "object" || told === null) return undefined;
  const r = told as Record<string, unknown>;
  if (!isText(r.workspaceId) || !isText(r.thread)) return undefined;
  return { workspaceId: r.workspaceId, thread: r.thread };
}

/** Where T3 keeps a thread's files: its worktree, where it has one, in its project's root. */
interface Checkout {
  readonly worktreePath: string | null;
  readonly workspaceRoot: string;
}

/**
 * createSpinboxPrCreator runs T3's create_pr on the checkout of each thread the page names, as T3's
 * git controls run it on that thread, and answers the page (window.spinboxCreatedPr) with the pull
 * request T3 opened or found open, or with why it named none.
 */
export function createSpinboxPrCreator(deps: {
  /** Opens the workspace where it is (createSpinboxOpener): paired where it has to be. */
  readonly open: (
    workspaceId: string,
  ) => Promise<{ readonly environmentId: EnvironmentId } | { readonly error: string }>;
  /** The thread's checkout, or undefined where the environment's threads do not have it. */
  readonly checkout: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ) => Promise<Checkout | undefined>;
  /** T3's git.runStackedAction, rejecting with T3's error. */
  readonly run: (
    target: { readonly environmentId: EnvironmentId; readonly cwd: string },
    input: { readonly action: "create_pr"; readonly threadId: ThreadId },
  ) => Promise<Pick<GitRunStackedActionResult, "pr" | "toast">>;
}) {
  const created = async (asked: CreatePr) => {
    const opened = await deps.open(asked.workspaceId);
    if ("error" in opened) return { error: opened.error };
    const threadId = ThreadId.make(asked.thread);
    const checkout = await deps.checkout(opened.environmentId, threadId);
    if (checkout === undefined) {
      return { error: `T3 has no thread ${asked.thread} in this workspace.` };
    }
    // The checkout T3's git controls act on for the thread (ChatView's gitCwd).
    const cwd = projectScriptCwd({
      project: { cwd: checkout.workspaceRoot },
      worktreePath: checkout.worktreePath,
    });
    // The thread id links the pull request to the thread, which is how Spin learns of it.
    const { pr, toast } = await deps.run(
      { environmentId: opened.environmentId, cwd },
      { action: "create_pr", threadId },
    );
    // A pull request T3 opened and could not read back has no number to answer with.
    if (
      (pr.status === "created" || pr.status === "opened_existing") &&
      pr.number !== undefined &&
      isText(pr.url)
    ) {
      return { number: pr.number, url: pr.url };
    }
    return { error: `T3 named no pull request: ${toast.title}.` };
  };
  return async (told: unknown): Promise<void> => {
    const asked = readSpinboxCreatePr(told);
    // Answers are matched by workspace and thread: a request without them cannot be answered.
    if (asked === undefined) return;
    const answer = await created(asked).catch((error: unknown) => ({
      error: error instanceof Error ? error.message : String(error),
    }));
    window.spinboxCreatedPr?.({ ...asked, ...answer });
  };
}

/** The thread's checkout, once the environment's server has said its threads. */
async function threadCheckout(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): Promise<Checkout | undefined> {
  await waitForAtomValue({
    registry: appAtomRegistry,
    atom: environmentShell.hasSnapshotAtom(environmentId),
    predicate: (has) => has,
    timeoutMs: 30_000,
  });
  const thread = readThreadShell(scopeThreadRef(environmentId, threadId));
  if (thread === null) return undefined;
  const project = readProject(scopeProjectRef(environmentId, thread.projectId));
  if (project === null) return undefined;
  return { worktreePath: thread.worktreePath, workspaceRoot: project.workspaceRoot };
}

/**
 * SpinboxCreatePr opens the pull requests the page asks this client to (window.spinboxCreatePrs,
 * "spinbox:create-pr"), each taken once. It draws nothing.
 */
export function SpinboxCreatePr() {
  const open = useOpenSpinboxEnvironment();
  const take = useStableCallback(
    createSpinboxPrCreator({
      open: (workspaceId) => open(workspaceId, { to: "here" }),
      checkout: threadCheckout,
      run: async (target, input) => {
        const ran = await runAtomCommand(
          appAtomRegistry,
          vcsActionManager.runStackedAction(target),
          { actionId: randomUUID(), ...input },
          { reportFailure: false },
        );
        if (ran._tag === "Failure") throw squashAtomCommandFailure(ran);
        return ran.value;
      },
    }),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- takes what the page framing this client asked to open a pull request for, outside React, and what it asked before this mounted
  useEffect(() => {
    const takeAll = () => {
      for (const told of window.spinboxCreatePrs?.splice(0) ?? []) void take(told);
    };
    window.addEventListener("spinbox:create-pr", takeAll);
    takeAll();
    return () => window.removeEventListener("spinbox:create-pr", takeAll);
  }, [take]);
  return null;
}

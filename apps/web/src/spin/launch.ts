// A new task's first turn, which the dashboard framing this client hands it to start: no RPC of
// Spinbox's takes a prompt. The shim keeps each launch the page sends (spin-agent-launch) in
// window.spinboxLaunches until this client takes it, and says so with "spinbox:launch"; the client
// answers each by window.spinboxLaunched (spin-agent-launched).
import { msg } from "gt-react";
import { m } from "../i18n/messages";
import {
  deriveThreadTitleSeed,
  type StartThreadTurnInput,
} from "@t3tools/client-runtime/operations";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { sessionDeniesScope } from "@t3tools/client-runtime/state/session";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  AuthOrchestrationOperateScope,
  CommandId,
  type EnvironmentId,
  ModelSelection,
  type ServerConfig,
  ThreadId,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useEffect } from "react";

import { useStableCallback } from "../hooks/useStableCallback";
import { newMessageId } from "../lib/utils";
import { resolveProjectDefaultProviderModelSelection } from "../providerInstances";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentServerConfigsAtom } from "../state/server";
import { environmentSession, sessionHasScope } from "../state/session";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { waitForAtomValue } from "../state/waitForAtomValue";
import { projectAt, useOpenSpinboxEnvironment } from "./environments";

/** A launch as the page sends it: the bridge's LaunchRequest. */
interface Launch {
  readonly taskId: string;
  readonly workspaceId: string;
  /** The T3 project the thread works in: the checkout an ensure answered. */
  readonly dir: string;
  /** The thread's id, which the page chose. */
  readonly thread: string;
  readonly text: string;
  readonly modelSelection?: ModelSelection;
  /** The workspace's root with no branch: a task at another ref gets a workspace at that ref. */
  readonly strategy: { readonly type: "root" };
}

/** The bridge's LaunchAnswer: the thread T3 launched for the task, or why it launched none. */
export type SpinboxLaunched =
  | { readonly taskId: string; readonly thread: string }
  | { readonly taskId: string; readonly error: string };

declare global {
  interface Window {
    spinboxLaunches?: unknown[];
    spinboxLaunched?: (answer: SpinboxLaunched) => void;
  }
}

const isText = (v: unknown): v is string => typeof v === "string" && v !== "";
const fieldsOf = (v: unknown) =>
  typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
const decodeModelSelection = Schema.decodeUnknownOption(ModelSelection);

/** readSpinboxLaunch is a launch the page sent, whole, or undefined. */
export function readSpinboxLaunch(told: unknown): Launch | undefined {
  const r = fieldsOf(told);
  const strategy = fieldsOf(r?.strategy);
  if (
    !r ||
    !isText(r.taskId) ||
    !isText(r.workspaceId) ||
    !isText(r.dir) ||
    !isText(r.thread) ||
    typeof r.text !== "string" ||
    r.text.trim() === "" ||
    strategy?.type !== "root" ||
    Object.keys(strategy).length !== 1
  ) {
    return undefined;
  }
  const modelSelection =
    r.modelSelection === undefined
      ? undefined
      : Option.getOrUndefined(decodeModelSelection(r.modelSelection));
  if (r.modelSelection !== undefined && modelSelection === undefined) return undefined;
  return {
    taskId: r.taskId,
    workspaceId: r.workspaceId,
    dir: r.dir,
    thread: r.thread,
    text: r.text,
    ...(modelSelection ? { modelSelection } : {}),
    strategy: { type: "root" },
  };
}

/**
 * launchModes is how a launch starts in project: on the model the page chose, else T3's default
 * for a new thread there (the project's, then the environment's), else the default model of the
 * first enabled provider that can run; in the project's runtime mode.
 */
export function launchModes(
  chosen: ModelSelection | undefined,
  config: Pick<ServerConfig, "settings" | "providers">,
  project: Pick<EnvironmentProject, "id" | "defaultModelSelection">,
) {
  const { settings } = resolveProjectSettings(config.settings, project.id, project);
  return {
    modelSelection:
      chosen ??
      settings.defaultModelSelection ??
      resolveProjectDefaultProviderModelSelection(config.providers, config.settings, project.id),
    runtimeMode: settings.defaultRuntimeMode,
  };
}

/** The launches this client has under way, by task, each settled once answered: a delete of the
 * task's thread waits for its launch (delete.ts), or T3 would make the thread after it. */
const launching = new Map<string, Promise<void>>();

/** launchUnderWay is the task's launch this client has not answered yet, or undefined. */
export const launchUnderWay = (taskId: string): Promise<void> | undefined => launching.get(taskId);

/**
 * createSpinboxLauncher starts each launch the page sent as T3's thread with the page's id, under
 * the command id spin-launch:<taskId> - T3 replays a command id it has committed, so a launch sent
 * again makes no second thread - and answers the page (window.spinboxLaunched).
 */
export function createSpinboxLauncher(deps: {
  /** Opens the workspace where it is (createSpinboxOpener): paired where it has to be. */
  readonly open: (
    workspaceId: string,
  ) => Promise<{ readonly environmentId: EnvironmentId } | { readonly error: string }>;
  readonly project: (environmentId: EnvironmentId, dir: string) => Promise<EnvironmentProject>;
  readonly config: (
    environmentId: EnvironmentId,
  ) => Promise<Pick<ServerConfig, "settings" | "providers">>;
  /** Settles once the environment's T3 has said whether this client may start a thread there. */
  readonly answered: (environmentId: EnvironmentId) => Promise<void>;
  /** T3's launch of a thread with its first turn, answering the thread it launched. */
  readonly start: (environmentId: EnvironmentId, input: StartThreadTurnInput) => Promise<ThreadId>;
}) {
  const launched = async (launch: Launch): Promise<SpinboxLaunched> => {
    const opened = await deps.open(launch.workspaceId);
    if ("error" in opened) return { taskId: launch.taskId, error: opened.error };
    const { environmentId } = opened;
    const project = await deps.project(environmentId, launch.dir);
    const { modelSelection, runtimeMode } = launchModes(
      launch.modelSelection,
      await deps.config(environmentId),
      project,
    );
    if (modelSelection === null) throw new Error("No provider in the workspace can run a task.");
    // T3 refuses a command until the session's grants have arrived, and a workspace paired a
    // moment ago has not said them yet (spin-stack/spin#3004).
    await deps.answered(environmentId);
    const title = deriveThreadTitleSeed({ text: launch.text, attachments: [] });
    const createdAt = new Date().toISOString();
    const createThread = {
      projectId: project.id,
      title,
      modelSelection,
      runtimeMode,
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdAt,
    } as const;
    const thread = await deps.start(environmentId, {
      commandId: CommandId.make(`spin-launch:${launch.taskId}`),
      threadId: ThreadId.make(launch.thread),
      message: { messageId: newMessageId(), role: "user", text: launch.text, attachments: [] },
      modelSelection,
      titleSeed: title,
      runtimeMode,
      interactionMode: "default",
      bootstrap: { createThread },
      createdAt,
    });
    return { taskId: launch.taskId, thread };
  };
  const answered = async (taskId: string, launch: Launch | undefined): Promise<void> => {
    const answer: SpinboxLaunched =
      launch === undefined
        ? { taskId, error: m(msg("The launch is not one this client reads.")) }
        : await launched(launch).catch((error: unknown) => ({
            taskId,
            error: error instanceof Error ? error.message : String(error),
          }));
    window.spinboxLaunched?.(answer);
  };
  return (told: unknown): Promise<void> => {
    const launch = readSpinboxLaunch(told);
    const taskId = launch?.taskId ?? fieldsOf(told)?.taskId;
    if (!isText(taskId)) return Promise.resolve();
    const run = answered(taskId, launch);
    launching.set(taskId, run);
    void run.finally(() => {
      if (launching.get(taskId) === run) launching.delete(taskId);
    });
    return run;
  };
}

/** The environment's server config, once its server has said it. */
async function serverConfig(environmentId: EnvironmentId) {
  const read = () => appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId);
  await waitForAtomValue({
    registry: appAtomRegistry,
    atom: environmentServerConfigsAtom,
    predicate: () => read() !== undefined,
    timeoutMs: 30_000,
  });
  const config = read();
  if (!config) throw new Error("The workspace's T3 did not say its settings.");
  return config;
}

/**
 * Settles once the environment's T3 has granted this client the right to operate its threads or
 * said it does not, or after 30 s: T3's check then says which.
 */
export async function sessionAnswered(environmentId: EnvironmentId) {
  await waitForAtomValue({
    registry: appAtomRegistry,
    atom: environmentSession.sessionStateAtom(environmentId),
    predicate: (session) =>
      sessionHasScope(session, AuthOrchestrationOperateScope) ||
      sessionDeniesScope(session, AuthOrchestrationOperateScope),
    timeoutMs: 30_000,
  });
}

/**
 * SpinboxLaunch starts what the page hands this client to launch (window.spinboxLaunches,
 * "spinbox:launch"), each taken once. It draws nothing.
 */
export function SpinboxLaunch() {
  const open = useOpenSpinboxEnvironment();
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const launch = useStableCallback(
    createSpinboxLauncher({
      open: (workspaceId) => open(workspaceId, { to: "here" }),
      project: projectAt,
      config: serverConfig,
      answered: sessionAnswered,
      start: async (environmentId, input) => {
        const started = await startTurn({ environmentId, input });
        if (started._tag === "Failure") throw squashAtomCommandFailure(started);
        return "threadId" in started.value ? started.value.threadId : input.threadId;
      },
    }),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- takes what the page framing this client asked to launch, outside React, and what it asked before this mounted
  useEffect(() => {
    const take = () => {
      for (const told of window.spinboxLaunches?.splice(0) ?? []) void launch(told);
    };
    window.addEventListener("spinbox:launch", take);
    take();
    return () => window.removeEventListener("spinbox:launch", take);
  }, [launch]);
  return null;
}

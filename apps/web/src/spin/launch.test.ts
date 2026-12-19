import type { StartThreadTurnInput } from "@t3tools/client-runtime/operations";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { createSpinboxLauncher, launchModes, readSpinboxLaunch } from "./launch";

const launch = {
  taskId: "task-1",
  workspaceId: "01a1f54c-0b33-7b64-ae5d-36864dcaf9cb",
  dir: "/workspace/qboot",
  thread: "0b33-7b64_ae5d",
  text: "Make the flaky checkpoint test pass",
  strategy: { type: "root" },
};
const opus = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-opus-4-6" };
const luna = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4-mini" };

// A launch is another origin's word: whole or not at all, so the page hears why nothing started.
describe("the launches the page sends", () => {
  it("takes a whole launch, with the model the page chose where it chose one", () => {
    expect(readSpinboxLaunch(launch)).toEqual(launch);
    expect(readSpinboxLaunch({ ...launch, modelSelection: opus })).toEqual({
      ...launch,
      modelSelection: opus,
    });
  });

  it.each([
    ["blank text", { ...launch, text: "  \n" }],
    ["no thread", { ...launch, thread: "" }],
    ["no checkout", { ...launch, dir: undefined }],
    ["a root with a branch", { ...launch, strategy: { type: "root", branch: "fix" } }],
    ["a worktree", { ...launch, strategy: { type: "worktree", baseRef: "main" } }],
    ["no strategy", { ...launch, strategy: undefined }],
    ["a model that names no provider", { ...launch, modelSelection: { model: "gpt-5.4" } }],
    ["not an object", "task-1"],
  ])("is nothing for %s", (_, told) => {
    expect(readSpinboxLaunch(told)).toBeUndefined();
  });
});

const decodeProvider = Schema.decodeUnknownSync(ServerProvider);
const provider = (instanceId: string, driver: string, status: string, model: string) =>
  decodeProvider({
    instanceId,
    driver,
    enabled: true,
    installed: true,
    version: "1.0.0",
    status,
    auth: { status: "authenticated" },
    checkedAt: "2026-11-30T00:00:00.000Z",
    models: [{ slug: model, name: model, isCustom: false, capabilities: null }],
  });
const claude = provider("claudeAgent", "claudeAgent", "ready", "claude-opus-4-6");
const codex = provider("codex", "codex", "ready", "gpt-5.4");
const project = { id: ProjectId.make("project-qboot"), defaultModelSelection: null };
const settings = (patch: Partial<ServerSettings> = {}): ServerSettings => ({
  ...DEFAULT_SERVER_SETTINGS,
  ...patch,
});
const projectDefaults = (defaults: object) =>
  settings({ projectSettingsOverrides: { [project.id]: defaults } });

// T3 needs a model to launch on. Without the page's, the launch takes the one T3 gives a new thread
// in the project, and else the first enabled provider that runs. T3 enables only Claude Code and
// Codex unless told otherwise, the two a Spinbox workspace carries; Cursor here is told nothing.
describe("the model and mode a launch starts on", () => {
  it.each([
    [
      "the page's, over every default",
      opus,
      projectDefaults({ defaultModelSelection: luna }),
      opus,
    ],
    ["the project's default", undefined, projectDefaults({ defaultModelSelection: luna }), luna],
    ["the environment's default", undefined, settings({ defaultModelSelection: luna }), luna],
    ["the first enabled provider's", undefined, settings(), opus],
  ])("is %s", (_, chosen, serverSettings, model) => {
    const providers = [provider("cursor", "cursor", "ready", "composer-2"), claude, codex];
    expect(
      launchModes(chosen, { settings: serverSettings, providers }, project).modelSelection,
    ).toEqual(model);
  });

  it("skips an enabled provider that cannot run for one that can", () => {
    const providers = [provider("claudeAgent", "claudeAgent", "error", "claude-opus-4-6"), codex];
    expect(launchModes(undefined, { settings: settings(), providers }, project)).toMatchObject({
      modelSelection: { instanceId: "codex", model: "gpt-5.4" },
    });
  });

  it("is none where no enabled provider runs", () => {
    const providers = [provider("cursor", "cursor", "ready", "composer-2")];
    expect(launchModes(undefined, { settings: settings(), providers }, project)).toMatchObject({
      modelSelection: null,
    });
  });

  it("runs in the project's runtime mode", () => {
    const config = { settings: projectDefaults({ defaultRuntimeMode: "approval-required" }) };
    expect(launchModes(opus, { ...config, providers: [claude] }, project).runtimeMode).toBe(
      "approval-required",
    );
  });
});

// The page waits on each launch it sent until it hears T3's thread for it or why there is none.
describe("launching a task", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const environmentId = EnvironmentId.make("e1");
  function launcher() {
    const page = { spinboxLaunched: vi.fn() };
    vi.stubGlobal("window", page);
    const deps = {
      open: vi.fn(
        async (_: string): Promise<{ environmentId: EnvironmentId } | { error: string }> => ({
          environmentId,
        }),
      ),
      project: vi.fn(async (_: EnvironmentId, dir: string) => ({
        ...project,
        environmentId,
        workspaceRoot: dir,
      })) as unknown as (environmentId: EnvironmentId, dir: string) => Promise<EnvironmentProject>,
      config: vi.fn(async () => ({ settings: settings(), providers: [claude, codex] })),
      answered: vi.fn(async (_: EnvironmentId) => {}),
      start: vi.fn(async (_: EnvironmentId, input: StartThreadTurnInput) => input.threadId),
    };
    return { launch: createSpinboxLauncher(deps), deps, heard: page.spinboxLaunched };
  }

  it("starts T3's thread with the page's id, under the task's command id, and answers it", async () => {
    const { launch: start, deps, heard } = launcher();
    await start({ ...launch, modelSelection: luna });
    expect(deps.open).toHaveBeenCalledWith(launch.workspaceId);
    const [where, input] = deps.start.mock.calls[0]!;
    expect(where).toBe(environmentId);
    expect(input).toMatchObject({
      commandId: "spin-launch:task-1",
      threadId: launch.thread,
      message: { role: "user", text: launch.text, attachments: [] },
      modelSelection: luna,
      titleSeed: launch.text,
      interactionMode: "default",
      bootstrap: {
        createThread: {
          projectId: project.id,
          title: launch.text,
          modelSelection: luna,
          branch: null,
          worktreePath: null,
        },
      },
    });
    expect(heard.mock.calls).toEqual([[{ taskId: "task-1", thread: launch.thread }]]);
  });

  it("starts once the workspace's T3 has said what this client may do, not before (#3004)", async () => {
    const { launch: start, deps, heard } = launcher();
    // T3's own check: a command is refused until the session's grants have arrived.
    let said = () => {};
    let granted = false;
    deps.answered.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          said = () => {
            granted = true;
            resolve();
          };
        }),
    );
    deps.start.mockImplementation(async (_, input) => {
      if (!granted) throw new Error("This connection cannot change threads or projects.");
      return input.threadId;
    });
    const launched = start(launch);
    await vi.waitFor(() => expect(deps.answered).toHaveBeenCalledWith(environmentId));
    expect(heard).not.toHaveBeenCalled();
    said();
    await launched;
    expect(heard.mock.calls).toEqual([[{ taskId: "task-1", thread: launch.thread }]]);
  });

  it("answers why where the workspace did not open, and starts nothing", async () => {
    const { launch: start, deps, heard } = launcher();
    deps.open.mockResolvedValueOnce({ error: "It could not wake." });
    await start(launch);
    expect(deps.start).not.toHaveBeenCalled();
    expect(heard.mock.calls).toEqual([[{ taskId: "task-1", error: "It could not wake." }]]);
  });

  it("answers why T3 launched none", async () => {
    const { launch: start, deps, heard } = launcher();
    deps.start.mockRejectedValueOnce(new Error("Provider instance codex is disabled."));
    await start(launch);
    expect(heard.mock.calls).toEqual([
      [{ taskId: "task-1", error: "Provider instance codex is disabled." }],
    ]);
  });

  it("answers that no provider runs, and starts nothing", async () => {
    const { launch: start, deps, heard } = launcher();
    deps.config.mockResolvedValueOnce({ settings: settings(), providers: [] });
    await start(launch);
    expect(deps.start).not.toHaveBeenCalled();
    expect(heard.mock.calls[0]?.[0]).toMatchObject({ taskId: "task-1", error: expect.any(String) });
  });

  it("answers a launch it cannot read that names its task, and none that names no task", async () => {
    const { launch: start, deps, heard } = launcher();
    await start({ ...launch, text: "" });
    await start({ ...launch, taskId: undefined });
    expect(deps.open).not.toHaveBeenCalled();
    expect(heard.mock.calls).toEqual([[{ taskId: "task-1", error: expect.any(String) }]]);
  });
});

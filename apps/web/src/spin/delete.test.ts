import type { StartThreadTurnInput } from "@t3tools/client-runtime/operations";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  type ThreadId,
} from "@t3tools/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { createSpinboxDeleter, readSpinboxDelete } from "./delete";
import { createSpinboxLauncher, launchUnderWay } from "./launch";

const remove = {
  taskId: "task-1",
  workspaceId: "01a1f54c-0b33-7b64-ae5d-36864dcaf9cb",
  thread: "0b33-7b64_ae5d",
};

// A delete is another origin's word: whole or not at all, so the page hears why nothing was deleted.
describe("the deletes the page sends", () => {
  it("takes a whole delete", () => {
    expect(readSpinboxDelete({ ...remove, extra: 1 })).toEqual(remove);
  });

  it.each([
    ["no task", { ...remove, taskId: "" }],
    ["no workspace", { ...remove, workspaceId: undefined }],
    ["no thread", { ...remove, thread: 7 }],
    ["not an object", "task-1"],
  ])("is nothing for %s", (_, told) => {
    expect(readSpinboxDelete(told)).toBeUndefined();
  });
});

// The page waits on each delete it sent until it hears that T3 has no thread for the task, or why.
describe("deleting a task's thread", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const environmentId = EnvironmentId.make("e1");
  function deleter() {
    const page = { spinboxDeleted: vi.fn(), spinboxLaunched: vi.fn() };
    vi.stubGlobal("window", page);
    const deps = {
      launching: vi.fn(launchUnderWay),
      open: vi.fn(
        async (_: string): Promise<{ environmentId: EnvironmentId } | { error: string }> => ({
          environmentId,
        }),
      ),
      remove: vi.fn(
        async (_: EnvironmentId, _input: { commandId: string; threadId: ThreadId }) => {},
      ),
      has: vi.fn(async (_: EnvironmentId, _thread: ThreadId) => true),
    };
    return { remove: createSpinboxDeleter(deps), deps, heard: page.spinboxDeleted };
  }

  it("deletes T3's thread in the task's workspace under the task's command id, and answers", async () => {
    const { remove: take, deps, heard } = deleter();
    await take(remove);
    expect(deps.open).toHaveBeenCalledWith(remove.workspaceId);
    expect(deps.remove.mock.calls).toEqual([
      [environmentId, { commandId: "spin-delete:task-1", threadId: remove.thread }],
    ]);
    expect(heard.mock.calls).toEqual([[{ taskId: "task-1" }]]);
  });

  // T3 replays a command id it has committed: the page may send a delete on each load of the frame.
  it("deletes under the same command id however often the page sends it", async () => {
    const { remove: take, deps, heard } = deleter();
    await take(remove);
    await take(remove);
    expect(deps.remove.mock.calls.map(([, input]) => input.commandId)).toEqual([
      "spin-delete:task-1",
      "spin-delete:task-1",
    ]);
    expect(heard.mock.calls).toEqual([[{ taskId: "task-1" }], [{ taskId: "task-1" }]]);
  });

  it("answers that T3 has none where it refused a thread it does not have", async () => {
    const { remove: take, deps, heard } = deleter();
    deps.remove.mockRejectedValueOnce(new Error("Failed to load orchestration projection."));
    deps.has.mockResolvedValueOnce(false);
    await take(remove);
    expect(deps.has).toHaveBeenCalledWith(environmentId, remove.thread);
    expect(heard.mock.calls).toEqual([[{ taskId: "task-1" }]]);
  });

  it("answers why T3 kept a thread it has", async () => {
    const { remove: take, deps, heard } = deleter();
    deps.remove.mockRejectedValueOnce(new Error("This connection cannot change threads."));
    await take(remove);
    expect(heard.mock.calls).toEqual([
      [{ taskId: "task-1", error: "This connection cannot change threads." }],
    ]);
  });

  it("answers why where the workspace did not open, and deletes nothing", async () => {
    const { remove: take, deps, heard } = deleter();
    deps.open.mockResolvedValueOnce({ error: "It could not wake." });
    await take(remove);
    expect(deps.remove).not.toHaveBeenCalled();
    expect(heard.mock.calls).toEqual([[{ taskId: "task-1", error: "It could not wake." }]]);
  });

  it("answers a delete it cannot read that names its task, and none that names no task", async () => {
    const { remove: take, deps, heard } = deleter();
    await take({ ...remove, thread: "" });
    await take({ ...remove, taskId: undefined });
    expect(deps.open).not.toHaveBeenCalled();
    expect(heard.mock.calls).toEqual([[{ taskId: "task-1", error: expect.any(String) }]]);
  });

  // The page takes a launch back and deletes its thread at once; this client may still be
  // launching it, and a delete that ran first would find no thread and leave the one made after.
  it("deletes only once the task's launch under way here has started its thread", async () => {
    const { remove: take, deps, heard } = deleter();
    let asked!: () => void;
    const starting = new Promise<void>((resolve) => {
      asked = resolve;
    });
    let started!: (thread: ThreadId) => void;
    const thread = new Promise<ThreadId>((resolve) => {
      started = resolve;
    });
    const launch = createSpinboxLauncher({
      open: async () => ({ environmentId }),
      project: async (_, dir) =>
        ({
          id: ProjectId.make("project-qboot"),
          environmentId,
          workspaceRoot: dir,
          defaultModelSelection: null,
        }) as unknown as EnvironmentProject,
      config: async () => ({ settings: DEFAULT_SERVER_SETTINGS, providers: [] }),
      answered: async () => {},
      start: (_: EnvironmentId, _input: StartThreadTurnInput) => {
        asked();
        return thread;
      },
    });
    const launching = launch({
      taskId: "task-1",
      workspaceId: remove.workspaceId,
      dir: "/workspace/qboot",
      thread: remove.thread,
      text: "Make the flaky checkpoint test pass",
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
      strategy: { type: "root" },
    });
    const deleting = take(remove);
    await starting;
    expect(deps.remove).not.toHaveBeenCalled();

    started(remove.thread as ThreadId);
    await Promise.all([launching, deleting]);
    expect(deps.remove).toHaveBeenCalledTimes(1);
    expect(heard.mock.calls).toEqual([[{ taskId: "task-1" }]]);
    expect(launchUnderWay("task-1")).toBeUndefined();
  });
});

import { EnvironmentId, type GitRunStackedActionResult, type ThreadId } from "@t3tools/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { createSpinboxPrCreator, readSpinboxCreatePr } from "./createPr";

const asked = { workspaceId: "01a1f54c-0b33-7b64-ae5d-36864dcaf9cb", thread: "0b33-7b64_ae5d" };

// A request is another origin's word: whole or not at all.
describe("the pull requests the page asks for", () => {
  it("takes a whole request", () => {
    expect(readSpinboxCreatePr({ ...asked, extra: 1 })).toEqual(asked);
  });

  it.each([
    ["no workspace", { ...asked, workspaceId: "" }],
    ["no thread", { ...asked, thread: 7 }],
    ["not an object", "0b33-7b64_ae5d"],
  ])("is nothing for %s", (_, told) => {
    expect(readSpinboxCreatePr(told)).toBeUndefined();
  });
});

const toast = { title: "Pushed abc1234 to feature", cta: { kind: "none" } } as const;
const ran = (pr: GitRunStackedActionResult["pr"]) => ({ pr, toast });
const url = "https://github.com/spin-stack/qboot/pull/42";

// The page waits on each request it sent until it hears the pull request, or why there is none.
describe("opening a thread's pull request", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const environmentId = EnvironmentId.make("e1");
  function creator() {
    const page = { spinboxCreatedPr: vi.fn() };
    vi.stubGlobal("window", page);
    const deps = {
      open: vi.fn(
        async (_: string): Promise<{ environmentId: EnvironmentId } | { error: string }> => ({
          environmentId,
        }),
      ),
      checkout: vi.fn(
        async (_: EnvironmentId, _thread: ThreadId) =>
          ({ worktreePath: null, workspaceRoot: "/workspace/qboot" }) as
            | { worktreePath: string | null; workspaceRoot: string }
            | undefined,
      ),
      run: vi.fn(
        async (
          _target: { environmentId: EnvironmentId; cwd: string },
          _input: { action: "create_pr"; threadId: ThreadId },
        ) => ran({ status: "created", number: 42, url }),
      ),
    };
    return { create: createSpinboxPrCreator(deps), deps, heard: page.spinboxCreatedPr };
  }

  it.each([
    [
      "the thread's worktree",
      "/workspace/qboot/.t3/worktrees/fix",
      "/workspace/qboot/.t3/worktrees/fix",
    ],
    ["its project's root where it has no worktree", null, "/workspace/qboot"],
  ])("runs T3's create_pr for the thread in %s", async (_, worktreePath, cwd) => {
    const { create, deps } = creator();
    deps.checkout.mockResolvedValueOnce({ worktreePath, workspaceRoot: "/workspace/qboot" });
    await create(asked);
    expect(deps.open).toHaveBeenCalledWith(asked.workspaceId);
    expect(deps.checkout).toHaveBeenCalledWith(environmentId, asked.thread);
    expect(deps.run.mock.calls).toEqual([
      [
        { environmentId, cwd },
        { action: "create_pr", threadId: asked.thread },
      ],
    ]);
  });

  it.each([
    ["one it opened", ran({ status: "created", number: 42, url }), { number: 42, url }],
    ["one already open", ran({ status: "opened_existing", number: 7, url }), { number: 7, url }],
    [
      "none, where T3 opened one it could not read back",
      ran({ status: "created", baseBranch: "main", headBranch: "fix" }),
      { error: "T3 named no pull request: Pushed abc1234 to feature." },
    ],
    [
      "none, where T3 skipped the pull request",
      ran({ status: "skipped_not_requested" }),
      { error: "T3 named no pull request: Pushed abc1234 to feature." },
    ],
  ])("answers with %s", async (_, result, answer) => {
    const { create, deps, heard } = creator();
    deps.run.mockResolvedValueOnce(result);
    await create(asked);
    expect(heard.mock.calls).toEqual([[{ ...asked, ...answer }]]);
  });

  it("answers with T3's own reason where it opened none", async () => {
    const { create, deps, heard } = creator();
    deps.run.mockRejectedValueOnce(
      new Error(
        "Git manager failed in runPrStep: Cannot create a pull request from detached HEAD.",
      ),
    );
    await create(asked);
    expect(heard.mock.calls).toEqual([
      [
        {
          ...asked,
          error:
            "Git manager failed in runPrStep: Cannot create a pull request from detached HEAD.",
        },
      ],
    ]);
  });

  it("answers why where the workspace did not open, and runs nothing", async () => {
    const { create, deps, heard } = creator();
    deps.open.mockResolvedValueOnce({ error: "It could not wake." });
    await create(asked);
    expect(deps.run).not.toHaveBeenCalled();
    expect(heard.mock.calls).toEqual([[{ ...asked, error: "It could not wake." }]]);
  });

  it("answers that T3 has no such thread, and runs nothing", async () => {
    const { create, deps, heard } = creator();
    deps.checkout.mockResolvedValueOnce(undefined);
    await create(asked);
    expect(deps.run).not.toHaveBeenCalled();
    expect(heard.mock.calls).toEqual([
      [{ ...asked, error: `T3 has no thread ${asked.thread} in this workspace.` }],
    ]);
  });

  it("answers each request once, by its workspace and thread", async () => {
    const { create, heard } = creator();
    const other = { ...asked, thread: "other-thread" };
    await Promise.all([create(asked), create(other)]);
    expect(heard.mock.calls).toEqual([
      [{ ...asked, number: 42, url }],
      [{ ...other, number: 42, url }],
    ]);
  });
});

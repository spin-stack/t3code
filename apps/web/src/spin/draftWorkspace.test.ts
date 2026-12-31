import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentCatalogState } from "@t3tools/client-runtime/state/connections";
import * as Option from "effect/Option";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { DraftId } from "../composerDraftStore";
import type { SpinboxEnvironment } from "./environments";
import {
  createDraftWorkspaces,
  previewedWorkspace,
  spinboxProjectAt,
  startsWhereSpinboxPicks,
  threadBase,
} from "./draftWorkspace";

const environmentId = EnvironmentId.make("e1");
const draft = { environmentId, worktreePath: null } as const;

describe("a draft", () => {
  it("starts where Spinbox picks, whether or not it says auto", () => {
    expect(startsWhereSpinboxPicks(draft)).toBe(true);
    expect(startsWhereSpinboxPicks({ ...draft, environmentSelection: "auto" })).toBe(true);
  });

  it.each([
    ["its workspace was chosen", { environmentSelection: "manual" as const }],
    ["it is on a worktree of that one", { worktreePath: "/workspace/wt" }],
    ["it joins a group there", { group: { id: "g1" } as never }],
    ["it was sent", { promotedTo: { environmentId, threadId: "t1" } as never }],
  ])("starts where it is when %s", (_, of) => {
    expect(startsWhereSpinboxPicks({ ...draft, ...of })).toBe(false);
  });
});

describe("the project Spinbox picks a workspace of", () => {
  const told = (of: Partial<SpinboxEnvironment>): SpinboxEnvironment => ({
    workspaceId: "w1",
    environmentId,
    label: "ledger",
    state: "ready",
    httpBaseUrl: "https://w1.spinbox.invalid",
    wsBaseUrl: "wss://w1.spinbox.invalid",
    dir: "/workspace/payments",
    projectId: "p1",
    ...of,
  });
  const pairedAt = { _tag: "BearerConnectionProfile", httpBaseUrl: "https://w1.spinbox.invalid/" };
  const entry = { target: { _tag: "BearerConnectionTarget" }, profile: Option.some(pairedAt) };
  const saved = { isReady: true, entries: new Map([[environmentId, entry]]) };
  const catalog = saved as unknown as EnvironmentCatalogState;

  it("is the one whose checkout the draft is in", () => {
    expect(spinboxProjectAt(environmentId, "/workspace/payments", [told({})], catalog)).toBe("p1");
  });

  it("is none for another folder of the workspace, nor for a workspace of no project", () => {
    expect(spinboxProjectAt(environmentId, "/workspace/other", [told({})], catalog)).toBe(
      undefined,
    );
    const { projectId: _, ...projectless } = told({});
    expect(spinboxProjectAt(environmentId, "/workspace/payments", [projectless], catalog)).toBe(
      undefined,
    );
  });
});

describe("making a draft's workspace", () => {
  const ref = { environmentId, projectId: "t3-project" } as never;

  it("asks Spinbox once for a draft sent again after its workspace did not open", async () => {
    const draftId = "draft-again" as DraftId;
    const ensure = vi.fn(async (_: string) => "w2");
    const open = vi.fn(async (_: string) => ref);
    open.mockRejectedValueOnce(new Error("not paired"));
    const make = createDraftWorkspaces({ ensure, open });
    await expect(make(draftId, "p1")).rejects.toThrow("not paired");
    await expect(make(draftId, "p1")).resolves.toBe(ref);
    expect(ensure.mock.calls).toEqual([["p1"]]);
    expect(open.mock.calls).toEqual([["w2"], ["w2"]]);
  });

  it("asks again where Spinbox refused, and opens nothing", async () => {
    const draftId = "draft-refused" as DraftId;
    const ensure = vi.fn(async (_: string) => "w3");
    ensure.mockRejectedValueOnce(new Error("no access to the project"));
    const open = vi.fn(async (_: string) => ref);
    const make = createDraftWorkspaces({ ensure, open });
    await expect(make(draftId, "p1")).rejects.toThrow("no access to the project");
    expect(open).not.toHaveBeenCalled();
    await make(draftId, "p1");
    expect(ensure).toHaveBeenCalledTimes(2);
  });
});

describe("what a new thread starts from", () => {
  afterEach(() => vi.unstubAllGlobals());
  const answers = (ask: unknown) => vi.stubGlobal("window", { spinboxThreadBase: ask });

  it("is the base the page answers, with what its person is told of it", async () => {
    const ask = vi.fn(async (_: string) => ({ base: "origin/main", amiss: "main is old" }));
    answers(ask);
    await expect(threadBase("w1")).resolves.toEqual({ base: "origin/main", amiss: "main is old" });
    expect(ask.mock.calls).toEqual([["w1"]]);
  });

  it.each([
    ["the page answers none", async () => ({ base: "", amiss: "" }), null],
    ["the answer says neither", async () => ({ base: 7 }), null],
    ["there is no answer", async () => undefined, null],
    ["the page does not ask", undefined, null],
    [
      "the page refuses",
      () => Promise.reject(new Error("no such workspace")),
      "It works in the workspace's own checkout: no such workspace.",
    ],
  ])("is the workspace's checkout where %s", async (_, ask, amiss) => {
    answers(ask);
    await expect(threadBase("w1")).resolves.toEqual({ base: null, amiss });
  });

  // As a page does that was opened before this client's release.
  it("is the workspace's checkout where the page never answers, once Spinbox would have", async () => {
    vi.useFakeTimers();
    try {
      answers(() => new Promise(() => {}));
      const settled = vi.fn();
      const based = threadBase("w1");
      void based.then(settled);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(settled).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(15_000);
      await expect(based).resolves.toEqual({
        base: null,
        amiss: "It works in the workspace's own checkout: Spinbox did not answer.",
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the workspace a preview names", () => {
  it("is the one the page answered, or null where Spinbox would make one", () => {
    expect(previewedWorkspace({ workspaceId: "w1", dir: "/workspace/payments" })).toBe("w1");
    expect(previewedWorkspace({})).toBe(null);
  });

  it("is not known from an answer that says neither", () => {
    for (const told of [undefined, null, "w1", { workspaceId: "" }, { workspaceId: 7 }]) {
      expect(previewedWorkspace(told)).toBe(undefined);
    }
  });
});

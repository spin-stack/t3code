import { EnvironmentId } from "@t3tools/contracts";
import type { EnvironmentCatalogState } from "@t3tools/client-runtime/state/connections";
import { describe, expect, it, vi } from "vite-plus/test";

import type { DraftId } from "../composerDraftStore";
import type { SpinboxEnvironment } from "./environments";
import { createNewWorkspaces, spinboxProjectAt, startsInNewWorkspace } from "./newWorkspace";

const environmentId = EnvironmentId.make("e1");
const draft = { environmentId, worktreePath: null } as const;

describe("a draft", () => {
  it("starts in a new workspace, whether or not it says auto", () => {
    expect(startsInNewWorkspace(draft)).toBe(true);
    expect(startsInNewWorkspace({ ...draft, environmentSelection: "auto" })).toBe(true);
  });

  it.each([
    ["its workspace was chosen", { environmentSelection: "manual" as const }],
    ["it is on a worktree of that one", { worktreePath: "/workspace/wt" }],
    ["it joins a group there", { group: { id: "g1" } as never }],
    ["it was sent", { promotedTo: { environmentId, threadId: "t1" } as never }],
  ])("starts where it is when %s", (_, of) => {
    expect(startsInNewWorkspace({ ...draft, ...of })).toBe(false);
  });
});

describe("the project a new workspace is made of", () => {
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
  const saved = { isReady: true, entries: new Map([[environmentId, {}]]) };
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
    const make = createNewWorkspaces({ ensure, open });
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
    const make = createNewWorkspaces({ ensure, open });
    await expect(make(draftId, "p1")).rejects.toThrow("no access to the project");
    expect(open).not.toHaveBeenCalled();
    await make(draftId, "p1");
    expect(ensure).toHaveBeenCalledTimes(2);
  });
});

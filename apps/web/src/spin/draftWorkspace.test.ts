import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentCatalogState } from "@t3tools/client-runtime/state/connections";
import * as Option from "effect/Option";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { opensAgain, placesOf, threadBase } from "./draftWorkspace";
import { type SpinboxEnvironment, spinboxProjectAt } from "./environments";
import { STAND_IN } from "./standIn";

const environmentId = EnvironmentId.make("e1");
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
const entry = { target: { environmentId }, profile: Option.some(pairedAt) };
const saved = { isReady: true, entries: new Map([[environmentId, entry]]) };
const catalog = saved as unknown as EnvironmentCatalogState;

describe("where a draft of a project runs", () => {
  const unopened = (workspaceId: string, of: Partial<SpinboxEnvironment>) =>
    told({ workspaceId, environmentId: "", httpBaseUrl: `https://${workspaceId}.invalid`, ...of });
  const places = (environments: SpinboxEnvironment[], isIn = STAND_IN) =>
    placesOf("p1", isIn, environments, catalog, "New workspace").map((p) => [
      p.label,
      p.environmentId,
      p.workspaceId,
    ]);

  it("is a new workspace, or any of the project's that runs, each once", () => {
    expect(
      places([
        told({}),
        unopened("w2", { label: "refunds", state: "waking" }),
        unopened("w3", { state: "asleep" }),
        unopened("w4", { state: "failed" }),
        unopened("w5", { projectId: "p2" }),
      ]),
    ).toEqual([
      ["New workspace", STAND_IN, undefined],
      ["ledger", environmentId, "w1"],
      ["refunds", "w2", "w2"],
    ]);
  });

  it("is also the workspace it is in, whatever became of that one", () => {
    expect(places([told({ state: "asleep" })], environmentId)).toHaveLength(2);
    expect(places([told({ state: "asleep" })])).toHaveLength(1);
  });
});

describe("the Spinbox project of a checkout", () => {
  it("is the one of the workspace it is in", () => {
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

describe("the workspace a draft asked for before", () => {
  const made = { workspaceId: "w2", projectId: "p1", state: "ready" } as SpinboxEnvironment;

  it("is opened again for a message of its project", () => {
    expect(opensAgain("w2", "p1", [made])).toBe("w2");
    expect(opensAgain("w2", "p1", [{ ...made, state: "asleep" }])).toBe("w2");
  });

  it.each([
    ["the draft asked for none", undefined, "p1", [made]],
    ["the draft is of another project now", "w2", "p2", [made]],
    ["it was deleted", "w2", "p1", []],
    ["it failed", "w2", "p1", [{ ...made, state: "failed" as const }]],
  ])("is not where %s", (_, workspaceId, projectId, told) => {
    expect(opensAgain(workspaceId, projectId, told)).toBe(undefined);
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

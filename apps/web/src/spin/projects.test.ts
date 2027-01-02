import type { EnvironmentCatalogState } from "@t3tools/client-runtime/state/connections";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import { mSource } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";

import type { SpinboxEnvironment } from "./environments";
import { buildSpinboxProjectItems, ensuredWorkspace, projectsWithoutWorkspace } from "./projects";

describe("a new thread on a Spinbox project", () => {
  it("is a row per project, which starts that project's thread", async () => {
    const start = vi.fn(async (_: string) => {});
    const rows = buildSpinboxProjectItems(
      [
        { id: "p1", name: "qboot" },
        { id: "p2", name: "web" },
      ],
      start,
      mSource,
    );
    expect(rows.map((r) => [r.title, r.value])).toEqual([
      ["qboot", "new-thread-in-spinbox:p1"],
      ["web", "new-thread-in-spinbox:p2"],
    ]);
    await rows[1]?.run();
    expect(start).toHaveBeenCalledWith("p2");
  });
});

// The workspace the page answers a project with is another origin's word: the one it names is
// opened, and an answer naming none is refused rather than opening nothing.
describe("the workspace Spinbox ensures for a project", () => {
  it("is the one it names", () => {
    expect(ensuredWorkspace({ workspaceId: "w1", dir: "/workspace/qboot" })).toBe("w1");
  });

  it.each([
    ["no workspace", { dir: "/workspace" }],
    ["an empty one", { workspaceId: "", dir: "/workspace" }],
    ["nothing", undefined],
  ])("is refused for an answer with %s", (_, told) => {
    expect(() => ensuredWorkspace(told)).toThrow(Error);
  });
});

// A project whose workspace is saved here is in T3's own lists, with its server behind it. One whose
// workspace is only told is in none until that one is opened, so a chat of it is written first too.
describe("the projects with no workspace open here", () => {
  const environmentId = EnvironmentId.make("e1");
  const told = (projectId: string): SpinboxEnvironment => ({
    workspaceId: `w-${projectId}`,
    environmentId: "",
    label: projectId,
    state: "ready",
    httpBaseUrl: `https://w-${projectId}.spinbox.invalid`,
    wsBaseUrl: `wss://w-${projectId}.spinbox.invalid`,
    dir: "/workspace",
    projectId,
  });
  const profile = { _tag: "BearerConnectionProfile", httpBaseUrl: "https://w-p1.spinbox.invalid/" };
  const catalog = {
    isReady: true,
    entries: new Map([
      [environmentId, { target: { environmentId }, profile: Option.some(profile) }],
    ]),
  } as unknown as EnvironmentCatalogState;
  const none = { isReady: true, entries: new Map() } as unknown as EnvironmentCatalogState;
  const projects = [
    { id: "p1", name: "payments" },
    { id: "p2", name: "web" },
  ];

  it("are all of them where nothing is saved", () => {
    expect(projectsWithoutWorkspace(projects, [told("p1")], none)).toEqual(projects);
  });

  it("are not one that a workspace saved here is of", () => {
    expect(projectsWithoutWorkspace(projects, [told("p1"), told("p2")], catalog)).toEqual([
      { id: "p2", name: "web" },
    ]);
  });
});

import type { EnvironmentCatalogState } from "@t3tools/client-runtime/state/connections";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";

import { buildSidebarProjectSnapshots } from "../sidebarProjectGrouping";
import type { SpinboxEnvironment } from "./environments";
import { ensuredWorkspace, withSpinboxProjects } from "./projects";
import { type SpinboxProject, STAND_IN, standInRef } from "./standIn";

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

// Spinbox's projects are the person's, whether or not a workspace of theirs is open here. What T3 has of
// one is a checkout in such a workspace, and a project apart only where no project told is its own.
describe("the projects of T3's lists", () => {
  const environmentId = EnvironmentId.make("e1");
  const profile = { _tag: "BearerConnectionProfile", httpBaseUrl: "https://w1.spinbox.invalid/" };
  const catalog = {
    isReady: true,
    entries: new Map([
      [environmentId, { target: { environmentId }, profile: Option.some(profile) }],
    ]),
  } as unknown as EnvironmentCatalogState;
  const workspace: SpinboxEnvironment = {
    workspaceId: "w1",
    environmentId,
    label: "ledger",
    state: "ready",
    httpBaseUrl: "https://w1.spinbox.invalid",
    wsBaseUrl: "wss://w1.spinbox.invalid",
    dir: "/workspace/payments",
    projectId: "p1",
  };
  const checkout = (id: string, workspaceRoot: string): EnvironmentProject => ({
    environmentId,
    id: ProjectId.make(id),
    title: id,
    workspaceRoot,
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-03-17T19:12:28.000Z",
    updatedAt: "2026-03-17T19:12:28.000Z",
  });
  const groups = buildSidebarProjectSnapshots({
    projects: [checkout("t-other", "/workspace/other"), checkout("t-payments", workspace.dir)],
    settings: { sidebarProjectGroupingMode: "repository", sidebarProjectGroupingOverrides: {} },
    primaryEnvironmentId: null,
    resolveEnvironmentLabel: () => "ledger",
  });
  const listed = (projects: SpinboxProject[]) =>
    withSpinboxProjects(groups, projects, [workspace], catalog);

  it("are each one Spinbox tells, as it orders them, then what is of none of them", () => {
    const rows = listed([
      { id: "p2", name: "web" },
      { id: "p1", name: "payments" },
    ]);
    expect(rows.map((g) => [g.displayName, g.environmentId])).toEqual([
      ["web", STAND_IN],
      ["payments", STAND_IN],
      ["t-other", environmentId],
    ]);
    // A chat in the workspace's checkout is of its project, which is the one the lists mark.
    expect(rows[1]?.memberProjectRefs).toEqual([
      standInRef("p1"),
      { environmentId, projectId: "t-payments" },
    ]);
  });

  it("are T3's own where Spinbox tells none", () => {
    expect(listed([])).toEqual(groups);
  });
});

import type { AuthSessionState } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import manifest from "../../../server/src/provider/model-manifest.json" with { type: "json" };
import {
  readSpinboxProjects,
  spinboxProjectsAtom,
  STAND_IN,
  withoutStandIn,
  withStandIn,
} from "./standIn";
import { withStandInProviders } from "./standInEnvironment";

// The projects are another origin's word: a whole entry is taken, one that is not is dropped.
describe("the projects Spinbox tells", () => {
  it("takes each whole entry", () => {
    expect(
      readSpinboxProjects([
        { id: "p1", name: "qboot" },
        { id: "p2", name: "web", extra: true, agent: 3, runtimeMode: "unasked" },
        { id: "p3", name: "api", agent: "codex", runtimeMode: "auto" },
      ]),
    ).toEqual([
      { id: "p1", name: "qboot" },
      { id: "p2", name: "web" },
      { id: "p3", name: "api", agent: "codex", runtimeMode: "auto" },
    ]);
  });

  it.each([
    ["not a list", { 0: { id: "p", name: "n" } }],
    ["no id", [{ name: "n" }]],
    ["an empty id", [{ id: "", name: "n" }]],
    ["no name", [{ id: "p" }]],
    ["a name that is not text", [{ id: "p", name: 3 }]],
    ["not an object", ["p"]],
  ])("drops %s", (_, told) => {
    expect(readSpinboxProjects(told)).toEqual([]);
  });
});

/** What the page tells, and its word that it told something else. */
function page(projects: unknown) {
  const window = Object.assign(new EventTarget(), { spinboxProjects: projects });
  vi.stubGlobal("window", window);
  onTestFinished(() => void vi.unstubAllGlobals());
  return (next: unknown) => {
    window.spinboxProjects = next;
    window.dispatchEvent(new Event("spinbox:projects"));
  };
}

describe("what is read of the stand-in by its id", () => {
  it("is each project the page tells, as it tells them, and a server's own for any other id", () => {
    const tell = page([{ id: "p1", name: "payments" }]);
    const registry = AtomRegistry.make();
    const server = Atom.make(null);
    const snapshot = withStandIn(() => server);
    expect(snapshot(EnvironmentId.make("e1"))).toBe(server);

    const unmount = registry.mount(snapshot(STAND_IN));
    onTestFinished(unmount);
    const titles = () => registry.get(snapshot(STAND_IN))?.projects.map((p) => [p.id, p.title]);
    expect(titles()).toEqual([["p1", "payments"]]);
    tell([
      { id: "p1", name: "payments" },
      { id: "p2", name: "web" },
    ]);
    expect(titles()).toEqual([
      ["p1", "payments"],
      ["p2", "web"],
    ]);
  });

  it("is the same list while the page tells the same", () => {
    const tell = page([{ id: "p1", name: "payments" }]);
    const registry = AtomRegistry.make();
    onTestFinished(registry.mount(spinboxProjectsAtom));
    const first = registry.get(spinboxProjectsAtom);
    tell([{ id: "p1", name: "payments" }]);
    expect(registry.get(spinboxProjectsAtom)).toBe(first);
  });

  // The model the composer shows is the one sent, before anyone knows the version of the workspace's CLI:
  // one that needs a newer one is refused there.
  it.each([
    ["Claude Code, where the page names no agent", undefined, "claudeAgent"],
    ["the agent the page names", "codex", "codex"],
    ["Claude Code, for one this client does not have", "another", "claudeAgent"],
  ] as const)("starts a chat on %s, on a model its every version runs", (_, agent, starts) => {
    const tell = page([{ id: "p1", name: "payments" }]);
    const registry = AtomRegistry.make();
    const snapshot = withStandIn(() => Atom.make(null))(STAND_IN);
    onTestFinished(registry.mount(snapshot));
    tell([{ id: "p1", name: "payments", agent }]);
    const starting = registry.get(snapshot)?.projects[0]?.defaultModelSelection;
    expect(starting?.instanceId).toBe(starts);
    const listed = manifest.providers[starts].models.find((m) => m.slug === starting?.model);
    expect(listed).toMatchObject({ status: "current" });
    expect(listed).not.toHaveProperty("adapter");
    const provider = withStandInProviders(new Map())
      .get(STAND_IN)
      ?.find((p) => p.driver === starts);
    expect(provider?.models.filter((m) => m.isDefault).map((m) => m.slug)).toEqual([
      starting?.model,
    ]);
  });
});

describe("the session of a chat with no workspace yet", () => {
  it("is none, whatever is connected, and a workspace's is its own", () => {
    const granted = Atom.make(AsyncResult.success({} as AuthSessionState));
    const { sessionStateAtom } = withoutStandIn({
      sessionStateAtom: (_environmentId: EnvironmentId) => granted,
    });
    const registry = AtomRegistry.make();
    expect(AsyncResult.isInitial(registry.get(sessionStateAtom(STAND_IN)))).toBe(true);
    expect(sessionStateAtom(EnvironmentId.make("e1"))).toBe(granted);
    registry.dispose();
  });
});

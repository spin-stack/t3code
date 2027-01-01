import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_MODEL_BY_PROVIDER } from "@t3tools/contracts/model";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { readSpinboxProjects, spinboxProjectsAtom, STAND_IN, withStandIn } from "./standIn";
import { STAND_IN_MODEL, withStandInProviders } from "./standInEnvironment";

// The projects are another origin's word: a whole entry is taken, one that is not is dropped.
describe("the projects Spinbox tells", () => {
  it("takes each whole entry", () => {
    expect(
      readSpinboxProjects([
        { id: "p1", name: "qboot" },
        { id: "p2", name: "web", extra: true },
      ]),
    ).toEqual([
      { id: "p1", name: "qboot" },
      { id: "p2", name: "web" },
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

  // The model the composer shows is the one sent, so it is one the workspace's server has too.
  it("is Claude Code first, on the model T3 itself picks for it", () => {
    const [first, second] = withStandInProviders(new Map()).get(STAND_IN) ?? [];
    expect([first?.driver, second?.driver]).toEqual(["claudeAgent", "codex"]);
    const claude = DEFAULT_MODEL_BY_PROVIDER[ProviderDriverKind.make("claudeAgent")];
    expect(STAND_IN_MODEL).toEqual({ instanceId: "claudeAgent", model: claude });
    expect(first?.models.filter((m) => m.isDefault).map((m) => m.slug)).toEqual([claude]);
    expect(second?.models.some((m) => m.isDefault)).toBe(true);
  });
});

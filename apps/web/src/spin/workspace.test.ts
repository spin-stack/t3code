import { describe, expect, it } from "vite-plus/test";

import { readSpinboxWorkspace, spinboxWorkspaceSays, withoutSaid } from "./workspace";

const told = {
  workspaceId: "01a1f54c-0b33-7b64-ae5d-36864dcaf9cb",
  environmentId: "env-1",
  what: "Workspace",
  name: "calm-lynx",
  tone: "good",
  state: "Running",
  says: "4 cores",
  blocks: [
    { as: "list", rows: [{ id: "page", name: "Its page", href: "https://app.example/w/1" }] },
  ],
};

// It is another origin's word: what is whole is drawn, and of what is not nothing is.
describe("the workspace that Spinbox tells", () => {
  it("is read where it is whole", () => {
    expect(readSpinboxWorkspace(told)).toEqual(told);
    expect(readSpinboxWorkspace({ ...told, waits: "Site refused", blocks: [] })?.waits).toBe(
      "Site refused",
    );
  });

  it.each([
    undefined,
    null,
    "calm-lynx",
    { ...told, name: undefined },
    { ...told, waits: 1 },
    { ...told, blocks: undefined },
    { ...told, blocks: [{ as: "html", rows: [] }] },
    { ...told, blocks: [{ as: "list" }] },
    { ...told, blocks: [{ as: "list", rows: [{ id: "page" }] }] },
    { ...told, blocks: [{ as: "list", rows: [{ id: "page", name: "Its page", href: {} }] }] },
    { ...told, blocks: [{ as: "buttons", about: { name: "pypi.org" }, rows: [] }] },
  ])("is nothing where it is not: %j", (word) => {
    expect(readSpinboxWorkspace(word)).toBeUndefined();
  });
});

it("its state is read out with what waits", () => {
  expect(spinboxWorkspaceSays(told as never)).toBe("calm-lynx, Running");
  expect(spinboxWorkspaceSays({ ...told, waits: "Site refused" } as never)).toBe(
    "calm-lynx, Running, Site refused",
  );
});

it("takes what it says of the workspace out of the thread details, and no more", () => {
  const shown = { environment: true, workspace: true, machineLoad: true, branch: true } as never;
  expect(withoutSaid(shown)).toEqual({
    environment: false,
    workspace: false,
    machineLoad: false,
    branch: true,
  });
});

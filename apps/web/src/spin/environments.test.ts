import {
  BearerConnectionProfile,
  BearerConnectionTarget,
  ConnectionBlockedError,
  type SupervisorConnectionState,
} from "@t3tools/client-runtime/connection";
import type { EnvironmentCatalogState } from "@t3tools/client-runtime/state/connections";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  createSpinboxForgetter,
  createSpinboxOpener,
  pairingAnswer,
  readOpening,
  readSpinboxEnvironments,
  savedEnvironmentId,
  wantsPairing,
} from "./environments";

const env = {
  workspaceId: "01a1f54c-0b33-7b64-ae5d-36864dcaf9cb",
  environmentId: "",
  label: "dev",
  state: "asleep",
  httpBaseUrl: "https://agents.spin.example/env/01a1f54c-0b33-7b64-ae5d-36864dcaf9cb",
  wsBaseUrl: "wss://agents.spin.example/env/01a1f54c-0b33-7b64-ae5d-36864dcaf9cb",
  dir: "/workspace/qboot",
};

// The list is another origin's word: what is whole is taken, and an entry that is not is dropped,
// never the client.
describe("the environments Spinbox tells", () => {
  it("takes each whole entry, with its project and why where told", () => {
    expect(
      readSpinboxEnvironments([
        { ...env, project: "qboot", why: "It is stopping." },
        { ...env, workspaceId: "w2", environmentId: "e2", state: "ready" },
      ]),
    ).toEqual([
      { ...env, project: "qboot", why: "It is stopping." },
      { ...env, workspaceId: "w2", environmentId: "e2", state: "ready" },
    ]);
  });

  it.each([
    ["not a list", { 0: env }],
    ["nothing", undefined],
  ])("is none for %s", (_, told) => {
    expect(readSpinboxEnvironments(told)).toEqual([]);
  });

  it.each([
    ["no workspace", { ...env, workspaceId: "" }],
    ["a state it does not know", { ...env, state: "sleeping" }],
    ["no base URL", { ...env, httpBaseUrl: undefined }],
    ["no directory to work in", { ...env, dir: undefined }],
    ["not an object", "dev"],
  ])("drops an entry with %s", (_, entry) => {
    expect(readSpinboxEnvironments([entry, env])).toEqual([env]);
  });
});

// Spinbox wakes a workspace only for a pairing, and refuses this client's own reconnects to one that
// does not run, so opening one is what pairs it: one this client has not, and one it saved whose
// workspace is not ready - asleep, still starting, or failed.
describe("which environment opening pairs", () => {
  const told = (state: string) => readSpinboxEnvironments([{ ...env, state }])[0]!;
  it.each([
    ["one not saved", "ready", false, true],
    ["one saved and asleep", "asleep", true, true],
    ["one saved and running", "ready", true, false],
    ["one saved and still starting", "waking", true, true],
    ["one saved that failed", "failed", true, true],
  ])("%s", (_, state, saved, pairs) => {
    expect(wantsPairing(told(state), saved)).toBe(pairs);
  });

  it("none Spinbox did not tell", () => {
    expect(wantsPairing(undefined, false)).toBe(false);
  });
});

/** One environment, saved at each address in turn: paired there, or learned from its server. */
const savedAt = (
  id: string,
  ...at: [string | { readonly learned: string }, ...Array<string | { readonly learned: string }>]
): EnvironmentCatalogState => {
  const environmentId = EnvironmentId.make(id);
  const routes = at.map((address) => {
    const learned = typeof address !== "string";
    const httpBaseUrl = learned ? address.learned : address;
    const connectionId = `${learned ? "learned" : "bearer"}:${id}:${new URL(httpBaseUrl).origin}`;
    return {
      target: new BearerConnectionTarget({ environmentId, label: "localhost", connectionId }),
      profile: Option.some(
        new BearerConnectionProfile({
          connectionId,
          environmentId,
          label: "localhost",
          httpBaseUrl,
          wsBaseUrl: httpBaseUrl.replace(/^http/, "ws"),
          ...(learned ? { learned } : {}),
        }),
      ),
    };
  });
  const [first, ...alternateRoutes] = routes;
  return {
    isReady: true,
    entries: new Map([[environmentId, { ...first!, alternateRoutes, enabled: true }]]),
  };
};
const nothingSaved: EnvironmentCatalogState = { isReady: true, entries: new Map() };

// A workspace is the environment paired at its address, which T3 keeps in its own form, and with T3's
// id where Spinbox knows it. An id alone names none: it can be the one another workspace has.
describe("the environment saved for a workspace", () => {
  const told = (environmentId: string) =>
    readSpinboxEnvironments([
      { ...env, environmentId, httpBaseUrl: "https://w1.agents.example" },
    ])[0]!;

  it("is the one with T3's id where Spinbox knows it", () => {
    expect(savedEnvironmentId(savedAt("e1", "https://w1.agents.example/"), told("e1"))).toBe("e1");
  });

  it("is the one paired at its address before Spinbox knows T3's id", () => {
    expect(savedEnvironmentId(savedAt("e1", "https://w1.agents.example/"), told(""))).toBe("e1");
  });

  it("is the one paired at its address, whatever address its server is also at", () => {
    const catalog = savedAt("e1", { learned: "https://dev.ts.net/" }, "https://w1.agents.example/");
    expect(savedEnvironmentId(catalog, told("e1"))).toBe("e1");
  });

  it.each([
    [
      "one whose server says it is at that address too",
      savedAt("e1", "https://w2.agents.example/", { learned: "https://w1.agents.example/" }),
      "",
    ],
    ["one at another address", savedAt("e1", "https://w2.agents.example/"), ""],
    ["T3's id at another address", savedAt("e1", "https://w2.agents.example/"), "e1"],
    ["one with another id", savedAt("e2", "https://w1.agents.example/"), "e1"],
    ["nothing", nothingSaved, ""],
  ])("is none where this client saved %s", (_, catalog, environmentId) => {
    expect(savedEnvironmentId(catalog, told(environmentId))).toBeUndefined();
  });
});

// What this client saved is a pairing with each workspace the page told: once the page tells a list
// without one, the workspace is gone or no longer the person's, and so is what was saved for it.
describe("what this client forgets of what it saved", () => {
  const w1 = "https://w1.spinbox.invalid";
  const w2 = "https://w2.spinbox.invalid";
  const savedEach = (...saved: Array<[string, string]>): EnvironmentCatalogState => ({
    isReady: true,
    entries: new Map(saved.flatMap(([id, at]) => [...savedAt(id, `${at}/`).entries])),
  });
  const listing = (...workspaces: Array<[string, string, string]>) =>
    workspaces.map(([workspaceId, httpBaseUrl, environmentId]) => ({
      ...env,
      workspaceId,
      environmentId,
      httpBaseUrl,
    }));
  const forgetter = () => {
    const remove = vi.fn(async (_: EnvironmentId) => {});
    return { remove, forget: createSpinboxForgetter(remove) };
  };

  it.each([
    ["the one of a workspace the page no longer tells", listing(["w2", w2, ""]), ["e1"]],
    ["every one, once the page tells the person has none", listing(), ["e1", "e2"]],
    [
      "the one with a told id at another address: a home another workspace mounts",
      listing(["w2", w2, ""], ["w3", "https://w3.spinbox.invalid", "e1"]),
      ["e1"],
    ],
    [
      "none at a told workspace's address, whatever id is told",
      listing(["w1", w1, "e9"], ["w2", w2, ""]),
      [],
    ],
    ["none before the page has told a list", undefined, []],
  ])("forgets %s", (_, told, forgotten) => {
    const { remove, forget } = forgetter();
    forget(savedEach(["e1", w1], ["e2", w2]), told);
    expect(remove.mock.calls.map(([id]) => id)).toEqual(forgotten);
  });

  it("leaves an entry at an address the page does not give, whatever it tells", () => {
    const { remove, forget } = forgetter();
    forget(savedEach(["e1", w1], ["e3", "https://saved.example.com"]), listing());
    expect(remove.mock.calls.map(([id]) => id)).toEqual(["e1"]);
  });

  it("forgets nothing before it has read what it saved", () => {
    const { remove, forget } = forgetter();
    forget({ isReady: false, entries: savedEach(["e1", w1]).entries }, listing());
    expect(remove).not.toHaveBeenCalled();
  });

  it("asks once while a removal is out, and again after one that left it saved", async () => {
    let settle: () => void = () => {};
    const out = new Promise<void>((resolve) => (settle = resolve));
    const remove = vi.fn(() => out);
    const forget = createSpinboxForgetter(remove);
    const saved = savedEach(["e1", w1]);
    forget(saved, listing());
    forget(saved, listing());
    expect(remove).toHaveBeenCalledTimes(1);
    settle();
    await out;
    forget(saved, listing());
    expect(remove).toHaveBeenCalledTimes(2);
  });
});

// What the page asks to open is another origin's word: a workspace, at the chat its thread id names
// or a new one; a thread that is no id is not landed somewhere else.
describe("what the page asks to open", () => {
  it.each([
    [
      "a chat, by the thread id `t3 thread start` printed",
      { workspaceId: "w1", thread: "mcp:76a5aa94-ff1d-412a-a648-351d27365302" },
      { to: "chat", threadId: "mcp:76a5aa94-ff1d-412a-a648-351d27365302" },
    ],
    [
      "a chat, by its thread id",
      { workspaceId: "w1", thread: "0b33-7b64_ae5d" },
      { to: "chat", threadId: "0b33-7b64_ae5d" },
    ],
    ["a new chat, naming none", { workspaceId: "w1" }, { to: "new" }],
    ["no landing, for a thread that is a path", { workspaceId: "w1", thread: "/e1/t1" }, undefined],
    ["no landing, for a thread that is empty", { workspaceId: "w1", thread: "" }, undefined],
    ["no landing, for a thread that is not text", { workspaceId: "w1", thread: 7 }, undefined],
  ])("is %s", (_, told, landing) => {
    expect(readOpening(told)).toEqual({ workspaceId: "w1", landing });
  });

  it.each([
    ["no workspace", { thread: "t1" }],
    ["not an object", "w1"],
  ])("is nothing for %s", (_, told) => {
    expect(readOpening(told)).toBeUndefined();
  });
});

// The page hears every open: it asked for the pairing, or for the open itself, and shows a wait
// until it is told the workspace is open or why it could not be.
describe("opening a Spinbox workspace", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function page(environments: unknown[], pair: (workspaceId: string) => Promise<string>) {
    const window = Object.assign(new EventTarget(), {
      spinboxEnvironments: environments,
      spinboxPair: vi.fn(pair),
      spinboxOpened: vi.fn<(workspaceId: string, error?: string) => void>(),
    });
    vi.stubGlobal("window", window);
    return window;
  }

  function opener(catalog: EnvironmentCatalogState) {
    const connect = vi.fn(async (_: { readonly pairingUrl: string }) => EnvironmentId.make("e1"));
    const land = vi.fn(async (_opened: { environmentId: string }, _landing: unknown) => {});
    const open = createSpinboxOpener({
      catalog: async () => catalog,
      connect,
      land,
      connectNow: () => {},
      answer: async () => "taken",
      onScreen: () => true,
      forget: async () => {},
    });
    return { open, connect, land };
  }

  const url = (workspaceId: string) => `https://agents.example/env/${workspaceId}/pair#token=t`;
  const landed = (land: ReturnType<typeof opener>["land"]) =>
    land.mock.calls.map(([opened, landing]) => [opened.environmentId, landing]);

  it("pairs one this client has not, lands, and tells the page", async () => {
    const window = page([{ ...env, workspaceId: "w1", state: "ready" }], async (w) => url(w));
    const { open, connect, land } = opener(nothingSaved);
    await open("w1", { to: "new" });
    expect(window.spinboxPair).toHaveBeenCalledWith("w1");
    expect(connect).toHaveBeenCalledWith({ pairingUrl: url("w1") });
    expect(landed(land)).toEqual([["e1", { to: "new" }]]);
    expect(window.spinboxOpened.mock.calls).toEqual([["w1"]]);
  });

  it("lands in one saved and running without a pairing", async () => {
    const told = { ...env, workspaceId: "w1", environmentId: "e1", state: "ready" };
    const window = page([told], async (w) => url(w));
    const { open, land } = opener(savedAt("e1", env.httpBaseUrl));
    await open("w1", { to: "chat", threadId: "t1" });
    expect(window.spinboxPair).not.toHaveBeenCalled();
    expect(landed(land)).toEqual([["e1", { to: "chat", threadId: "t1" }]]);
    expect(window.spinboxOpened.mock.calls).toEqual([["w1"]]);
  });

  describe("whose server does not answer", () => {
    /** Opens a chat of it, saved and running, and is ten minutes on. */
    async function waiting() {
      vi.useFakeTimers();
      const window = page([{ ...env, workspaceId: "w1", state: "ready" }], async (w) => url(w));
      const registry = AtomRegistry.make();
      const connection = Atom.make<AsyncResult.AsyncResult<SupervisorConnectionState>>(
        AsyncResult.initial(),
      );
      const at = { onScreen: true };
      const open = createSpinboxOpener({
        catalog: async () => savedAt("e1", env.httpBaseUrl),
        connect: async () => EnvironmentId.make("e1"),
        land: async () => {},
        connectNow: () => {},
        answer: (_, withinMs) => pairingAnswer(registry, connection, withinMs),
        onScreen: () => at.onScreen,
        forget: async () => {},
      });
      const ended = vi.fn();
      void open("w1", { to: "chat", threadId: "t1" }).then(ended);
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(ended).not.toHaveBeenCalled();
      return { window, ended, at, registry, connection };
    }

    it("waits on it no longer than its chat is on screen", async () => {
      const { window, ended, at } = await waiting();
      at.onScreen = false;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(ended).toHaveBeenCalledTimes(1);
      expect(window.spinboxPair).not.toHaveBeenCalled();
    });

    it("pairs it again where it refuses the pairing at last", async () => {
      const { window, ended, registry, connection } = await waiting();
      const refused = new ConnectionBlockedError({
        reason: "authentication",
        detail: "This session was revoked.",
        hop: "server",
        via: "direct",
        failureCause: "session_revoked",
      });
      registry.set(
        connection,
        AsyncResult.success({
          desired: true,
          network: "online",
          phase: "blocked",
          stage: null,
          attempt: 1,
          generation: 0,
          lastFailure: refused,
          retryAt: null,
          refusedRouteIds: [],
        } satisfies SupervisorConnectionState),
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(window.spinboxPair.mock.calls).toEqual([["w1"]]);
      expect(ended).toHaveBeenCalledTimes(1);
    });
  });

  it("lands on a chat in the environment it paired, which the page need not know", async () => {
    const window = page([{ ...env, workspaceId: "w1", state: "ready" }], async (w) => url(w));
    const { open, land } = opener(nothingSaved);
    await open("w1", { to: "chat", threadId: "t1" });
    expect(window.spinboxPair).toHaveBeenCalledWith("w1");
    expect(landed(land)).toEqual([["e1", { to: "chat", threadId: "t1" }]]);
  });

  it.each([
    ["sleeps, which is what wakes it", "asleep"],
    ["is still starting, which the page answers once it runs", "waking"],
  ])("pairs one saved whose workspace %s", async (_, state) => {
    const told = { ...env, workspaceId: "w1", environmentId: "e1", state };
    const window = page([told], async (w) => url(w));
    const { open, land } = opener(savedAt("e1", env.httpBaseUrl));
    await open("w1", { to: "new" });
    expect(window.spinboxPair).toHaveBeenCalledWith("w1");
    expect(landed(land)).toEqual([["e1", { to: "new" }]]);
  });

  it("asks the page for one saved whose workspace failed, and tells it why it did not open", async () => {
    const told = { ...env, workspaceId: "w1", environmentId: "e1", state: "failed" };
    const window = page([told], async () => {
      throw new Error("dev failed: its disk is full.");
    });
    const { open, land } = opener(savedAt("e1", env.httpBaseUrl));
    await open("w1", { to: "new" });
    expect(window.spinboxPair).toHaveBeenCalledWith("w1");
    expect(land).not.toHaveBeenCalled();
    expect(window.spinboxOpened.mock.calls).toEqual([["w1", "dev failed: its disk is full."]]);
  });

  it("tells the page why it did not open where the page could not pair it", async () => {
    const window = page([{ ...env, workspaceId: "w1" }], async () => {
      throw new Error("It could not wake.");
    });
    const { open, land } = opener(nothingSaved);
    await open("w1", { to: "new" });
    expect(land).not.toHaveBeenCalled();
    expect(window.spinboxOpened.mock.calls).toEqual([["w1", "It could not wake."]]);
  });

  it("tells the page why it did not open where T3 refused the pairing", async () => {
    const window = page([{ ...env, workspaceId: "w1" }], async (w) => url(w));
    const { open, connect, land } = opener(nothingSaved);
    connect.mockRejectedValueOnce(new Error("That address reaches another."));
    await open("w1", { to: "new" });
    expect(land).not.toHaveBeenCalled();
    expect(window.spinboxOpened.mock.calls).toEqual([["w1", "That address reaches another."]]);
  });

  it("asks the page once while a pairing is out, and lands each open that asked to", async () => {
    let answer: (url: string) => void = () => {};
    const answered = new Promise<string>((resolve) => (answer = resolve));
    const window = page([{ ...env, workspaceId: "w1" }], () => answered);
    const { open, land } = opener(nothingSaved);
    const first = open("w1", { to: "new" });
    const second = open("w1", { to: "chat", threadId: "t1" });
    const byAddress = open("w1", { to: "here" });
    answer(url("w1"));
    await Promise.all([first, second, byAddress]);
    expect(window.spinboxPair).toHaveBeenCalledTimes(1);
    expect(landed(land)).toEqual([
      ["e1", { to: "new" }],
      ["e1", { to: "chat", threadId: "t1" }],
    ]);
    expect(window.spinboxOpened.mock.calls).toEqual([["w1"], ["w1"]]);
  });

  it("waits for the page to tell of a workspace it has just made", async () => {
    const window = page([], async (w) => url(w));
    const { open, land } = opener(nothingSaved);
    const opened = open("w9", { to: "new" });
    window.spinboxEnvironments = [{ ...env, workspaceId: "w9", state: "ready" }];
    window.dispatchEvent(new Event("spinbox:environments"));
    await opened;
    expect(window.spinboxPair).toHaveBeenCalledWith("w9");
    expect(landed(land)).toEqual([["e1", { to: "new" }]]);
  });

  it("is the workspace it opened or why not, and where it is, the open under way's", async () => {
    let answer: (url: string) => void = () => {};
    const answered = new Promise<string>((resolve) => (answer = resolve));
    const window = page(
      [
        { ...env, workspaceId: "w1" },
        { ...env, workspaceId: "w2" },
      ],
      (w) => (w === "w1" ? answered : Promise.reject(new Error("It could not wake."))),
    );
    const { open } = opener(nothingSaved);
    const first = open("w1", { to: "new" });
    const here = open("w1", { to: "here" });
    answer(url("w1"));
    expect(await here).toMatchObject({ environmentId: "e1" });
    expect(await first).toMatchObject({ environmentId: "e1" });
    expect(await open("w2", { to: "here" })).toEqual({ error: "It could not wake." });
    expect(window.spinboxOpened.mock.calls).toEqual([["w1"], ["w2", "It could not wake."]]);
  });
});

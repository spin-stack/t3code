import { appendClientAnalyticsParams } from "@t3tools/client-runtime/authorization";
import {
  BearerConnectionTarget,
  type SupervisorConnectionState,
} from "@t3tools/client-runtime/connection";
import { ClientCapabilities } from "@t3tools/client-runtime/platform";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { AuthStandardClientScopes, type AuthSessionState } from "@t3tools/contracts/auth";
import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import type { ServerConfig } from "@t3tools/contracts/server";
import { compileResolvedKeybindingsConfig } from "@t3tools/shared/keybindings";
import { hashTelemetryId } from "@t3tools/shared/telemetryId";
import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { vi } from "vite-plus/test";

import { setClientTelemetryTier } from "../cloud/publicConfig";
import { subscribeMovedComposerDrafts, useComposerDraftStore } from "../composerDraftStore";
import { environmentCatalog } from "../connection/catalog";
import { analyticsDevice } from "../connection/platform";
import { pickHomeProject } from "../homeDraft";
import { resolveShortcutCommand } from "../keybindings";
import {
  environmentServerConfigsAtom,
  primaryServerKeybindingsAtom,
  serverEnvironment,
} from "../state/server";
import { environmentPresentations, environmentSummaries } from "../state/presentation";
import { environmentThreadShells, threadEnvironment } from "../state/threads";
import { makeThreadFixture } from "../test-fixtures";
import { readNewThreadProject } from "../lib/newThreadProject";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentProjects } from "../state/projects";
import { environmentSession } from "../state/session";
import { setShown } from "./inFront";
import { useOfShownWorkspace, useSettingsEnvironmentId } from "./own";

const A = EnvironmentId.make("a");
const B = EnvironmentId.make("b");
const LOADING = EnvironmentId.make("loading");

let registry: AtomRegistry.AtomRegistry;
/** Opens the client, framed by Spinbox or not, with what it holds of its environments. */
const open = (
  page: { readonly framed: boolean },
  initialValues: ReadonlyArray<readonly [Atom.Atom<any>, unknown]>,
) => {
  vi.stubGlobal("window", page.framed ? { spinboxPair: async () => "" } : {});
  registry = AtomRegistry.make({ initialValues });
};
afterEach(() => {
  setShown(undefined);
  setShown(undefined, "settings");
  registry.dispose();
  vi.unstubAllGlobals();
});

const catalog = {
  isReady: true,
  entries: new Map(
    [B, A, LOADING].map((environmentId) => [
      environmentId,
      {
        target: new BearerConnectionTarget({
          environmentId,
          label: environmentId,
          connectionId: environmentId,
        }),
        profile: Option.none(),
        enabled: true,
      },
    ]),
  ),
};
const connected = AsyncResult.success({
  desired: true,
  network: "online",
  phase: "connected",
} as SupervisorConnectionState);

describe("the key bindings of the tab", () => {
  const config = (key: string, command: "sidebar.toggle" | "chat.newLocal") =>
    ({
      keybindings: compileResolvedKeybindingsConfig([{ key, command }]),
    }) as unknown as ServerConfig;

  /** What a press of e, and of mod+n, does. */
  const keys = () => {
    const bindings = registry.get(primaryServerKeybindingsAtom);
    const press = (key: string, ctrlKey: boolean) =>
      resolveShortcutCommand(
        { key, ctrlKey, metaKey: false, shiftKey: false, altKey: false },
        bindings,
        { platform: "Linux x86_64" },
      );
    return [press("e", false), press("n", true)];
  };
  const openWithKeys = (page: { readonly framed: boolean }) => {
    open(page, [
      [environmentCatalog.catalogValueAtom, catalog],
      ...[A, B, LOADING].map((id) => [environmentCatalog.stateAtom(id), connected] as const),
      [serverEnvironment.configValueAtom(A), config("mod+n", "chat.newLocal")],
      [serverEnvironment.configValueAtom(B), config("e", "sidebar.toggle")],
      [serverEnvironment.configValueAtom(LOADING), null],
    ]);
    registry.mount(primaryServerKeybindingsAtom);
  };

  it("framed, are those of the workspace on screen, and T3's own where none is", () => {
    openWithKeys({ framed: true });
    expect(keys()).toEqual([null, "chat.new"]);
    setShown(A);
    expect(keys()).toEqual([null, "chat.newLocal"]);
    setShown(B);
    expect(keys()).toEqual(["sidebar.toggle", "chat.new"]);
    setShown(LOADING);
    expect(keys()).toEqual([null, "chat.new"]);
    // A new chat of a project with no workspace yet names an environment nobody paired.
    setShown(EnvironmentId.make("no-workspace-yet"));
    expect(keys()).toEqual([null, "chat.new"]);
    setShown(undefined);
    expect(keys()).toEqual([null, "chat.new"]);
  });

  it("framed, are those of the workspace whose settings are open over a chat", () => {
    openWithKeys({ framed: true });
    setShown(A);
    setShown(B, "settings");
    expect(keys()).toEqual(["sidebar.toggle", "chat.new"]);
    setShown(undefined, "settings");
    expect(keys()).toEqual([null, "chat.newLocal"]);
  });

  it("outside Spinbox, are upstream's, whichever is on screen", () => {
    openWithKeys({ framed: false });
    expect(keys()).toEqual(["sidebar.toggle", "chat.new"]);
    setShown(A);
    expect(keys()).toEqual(["sidebar.toggle", "chat.new"]);
  });
});

describe("the environment that settings open at", () => {
  const Settings = () => useSettingsEnvironmentId(B);
  const opened = (page: { readonly framed: boolean }) => {
    open(page, []);
    setShown(A);
    return renderToStaticMarkup(createElement(Settings));
  };

  it("framed, is the one on screen", () => {
    expect(opened({ framed: true })).toBe(A);
  });

  it("outside Spinbox, is the local one, whichever is on screen", () => {
    expect(opened({ framed: false })).toBe(B);
  });
});

describe("the environments whose sign-in is welcomed", () => {
  const Welcomed = () =>
    [...useOfShownWorkspace(new Map([A, B].map((id) => [id, id]))).keys()].join(" ");
  const welcomed = (page: { readonly framed: boolean }, shown: EnvironmentId | undefined) => {
    open(page, []);
    setShown(shown);
    return renderToStaticMarkup(createElement(Welcomed));
  };

  it("framed, are the one on screen", () => {
    expect(welcomed({ framed: true }, A)).toBe("a");
    expect(welcomed({ framed: true }, undefined)).toBe("");
  });

  it("outside Spinbox, are all, whichever is on screen", () => {
    expect(welcomed({ framed: false }, A)).toBe("a b");
  });
});

describe("a chat that waits for the person", () => {
  const PARENT = ThreadId.make("parent");
  const chat = (id: ThreadId, shell: Partial<OrchestrationV2ThreadShell> = {}) => ({
    ...makeThreadFixture({ id, title: id }).source,
    ...shell,
  });
  const task = (id: string, asks: Partial<OrchestrationV2ThreadShell["pendingRuntimeRequest"]>) =>
    chat(ThreadId.make(id), {
      creationSource: "mcp",
      status: "running",
      activityRunStatus: "running",
      delegatedFrom: { environmentId: A, threadId: PARENT, title: "parent" },
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make(`${id}-asks`),
        kind: "command",
        createdAt: makeThreadFixture().source.createdAt,
        ...asks,
      },
    });

  /** What A's parent and the sidebar show with these chats on A's server and on B's. */
  const shownWith = (
    page: { readonly framed: boolean },
    onA: readonly OrchestrationV2ThreadShell[],
    onB: readonly OrchestrationV2ThreadShell[],
  ) => {
    const snapshot = (threads: readonly OrchestrationV2ThreadShell[]) =>
      ({ projects: [], threads, archivedThreads: [] }) as unknown as OrchestrationV2ShellSnapshot;
    open(page, [
      [environmentCatalog.catalogValueAtom, catalog],
      ...[A, B, LOADING].flatMap((id) => [
        [environmentPresentations.connectionPhaseAtom(id), "connected"] as const,
        [serverEnvironment.configValueAtom(id), null] as const,
      ]),
      [threadEnvironment.snapshotAtom(A), snapshot([chat(PARENT), ...onA])],
      [threadEnvironment.snapshotAtom(B), snapshot(onB)],
      [threadEnvironment.snapshotAtom(LOADING), null],
    ]);
    const parent = { environmentId: A, threadId: PARENT };
    const row = registry.get(environmentThreadShells.threadShellAtom(parent));
    const shown = {
      asksInParent: registry
        .get(environmentThreadShells.childThreadInputsAtom(parent))
        .map((thread) => `${thread.environmentId}/${thread.id}`),
      parentAsks: row?.pendingSubagentRequest,
      parentWorks: row?.remoteWorking,
      listed: registry
        .get(environmentThreadShells.navigationThreadShellsAtom)
        .map((thread) => `${thread.environmentId}/${thread.id}`)
        .toSorted(),
    };
    registry.dispose();
    return shown;
  };

  const requests = [
    { name: "an approval", asks: { kind: "command" }, mark: "approval" },
    { name: "a question", asks: { kind: "user_input" }, mark: "user_input" },
    // A server tells both cards as a question that only the user answers.
    {
      name: "a secret or a link",
      asks: { kind: "user_input", userOnly: true },
      mark: "user_input",
    },
  ] as const;

  it.each(requests)("framed, asks for $name in its own workspace", ({ asks }) => {
    expect(shownWith({ framed: true }, [], [task("theirs", asks)])).toEqual({
      asksInParent: [],
      parentAsks: null,
      parentWorks: false,
      listed: ["a/parent", "b/theirs"],
    });
  });

  it.each(requests)(
    "asks for $name in a parent of its own workspace, framed or not",
    ({ asks }) => {
      const framed = shownWith({ framed: true }, [task("ours", asks)], []);
      expect(framed).toMatchObject({ asksInParent: ["a/ours"], listed: ["a/parent"] });
      expect(framed).toEqual(shownWith({ framed: false }, [task("ours", asks)], []));
    },
  );

  it.each(requests)("outside Spinbox, asks for $name where upstream's does", (request) => {
    expect(shownWith({ framed: false }, [], [task("linked", request.asks)])).toEqual({
      asksInParent: ["b/linked"],
      parentAsks: request.mark,
      parentWorks: true,
      listed: ["a/parent"],
    });
  });
});

describe("what is written in a chat that its server says went to another workspace", () => {
  const here = { environmentId: A, threadId: ThreadId.make("here") };
  const there = { environmentId: B, threadId: ThreadId.make("there") };

  /** Where the words are once A's server says so. */
  const writtenIn = (page: { readonly framed: boolean }) => {
    open(page, []);
    const shellAtom = Atom.make<Pick<EnvironmentThreadShell, "handoff"> | null>(null);
    const stop = subscribeMovedComposerDrafts({
      registry,
      threadRefsAtom: Atom.make([here]),
      threadShellAtom: () => shellAtom,
      catalogValueAtom: Atom.make(catalog),
    });
    const { setPrompt, getComposerDraft } = useComposerDraftStore.getState();
    setPrompt(here, "unsent");
    registry.set(shellAtom, {
      handoff: { state: "departed", handoffId: "move", label: "b", ...there },
    });
    const written = [here, there].map((thread) => getComposerDraft(thread)?.prompt ?? "");
    stop();
    setPrompt(here, "");
    setPrompt(there, "");
    return written;
  };

  it("framed, stays in its own", () => {
    expect(writtenIn({ framed: true })).toEqual(["unsent", ""]);
  });

  it("outside Spinbox, goes along", () => {
    expect(writtenIn({ framed: false })).toEqual(["", "unsent"]);
  });
});

describe("the id a connection gives the server for its analytics", () => {
  const ids = (page: { readonly framed: boolean }) => {
    open(page, []);
    vi.stubGlobal("window", { ...window, localStorage: { getItem: () => "device" } });
    setClientTelemetryTier("full");
    return Effect.forEach([A, B], (id) => {
      const url = new URL(`wss://${id}.invalid`);
      return Effect.map(appendClientAnalyticsParams(url, undefined), () =>
        url.searchParams.get("clientDevice"),
      );
    }).pipe(
      Effect.provideService(ClientCapabilities.AnalyticsDevice, analyticsDevice),
      Effect.ensuring(Effect.sync(() => setClientTelemetryTier(null))),
    );
  };

  it.effect("framed, is none", () =>
    Effect.gen(function* () {
      expect(yield* ids({ framed: true })).toEqual([null, null]);
    }),
  );

  it.effect("outside Spinbox, is this device's", () =>
    Effect.gen(function* () {
      const device = hashTelemetryId("device");
      expect(yield* ids({ framed: false })).toEqual([device, device]);
    }),
  );
});

describe("a new chat asked for in a workspace where no agent is signed in", () => {
  const project = (environmentId: EnvironmentId) =>
    ({
      environmentId,
      id: "project",
      title: "ledger",
      workspaceRoot: "/home/agent/ledger",
      repositoryIdentity: { canonicalKey: "git.invalid/ledger" },
      updatedAt: "2026-12-31T00:00:00.000Z",
    }) as unknown as EnvironmentProject;
  const provider = (status: string) => ({
    driver: "codex",
    enabled: true,
    installed: true,
    status,
    auth: { status: status === "ready" ? "authenticated" : "unauthenticated" },
    models: [],
  });
  /** Where one asked for in A opens. */
  const opensIn = (page: { readonly framed: boolean }) => {
    const session = AsyncResult.success({
      authenticated: true,
      scopes: AuthStandardClientScopes,
    } as unknown as AuthSessionState);
    open(page, [
      [environmentProjects.projectsAtom, [project(A), project(B)]],
      [environmentSummaries.connectedEnvironmentIdsAtom, [A, B]],
      ...[A, B].map((id) => [environmentSession.sessionStateAtom(id), session] as const),
      [
        environmentServerConfigsAtom,
        new Map([
          [A, { providers: [provider("error")] }],
          [B, { providers: [provider("ready")] }],
        ]),
      ],
    ]);
    using _registry = vi
      .spyOn(appAtomRegistry, "get")
      .mockImplementation((atom) => registry.get(atom));
    return readNewThreadProject(project(A)).environmentId;
  };

  it("framed, opens in that workspace", () => {
    expect(opensIn({ framed: true })).toBe(A);
  });

  it("outside Spinbox, opens where upstream's does", () => {
    expect(opensIn({ framed: false })).toBe(B);
  });
});

describe("the project whose new chat the home page opens", () => {
  const LAST = EnvironmentId.make("0b6f3c1e-5a5e-4d0e-9a3b-2f5f3c9d7e10");
  const NEWEST = EnvironmentId.make("c41d2f7a-8e0b-4f36-b1a9-6d5e7f8091a2");
  const project = (environmentId: EnvironmentId, updatedAt: string) =>
    ({
      environmentId,
      id: "project",
      title: environmentId,
      workspaceRoot: "/workspace",
      updatedAt,
      createdAt: updatedAt,
    }) as unknown as EnvironmentProject;

  /** Whose it is, with NEWEST's server saying the later date, once chats of these were on screen. */
  const opensIn = (
    page: { readonly framed: boolean },
    connectedEnvironmentIds: readonly EnvironmentId[] = [LAST, NEWEST],
    shown: readonly EnvironmentId[] = [LAST],
  ) => {
    open(page, []);
    const kept = new Map<string, string>();
    const localStorage = {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
    };
    vi.stubGlobal("window", { ...window, localStorage });
    for (const environmentId of shown) setShown(environmentId);
    setShown(undefined);
    return pickHomeProject({
      projects: [
        project(LAST, "2026-12-30T00:00:00.000Z"),
        project(NEWEST, "2099-01-01T00:00:00.000Z"),
      ],
      threads: [],
      connectedEnvironmentIds,
      primary: null,
    })?.environmentId;
  };

  it("framed, is of the workspace last on screen", () => {
    expect(opensIn({ framed: true })).toBe(LAST);
  });

  it("framed, is of that one after a new chat that has no workspace yet", () => {
    const shown = [LAST, EnvironmentId.make("no-workspace-yet")];
    expect(opensIn({ framed: true }, undefined, shown)).toBe(LAST);
  });

  it("framed, is of one connected where that one is not", () => {
    expect(opensIn({ framed: true }, [NEWEST])).toBe(NEWEST);
  });

  it("outside Spinbox, is the latest, as upstream's", () => {
    expect(opensIn({ framed: false })).toBe(NEWEST);
  });
});

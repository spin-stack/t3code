// oxlint-disable t3code/no-mock-soup-in-tests -- the app is real; its socket is the one fake layer (test/fakeEnvironment)
import { createMemoryHistory } from "@tanstack/react-router";
import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  BearerConnectionTarget,
  connectionRoutes,
  routeHttpBaseUrl,
} from "@t3tools/client-runtime/connection";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthStandardClientScopes } from "@t3tools/contracts/auth";
import type { ClientActivityReportInput } from "@t3tools/contracts/background";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2ThreadLaunchInput,
} from "@t3tools/contracts/orchestrationV2";
import type { ProjectReadFileInput } from "@t3tools/contracts/project";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { AppRoot } from "~/AppRoot";
// Its first transform takes seconds; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
import { useComposerDraftStore } from "~/composerDraftStore";
import { environmentCatalog } from "~/connection/catalog";
import { createNewThreadHandler } from "~/hooks/useHandleNewThread";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import {
  answerRpc,
  ENVIRONMENT_ID,
  type FakeDriver,
  installFakeEnvironment,
  PROJECT_ID,
  threadWithHistory,
} from "../../test/fakeEnvironment";
import { render, stubGlobal } from "../../test/render";

/** The workspace's server: whether it answers, whether it takes the session last paired, or any, and what it was asked. */
const server = vi.hoisted(() => ({
  silent: false,
  failed: 0,
  revoked: false,
  refusesAll: false,
  refused: 0,
  connected: 0,
  connectedTo: [] as string[],
  asked: [] as string[],
  drop: [] as Array<() => void>,
}));

// Whether Spinbox frames the client is read as it loads (noPrimary.ts), so before any import.
const pair = vi.hoisted(() => {
  const asked = vi.fn(async (_workspaceId: string) => {
    server.revoked = false;
    return `${window.location.origin}/pair#token=code`;
  });
  window.spinboxPair = asked;
  return asked;
});

/** Whether each redraw makes the client's commands anew, as in a build without React's compiler. */
const commands = vi.hoisted(() => ({ madeAnew: false, asked: 0 }));
vi.mock(import("../state/use-atom-command"), async (original) => {
  const { useAtomCommand } = await original();
  // Of no name the compiler takes for a hook's, or it would keep the command the same here too.
  const uncompiled =
    (hook: typeof useAtomCommand) =>
    (...asked: Parameters<typeof useAtomCommand>) => {
      const run = hook(...asked);
      commands.asked += 1;
      return commands.madeAnew ? (...given: Parameters<typeof run>) => run(...given) : run;
    };
  return { useAtomCommand: uncompiled(useAtomCommand) as typeof useAtomCommand };
});

/** Another workspace's address, which the server says it is at too, as T3 has a server say. */
const REPORTED = "https://w0.spinbox.invalid";

// The socket is the only fake layer: a server that refuses a session it ended, and closes sockets.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, model, Effect, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("../../../../packages/client-runtime/src/connection/model"),
    import("effect/Effect"),
    import("effect/Layer"),
  ]);
  const refused = new model.ConnectionBlockedError({
    reason: "authentication",
    detail: "This session was revoked.",
    hop: "server",
    via: "direct",
    failureCause: "session_revoked",
  });
  const lost = new model.ConnectionTransientError({
    reason: "transport",
    detail: "Socket closed.",
  });
  const connect: FakeDriver["connect"] = (entry) =>
    Effect.suspend(() => {
      if (server.silent) {
        server.failed += 1;
        return Effect.fail(lost);
      }
      if (server.revoked || server.refusesAll) {
        server.refused += 1;
        return Effect.fail(refused);
      }
      server.connected += 1;
      server.connectedTo.push(entry.target.environmentId);
      const dropped = new Promise<void>((resolve) => server.drop.push(resolve));
      const closed = Effect.andThen(
        Effect.promise(() => dropped),
        Effect.fail(lost),
      );
      return Effect.map(fakeDriver.connect(entry), (lease) => ({
        ...lease,
        session: {
          ...lease.session,
          closed,
          client: new Proxy(lease.session.client, {
            get: (client, method, receiver) => {
              server.asked.push(String(method));
              return Reflect.get(client, method, receiver);
            },
          }),
          subscribeServerConfig: () =>
            lease.session.subscribeServerConfig().pipe(
              Stream.map((event) => {
                if (event.type !== "snapshot") return event;
                const directEndpoints = [{ kind: "tailnet" as const, httpBaseUrl: REPORTED }];
                return { ...event, config: { ...event.config, directEndpoints } };
              }),
            ),
        },
      }));
    });
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, { ...fakeDriver, connect }) };
});

const dropSockets = () => {
  for (const drop of server.drop.splice(0)) drop();
};
const endSession = () => {
  server.revoked = true;
  dropSockets();
};

/** The environments as saved: the client shows only those of a workspace the page tells. */
const saved = () =>
  Option.getOrUndefined(AsyncResult.value(appAtomRegistry.get(environmentCatalog.catalogAtom)))
    ?.entries ?? new Map<EnvironmentId, never>();

/** Each address saved for an environment. */
const addresses = (environmentId: string) => {
  const entry = saved().get(EnvironmentId.make(environmentId));
  return entry && connectionRoutes(entry).map(routeHttpBaseUrl);
};

/** Saves an environment at an address, as a pairing does. */
const save = async (environmentId: string, httpBaseUrl: string) => {
  const named = { environmentId: EnvironmentId.make(environmentId), label: environmentId };
  const connectionId = `${environmentId} at ${httpBaseUrl}`;
  const registration = new BearerConnectionRegistration({
    target: new BearerConnectionTarget({ ...named, connectionId }),
    profile: new BearerConnectionProfile({
      ...named,
      connectionId,
      httpBaseUrl,
      wsBaseUrl: httpBaseUrl.replace(/^http/, "ws"),
    }),
    credential: new BearerConnectionCredential({ token: "session" }),
  });
  await runAtomCommand(appAtomRegistry, environmentCatalog.register, registration);
};

/**
 * Opens a chat of the workspace the page tells as workspaceId, whose T3 is the fake one. Each test
 * has a workspace of its own: what a chat asked for by itself is counted while the client is open.
 */
async function openChat(workspaceId: string) {
  const stack = new AsyncDisposableStack();
  Object.assign(server, {
    silent: false,
    failed: 0,
    revoked: false,
    refusesAll: false,
    refused: 0,
    connected: 0,
    connectedTo: [],
    asked: [],
    drop: [],
  });
  const opened = vi.fn<(workspaceId: string, error?: string) => void>();
  stack.use(stubGlobal("spinboxOpened", opened));
  stack.use(stubGlobal("spinboxEnvironments", []));
  const workspace = {
    workspaceId,
    environmentId: ENVIRONMENT_ID,
    label: "ledger",
    state: "ready",
    httpBaseUrl: window.location.origin,
    wsBaseUrl: window.location.origin.replace(/^http/, "ws"),
    dir: "/workspace/render",
  };
  const tell = (...told: unknown[]) => {
    window.spinboxEnvironments = told;
    window.dispatchEvent(new Event("spinbox:environments"));
  };
  tell(workspace);
  const thread = threadWithHistory("dead-pairing", 1);
  const second = threadWithHistory("dead-pairing-second", 1);
  const environment = installFakeEnvironment([thread, second]);
  stack.defer(() => environment[Symbol.dispose]());
  stack.defer(async () => {
    for (const id of saved().keys()) {
      await runAtomCommand(appAtomRegistry, environmentCatalog.remove, id);
    }
  });
  const served = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    return url.pathname === "/oauth/token"
      ? Response.json({
          access_token: "session",
          issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
          token_type: "Bearer",
          expires_in: 3600,
          scope: AuthStandardClientScopes.join(" "),
        })
      : served(input, init);
  };
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1280, 800);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  const container = document.createElement("div");
  container.style.cssText = "height: 800px; width: 1280px;";
  stack.use(await render(<AppRoot router={router} />, { container, router: false }));
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await expect.poll(() => opened.mock.calls).toEqual([[workspaceId]]);
  pair.mockClear();
  opened.mockClear();
  /** Opens the chat as the page asks, which is the person's doing. */
  const openIt = () =>
    window.dispatchEvent(
      new CustomEvent("spinbox:open", { detail: { workspaceId, thread: thread.id } }),
    );
  return {
    opened,
    workspace,
    tell,
    thread,
    second,
    router,
    openIt,
    [Symbol.asyncDispose]: () => stack.disposeAsync(),
  };
}

it("a chat on screen has its workspace paired again when the server ends its session, a few times at most", async () => {
  await using app = await openChat("w1");
  const { opened, workspace, tell, thread, openIt } = app;
  expect(server.connected).toBe(1);

  // Another workspace told with the same id, before it: the chat is still the one paired here.
  tell({ ...workspace, workspaceId: "w0", httpBaseUrl: REPORTED }, workspace);

  endSession();
  await expect.poll(() => server.connected).toBe(2);
  expect(pair.mock.calls).toEqual([["w1"]]);
  await expect.poll(() => opened.mock.calls).toEqual([["w1"]]);
  await expect.element(page.getByText("Disconnect server")).not.toBeInTheDocument();

  // Refused with the new pairing too: the chat says why, and nothing more is asked for.
  server.refusesAll = true;
  server.refused = 0;
  endSession();
  await expect.poll(() => server.refused).toBe(2);
  await expect
    .element(page.getByText("This device's access to ledger was revoked").first())
    .toBeVisible();
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  expect(pair).toHaveBeenCalledTimes(2);
  expect(server.refused).toBe(2);

  // Opening it again is the person's to do, and pairs it again.
  const revoked = page.getByText("This device's access to ledger was revoked").first();
  server.refusesAll = false;
  openIt();
  await expect.poll(() => server.connected).toBe(3);
  expect(pair).toHaveBeenCalledTimes(3);
  await expect.element(revoked).not.toBeInTheDocument();

  // The server takes each new pairing and ends its session again. The chat asked twice by itself
  // above: it asks a third time, and then says why.
  endSession();
  await expect.poll(() => server.connected).toBe(4);
  expect(pair).toHaveBeenCalledTimes(4);
  await expect.element(revoked).not.toBeInTheDocument();
  endSession();
  await expect.element(revoked).toBeVisible();
  expect(pair).toHaveBeenCalledTimes(4);
  expect(server.connected).toBe(4);

  openIt();
  await expect.poll(() => server.connected).toBe(5);
  expect(pair).toHaveBeenCalledTimes(5);
  // Its server said on each connection that it is at another address too: only this one was paired.
  expect(addresses(ENVIRONMENT_ID)).toEqual([`${window.location.origin}/`]);
});

it("an opened workspace's older pairings are forgotten there, not at another address, nor where words wait", async () => {
  await using app = await openChat("w2");
  const here = `${window.location.origin}/`;
  const before = "31c8a6f4-5e27-4b90-8d13-7f0a2b9c6e45";
  const beforeWithWords = "4b7d2e90-a1c5-4386-9f6e-08d3c5b7a219";
  const beforeElsewhereToo = "5ca09f13-6b48-4d72-b2e7-91f4d8a3c06b";
  // First, so that it has been passed over once the others are gone.
  await save(beforeWithWords, here);
  await save(before, here);
  await save(beforeElsewhereToo, here);
  await save(beforeElsewhereToo, "https://elsewhere.example/");
  useComposerDraftStore
    .getState()
    .setPrompt(
      scopeThreadRef(EnvironmentId.make(beforeWithWords), ThreadId.make("chat")),
      "Make refunds idempotent",
    );

  app.openIt();
  await expect.poll(() => addresses(before)).toBeUndefined();
  await expect.poll(() => addresses(beforeElsewhereToo)).toEqual(["https://elsewhere.example/"]);
  expect(addresses(beforeWithWords)).toEqual([here]);
  expect(addresses(ENVIRONMENT_ID)).toEqual([here]);
  expect(pair).not.toHaveBeenCalled();
});

it("a chat on screen wakes its workspace a few times by itself, and each time the person comes to it", async () => {
  await using app = await openChat("w3");
  const { opened, workspace, tell, thread, router } = app;
  for (const [before, state] of ["asleep", "waking", "asleep"].entries()) {
    tell({ ...workspace, state });
    await expect.poll(() => opened.mock.calls.length).toBe(before + 1);
    expect(pair).toHaveBeenCalledTimes(before + 1);
  }
  tell({ ...workspace, state: "waking" });
  await router.navigate({ to: "/" });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).not.toBeInTheDocument();
  expect(pair).toHaveBeenCalledTimes(3);
  await router.navigate({ to: `/${ENVIRONMENT_ID}/${thread.id}` });
  await expect.poll(() => opened.mock.calls.length).toBe(4);
  expect(pair).toHaveBeenCalledTimes(4);
});

it("an address of an environment two workspaces are told with opens neither", async () => {
  await using app = await openChat("w4");
  const { opened, workspace, tell, thread, router } = app;
  const copy = { ...workspace, workspaceId: "w4-copy", environmentId: "told-twice" };
  tell(workspace, copy, { ...copy, workspaceId: "w4-other" });
  await router.navigate({ to: `/told-twice/${thread.id}` });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).not.toBeInTheDocument();
  expect(pair).not.toHaveBeenCalled();
  tell(workspace, copy);
  await router.navigate({ to: `/told-twice/${thread.id}` });
  await expect.poll(() => opened.mock.calls).toEqual([["w4-copy"]]);
  expect(pair.mock.calls).toEqual([["w4-copy"]]);
});

it("a linked environment's chat is read, and never connected to from there", async () => {
  await using app = await openChat("w5");
  for (const search of ["", "?connect=true"]) {
    app.router.history.push(`/linked/${ENVIRONMENT_ID}/linked/${app.thread.id}${search}`);
    await expect.element(page.getByText("Read-only")).toBeVisible();
    await expect.element(page.getByText("Connect to interact")).not.toBeInTheDocument();
    app.router.history.push("/");
    await expect.element(page.getByText("Read-only")).not.toBeInTheDocument();
  }
  expect(server.asked).toContain(WS_METHODS.peerLinksSubscribeThread);
  expect(server.asked).not.toContain(WS_METHODS.peerLinksPairClient);
});

it("a chat the person comes to has its workspace connected then, not when the client would try next", async () => {
  await using app = await openChat("w6");
  server.silent = true;
  dropSockets();
  // After its second failure the client waits four to eight seconds.
  await expect.poll(() => server.failed, { timeout: 10_000 }).toBe(2);
  server.silent = false;
  await app.router.navigate({ to: `/${ENVIRONMENT_ID}/${app.second.id}` });
  await expect.poll(() => server.connected, { timeout: 2_000 }).toBe(2);
  await expect.element(page.getByText(`Answer 0 for ${app.second.id}.`)).toBeVisible();
  expect(pair).not.toHaveBeenCalled();
});

it("a new chat's message to a workspace whose connection is lost has it connected, and goes", async () => {
  await using app = await openChat("w16");
  const launched: Array<string | undefined> = [];
  using _launches = answerRpc(
    ORCHESTRATION_V2_WS_METHODS.launchThread,
    (input: OrchestrationV2ThreadLaunchInput) =>
      Effect.sync(() => {
        launched.push(input.initialMessage?.text);
        return { threadId: input.threadId, resumed: false };
      }),
  );
  // The project's t3.json, which a send waits for: there is none.
  using _file = answerRpc(WS_METHODS.projectsReadFile, ({ relativePath }: ProjectReadFileInput) =>
    Effect.succeed({ relativePath, contents: "", byteLength: 0, truncated: false, exists: false }),
  );
  app.tell({ ...app.workspace, projectId: "p1" });
  await createNewThreadHandler(app.router)(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));
  await page.getByTestId("composer-editor").click();
  await userEvent.keyboard("Go on here");
  server.silent = true;
  dropSockets();
  // After its second failure the client waits four to eight seconds.
  await expect.poll(() => server.failed, { timeout: 10_000 }).toBe(2);
  server.silent = false;
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => launched, { timeout: 3_000 }).toEqual(["Go on here"]);
});

it("a chat the client moves to by itself leaves its workspace's next try as it was", async () => {
  await using app = await openChat("w7");
  /** Which try in a row the client is at: one it is asked for now is the first again. */
  const attempt = () =>
    Option.getOrThrow(
      AsyncResult.value(appAtomRegistry.get(environmentCatalog.stateAtom(ENVIRONMENT_ID))),
    ).attempt;
  server.silent = true;
  dropSockets();
  await expect.poll(() => server.failed).toBe(1);
  const before = attempt();
  // As it leaves a chat its server's list no longer has.
  await app.router.navigate({ to: `/${ENVIRONMENT_ID}/${app.second.id}`, replace: true });
  await expect.poll(() => server.failed, { timeout: 10_000 }).toBe(2);
  expect(attempt()).toBe(before + 1);
});

it("a failed workspace is asked for once, and each chat of it the person comes to has it connected", async () => {
  await using app = await openChat("w8");
  const { opened, router, second, tell, thread, workspace } = app;
  pair.mockRejectedValueOnce(new Error("It could not start."));
  tell({ ...workspace, state: "failed" });
  await expect.poll(() => opened.mock.calls).toEqual([["w8", "It could not start."]]);
  for (const [before, chat] of [second, thread, second].entries()) {
    server.silent = true;
    dropSockets();
    // After its first failure the client waits two to four seconds.
    await expect.poll(() => server.failed).toBe(before + 1);
    server.silent = false;
    await router.navigate({ to: `/${ENVIRONMENT_ID}/${chat.id}` });
    await expect.poll(() => server.connected, { timeout: 1_500 }).toBe(before + 2);
  }
  expect(pair).toHaveBeenCalledTimes(1);
  expect(opened).toHaveBeenCalledTimes(1);
});

/** Opens a chat as openChat does, with a second workspace connected too. */
async function openChatBesideOther(workspaceId: string) {
  const stack = new AsyncDisposableStack();
  const said = new Map<EnvironmentId, ClientActivityReportInput>();
  stack.use(
    answerRpc(
      WS_METHODS.serverReportClientActivity,
      (report: ClientActivityReportInput, environmentId) =>
        Effect.sync(() => void said.set(environmentId, report)),
    ),
  );
  const app = stack.use(await openChat(workspaceId));
  const other = EnvironmentId.make("6e85b1d7-0f3c-4a29-93d4-c27a6e1f5b80");
  const elsewhere = "https://other.example";
  app.tell(app.workspace, {
    ...app.workspace,
    workspaceId: `${workspaceId}-other`,
    environmentId: other,
    httpBaseUrl: elsewhere,
  });
  await save(other, elsewhere);
  await expect.poll(() => said.size).toBe(2);
  return {
    ...app,
    other,
    /** The environments last told that the client is in front. */
    told: () =>
      [...said].flatMap(([environmentId, { visible, focused, appState }]) =>
        visible || focused || appState === "active" ? [environmentId] : [],
      ),
    [Symbol.asyncDispose]: () => stack.disposeAsync(),
  };
}

it("only the workspace of the chat on screen is told that the client is in front", async () => {
  await using app = await openChatBesideOther("w9");
  const { other, router, second, thread, told } = app;
  await expect.poll(told).toEqual([ENVIRONMENT_ID]);

  await router.navigate({ to: `/${other}/${second.id}` });
  await expect.poll(told).toEqual([other]);
  // A new thread, which has no address of its workspace's.
  await createNewThreadHandler(router)(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));
  await expect.poll(told).toEqual([ENVIRONMENT_ID]);
  await router.navigate({ to: `/${other}/${thread.id}` });
  await expect.poll(told).toEqual([other]);
  // A linked environment's chat, read through the workspace.
  router.history.push(`/linked/${ENVIRONMENT_ID}/linked/${thread.id}`);
  await expect.poll(told).toEqual([ENVIRONMENT_ID]);

  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  document.dispatchEvent(new Event("visibilitychange"));
  await expect.poll(told).toEqual([]);
  visibility.mockRestore();
  focus.mockRestore();
  document.dispatchEvent(new Event("visibilitychange"));
  await expect.poll(told).toEqual([ENVIRONMENT_ID]);
});

it("the workspace on screen is connected again at once as the page is, and only that one", async () => {
  await using app = await openChatBesideOther("w12");
  const { other, router, second } = app;
  const times = (environmentId: string) =>
    server.connectedTo.filter((id) => id === environmentId).length;
  const opened = (workspaceId: string) =>
    window.dispatchEvent(new CustomEvent("spinbox:session", { detail: workspaceId }));
  /** The page loses its sessions and opens the workspace's again, a few times. */
  const comesBack = async (environmentId: string, workspaceId: string) => {
    for (let lost = 0; lost < 3; lost += 1) {
      const before = times(environmentId);
      opened(workspaceId);
      dropSockets();
      // By itself the client waits two seconds or more from its second loss on.
      await expect.poll(() => times(environmentId), { timeout: 1_500 }).toBe(before + 1);
    }
  };
  await comesBack(ENVIRONMENT_ID, "w12");
  expect(times(other)).toBeLessThan(3);
  await router.navigate({ to: `/${other}/${second.id}` });
  await comesBack(other, "w12-other");
  // A new chat, which has no address of its workspace's.
  await createNewThreadHandler(router)(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));
  await comesBack(ENVIRONMENT_ID, "w12");

  // The page is long without a session.
  await router.navigate({ to: `/${other}/${second.id}` });
  server.silent = true;
  server.failed = 0;
  dropSockets();
  await expect.poll(() => server.failed, { timeout: 10_000 }).toBeGreaterThan(3);
  server.silent = false;
  const before = times(other);
  opened("w12-other");
  await expect.poll(() => times(other), { timeout: 1_000 }).toBe(before + 1);
});

it("the workspace on screen has no more tries at once for the page telling its list anew", async () => {
  await using app = await openChat("w14");
  const { workspace, tell } = app;
  commands.madeAnew = true;
  onTestFinished(() => void (commands.madeAnew = false));
  const connection = () =>
    Option.getOrThrow(
      AsyncResult.value(appAtomRegistry.get(environmentCatalog.stateAtom(ENVIRONMENT_ID))),
    );
  const attempts: number[] = [];
  for (const times of [2, 3, 4, 5]) {
    const { asked } = commands;
    tell({ ...workspace });
    await expect.poll(() => commands.asked).toBeGreaterThan(asked);
    window.dispatchEvent(new CustomEvent("spinbox:session", { detail: "w14" }));
    dropSockets();
    await expect.poll(() => [server.connected, connection().phase]).toEqual([times, "connected"]);
    attempts.push(connection().attempt);
  }
  // A try at once has the client count its attempts anew: the fourth is its own.
  expect(attempts).toEqual([1, 1, 1, 2]);
});

it("settings about a workspace have it told that the client is in front, over another's chat too", async () => {
  await using app = await openChatBesideOther("w10");
  const { other, router, second, told } = app;
  await expect.poll(told).toEqual([ENVIRONMENT_ID]);
  router.history.push(`/settings/providers?environmentId=${other}`);
  // The page's first transform takes a second.
  await expect.poll(told, { timeout: 10_000 }).toEqual([other]);
  router.history.back();
  await expect.poll(told).toEqual([ENVIRONMENT_ID]);

  await router.navigate({ to: `/${other}/${second.id}` });
  await expect.poll(told).toEqual([other]);
  router.history.push(`/settings/providers?environmentId=${ENVIRONMENT_ID}`);
  await expect.poll(told).toEqual([ENVIRONMENT_ID]);
  // A page about them all leaves it to the chat behind.
  router.history.push("/settings/keybindings");
  await expect.poll(told).toEqual([other]);
});

it("settings opened with no chat behind have the workspace they show told", async () => {
  await using app = await openChatBesideOther("w11");
  const { router, told, thread } = app;
  router.history.push(`/linked/${ENVIRONMENT_ID}/linked/${thread.id}`);
  await expect.element(page.getByText("Read-only")).toBeVisible();
  router.history.push("/settings/keybindings");
  await expect.poll(told, { timeout: 10_000 }).toEqual([]);
  router.history.push("/settings/providers");
  await expect.poll(told).toEqual([ENVIRONMENT_ID]);
});

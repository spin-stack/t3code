// oxlint-disable t3code/no-mock-soup-in-tests -- the app is real; its socket is the one fake layer (test/fakeEnvironment)
import { createMemoryHistory } from "@tanstack/react-router";
import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  BearerConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  EnvironmentId,
  NodeId,
  RuntimeRequestId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { KeybindingRule } from "@t3tools/contracts/keybindings";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2ShellStreamItem,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { ServerConfig } from "@t3tools/contracts/server";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { compileResolvedKeybindingsConfig } from "@t3tools/shared/keybindings";
import { usesChatGptSharing } from "@t3tools/shared/usageLimits";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { AppRoot } from "~/AppRoot";
// Its first transform takes seconds; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
import { startThreadNotifications } from "~/components/ThreadNotificationCoordinator";
import { environmentCatalog } from "~/connection/catalog";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { providersByEnvironmentIgnoringCheckedAtAtom } from "~/state/server";
import {
  answerRpc,
  ENVIRONMENT_ID,
  type FakeDriver,
  type FakeThread,
  installFakeEnvironment,
  threadWithHistory,
} from "../../test/fakeEnvironment";
import { render, stubGlobal } from "../../test/render";

/** The other workspace's server: what it binds keys to, whether Codex there is signed in with a
 * ChatGPT plan, its own chat, and what it says of that later. */
const other = vi.hoisted(() => ({
  keybindings: [] as KeybindingRule[],
  chatGptPlan: false,
  chat: undefined as ThreadId | undefined,
  says: Promise.withResolvers<Partial<OrchestrationV2ThreadShell>>(),
}));
const OTHER = EnvironmentId.make("9e4c7a35-1b2d-4f60-8a19-5d7e3b6c0f84");
const REQUEST = {
  id: RuntimeRequestId.make("own-request"),
  kind: "command",
  createdAt: DateTime.makeUnsafe("2026-03-17T19:12:28.000Z"),
} as const;

// Whether Spinbox frames the client is read as it loads (noPrimary.ts), so before any import.
vi.hoisted(() => {
  window.spinboxPair = () => Promise.reject(new Error("no pairing"));
});

// The socket is the only fake layer: two servers with the same chats, but for what other says.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  /** What a server says of its chats: other.chat is on the other alone, which has no more. */
  const shellOf = (
    environmentId: EnvironmentId,
    items: Stream.Stream<OrchestrationV2ShellStreamItem>,
  ) => {
    let its: OrchestrationV2ThreadShell | undefined;
    const own = Stream.map(items, (item) => {
      if (item.kind !== "snapshot") return item;
      const { threads } = item.snapshot;
      its = threads.find(({ id }) => id === other.chat);
      const theirs = threads.filter((thread) => thread === its);
      const ours = threads.filter((thread) => thread !== its);
      const snapshot = { ...item.snapshot, threads: environmentId === OTHER ? theirs : ours };
      return { ...item, snapshot };
    });
    if (environmentId !== OTHER || other.chat === undefined) return own;
    const said = Effect.map(
      Effect.promise(() => other.says.promise),
      (says): OrchestrationV2ShellStreamItem => ({
        kind: "thread.updated",
        sequence: 1_000,
        location: "active",
        thread: { ...its!, ...says },
      }),
    );
    return Stream.merge(own, Stream.fromEffect(said));
  };
  const connect: FakeDriver["connect"] = (entry) =>
    Effect.map(fakeDriver.connect(entry), (lease) => {
      const { environmentId } = entry.target;
      const { session } = lease;
      const client = new Proxy(session.client, {
        get: (target, method, receiver) => {
          const call = Reflect.get(target, method, receiver);
          return method === ORCHESTRATION_V2_WS_METHODS.subscribeShell
            ? (input: never) => shellOf(environmentId, (call as (input: never) => never)(input))
            : call;
        },
      });
      if (environmentId !== OTHER) return { ...lease, session: { ...session, client } };
      const keybindings = compileResolvedKeybindingsConfig(other.keybindings);
      const theirs = (config: ServerConfig): ServerConfig => ({
        ...config,
        keybindings,
        providers: config.providers.map((provider) =>
          other.chatGptPlan
            ? { ...provider, auth: { status: "authenticated", subscriptionSharing: true } }
            : provider,
        ),
      });
      return {
        ...lease,
        session: {
          ...session,
          client,
          initialConfig: Effect.map(session.initialConfig, theirs),
          subscribeServerConfig: () =>
            Stream.map(session.subscribeServerConfig(), (event) =>
              event.type === "snapshot" ? { ...event, config: theirs(event.config) } : event,
            ),
        },
      };
    });
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, { ...fakeDriver, connect }) };
});

/** Pairs a workspace: the environment at an address, saved as a pairing saves it. */
const pair = async (environmentId: EnvironmentId, httpBaseUrl: string) => {
  const named = { environmentId, label: environmentId, connectionId: environmentId };
  const registration = new BearerConnectionRegistration({
    target: new BearerConnectionTarget(named),
    profile: new BearerConnectionProfile({
      ...named,
      httpBaseUrl,
      wsBaseUrl: httpBaseUrl.replace(/^http/, "ws"),
    }),
    credential: new BearerConnectionCredential({ token: "session" }),
  });
  await runAtomCommand(appAtomRegistry, environmentCatalog.register, registration);
};

/** Opens a chat in Spinbox's page, with two workspaces paired: the other one first. */
async function openApp(
  environmentId: EnvironmentId,
  threads: readonly [FakeThread, ...FakeThread[]],
) {
  const stack = new AsyncDisposableStack();
  const workspaces = [
    [OTHER, "https://other.spinbox.invalid"],
    [ENVIRONMENT_ID, window.location.origin],
  ] as const;
  const told = workspaces.map(([id, httpBaseUrl]) => ({
    workspaceId: id,
    environmentId: id,
    label: id,
    state: "ready",
    httpBaseUrl,
    wsBaseUrl: httpBaseUrl.replace(/^http/, "ws"),
    dir: "/workspace/render",
  }));
  stack.use(stubGlobal("spinboxEnvironments", told));
  window.dispatchEvent(new Event("spinbox:environments"));
  const environment = installFakeEnvironment(threads);
  stack.defer(() => environment[Symbol.dispose]());
  stack.defer(async () => {
    for (const [id] of workspaces) {
      await runAtomCommand(appAtomRegistry, environmentCatalog.remove, id);
    }
  });
  for (const [id, httpBaseUrl] of workspaces) await pair(id, httpBaseUrl);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    inAppNotificationsEnabled: true,
  });
  await page.viewport(1280, 800);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${environmentId}/${threads[0].id}`] }),
  );
  await router.load();
  stack.use(await render(<AppRoot router={router} />, { router: false })); // AppRoot brings its own
  await expect.element(page.getByText(`Answer 0 for ${threads[0].id}.`)).toBeVisible();
  return { router, [Symbol.asyncDispose]: () => stack.disposeAsync() };
}

it("framed, the key bindings are those of the workspace on screen", async () => {
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
  other.keybindings = [{ key: "e", command: "sidebar.toggle" }];
  const [theirs, ours] = [threadWithHistory("own-keys-b", 1), threadWithHistory("own-keys-a", 1)];
  await using app = await openApp(OTHER, [theirs, ours]);
  const composer = page.getByTestId("composer-editor");

  await composer.click();
  await userEvent.keyboard("here");
  await expect.element(composer).toHaveTextContent("hr");

  await app.router.navigate({ href: `/${ENVIRONMENT_ID}/${ours.id}` });
  await expect.element(page.getByText(`Answer 0 for ${ours.id}.`)).toBeVisible();
  await composer.click();
  await userEvent.keyboard("here");
  await expect.element(composer).toHaveTextContent("here");
});

it("framed, the settings of one workspace open at the one on screen", async () => {
  await using app = await openApp(ENVIRONMENT_ID, [threadWithHistory("own-settings", 1)]);
  await app.router.navigate({ href: "/settings/providers" });
  await expect
    .element(page.getByRole("button", { name: `Environment scope: ${ENVIRONMENT_ID}` }))
    .toBeVisible();
});

it("framed, a workspace's sign-in is welcomed once, when the person is there", async () => {
  other.chatGptPlan = true;
  using _plan = {
    [Symbol.dispose]: () => {
      other.chatGptPlan = false;
      localStorage.removeItem("t3:chatgpt-sharing-welcome:v1");
    },
  };
  const [ours, theirs] = [threadWithHistory("own-plan-a", 1), threadWithHistory("own-plan-b", 1)];
  await using app = await openApp(ENVIRONMENT_ID, [ours, theirs]);
  const welcome = page.getByRole("dialog", { name: "Your ChatGPT plan is connected" });
  const composer = page.getByTestId("composer-editor");
  await expect
    .poll(() =>
      appAtomRegistry
        .get(providersByEnvironmentIgnoringCheckedAtAtom)
        .get(OTHER)
        ?.some(usesChatGptSharing),
    )
    .toBe(true);

  await composer.click();
  await userEvent.keyboard("hello");
  await expect.element(composer).toHaveTextContent("hello");
  await expect.element(welcome).not.toBeInTheDocument();

  const open = async (environmentId: EnvironmentId, thread: FakeThread) => {
    await app.router.navigate({ href: `/${environmentId}/${thread.id}` });
    await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeInTheDocument();
  };
  await open(OTHER, theirs);
  await expect.element(welcome).toBeVisible();
  expect(welcome.element().textContent).toContain(OTHER);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect.element(welcome).not.toBeInTheDocument();
  await open(ENVIRONMENT_ID, ours);
  await open(OTHER, theirs);
  await expect.element(welcome).not.toBeInTheDocument();
});

it("framed, a chat asks for approval in its own workspace", async () => {
  const [parent, elsewhere] = [
    threadWithHistory("own-parent", 1),
    threadWithHistory("own-else", 1),
  ];
  const theirs: FakeThread = {
    ...threadWithHistory("own-theirs", 1),
    delegatedFrom: { environmentId: ENVIRONMENT_ID, threadId: parent.id, title: parent.title },
    runtimeRequests: [
      {
        ...REQUEST,
        nodeId: NodeId.make("own-node"),
        providerTurnId: null,
        nativeRequestRef: null,
        status: "pending",
        responseCapability: { type: "not_resumable", reason: "" },
        resolvedAt: null,
      },
    ],
  };
  other.chat = theirs.id;
  await using app = await openApp(ENVIRONMENT_ID, [elsewhere, parent, theirs]);
  using notifications = new DisposableStack();
  notifications.defer(startThreadNotifications(appAtomRegistry, app.router));
  const row = (name: string) => page.getByRole("button", { name });
  await expect.element(row(`${theirs.title}, ${OTHER}`)).toBeVisible();

  other.says.resolve({ status: "running", pendingRuntimeRequest: REQUEST });
  await expect.element(row(`${theirs.title}, Approval, ${OTHER}`)).toBeVisible();
  await expect.element(page.getByText("Approval needed", { exact: true })).toBeVisible();
  // What the notification calls the chat.
  await expect.element(page.getByText(`${OTHER} · ${theirs.title}`)).toBeVisible();
  await expect.element(row(`${parent.title}, ${ENVIRONMENT_ID}`)).toBeVisible();

  await app.router.navigate({ href: `/${ENVIRONMENT_ID}/${parent.id}` });
  await expect.element(page.getByText(`Answer 0 for ${parent.id}.`)).toBeVisible();
  await expect
    .element(page.getByRole("region", { name: `Approval from ${theirs.title}` }))
    .not.toBeInTheDocument();
});

it("framed, a chat its server says moved to another workspace stays on screen", async () => {
  const [theirs, ours] = [threadWithHistory("own-moved", 1), threadWithHistory("own-kept", 1)];
  other.chat = theirs.id;
  other.says = Promise.withResolvers();
  await using app = await openApp(OTHER, [theirs, ours]);

  other.says.resolve({
    handoff: {
      state: "departed",
      handoffId: "own-move",
      environmentId: ENVIRONMENT_ID,
      label: ENVIRONMENT_ID,
      threadId: ours.id,
    },
  });
  await expect.element(page.getByText(`This thread continues on ${ENVIRONMENT_ID}`)).toBeVisible();
  expect(app.router.state.location.pathname).toBe(`/${OTHER}/${theirs.id}`);
});

it("framed, a clone that another workspace runs says whose it is", async () => {
  const clone = {
    projectId: "own-clone",
    remoteUrl: "https://github.com/spin-stack/ledger",
    destinationPath: "/workspace/ledger",
    repository: null,
    phase: "running",
    stage: "receiving",
    percent: 40,
    detail: null,
    error: null,
    startedAt: "2026-03-17T19:12:28.000Z",
    endedAt: null,
    sequence: 1,
  };
  using _clones = answerRpc(WS_METHODS.subscribeProjectClones, (_input, environmentId) =>
    Stream.concat(Stream.make(environmentId === OTHER ? [clone] : []), Stream.never),
  );
  await using _app = await openApp(ENVIRONMENT_ID, [threadWithHistory("own-clones", 1)]);
  await expect.element(page.getByText(`Cloning ${OTHER} · ledger`)).toBeVisible();
});

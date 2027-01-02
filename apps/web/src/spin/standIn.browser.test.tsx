// oxlint-disable t3code/no-mock-soup-in-tests -- the app is real; its socket is the one fake layer (test/fakeEnvironment)
import { createMemoryHistory } from "@tanstack/react-router";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthStandardClientScopes } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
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
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import "~/brand.css";
import { AppRoot } from "~/AppRoot";
// Its first transform takes seconds; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
import { openCommandPalette } from "~/commandPaletteBus";
import { useComposerDraftStore } from "~/composerDraftStore";
import { environmentCatalog } from "~/connection/catalog";
import { createNewThreadHandler } from "~/hooks/useHandleNewThread";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { type SpinboxProject, STAND_IN, startsOnModel } from "~/spin/standIn";
import {
  answerRpc,
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  type FakeDriver,
  installFakeEnvironment,
  PROJECT_ID,
  threadWithHistory,
} from "../../test/fakeEnvironment";
import manifest from "../../../server/src/provider/model-manifest.json" with { type: "json" };
import { act, fakeTimers, render, stubGlobal } from "../../test/render";

// Whether Spinbox frames the client is read as it loads (noPrimary.ts), so before any import.
const pair = vi.hoisted(() => {
  const asked = vi.fn<(workspaceId: string, drawn?: boolean) => Promise<string>>();
  window.spinboxPair = asked;
  return asked;
});

// Two servers: the fake one (test/fakeEnvironment), of the workspace the person may have already, and
// that of the workspace a send makes, which has an id, an address, a project and models of its own.
const made = vi.hoisted(() => ({
  workspaceId: "w-made",
  environmentId: "7d3e9a52-c6f1-4b08-a4d7-e19b5c2f8036",
  projectId: "project-made",
  origin: "https://w-made.spinbox.invalid",
  dir: "/workspace/made",
  /** What its server is asked over its socket. */
  asked: [] as Array<readonly [method: string, input: unknown]>,
}));

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Effect, Layer, Stream] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Effect"),
    import("effect/Layer"),
    import("effect/Stream"),
  ]);
  const connect: FakeDriver["connect"] = (entry) =>
    Effect.map(fakeDriver.connect(entry), (lease) => {
      if (entry.target.environmentId !== made.environmentId) return lease;
      const project = {
        id: made.projectId,
        title: "made",
        workspaceRoot: made.dir,
        repositoryIdentity: null,
        defaultModelSelection: null,
        scripts: [],
        createdAt: "2026-03-17T19:12:28.000Z",
        updatedAt: "2026-03-17T19:12:28.000Z",
      };
      const snapshot = {
        schemaVersion: 1,
        snapshotSequence: 1,
        projects: [project],
        threads: [],
        archivedThreads: [],
      };
      const shell = () =>
        Stream.concat(
          Stream.fromIterable([{ kind: "snapshot", snapshot }, { kind: "synchronized" }]),
          Stream.never,
        );
      type Config = Effect.Success<typeof lease.session.initialConfig>;
      const own = (config: Config) =>
        ({
          ...config,
          environment: { ...config.environment, environmentId: made.environmentId, label: "made" },
        }) as unknown as Config;
      return {
        ...lease,
        prepared: {
          ...lease.prepared,
          httpBaseUrl: made.origin,
          socketUrl: made.origin.replace(/^http/, "ws"),
        },
        session: {
          ...lease.session,
          client: new Proxy(lease.session.client, {
            get: (client, method: string, receiver) => {
              const call =
                method === ORCHESTRATION_V2_WS_METHODS.subscribeShell
                  ? shell
                  : Reflect.get(client, method, receiver);
              return (input: unknown) => {
                made.asked.push([method, input]);
                return call(input);
              };
            },
          }),
          initialConfig: Effect.map(lease.session.initialConfig, own),
          subscribeServerConfig: () =>
            lease.session
              .subscribeServerConfig()
              .pipe(
                Stream.map((event) =>
                  event.type === "snapshot" ? { ...event, config: own(event.config) } : event,
                ),
              ),
        },
      };
    });
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, { ...fakeDriver, connect }) };
});

const SHOTS = import.meta.env.VITE_SPIN_SHOTS as string | undefined;
const shot = async (name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
};

const PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  ),
  (char) => char.charCodeAt(0),
);

/** A workspace as the page tells it. */
const workspace = (told: {
  readonly workspaceId: string;
  readonly environmentId: string;
  readonly label: string;
  readonly project?: string;
  readonly projectId: string;
  readonly httpBaseUrl: string;
  readonly dir: string;
}) => ({
  state: "ready",
  wsBaseUrl: told.httpBaseUrl.replace(/^http/, "ws"),
  ...told,
});
const ledger = workspace({
  workspaceId: "w-ledger",
  environmentId: ENVIRONMENT_ID,
  label: "ledger",
  project: "payments",
  projectId: "p-payments",
  httpBaseUrl: window.location.origin,
  dir: "/workspace/render",
});

/** The workspace a send makes, as the page tells it. */
const madeFor = (projectId: string, workspaceId = made.workspaceId) =>
  workspace({
    workspaceId,
    environmentId: "",
    label: "made",
    projectId,
    httpBaseUrl: made.origin,
    dir: made.dir,
  });

/** The environments this client has saved, by T3's id of each. */
const saved = () => [
  ...(Option.getOrUndefined(
    AsyncResult.value(appAtomRegistry.get(environmentCatalog.catalogAtom)),
  )?.entries.keys() ?? []),
];

/**
 * Opens Agents for a person with these projects, and with no workspace, or with ledger: told alone, or
 * open here with a chat on screen. A send is answered as the page does: the workspace told, then named,
 * then paired. Spinbox picks ledger where it is only told, and makes one else, which ensure may name.
 */
async function openAgents({
  projects,
  ensure = async () => {},
  has = "none",
}: {
  readonly projects: ReadonlyArray<SpinboxProject>;
  readonly ensure?: (projectId: string) => Promise<ReturnType<typeof workspace> | void>;
  readonly has?: "none" | "ledger told" | "ledger open";
}) {
  const stack = new AsyncDisposableStack();
  const drafts = useComposerDraftStore.getState();
  stack.defer(() => void useComposerDraftStore.setState(drafts, true));
  const launched: Array<{
    readonly environmentId: EnvironmentId;
    readonly input: OrchestrationV2ThreadLaunchInput;
  }> = [];
  stack.use(
    answerRpc(
      ORCHESTRATION_V2_WS_METHODS.launchThread,
      (input: OrchestrationV2ThreadLaunchInput, environmentId) =>
        Effect.sync(() => {
          launched.push({ environmentId, input });
          return { threadId: input.threadId, resumed: false };
        }),
    ),
  );
  // The project's t3.json, which a send waits for: there is none.
  stack.use(
    answerRpc(WS_METHODS.projectsReadFile, ({ relativePath }: ProjectReadFileInput) =>
      Effect.succeed({
        relativePath,
        contents: "",
        byteLength: 0,
        truncated: false,
        exists: false,
      }),
    ),
  );
  const thread = threadWithHistory("stand-in", 1);
  const environment = installFakeEnvironment(has === "ledger open" ? [thread] : [], {
    // In a server's order, whose first is what it picks for a thread that names none.
    providers: [
      {
        ...CODEX_PROVIDER,
        models: [
          ...CODEX_PROVIDER.models,
          { slug: startsOnModel("codex"), name: "Codex's", isCustom: false, capabilities: null },
        ],
      },
      {
        ...CLAUDE_PROVIDER,
        models: [
          { slug: "claude-opus-4-6", name: "Claude Opus 4.6" },
          { slug: "claude-opus-5-6", name: "Claude Opus 5.6" },
        ].map((model) => ({ ...model, isCustom: false, capabilities: null })),
      },
    ],
  });
  stack.defer(() => environment[Symbol.dispose]());
  const served = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (url.pathname === "/oauth/token") {
      return Response.json({
        access_token: "session",
        issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
        token_type: "Bearer",
        expires_in: 3600,
        scope: AuthStandardClientScopes.join(" "),
      });
    }
    if (url.origin !== made.origin) return served(input, init);
    const answer = await served(new URL(url.pathname, location.href));
    if (url.pathname !== "/.well-known/t3/environment") return answer;
    return Response.json({ ...(await answer.json()), environmentId: made.environmentId });
  };
  stack.defer(async () => {
    for (const id of saved()) await runAtomCommand(appAtomRegistry, environmentCatalog.remove, id);
  });

  const tell = (...told: unknown[]) => {
    window.spinboxEnvironments = told;
    window.dispatchEvent(new Event("spinbox:environments"));
  };
  const had = has === "none" ? [] : [ledger];
  stack.use(stubGlobal("spinboxEnvironments", had));
  stack.use(stubGlobal("spinboxProjects", projects));
  window.dispatchEvent(new Event("spinbox:projects"));
  tell(...had);
  const ensured = vi.fn(async (projectId: string) => {
    const named = await ensure(projectId);
    if (has === "ledger told") return { workspaceId: ledger.workspaceId, dir: ledger.dir };
    const { workspaceId, dir } = named ?? madeFor(projectId);
    tell(...had, named ?? madeFor(projectId));
    return { workspaceId, dir };
  });
  stack.use(stubGlobal("spinboxEnsure", ensured));
  const picked = has === "ledger told" ? { workspaceId: ledger.workspaceId } : {};
  stack.use(stubGlobal("spinboxEnsurePreview", async () => picked));
  pair.mockReset();
  pair.mockImplementation(async (workspaceId) => {
    const at = workspaceId === made.workspaceId ? made.origin : window.location.origin;
    return `${at}/pair#token=code`;
  });

  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1280, 800);
  const router = getRouter(
    createMemoryHistory({
      initialEntries: [has === "ledger open" ? `/${ENVIRONMENT_ID}/${thread.id}` : "/"],
    }),
  );
  await router.load();
  const container = document.createElement("div");
  container.style.cssText = "height: 800px; width: 1280px;";
  stack.use(await render(<AppRoot router={router} />, { container, router: false }));
  return {
    router,
    launched,
    ensured,
    tell,
    thread,
    write: async (text: string) => {
      await composer().click();
      await userEvent.keyboard(text);
    },
    [Symbol.asyncDispose]: () => stack.disposeAsync(),
  };
}

/** The messages the thread on screen shows as the person's. */
const messages = () =>
  [...document.querySelectorAll('[data-message-role="user"]')].map((row) => row.textContent);
/** Each text the app's own live regions (lib/announce) are given while it is in use. */
function hear() {
  const heard: string[] = [];
  const observer = new MutationObserver((changes) => {
    for (const { target } of changes) {
      const region = target instanceof Element ? target.closest("body > [aria-live]") : null;
      if (region?.textContent) heard.push(region.textContent);
    }
  });
  observer.observe(document.body, { subtree: true, childList: true });
  return { heard, [Symbol.dispose]: () => observer.disconnect() };
}

/** Has `says` on screen once `settles`, and past the 5 s that a toast with no time of its own stays. */
async function staysSaid(says: string, settles: () => void) {
  using _timers = fakeTimers({ shouldAdvanceTime: true });
  settles();
  await expect.element(page.getByText(says)).toBeVisible();
  await act(() => vi.advanceTimersByTimeAsync(6_000));
}

const composer = () => page.getByTestId("composer-editor");
const place = () => page.getByRole("combobox", { name: "Run on" });

it("a person with a project and no workspace writes at once, and sending makes the workspace it runs in", async () => {
  await using app = await openAgents({ projects: [{ id: "p-first", name: "Web" }] });

  await expect.element(composer()).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Web" })).toBeVisible();
  await shot("no-workspace");
  await expect.element(page.getByText(/^(Claude )?Opus 5\.6$/)).toBeVisible();
  await expect.element(place()).toHaveTextContent("New workspace");
  await expect.element(page.getByText("No chat open")).not.toBeInTheDocument();
  await expect.element(page.getByText(STAND_IN)).not.toBeInTheDocument();
  // Nothing is asked of the page, nor saved, before they send.
  expect(app.ensured).not.toHaveBeenCalled();
  expect(pair).not.toHaveBeenCalled();
  expect(saved()).toEqual([]);

  await app.write("Say what this repository is about");
  await shot("no-workspace-written");
  await userEvent.keyboard("{Enter}");

  await expect.poll(() => app.launched).toHaveLength(1);
  expect(app.ensured.mock.calls).toEqual([["p-first"]]);
  expect(pair.mock.calls).toEqual([[made.workspaceId, true]]);
  expect(app.launched[0]).toMatchObject({
    environmentId: made.environmentId,
    input: {
      projectId: made.projectId,
      initialMessage: { text: "Say what this repository is about" },
      modelSelection: { instanceId: "claudeAgent", model: "claude-opus-5-6" },
      workspaceStrategy: { type: "root" },
    },
  });
  expect(saved()).toEqual([made.environmentId]);
});

it("a chat begun beside an open workspace runs in the one made for its project, not in the open one", async () => {
  await using app = await openAgents({
    has: "ledger open",
    projects: [
      { id: "p-payments", name: "payments" },
      { id: "p-second", name: "Web" },
    ],
  });
  await expect.element(page.getByText(`Answer 0 for ${app.thread.id}.`)).toBeVisible();
  pair.mockClear();

  openCommandPalette({ open: "new-thread-in" });
  await page.getByRole("option", { name: /^Web/ }).click();
  await vi.waitFor(() => expect(app.router.state.location.pathname).toMatch(/^\/draft\//));
  await expect.element(place()).toHaveTextContent("New workspace");
  await app.write("Say what this repository is about");
  await shot("no-workspace-beside-another");
  expect(saved()).toEqual([ENVIRONMENT_ID]);
  await userEvent.keyboard("{Enter}");

  await expect.poll(() => app.launched).toHaveLength(1);
  expect(app.ensured.mock.calls).toEqual([["p-second"]]);
  expect(pair.mock.calls).toEqual([[made.workspaceId, true]]);
  expect(app.launched[0]).toMatchObject({
    environmentId: made.environmentId,
    input: { projectId: made.projectId },
  });
  expect(saved()).toEqual([ENVIRONMENT_ID, made.environmentId]);
});

it("a message sent stays in its thread, over what it waits for, until T3 has it", async () => {
  const makes = Promise.withResolvers<void>();
  const pairs = Promise.withResolvers<string>();
  await using app = await openAgents({
    projects: [{ id: "p-eighth", name: "Web" }],
    ensure: () => makes.promise,
  });
  pair.mockReturnValue(pairs.promise);
  using aloud = hear();
  const words = "Say what this repository is about";
  await app.write(words);
  await userEvent.keyboard("{Enter}");

  await expect.element(page.getByText("Starting your workspace, 2s")).toBeVisible();
  expect(messages()).toEqual([expect.stringContaining(words)]);
  await expect.element(composer()).not.toHaveTextContent(words);
  await shot("no-workspace-sent");

  makes.resolve();
  await expect.element(page.getByText(/^Starting the agent, \d+s$/)).toBeVisible();
  expect(messages()).toEqual([expect.stringContaining(words)]);
  await expect.poll(() => aloud.heard).toEqual(["Starting your workspace", "Starting the agent"]);
  expect(app.launched).toEqual([]);

  pairs.resolve(`${made.origin}/pair#token=code`);
  await expect.poll(() => app.launched).toHaveLength(1);
  expect(app.launched[0]?.input.initialMessage?.text).toBe(words);
  await expect.element(page.getByText(/^Starting the agent/)).not.toBeInTheDocument();
  expect(messages()).toEqual([expect.stringContaining(words)]);
  await expect.element(composer()).not.toHaveTextContent(words);
  await expect.element(composer()).toHaveFocus();
});

it("a message whose workspace failed is back in the composer, and sent again goes to another", async () => {
  await using app = await openAgents({ projects: [{ id: "p-ninth", name: "Web" }] });
  const words = "Say what this repository is about";
  await app.write(words);
  pair.mockImplementationOnce(async () => {
    const [told] = window.spinboxEnvironments as ReadonlyArray<object>;
    window.spinboxEnvironments = [{ ...told, state: "failed", why: "No machine had room." }];
    window.dispatchEvent(new Event("spinbox:environments"));
    throw new Error("made failed: No machine had room.");
  });
  await userEvent.keyboard("{Enter}");

  await expect.element(page.getByText("made failed: No machine had room.")).toBeVisible();
  await expect.element(composer()).toHaveTextContent(words);
  await expect.element(composer()).toHaveFocus();
  expect(messages()).toEqual([]);

  await userEvent.keyboard("{Enter}");
  await expect.poll(() => app.launched).toHaveLength(1);
  expect(app.launched[0]?.input.initialMessage?.text).toBe(words);
  expect(app.ensured).toHaveBeenCalledTimes(2);
});

it("a workspace refused, then a pairing refused, are said, and the words stay until they are sent", async () => {
  const ensure = vi
    .fn<() => Promise<void>>()
    .mockRejectedValueOnce(new Error("Your team has no room for another workspace."))
    .mockResolvedValue();
  await using app = await openAgents({ projects: [{ id: "p-third", name: "Web" }], ensure });
  const send = async () => {
    await composer().click();
    await userEvent.keyboard("{Enter}");
  };

  await app.write("Say what this repository is about");
  await userEvent.keyboard("{Enter}");
  await expect
    .element(page.getByText("Your team has no room for another workspace."))
    .toBeVisible();
  await expect.element(composer()).toHaveTextContent("Say what this repository is about");
  await shot("no-workspace-refused");
  expect(pair).not.toHaveBeenCalled();

  pair.mockRejectedValueOnce(new Error("T3 Code did not start in made."));
  await send();
  await expect.element(page.getByText("T3 Code did not start in made.")).toBeVisible();
  await expect.element(composer()).toHaveTextContent("Say what this repository is about");
  expect(app.launched).toEqual([]);
  expect(saved()).toEqual([]);

  await send();
  await expect.poll(() => app.launched).toHaveLength(1);
  expect(app.launched[0]?.environmentId).toBe(made.environmentId);
  // The workspace made before its pairing was refused is the one opened: no second one is asked for.
  expect(app.ensured).toHaveBeenCalledTimes(2);
  expect(pair.mock.calls).toEqual([
    [made.workspaceId, true],
    [made.workspaceId, true],
  ]);
});

/** Takes the words on screen from Web to another of the person's projects. */
async function choose(project: RegExp) {
  const web = { name: "Web" };
  await page.getByRole("button", web).or(page.getByRole("combobox", web)).first().click();
  await page.getByRole("option", { name: project }).click();
  await composer().click();
}

it("a message goes to a workspace of the project it is sent in, not to one made for it in another", async () => {
  await using app = await openAgents({
    projects: [
      { id: "p-tenth", name: "Web" },
      { id: "p-eleventh", name: "API" },
    ],
    ensure: async (projectId) =>
      projectId === "p-tenth" ? madeFor(projectId, "w-of-web") : undefined,
  });
  await app.write("Say what this repository is about");
  pair.mockRejectedValueOnce(new Error("T3 Code did not start in made."));
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText("T3 Code did not start in made.")).toBeVisible();

  await choose(/^API/);
  await expect.element(page.getByRole("button", { name: "API" })).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => app.launched).toHaveLength(1);
  expect(app.ensured.mock.calls).toEqual([["p-tenth"], ["p-eleventh"]]);
  expect(pair.mock.calls.map(([workspaceId]) => workspaceId)).toEqual([
    "w-of-web",
    made.workspaceId,
  ]);
});

it("a message does not go to another project's workspace from one that has its own either", async () => {
  await using app = await openAgents({
    has: "ledger open",
    projects: [
      { id: "p-payments", name: "payments" },
      { id: "p-sixteenth", name: "Web" },
    ],
    ensure: async (projectId) =>
      projectId === "p-sixteenth" ? madeFor(projectId, "w-of-web") : undefined,
  });
  await expect.element(page.getByText(`Answer 0 for ${app.thread.id}.`)).toBeVisible();
  openCommandPalette({ open: "new-thread-in" });
  await page.getByRole("option", { name: /^Web/ }).click();
  await vi.waitFor(() => expect(app.router.state.location.pathname).toMatch(/^\/draft\//));
  await app.write("Say what this repository is about");
  pair.mockRejectedValueOnce(new Error("T3 Code did not start in made."));
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText("T3 Code did not start in made.")).toBeVisible();

  await choose(/^payments/);
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => app.launched).toHaveLength(1);
  expect(app.ensured.mock.calls).toEqual([["p-sixteenth"], ["p-payments"]]);
  expect(app.launched[0]?.environmentId).toBe(made.environmentId);
});

it("a message whose workspace was deleted after it did not open goes to a new one at once", async () => {
  await using app = await openAgents({ projects: [{ id: "p-twelfth", name: "Web" }] });
  await app.write("Say what this repository is about");
  pair.mockRejectedValueOnce(new Error("T3 Code did not start in made."));
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText("T3 Code did not start in made.")).toBeVisible();

  app.tell();
  await composer().click();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => app.launched).toHaveLength(1);
  expect(app.ensured).toHaveBeenCalledTimes(2);
});

it("Enter with nothing written asks for no workspace", async () => {
  await using app = await openAgents({ projects: [{ id: "p-thirteenth", name: "Web" }] });
  await composer().click();
  await userEvent.keyboard("{Enter}");
  await app.write("  ");
  await userEvent.keyboard("{Enter}");
  expect(app.ensured).not.toHaveBeenCalled();

  await app.write("Say what this repository is about");
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => app.launched).toHaveLength(1);
  expect(app.ensured).toHaveBeenCalledTimes(1);
});

it("Enter with an image alone, also one still being prepared, asks for a workspace", async () => {
  await using app = await openAgents({ projects: [{ id: "p-nineteenth", name: "Web" }] });
  await composer().click();
  const clipboardData = new DataTransfer();
  clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
  const paste = { clipboardData, bubbles: true, cancelable: true };
  composer().element().dispatchEvent(new ClipboardEvent("paste", paste));
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => app.ensured.mock.calls).toEqual([["p-nineteenth"]]);
});

it("a person who looks at another chat and comes back finds their message waiting, and it is sent once", async () => {
  const makes = Promise.withResolvers<void>();
  await using app = await openAgents({
    projects: [{ id: "p-fourteenth", name: "Web" }],
    ensure: () => makes.promise,
  });
  const words = "Say what this repository is about";
  await app.write(words);
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText(/^Starting your workspace/)).toBeVisible();

  await app.router.navigate({ to: "/" });
  await expect.element(page.getByText(/^Starting your workspace/)).not.toBeInTheDocument();
  await page.getByTestId("sidebar-draft-row").click();
  await expect.element(page.getByText(/^Starting your workspace/)).toBeVisible();
  expect(messages()).toEqual([expect.stringContaining(words)]);
  await expect.element(composer()).not.toHaveTextContent(words);
  // No button or key does nothing: the composer takes neither until the message is gone from it.
  expect(composer().element().closest("[inert]")).not.toBeNull();
  await shot("no-workspace-came-back");

  makes.resolve();
  await expect.poll(() => app.launched).toHaveLength(1);
  expect(app.launched[0]?.input.initialMessage?.text).toBe(words);
  await expect.element(page.getByText(/^Starting the agent/)).not.toBeInTheDocument();
  expect(app.launched).toHaveLength(1);
  expect(app.ensured).toHaveBeenCalledTimes(1);
  await expect.element(page.getByText("Message not sent")).not.toBeInTheDocument();
});

it("a message whose person is elsewhere as its workspace is ready is kept, and said once", async () => {
  const makes = Promise.withResolvers<void>();
  await using app = await openAgents({
    projects: [{ id: "p-fifteenth", name: "Web" }],
    ensure: () => makes.promise,
  });
  const words = "Say what this repository is about";
  await app.write(words);
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText(/^Starting your workspace/)).toBeVisible();
  await app.router.navigate({ to: "/" });
  await staysSaid("The thread's workspace is ready", makes.resolve);
  await expect.element(page.getByText("Message not sent")).not.toBeInTheDocument();

  await page.getByRole("button", { name: "Open draft" }).click();
  await expect.element(composer()).toHaveTextContent(words);
  expect(app.launched).toEqual([]);
  await composer().click();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => app.launched).toHaveLength(1);
  expect(app.launched[0]?.environmentId).toBe(made.environmentId);
  expect(app.ensured).toHaveBeenCalledTimes(1);
});

it("a person who is elsewhere as the workspace is refused is told until they open the draft", async () => {
  const makes = Promise.withResolvers<void>();
  await using app = await openAgents({
    projects: [{ id: "p-twentieth", name: "Web" }],
    ensure: () => makes.promise,
  });
  const words = "Say what this repository is about";
  await app.write(words);
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText(/^Starting your workspace/)).toBeVisible();
  await app.router.navigate({ to: "/" });
  const why = "no machine has room for it";
  await staysSaid(why, () => makes.reject(new Error(why)));

  await page.getByRole("button", { name: "Open draft" }).click();
  await expect.element(composer()).toHaveTextContent(words);
  expect(app.launched).toEqual([]);
});

it("a person whose workspace was never opened here writes at once too, and it is the one named", async () => {
  await using app = await openAgents({
    has: "ledger told",
    projects: [{ id: "p-payments", name: "payments" }],
  });

  await expect.element(place()).toHaveTextContent("ledger");
  expect(pair).not.toHaveBeenCalled();
  await app.write("Say what this repository is about");
  await userEvent.keyboard("{Enter}");

  await expect.poll(() => app.launched).toHaveLength(1);
  expect(app.launched[0]?.environmentId).toBe(ENVIRONMENT_ID);
  expect(pair.mock.calls).toEqual([[ledger.workspaceId, true]]);
});

it("a chat of a person who gave only a ChatGPT plan starts on Codex, and is sent to it", async () => {
  await using app = await openAgents({
    projects: [{ id: "p-seventh", name: "Web", agent: "codex" }],
  });

  // By its name in T3's list, which the composer writes without the "GPT-".
  const model = startsOnModel("codex");
  const name = manifest.providers.codex.models.find((m) => m.slug === model)?.name ?? "";
  await expect
    .element(page.getByText(name.replace("GPT-", ""), { exact: true }).first())
    .toBeVisible();
  await shot("no-workspace-chatgpt");
  await app.write("Say what this repository is about");
  await userEvent.keyboard("{Enter}");

  await expect.poll(() => app.launched).toHaveLength(1);
  expect(app.launched[0]).toMatchObject({
    environmentId: made.environmentId,
    input: { modelSelection: { instanceId: "codex", model } },
  });
});

it("words left unsent with no workspace are in the list, and open again", async () => {
  await using app = await openAgents({ projects: [{ id: "p-sixth", name: "Web" }] });
  await app.write("Say what this repository is about");

  await app.router.navigate({ to: "/" });
  await expect.element(composer()).not.toHaveTextContent("Say what this repository is about");
  await shot("no-workspace-left-unsent");
  await page.getByTestId("sidebar-draft-row").click();
  await expect.element(composer()).toHaveTextContent("Say what this repository is about");
  await expect.element(place()).toHaveTextContent("New workspace");
});

it("words left in a project the person is no longer in are shown, and cannot be sent", async () => {
  await using app = await openAgents({ projects: [{ id: "p-seventeenth", name: "Web" }] });
  const words = "Say what this repository is about";
  await app.write(words);
  await app.router.navigate({ to: "/" });
  await expect.element(composer()).not.toHaveTextContent(words);

  window.spinboxProjects = [{ id: "p-eighteenth", name: "API" }];
  window.dispatchEvent(new Event("spinbox:projects"));
  await page.getByTestId("sidebar-draft-row").click();
  await expect.element(composer()).toHaveTextContent(words);
  await expect.element(composer()).toHaveAttribute("contenteditable", "false");
  const send = page.getByRole("button", { name: "Environment disconnected" });
  await expect.element(send).toBeDisabled();
});

/** The page asks for a chat on a project, as it does of a client that loads or of one already here. */
const startOn = (projectId: string) => {
  window.spinboxStarting = { projectId };
  window.dispatchEvent(new Event("spinbox:start"));
};
const WEB_AND_API = [
  { id: "p-first", name: "Web" },
  { id: "p-second", name: "Api" },
];

it("a chat the page asks for on a project is the one the client opens on", async () => {
  startOn("p-second");
  await using app = await openAgents({ projects: WEB_AND_API });
  await expect.element(page.getByRole("button", { name: "Api" })).toBeVisible();
  await expect.element(composer()).toHaveFocus();
  expect(window.spinboxStarting).toBeUndefined();
  expect(app.ensured).not.toHaveBeenCalled();
  // And no other was begun under it.
  expect(app.router.history.length).toBe(2);
});

it("a chat the page asks for begins over the one open, and again over its own", async () => {
  await using app = await openAgents({ projects: WEB_AND_API });
  await expect.element(page.getByRole("button", { name: "Web" })).toBeVisible();
  startOn("p-second");
  await expect.element(page.getByRole("button", { name: "Api" })).toBeVisible();
  startOn("p-first");
  await expect.element(page.getByRole("button", { name: "Web" })).toBeVisible();
  expect(app.ensured).not.toHaveBeenCalled();
});

it("a chat asked for on a project with a workspace open here is a new one in it", async () => {
  await using app = await openAgents({
    has: "ledger open",
    projects: [{ id: "p-payments", name: "payments" }, ...WEB_AND_API],
    ensure: async () => ledger,
  });
  await expect.element(page.getByText(`Answer 0 for ${app.thread.id}.`)).toBeVisible();
  startOn("p-payments");
  await vi.waitFor(() => expect(app.router.state.location.pathname).toMatch(/^\/draft\//));
  expect(app.ensured.mock.calls).toEqual([["p-payments"]]);
  await expect.element(place()).not.toHaveTextContent("New workspace");
});

/** The person writes, slow ends, and they go on: all of it is in the chat under their hands. */
async function goesOnWriting(app: Awaited<ReturnType<typeof openAgents>>, slowEnds: () => void) {
  const at = app.router.state.location.pathname;
  await app.write("Say what");
  slowEnds();
  await userEvent.keyboard(" this repository is about");
  await expect.element(composer()).toHaveTextContent("Say what this repository is about");
  expect(app.router.state.location.pathname).toBe(at);
}

it("a chat on a project that answers late does not take the place of one asked for since", async () => {
  const late = Promise.withResolvers<void>();
  await using app = await openAgents({
    has: "ledger open",
    projects: [{ id: "p-payments", name: "payments" }, ...WEB_AND_API],
    ensure: () => late.promise.then(() => madeFor("p-payments")),
  });
  await expect.element(page.getByText(`Answer 0 for ${app.thread.id}.`)).toBeVisible();
  pair.mockClear();
  startOn("p-payments");
  await vi.waitFor(() => expect(app.ensured).toHaveBeenCalled());
  startOn("p-second");
  await expect.element(place()).toHaveTextContent("New workspace");

  await goesOnWriting(app, late.resolve);
  expect(pair).not.toHaveBeenCalled();
});

it("nor does one whose workspace wakes late take a person from the chat they went to", async () => {
  const woken = Promise.withResolvers<string>();
  await using app = await openAgents({
    has: "ledger open",
    projects: [{ id: "p-payments", name: "payments" }],
    ensure: async () => madeFor("p-payments"),
  });
  await expect.element(page.getByText(`Answer 0 for ${app.thread.id}.`)).toBeVisible();
  pair.mockClear();
  pair.mockReturnValue(woken.promise);
  startOn("p-payments");
  await vi.waitFor(() => expect(pair.mock.calls).toEqual([[made.workspaceId]]));
  await createNewThreadHandler(app.router)(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));
  await expect.element(composer()).toHaveTextContent("");

  await goesOnWriting(app, () => woken.resolve(`${made.origin}/pair#token=code`));
  await vi.waitFor(() => expect(saved()).toContain(made.environmentId));
  await userEvent.keyboard(", please");
  await expect.element(composer()).toHaveTextContent("Say what this repository is about, please");
});

it("a chat asked for on a project the person is not in leaves them at their own", async () => {
  startOn("p-gone");
  await using _ = await openAgents({ projects: WEB_AND_API });
  await expect.element(page.getByRole("button", { name: "Web" })).toBeVisible();
  expect(window.spinboxStarting).toBeUndefined();
});

it("another of the person's projects is chosen for the words written, and no workspace is named", async () => {
  await using app = await openAgents({
    projects: [
      { id: "p-fourth", name: "Web" },
      { id: "p-fifth", name: "API" },
    ],
  });
  await app.write("Say what this repository is about");

  await page.getByRole("button", { name: "Web" }).click();
  await page.getByRole("option", { name: /^API/ }).click();
  await expect.element(page.getByRole("button", { name: "API" })).toBeVisible();
  await expect.element(composer()).toHaveTextContent("Say what this repository is about");

  await place().click();
  await expect.element(page.getByRole("option")).toHaveTextContent("New workspace");
  await userEvent.keyboard("{Escape}");
  await composer().click();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => app.launched).toHaveLength(1);
  expect(app.ensured.mock.calls).toEqual([["p-fifth"]]);
});

it("what is written in a chat with no workspace yet reaches no server", async () => {
  const { environmentId } = made;
  using _made = { [Symbol.dispose]: () => void (made.environmentId = environmentId) };
  made.environmentId = STAND_IN;
  made.asked = [];
  const opened = vi.fn<(workspaceId: string, error?: string) => void>();
  using _opened = stubGlobal("spinboxOpened", opened);
  await using app = await openAgents({
    has: "ledger open",
    projects: [
      { id: "p-payments", name: "payments" },
      { id: "p-twentyfirst", name: "Web" },
    ],
  });
  app.tell(ledger, madeFor("p-payments"));
  const { workspaceId } = made;
  window.dispatchEvent(new CustomEvent("spinbox:open", { detail: { workspaceId } }));
  // Connected, or refused.
  await expect
    .poll(() => made.asked.length > 0 || opened.mock.calls.some(([id]) => id === workspaceId))
    .toBe(true);

  openCommandPalette({ open: "new-thread-in" });
  await page.getByRole("option", { name: /^Web/ }).first().click();
  await expect.element(place()).toHaveTextContent("New workspace");
  using _timers = fakeTimers({ shouldAdvanceTime: true });
  await app.write("Say what this is: @src");
  const clipboardData = new DataTransfer();
  clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
  const paste = { clipboardData, bubbles: true, cancelable: true };
  composer().element().dispatchEvent(new ClipboardEvent("paste", paste));
  await expect.element(page.getByText("shot.png")).toBeVisible();
  // Well past what the composer waits for more of a name before it searches (state/queries).
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  expect(made.asked).toEqual([]);
  expect(saved()).toEqual([ENVIRONMENT_ID]);
});

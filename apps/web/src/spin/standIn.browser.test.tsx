// oxlint-disable t3code/no-mock-soup-in-tests -- the app is real; its socket is the one fake layer (test/fakeEnvironment)
import { createMemoryHistory } from "@tanstack/react-router";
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
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { environmentCatalog } from "~/connection/catalog";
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
 * Opens Agents for a person with these projects, and with no workspace, or with ledger open here and a chat
 * of it on screen. A send is answered as the page does: the workspace told, then named, then paired. ensure
 * may say which, and base what its chat starts from.
 */
async function openAgents({
  projects,
  ensure = async () => {},
  base = async () => ({ base: "", amiss: "" }),
  has = "none",
  width = 1280,
}: {
  /** Undefined while the page has told none yet. */
  readonly projects: ReadonlyArray<SpinboxProject> | undefined;
  readonly ensure?: (projectId: string) => Promise<ReturnType<typeof workspace> | void>;
  readonly base?: () => Promise<unknown>;
  readonly has?: "none" | "ledger open";
  readonly width?: number;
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
  // What a worktree's send asks: the project sets its worktrees up with no command of its own.
  stack.use(answerRpc(WS_METHODS.workspaceLayoutCommands, () => Effect.succeed({ commands: [] })));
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
  const tellProjects = (...told: ReadonlyArray<SpinboxProject>) => {
    window.spinboxProjects = told;
    window.dispatchEvent(new Event("spinbox:projects"));
  };
  window.dispatchEvent(new Event("spinbox:projects"));
  tell(...had);
  const ensured = vi.fn(async (projectId: string, _fresh: true) => {
    const named = await ensure(projectId);
    const { workspaceId, dir } = named ?? madeFor(projectId);
    tell(...had, named ?? madeFor(projectId));
    return { workspaceId, dir };
  });
  stack.use(stubGlobal("spinboxEnsure", ensured));
  const based = vi.fn((_workspaceId: string) => base());
  stack.use(stubGlobal("spinboxThreadBase", based));
  pair.mockReset();
  pair.mockImplementation(async (workspaceId) => {
    const at = workspaceId === made.workspaceId ? made.origin : window.location.origin;
    return `${at}/pair#token=code`;
  });

  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(width, 800);
  const router = getRouter(
    createMemoryHistory({
      initialEntries: [has === "ledger open" ? `/${ENVIRONMENT_ID}/${thread.id}` : "/"],
    }),
  );
  await router.load();
  const container = document.createElement("div");
  container.style.cssText = `height: 800px; width: ${width}px;`;
  stack.use(await render(<AppRoot router={router} />, { container, router: false }));
  return {
    router,
    launched,
    ensured,
    based,
    tell,
    tellProjects,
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
/** The project the chat on screen is of, which opens the list of them. */
const heading = (project: string) =>
  page.getByRole("heading").getByRole("combobox", { name: `Project: ${project}, change` });
const project = () => page.getByRole("heading").getByRole("combobox");
/** Has the new chat on screen run in a workspace that runs already. */
async function runIn(label: string) {
  await place().click();
  await page.getByRole("option", { name: label }).click();
  await expect.element(place()).toHaveTextContent(label);
}
/** Which of the workspace's checkouts the new chat on screen works in. */
const checkout = () => page.getByRole("combobox", { name: "Workspace", exact: true });
/** What the line under the composer has, in its order: each control by its name for a screen reader. */
const strip = () => document.querySelector<HTMLElement>('[data-slot="composer-context-strip"]');
const controls = () => [...(strip()?.querySelectorAll("button") ?? [])];
const under = () => controls().map((control) => control.ariaLabel);
const ARROW = "svg.lucide-chevron-down";
const arrows = () => controls().map((control) => control.querySelector(ARROW) !== null);
/** What New chat, over the list, does. */
const newChat = () => page.getByRole("button", { name: "New thread", exact: true }).click();
/** What the list on screen offers, without the letters that stand for a project's icon. */
const rows = () =>
  page
    .getByRole("option")
    .elements()
    .map((row) => {
      const said = row.cloneNode(true) as Element;
      for (const icon of said.querySelectorAll("svg")) icon.remove();
      return said.textContent?.trim();
    });
const PAYMENTS = { id: "p-payments", name: "payments" };

it("a person with a project and no workspace writes at once, and sending makes the workspace it runs in", async () => {
  await using app = await openAgents({ projects: [{ id: "p-first", name: "Web" }] });

  await expect.element(composer()).toBeVisible();
  await expect.element(heading("Web")).toBeVisible();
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
  expect(app.ensured.mock.calls).toEqual([["p-first", true]]);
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
    projects: [PAYMENTS, { id: "p-second", name: "Web" }],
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
  expect(app.ensured.mock.calls).toEqual([["p-second", true]]);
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
  await heading("Web").click();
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
  await expect.element(heading("API")).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => app.launched).toHaveLength(1);
  expect(app.ensured.mock.calls).toEqual([
    ["p-tenth", true],
    ["p-eleventh", true],
  ]);
  expect(pair.mock.calls.map(([workspaceId]) => workspaceId)).toEqual([
    "w-of-web",
    made.workspaceId,
  ]);
});

it("a message does not go to another project's workspace from one that has its own either", async () => {
  await using app = await openAgents({
    has: "ledger open",
    projects: [PAYMENTS, { id: "p-sixteenth", name: "Web" }],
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
  expect(app.ensured.mock.calls).toEqual([
    ["p-sixteenth", true],
    ["p-payments", true],
  ]);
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
  await expect.poll(() => app.ensured.mock.calls).toEqual([["p-nineteenth", true]]);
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

it("a message that waits as the page is loaded again is sent by itself", async () => {
  const asks = Promise.withResolvers<void>();
  await using app = await openAgents({
    projects: [
      { id: "p-first", name: "Web" },
      { id: "p-twentysecond", name: "Api" },
    ],
    ensure: vi.fn<() => Promise<void>>().mockReturnValueOnce(asks.promise).mockResolvedValue(),
  });
  await heading("Web").click();
  await page.getByRole("option", { name: "Api" }).click();
  await expect.element(heading("Api")).toBeVisible();
  const words = "Say what this repository is about";
  await app.write(words);
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText(/^Starting your workspace/)).toBeVisible();

  // The page goes as the person is asked for their passkey. What its tab keeps is what the next one finds.
  const kept = { ...sessionStorage };
  asks.reject(new Error("The page was loaded again."));
  await expect.element(composer()).toHaveTextContent(words);
  for (const [key, value] of Object.entries(kept)) sessionStorage.setItem(key, value as string);
  await app.router.navigate({ to: "/" });

  await expect.poll(() => app.launched).toHaveLength(1);
  expect(app.launched[0]?.input.initialMessage?.text).toBe(words);
  expect(app.ensured.mock.calls).toEqual([
    ["p-twentysecond", true],
    ["p-twentysecond", true],
  ]);

  // Sent, it waits for nothing: the next page begins a chat of its own.
  await app.router.navigate({ to: "/" });
  await expect.element(heading("Web")).toBeVisible();
  await expect.element(composer()).not.toHaveTextContent(words);
  expect(app.ensured).toHaveBeenCalledTimes(2);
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
  await expect.element(heading("Api")).toBeVisible();
  await expect.element(composer()).toHaveFocus();
  expect(window.spinboxStarting).toBeUndefined();
  expect(app.ensured).not.toHaveBeenCalled();
  // And no other was begun under it.
  expect(app.router.history.length).toBe(2);
});

it("a chat the page asks for begins over the one open, and again over its own", async () => {
  await using app = await openAgents({ projects: WEB_AND_API });
  await expect.element(heading("Web")).toBeVisible();
  startOn("p-second");
  await expect.element(heading("Api")).toBeVisible();
  startOn("p-first");
  await expect.element(heading("Web")).toBeVisible();
  expect(app.ensured).not.toHaveBeenCalled();
});

it("a chat asked for on a project with a workspace open here is in a new one too", async () => {
  await using app = await openAgents({
    has: "ledger open",
    projects: [PAYMENTS, ...WEB_AND_API],
  });
  await expect.element(page.getByText(`Answer 0 for ${app.thread.id}.`)).toBeVisible();
  startOn("p-payments");
  await expect.element(heading("payments")).toBeVisible();
  await expect.element(place()).toHaveTextContent("New workspace");
  expect(app.ensured).not.toHaveBeenCalled();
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

it("a workspace that opens late does not take the chat from the project chosen since", async () => {
  const woken = Promise.withResolvers<string>();
  await using app = await openAgents({
    has: "ledger open",
    projects: [PAYMENTS, ...WEB_AND_API],
  });
  app.tell(ledger, { ...madeFor("p-payments"), label: "refunds" });
  await newChat();
  pair.mockReturnValue(woken.promise);
  await place().click();
  await page.getByRole("option", { name: "refunds" }).click();
  await vi.waitFor(() => expect(pair.mock.calls).toContainEqual([made.workspaceId, true]));
  await heading("payments").click();
  await page.getByRole("option", { name: "Api" }).click();
  await expect.element(heading("Api")).toBeVisible();

  await goesOnWriting(app, () => woken.resolve(`${made.origin}/pair#token=code`));
  await vi.waitFor(() => expect(saved()).toContain(made.environmentId));
  await userEvent.keyboard(", please");
  await expect.element(composer()).toHaveTextContent("Say what this repository is about, please");
  await expect.element(heading("Api")).toBeVisible();
  await expect.element(place()).toHaveTextContent("New workspace");
});

it("a chat asked for on a project the person is not in leaves them at their own", async () => {
  startOn("p-gone");
  await using _ = await openAgents({ projects: WEB_AND_API });
  await expect.element(heading("Web")).toBeVisible();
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

  await heading("Web").click();
  await page.getByRole("option", { name: /^API/ }).click();
  await expect.element(heading("API")).toBeVisible();
  await expect.element(composer()).toHaveTextContent("Say what this repository is about");

  await place().click();
  await expect.element(page.getByRole("option")).toHaveTextContent("New workspace");
  await userEvent.keyboard("{Escape}");
  await composer().click();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => app.launched).toHaveLength(1);
  expect(app.ensured.mock.calls).toEqual([["p-fifth", true]]);
});

it("a second chat on a project is in a workspace of its own, where the first one's runs", async () => {
  await using app = await openAgents({ has: "ledger open", projects: [PAYMENTS] });
  await expect.element(page.getByText(`Answer 0 for ${app.thread.id}.`)).toBeVisible();
  pair.mockClear();
  await newChat();
  await expect.element(heading("payments")).toBeVisible();
  await expect.element(place()).toHaveTextContent("New workspace");
  await shot("second-chat");
  await app.write("Say what this repository is about");
  await userEvent.keyboard("{Enter}");

  await expect.poll(() => app.launched).toHaveLength(1);
  expect(app.ensured.mock.calls).toEqual([["p-payments", true]]);
  expect(pair.mock.calls).toEqual([[made.workspaceId, true]]);
  expect(app.launched[0]?.environmentId).toBe(made.environmentId);
});

it("a new chat runs in a new workspace, or in any of its project's that runs, each named once", async () => {
  await using app = await openAgents({ has: "ledger open", projects: [PAYMENTS] });
  const other = { ...madeFor("p-payments"), label: "refunds" };
  app.tell(
    ledger,
    other,
    { ...madeFor("p-payments", "w-asleep"), label: "asleep", state: "asleep" },
    { ...madeFor("p-else", "w-else"), label: "another's" },
  );
  await newChat();
  await place().click();
  await expect.poll(rows).toEqual(["New workspace", "ledger", "refunds"]);
  await shot("run-on");

  // One open here, and back.
  await page.getByRole("option", { name: "ledger" }).click();
  await expect.element(place()).toHaveTextContent("ledger");
  await place().click();
  await page.getByRole("option", { name: "New workspace" }).click();
  await expect.element(place()).toHaveTextContent("New workspace");

  // One never opened here, with what is written by then.
  await app.write("Say what this repository is about");
  await place().click();
  await page.getByRole("option", { name: "refunds" }).click();
  await expect.element(place()).toHaveTextContent("refunds");
  await composer().click();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => app.launched).toHaveLength(1);
  expect(app.launched[0]).toMatchObject({
    environmentId: made.environmentId,
    input: {
      initialMessage: { text: "Say what this repository is about" },
      workspaceStrategy: { type: "root" },
    },
  });
  expect(app.ensured).not.toHaveBeenCalled();
});

// Two chats in one checkout write over each other's work.
it("a chat beside another in its workspace starts in a worktree from what the page says as it is sent", async () => {
  await using app = await openAgents({
    has: "ledger open",
    projects: [PAYMENTS],
    base: async () => ({ base: "origin/main", amiss: "main could not be fetched." }),
  });
  await newChat();
  await runIn("ledger");
  await app.write("Say what this repository is about");
  expect(app.based).not.toHaveBeenCalled();
  await userEvent.keyboard("{Enter}");

  await expect.poll(() => app.launched).toHaveLength(1);
  expect(app.launched[0]).toMatchObject({
    environmentId: ENVIRONMENT_ID,
    input: {
      initialMessage: { text: "Say what this repository is about" },
      workspaceStrategy: { type: "worktree", baseRef: "origin/main" },
    },
  });
  expect(app.launched[0]?.input.workspaceStrategy).not.toHaveProperty("startFromOrigin", true);
  expect(app.based.mock.calls).toEqual([["w-ledger"]]);
  expect(app.ensured).not.toHaveBeenCalled();
  await expect.element(page.getByText("main could not be fetched.")).toBeVisible();
});

it("each of two chats sent in the background from one workspace asks where it starts", async () => {
  const bases = ["origin/one", "origin/two"];
  await using app = await openAgents({
    has: "ledger open",
    projects: [PAYMENTS],
    base: async () => ({ base: bases.shift(), amiss: "" }),
  });
  await newChat();
  await runIn("ledger");
  for (const words of ["Say what this is about", "Say who wrote it"]) {
    await expect.element(composer()).not.toHaveTextContent("Say");
    await app.write(words);
    await userEvent.keyboard("{ControlOrMeta>}{Enter}{/ControlOrMeta}");
  }
  await expect.poll(() => app.launched).toHaveLength(2);
  expect(app.based.mock.calls).toEqual([["w-ledger"], ["w-ledger"]]);
  expect(app.launched.map(({ input }) => input.workspaceStrategy)).toMatchObject([
    { type: "worktree", baseRef: "origin/one" },
    { type: "worktree", baseRef: "origin/two" },
  ]);
});

it("the checkout a person chooses in a workspace stands, and the page is not asked for another", async () => {
  await using app = await openAgents({
    has: "ledger open",
    projects: [PAYMENTS],
    base: async () => ({ base: "origin/main", amiss: "" }),
  });
  await newChat();
  await runIn("ledger");
  await expect.element(checkout()).toHaveTextContent("Own checkout");
  await shot("own-checkout");
  await checkout().click();
  await expect.poll(rows).toEqual(["Own checkout", "Current checkout", "New worktree"]);
  await shot("checkouts");
  await page.getByRole("option", { name: "Current checkout" }).click();
  await expect.element(checkout()).toHaveTextContent("Current checkout");
  // And back, until it is sent.
  await checkout().click();
  await page.getByRole("option", { name: "Own checkout" }).click();
  await expect.element(checkout()).toHaveTextContent("Own checkout");
  await checkout().click();
  await page.getByRole("option", { name: "Current checkout" }).click();

  await app.write("Say what this repository is about");
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => app.launched).toHaveLength(1);
  expect(app.launched[0]).toMatchObject({
    environmentId: ENVIRONMENT_ID,
    input: { workspaceStrategy: { type: "root" } },
  });
  expect(app.based).not.toHaveBeenCalled();
});

it("a chat a pull request was checked out for stays on its branch, and the page is not asked for another", async () => {
  await using app = await openAgents({
    has: "ledger open",
    projects: [PAYMENTS],
    base: async () => ({ base: "origin/main", amiss: "" }),
  });
  await newChat();
  await runIn("ledger");
  const draftId = DraftId.make(app.router.state.location.pathname.split("/").at(-1)!);
  // As the pull request's dialog does, in the workspace's checkout.
  const branch = "fix/rounding";
  await act(() =>
    useComposerDraftStore.getState().setDraftThreadContext(draftId, {
      branch,
      worktreePath: null,
      envMode: "local",
      checkoutPullRequest: { url: "https://github.com/acme/payments/pull/7", branch },
    }),
  );
  await expect.element(checkout()).toHaveTextContent("Current checkout");

  await app.write("Say what it changes");
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => app.launched).toHaveLength(1);
  expect(app.launched[0]?.input.workspaceStrategy).toMatchObject({ type: "root" });
  expect(app.based).not.toHaveBeenCalled();
});

it("the checkout of a chat in a workspace is in the one list of where it runs on a phone", async () => {
  await using _ = await openAgents({ has: "ledger open", projects: [PAYMENTS], width: 390 });
  openCommandPalette({ open: "new-thread-in" });
  await page.getByRole("option", { name: /^payments/ }).click();
  await place().click();
  await page.getByRole("option", { name: "ledger" }).click();
  const where = () => page.elementLocator(strip()!).getByRole("button", { name: "ledger" });
  await where().click();
  await expect.element(page.getByRole("menuitemradio", { name: "Own checkout" })).toBeChecked();
  await page.getByRole("menuitemradio", { name: "New worktree" }).click();
  await where().click();
  await expect.element(page.getByRole("menuitemradio", { name: "New worktree" })).toBeChecked();
});

it("a workspace chosen that does not open is said, and the chat is where it was", async () => {
  await using app = await openAgents({ has: "ledger open", projects: [PAYMENTS] });
  app.tell(ledger, { ...madeFor("p-payments"), label: "refunds" });
  await newChat();
  await app.write("Say what this repository is about");
  pair.mockImplementation(() => Promise.reject(new Error("The host is full.")));
  await place().click();
  await page.getByRole("option", { name: "refunds" }).click();
  await expect.element(page.getByText("The host is full.")).toBeVisible();
  await expect.element(place()).toHaveTextContent("New workspace");
  await expect.element(composer()).toHaveTextContent("Say what this repository is about");
});

it("a new chat goes to any of the person's projects from the list under its name", async () => {
  await using app = await openAgents({ has: "ledger open", projects: [PAYMENTS, ...WEB_AND_API] });
  await newChat();
  await heading("payments").click();
  await expect.poll(rows).toEqual(["payments", "Web", "Api"]);
  await shot("projects");
  await page.getByRole("option", { name: "Api" }).click();
  await expect.element(heading("Api")).toBeVisible();
  await expect.element(place()).toHaveTextContent("New workspace");

  await app.write("Say what this repository is about");
  await heading("Api").click();
  await page.getByRole("combobox", { name: "Search projects" }).fill("pay");
  await expect.poll(rows).toEqual(["payments"]);
  await page.getByRole("option", { name: "payments" }).click();
  await expect.element(heading("payments")).toBeVisible();
  await expect.element(composer()).toHaveTextContent("Say what this repository is about");
  await composer().click();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => app.launched).toHaveLength(1);
  expect(app.ensured.mock.calls).toEqual([["p-payments", true]]);
});

it("a new chat's project is a button in its title, with the project's icon and an arrow, wherever it runs", async () => {
  await using _ = await openAgents({
    has: "ledger open",
    projects: [PAYMENTS, { id: "p-second", name: "Web" }],
  });
  await newChat();
  await expect.element(project()).toBeVisible();
  const looks = () => {
    const button = project().element();
    const { borderTopWidth, borderTopColor, fontSize } = getComputedStyle(button);
    const title = button.closest("h1")?.firstElementChild;
    return {
      name: button.ariaLabel,
      bordered: borderTopWidth !== "0px" && !/^transparent|[,/] ?0\)$/.test(borderTopColor),
      arrow: button.querySelector(ARROW) !== null,
      icon: button.firstElementChild?.ariaHidden === "true",
      asLargeAsTheTitle: title != null && fontSize === getComputedStyle(title).fontSize,
    };
  };
  const control = {
    name: "Project: payments, change",
    bordered: true,
    arrow: true,
    icon: true,
    asLargeAsTheTitle: true,
  };
  await expect.poll(looks).toEqual(control);
  await shot("title");
  await place().click();
  await page.getByRole("option", { name: "ledger" }).click();
  await expect.element(place()).toHaveTextContent("ledger");
  await expect.poll(looks).toEqual(control);
  // And each control under the composer has its arrow: the project, the workspace, its checkout, its branch.
  await expect.poll(arrows).toEqual(under().map(() => true));
  await shot("title-in-a-workspace");
});

it("where a new chat runs reads in one line under it, and its project changes there too", async () => {
  await using app = await openAgents({
    has: "ledger open",
    projects: [
      { ...PAYMENTS, runtimeMode: "auto" },
      { id: "p-second", name: "Web", runtimeMode: "auto" },
    ],
  });
  await newChat();
  await expect.poll(under).toEqual(["Project: payments, change", "Run on", "Permissions: Auto"]);
  await app.write("Say what this repository is about");
  await page
    .elementLocator(strip()!)
    .getByRole("combobox", { name: /^Project: / })
    .click();
  await expect.poll(rows).toEqual(["payments", "Web"]);
  await page.getByRole("option", { name: "Web" }).click();
  await expect.poll(under).toEqual(["Project: Web, change", "Run on", "Permissions: Auto"]);
  await expect.element(heading("Web")).toBeVisible();
  await expect.element(composer()).toHaveTextContent("Say what this repository is about");

  await composer().click();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => app.launched).toHaveLength(1);
  // The chat has begun: its project is no longer a thing to choose.
  await expect.poll(under).not.toContain("Project: Web, change");
});

// The page around the client has controls too. After one of those, as after another window, the press on one of
// these also gives the client the focus, and the composer takes that. Playwright gives it before the press.
it("a control keeps its list open when the press that opened it came from outside the client", async () => {
  await using _ = await openAgents({
    has: "ledger open",
    projects: [
      { ...PAYMENTS, runtimeMode: "auto" },
      { id: "p-second", name: "Web" },
    ],
  });
  await newChat();
  await expect.poll(under).toEqual(["Project: payments, change", "Run on", "Permissions: Auto"]);
  const model = document.querySelector<HTMLElement>("[data-chat-provider-model-picker]")!;
  using _timers = fakeTimers({ shouldAdvanceTime: true });
  for (const control of [project().element(), ...controls(), model]) {
    window.addEventListener("mousedown", () => window.dispatchEvent(new FocusEvent("focus")), {
      once: true,
    });
    await page.elementLocator(control).click();
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect.soft(control.ariaExpanded, control.ariaLabel ?? "").toBe("true");
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => control.ariaExpanded).toBe("false");
  }
});

it("a long project name stays in the title and in the line under the composer on a phone", async () => {
  const name = "a-project-whose-name-is-much-longer-than-a-phone-is-wide-and-then-some";
  await using _ = await openAgents({ projects: [{ id: "p-long", name }], width: 390 });
  await expect.element(project()).toBeVisible();
  await expect.poll(under).toEqual([`Project: ${name}, change`, "Run on"]);
  for (const control of [project().element(), ...controls()]) {
    const { left, right } = control.getBoundingClientRect();
    expect(left).toBeGreaterThanOrEqual(0);
    expect(right).toBeLessThanOrEqual(390);
  }
  await shot("long-name-390");
});

it("New thread in... has each project once, and begins its chat in a new workspace", async () => {
  await using app = await openAgents({ has: "ledger open", projects: [PAYMENTS, ...WEB_AND_API] });
  await expect.element(page.getByText(`Answer 0 for ${app.thread.id}.`)).toBeVisible();
  openCommandPalette({ open: "new-thread-in" });
  await expect
    .poll(rows)
    .toEqual([
      expect.stringMatching(/^payments/),
      expect.stringMatching(/^Web/),
      expect.stringMatching(/^Api/),
    ]);
  await page.getByRole("option", { name: /^payments/ }).click();
  await expect.element(place()).toHaveTextContent("New workspace");
});

it("Agents opens on the project used last, and begins no chat before it is told which", async () => {
  await using app = await openAgents({ has: "ledger open", projects: undefined });
  await expect.element(page.getByText(`Answer 0 for ${app.thread.id}.`)).toBeVisible();
  await app.router.navigate({ to: "/" });
  {
    using _timers = fakeTimers({ shouldAdvanceTime: true });
    await act(() => vi.advanceTimersByTimeAsync(1_000));
  }
  expect(app.router.state.location.pathname).toBe("/");
  await act(async () => app.tellProjects(...WEB_AND_API, PAYMENTS));
  await expect.element(heading("Web")).toBeVisible();
  await expect.element(place()).toHaveTextContent("New workspace");
});

it("a chat with no workspace yet says what its agent does unasked as Spinbox told it, or not at all", async () => {
  await using app = await openAgents({
    projects: [
      { ...PAYMENTS, runtimeMode: "auto" },
      { id: "p-second", name: "Web" },
    ],
  });
  const permissions = page.getByRole("button", { name: /^Permissions: / });
  await expect.element(permissions).toHaveAccessibleName("Permissions: Auto");
  await heading("payments").click();
  await page.getByRole("option", { name: "Web" }).click();
  await expect.element(heading("Web")).toBeVisible();
  await expect.element(permissions).not.toBeInTheDocument();
  await page.getByText(/^(Claude )?Opus 5\.6$/).click();
  await expect.element(page.getByPlaceholder(/^Search models/)).toBeVisible();
  await expect.element(permissions).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");

  await app.write("Say what this repository is about");
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => app.launched).toHaveLength(1);
  expect(app.launched[0]?.input).toMatchObject({ runtimeMode: "full-access" });
});

it("a chat left unsent is in the list under its project's name", async () => {
  await using app = await openAgents({ projects: WEB_AND_API });
  await app.write("Say what this repository is about");
  await app.router.navigate({ to: "/" });
  const row = page.getByTestId("sidebar-draft-row");
  await expect.element(row.getByText("Web", { exact: true })).toBeVisible();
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
    projects: [PAYMENTS, { id: "p-twentyfirst", name: "Web" }],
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

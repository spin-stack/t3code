// oxlint-disable t3code/no-mock-soup-in-tests -- the app is real; its socket is the one fake layer (test/fakeEnvironment)
import { createMemoryHistory } from "@tanstack/react-router";
import {
  type AuthEnvironmentScope,
  AuthOrchestrationReadScope,
  AuthStandardClientScopes,
} from "@t3tools/contracts/auth";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2ThreadLaunchInput,
} from "@t3tools/contracts/orchestrationV2";
import type { ProjectReadFileInput } from "@t3tools/contracts/project";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import "~/brand.css";
import { AppRoot } from "~/AppRoot";
// Its first transform takes seconds; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
import { createNewThreadHandler } from "~/hooks/useHandleNewThread";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentSession } from "~/state/session";
import {
  answerRpc,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  PROJECT_ID,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render, stubGlobal } from "../../test/render";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const SHOTS = import.meta.env.VITE_SPIN_SHOTS as string | undefined;
const shot = async (name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
};

// Two workspaces of one Spinbox project. The fake server stands for both, so the new one's checkout
// is another T3 project of it, and where a thread starts is told by its project.
const NEW_PROJECT = ProjectId.make("project-new-workspace");
const workspace = (workspaceId: string, label: string, dir: string) => ({
  workspaceId,
  environmentId: ENVIRONMENT_ID,
  label,
  project: "payments",
  projectId: "p1",
  state: "ready",
  httpBaseUrl: window.location.origin,
  wsBaseUrl: window.location.origin.replace(/^http/, "ws"),
  dir,
});

async function openNewThread(
  name: string,
  ensure: () => Promise<unknown>,
  previewed: unknown = { workspaceId: "w1", dir: "/workspace/render" },
  base: () => Promise<unknown> = async () => ({ base: "", amiss: "" }),
) {
  const launched: OrchestrationV2ThreadLaunchInput[] = [];
  const ensured = vi.fn((_projectId: string) => ensure());
  const previews = vi.fn(async (_projectId: string) => previewed);
  const stack = new AsyncDisposableStack();
  stack.use(
    answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, (input: OrchestrationV2ThreadLaunchInput) =>
      Effect.sync(() => {
        launched.push(input);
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
  stack.use(stubGlobal("spinboxPair", () => Promise.reject(new Error("no pairing"))));
  stack.use(stubGlobal("spinboxEnsure", ensured));
  stack.use(stubGlobal("spinboxEnsurePreview", previews));
  const bases = vi.fn((_workspaceId: string) => base());
  stack.use(stubGlobal("spinboxThreadBase", bases));
  stack.use(
    stubGlobal("spinboxEnvironments", [
      workspace("w1", "ledger", "/workspace/render"),
      workspace("w2", "refunds", "/workspace/fresh"),
    ]),
  );
  const thread = threadWithHistory(name, 1);
  const environment = installFakeEnvironment([thread], {
    extraProjects: [{ id: NEW_PROJECT, title: "fresh" }],
  });
  stack.defer(() => environment[Symbol.dispose]());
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
  // What every way to a new thread calls: the list's buttons, the shortcuts and the palette.
  await createNewThreadHandler(router)(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));
  await vi.waitFor(() => expect(router.state.location.pathname).toMatch(/^\/draft\//));
  const send = async (text: string) => {
    await page.getByTestId("composer-editor").click();
    await userEvent.keyboard(text);
    await userEvent.keyboard("{Enter}");
  };
  return {
    launched,
    ensured,
    previews,
    bases,
    send,
    [Symbol.asyncDispose]: () => stack.disposeAsync(),
  };
}

const place = () => page.getByRole("combobox", { name: "Run on" });

it("a new thread names the running workspace Spinbox picks, and its message starts there", async () => {
  await using app = await openNewThread("running-workspace", async () => ({
    workspaceId: "w1",
    dir: "/workspace/render",
  }));

  await expect.element(place()).toHaveTextContent("ledger");
  expect(app.previews.mock.calls[0]).toEqual(["p1"]);
  // Nor what would act on a checkout before Spinbox gave it: its branch and scripts.
  for (const other of ["Current checkout", "Select ref", "Add project script"]) {
    await expect.element(page.getByText(other)).not.toBeInTheDocument();
  }
  await shot("new-thread-running");
  await app.send("Make refunds idempotent");

  await vi.waitFor(() => expect(app.launched).toHaveLength(1));
  // The server's rule picks it: the client asks for no workspace apart.
  expect(app.ensured.mock.calls).toEqual([["p1"]]);
  expect(app.launched[0]).toMatchObject({
    projectId: PROJECT_ID,
    initialMessage: { text: "Make refunds idempotent" },
  });
});

it("a new thread says New workspace where Spinbox would make one, and starts in it", async () => {
  await using app = await openNewThread("new-workspace", async () => ({ workspaceId: "w2" }), {});

  await expect.element(place()).toHaveTextContent("New workspace");
  await shot("new-thread");
  await app.send("Make refunds idempotent");

  await vi.waitFor(() => expect(app.launched).toHaveLength(1));
  expect(app.ensured.mock.calls).toEqual([["p1"]]);
  expect(app.launched[0]).toMatchObject({
    projectId: NEW_PROJECT,
    initialMessage: { text: "Make refunds idempotent" },
    workspaceStrategy: { type: "root" },
  });
  expect(app.bases.mock.calls).toEqual([["w2"]]);
});

it("a new thread beside another starts in a worktree from what Spinbox answers, and says what is amiss", async () => {
  await using app = await openNewThread(
    "beside-another",
    async () => ({ workspaceId: "w1", dir: "/workspace/render" }),
    undefined,
    async () => ({ base: "origin/main", amiss: "main could not be fetched." }),
  );

  await app.send("Make refunds idempotent");

  await vi.waitFor(() => expect(app.launched).toHaveLength(1));
  expect(app.bases.mock.calls).toEqual([["w1"]]);
  expect(app.launched[0]).toMatchObject({
    projectId: PROJECT_ID,
    initialMessage: { text: "Make refunds idempotent" },
    workspaceStrategy: { type: "worktree", baseRef: "origin/main" },
  });
  expect(app.launched[0]?.workspaceStrategy).not.toHaveProperty("startFromOrigin", true);
  await expect.element(page.getByText("main could not be fetched.")).toBeVisible();
});

it("a thread whose workspace is chosen starts there, and Spinbox makes none", async () => {
  await using app = await openNewThread("chosen-workspace", async () => ({ workspaceId: "w2" }));

  await place().click();
  await page.getByRole("option", { name: "Render scenarios" }).click();
  await expect.element(place()).toHaveTextContent("Render scenarios");
  await app.send("Go on here");

  await vi.waitFor(() => expect(app.launched).toHaveLength(1));
  expect(app.ensured).not.toHaveBeenCalled();
  expect(app.bases).not.toHaveBeenCalled();
  expect(app.launched[0]).toMatchObject({
    projectId: PROJECT_ID,
    workspaceStrategy: { type: "root" },
  });
});

it("a workspace Spinbox refuses is said, and the message is kept and sent nowhere", async () => {
  await using app = await openNewThread("refused-workspace", () =>
    Promise.reject(new Error("You have no access to this project.")),
  );

  await app.send("Make refunds idempotent");

  await expect.element(page.getByText("You have no access to this project.")).toBeVisible();
  await expect
    .element(page.getByTestId("composer-editor"))
    .toHaveTextContent("Make refunds idempotent");
  expect(app.launched).toEqual([]);
});

const mine = () =>
  [...document.querySelectorAll('[data-message-role="user"]')].map((row) => row.textContent);

/** What the workspace's T3 answers that this client may do in it, from now on and until disposed: not
 * yet anything, as where the page has just loaded, for undefined. */
async function mayDo(scopes: ReadonlyArray<AuthEnvironmentScope> | undefined) {
  const served = globalThis.fetch;
  const session = environmentSession.sessionStateAtom(ENVIRONMENT_ID);
  const unmount = appAtomRegistry.mount(session);
  const ask = async (tag: "Success" | "Failure") => {
    appAtomRegistry.refresh(session);
    await vi.waitFor(() =>
      expect(appAtomRegistry.get(session)).toMatchObject({ _tag: tag, waiting: false }),
    );
  };
  let answers = scopes;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (url.pathname !== "/api/auth/session") return served(input, init);
    if (!answers) return new Response(null, { status: 503 });
    return Response.json({ ...(await (await served(input, init)).json()), scopes: answers });
  };
  await ask(scopes ? "Success" : "Failure");
  const say = async (now: ReadonlyArray<AuthEnvironmentScope>) => {
    answers = now;
    await ask("Success");
  };
  return {
    say,
    [Symbol.asyncDispose]: async () => {
      await say(AuthStandardClientScopes);
      globalThis.fetch = served;
      unmount();
    },
  };
}

it("a message sent before the workspace has said what its person may do waits in its thread, and goes once", async () => {
  await using app = await openNewThread("sent-early", async () => ({ workspaceId: "w1" }));
  await using session = await mayDo(undefined);

  await app.send("Make refunds idempotent");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(mine()).toEqual([expect.stringContaining("Make refunds")]));
  await expect.element(page.getByText(/^Starting the agent/)).toBeVisible();
  expect(app.launched).toEqual([]);

  await session.say(AuthStandardClientScopes);
  await vi.waitFor(() => expect(app.launched).toHaveLength(1));
  await expect.element(page.getByText(/^Starting the agent/)).not.toBeInTheDocument();
  expect(app.launched).toHaveLength(1);
  expect(app.ensured.mock.calls).toEqual([["p1"]]);
});

it("the button sends as early as Enter does", async () => {
  await using app = await openNewThread("pressed-early", async () => ({ workspaceId: "w1" }));
  await using session = await mayDo(undefined);

  await page.getByTestId("composer-editor").click();
  await userEvent.keyboard("Make refunds idempotent");
  await page.getByRole("button", { name: "Submit message" }).click();
  await vi.waitFor(() => expect(mine()).toHaveLength(1));
  await session.say(AuthStandardClientScopes);
  await vi.waitFor(() => expect(app.launched).toHaveLength(1));
});

it("a message to a workspace its person may only read is not sent, and they are told", async () => {
  await using app = await openNewThread("read-only", async () => ({ workspaceId: "w1" }));
  await using _ = await mayDo([AuthOrchestrationReadScope]);

  await app.send("Make refunds idempotent");
  await expect
    .element(page.getByText("You may read this workspace's threads, and not write in them."))
    .toBeVisible();
  await expect
    .element(page.getByTestId("composer-editor"))
    .toHaveTextContent("Make refunds idempotent");
  expect(mine()).toEqual([]);
  expect(app.launched).toEqual([]);
});

// What a thread already open meets too, and a new chat on a project that has a workspace open here.
describe("in a workspace that is chosen", () => {
  const openChosen = async (name: string) => {
    const app = await openNewThread(name, async () => ({ workspaceId: "w2" }));
    await place().click();
    await page.getByRole("option", { name: "Render scenarios" }).click();
    await expect.element(place()).toHaveTextContent("Render scenarios");
    return app;
  };

  it("a message sent before that is known is held, and goes once", async () => {
    await using app = await openChosen("chosen-early");
    await using session = await mayDo(undefined);

    await app.send("Go on here");
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("button", { name: "Sending when ready" })).toBeVisible();
    expect(app.launched).toEqual([]);

    await session.say(AuthStandardClientScopes);
    await vi.waitFor(() => expect(app.launched).toHaveLength(1));
    await expect.element(page.getByTestId("composer-editor")).not.toHaveTextContent("Go on here");
    expect(app.launched.map((l) => l.initialMessage?.text)).toEqual(["Go on here"]);
    expect(app.ensured).not.toHaveBeenCalled();
  });

  it("one that its person goes on writing is theirs again", async () => {
    await using app = await openChosen("chosen-edited");
    await using session = await mayDo(undefined);

    await app.send("Go on");
    await userEvent.keyboard(" here");
    await expect
      .element(page.getByRole("button", { name: "Sending when ready" }))
      .not.toBeInTheDocument();
    await session.say(AuthStandardClientScopes);
    await expect.element(page.getByRole("button", { name: "Submit message" })).toBeEnabled();
    expect(app.launched).toEqual([]);
    await expect.element(page.getByTestId("composer-editor")).toHaveTextContent("Go on here");
  });

  it("one that its person may not send is not, and they are told", async () => {
    await using app = await openChosen("chosen-read-only");
    await using session = await mayDo(undefined);

    await app.send("Go on here");
    await session.say([AuthOrchestrationReadScope]);
    await expect
      .element(page.getByText("You may read this workspace's threads, and not write in them."))
      .toBeVisible();
    await expect.element(page.getByTestId("composer-editor")).toHaveTextContent("Go on here");
    expect(app.launched).toEqual([]);
  });
});

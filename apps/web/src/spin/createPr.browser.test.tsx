import { createMemoryHistory } from "@tanstack/react-router";
import {
  type GitActionProgressEvent,
  GitManagerError,
  type GitRunStackedActionInput,
  WS_METHODS,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { AppRoot } from "~/AppRoot";
// Its first transform takes seconds; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  answerRpc,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render, stubGlobal } from "../../test/render";
import type { SpinboxCreatedPr } from "./createPr";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const workspaceId = "01a1f54c-0b33-7b64-ae5d-36864dcaf9cb";
// The fake environment's one project, which its threads are in, with no worktree of their own.
const projectRoot = "/workspace/render";
const url = "https://github.com/spin-stack/render/pull/42";

// What the shim defines before the client's scripts run: framed, the workspace the page tells, ready
// and already paired as the fake environment, the requests it kept, and where answers go.
function shim() {
  const heard: SpinboxCreatedPr[] = [];
  const stack = new DisposableStack();
  stack.use(stubGlobal("spinboxPair", () => Promise.reject(new Error("no pairing"))));
  stack.use(
    stubGlobal("spinboxEnvironments", [
      {
        workspaceId,
        environmentId: ENVIRONMENT_ID,
        label: "render",
        state: "ready",
        httpBaseUrl: window.location.origin,
        wsBaseUrl: window.location.origin.replace(/^http/, "ws"),
        dir: projectRoot,
      },
    ]),
  );
  stack.use(stubGlobal("spinboxCreatePrs", []));
  stack.use(stubGlobal("spinboxCreatedPr", (answer: SpinboxCreatedPr) => heard.push(answer)));
  return {
    heard,
    /** Kept as the shim keeps it; told, the client hears of it at once. */
    send(thread: string, told = true) {
      window.spinboxCreatePrs?.push({ workspaceId, thread });
      if (told) window.dispatchEvent(new Event("spinbox:create-pr"));
    },
    [Symbol.dispose]: () => stack.dispose(),
  };
}

// The environment's git.runStackedAction, as T3's server streams it: its progress, then its end.
function answerRuns(
  end: (input: GitRunStackedActionInput) => Stream.Stream<GitActionProgressEvent, GitManagerError>,
) {
  const runs: GitRunStackedActionInput[] = [];
  const answering = answerRpc(WS_METHODS.gitRunStackedAction, (input: GitRunStackedActionInput) => {
    runs.push(input);
    const base = { actionId: input.actionId, cwd: input.cwd, action: input.action };
    return Stream.concat(
      Stream.make({ ...base, kind: "action_started" as const, phases: ["pr" as const] }),
      end(input),
    );
  });
  return { runs, [Symbol.dispose]: () => answering[Symbol.dispose]() };
}

const finished = (input: GitRunStackedActionInput, number: number) =>
  Stream.make({
    actionId: input.actionId,
    cwd: input.cwd,
    action: input.action,
    kind: "action_finished" as const,
    result: {
      action: input.action,
      branch: { status: "skipped_not_requested" as const },
      commit: { status: "skipped_not_requested" as const },
      push: { status: "skipped_up_to_date" as const },
      pr: {
        status: "created" as const,
        number,
        url,
        baseBranch: "main",
        headBranch: "fix",
        title: "Fix the flaky checkpoint test",
      },
      toast: {
        title: `Created PR #${number}`,
        cta: { kind: "open_pr" as const, label: "View PR", url },
      },
    },
  });

// The app open at the fake environment's one thread.
async function openApp() {
  const thread = threadWithHistory("open-pr", 1);
  const environment = installFakeEnvironment([thread], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  const stack = new AsyncDisposableStack();
  stack.defer(() => environment[Symbol.dispose]());
  stack.use(await render(<AppRoot router={router} />, { router: false })); // AppRoot brings its own
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  return { thread: thread.id, app: stack.move() };
}

it("opens the pull request of the thread the page names, in its checkout, sent before it mounted", async () => {
  using shimmed = shim();
  using answered = answerRuns((input) => finished(input, 42));
  // The fake environment is this client's primary, saved only once the app has booted; a client
  // Spinbox frames has none, and has read what it saved by the time it is ready.
  await (await openApp()).app[Symbol.asyncDispose]();
  // Before the client has mounted: the shim keeps it, and no one hears the event.
  shimmed.send("open-pr", false);
  const { thread, app } = await openApp();
  await using _app = app;

  await vi.waitFor(() => expect(shimmed.heard).toHaveLength(1));
  expect(shimmed.heard).toEqual([{ workspaceId, thread, number: 42, url }]);
  expect(answered.runs.map(({ action, cwd, threadId }) => ({ action, cwd, threadId }))).toEqual([
    { action: "create_pr", cwd: projectRoot, threadId: thread },
  ]);
  expect(window.spinboxCreatePrs).toEqual([]);
});

it("answers with T3's reason where it opened none", async () => {
  using shimmed = shim();
  using _answered = answerRuns((input) => {
    const error = new GitManagerError({
      operation: "runPrStep",
      cwd: input.cwd,
      detail: "Cannot create a pull request from detached HEAD.",
    });
    return Stream.concat(
      Stream.make({
        actionId: input.actionId,
        cwd: input.cwd,
        action: input.action,
        kind: "action_failed" as const,
        phase: "pr" as const,
        message: error.message,
      }),
      Stream.fail(error),
    );
  });
  const { thread, app } = await openApp();
  await using _app = app;

  shimmed.send(thread);
  await vi.waitFor(() => expect(shimmed.heard).toHaveLength(1));
  expect(shimmed.heard).toEqual([
    {
      workspaceId,
      thread,
      error: expect.stringContaining("Cannot create a pull request from detached HEAD."),
    },
  ]);
});

it("answers that T3 has no thread the page names, and runs nothing", async () => {
  using shimmed = shim();
  using answered = answerRuns((input) => finished(input, 42));
  const { app } = await openApp();
  await using _app = app;

  shimmed.send("thread-never-made");
  await vi.waitFor(() => expect(shimmed.heard).toHaveLength(1));
  expect(shimmed.heard).toEqual([
    {
      workspaceId,
      thread: "thread-never-made",
      error: "T3 has no thread thread-never-made in this workspace.",
    },
  ]);
  expect(answered.runs).toEqual([]);
});

import { createMemoryHistory } from "@tanstack/react-router";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2ThreadLaunchInput,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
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
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render, stubGlobal } from "../../test/render";
import type { SpinboxLaunched } from "./launch";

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
// The fake environment's project, at the checkout the page names.
const dir = "/workspace/render";
const launch = (taskId: string, thread: string, text: string) => ({
  taskId,
  workspaceId,
  dir,
  thread,
  text,
  strategy: { type: "root" },
});

// What the shim defines before the client's scripts run: framed, the workspace the page tells, ready
// and already paired as the fake environment, the launches it kept, and where answers go.
function shim() {
  const kept: unknown[] = [];
  const heard: SpinboxLaunched[] = [];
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
        dir,
      },
    ]),
  );
  stack.use(stubGlobal("spinboxLaunches", kept));
  stack.use(stubGlobal("spinboxLaunched", (answer: SpinboxLaunched) => heard.push(answer)));
  return {
    heard,
    keep: (told: unknown) => window.spinboxLaunches?.push(told),
    send(told: unknown) {
      window.spinboxLaunches?.push(told);
      window.dispatchEvent(new Event("spinbox:launch"));
    },
    [Symbol.dispose]: () => stack.dispose(),
  };
}

// T3's launchThread, recorded and answered with the thread it was asked for.
function serveLaunches() {
  const received: OrchestrationV2ThreadLaunchInput[] = [];
  const rpc = answerRpc(
    ORCHESTRATION_V2_WS_METHODS.launchThread,
    (input: OrchestrationV2ThreadLaunchInput) =>
      Effect.sync(() => {
        received.push(input);
        return { threadId: input.threadId, resumed: received.length > 1 };
      }),
  );
  return { received, [Symbol.dispose]: () => rpc[Symbol.dispose]() };
}

async function openApp(name: string) {
  const thread = threadWithHistory(name, 1);
  const environment = installFakeEnvironment([thread], {
    providers: [CODEX_PROVIDER, CLAUDE_PROVIDER],
  });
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
  return stack.move();
}

it("launches the task the page handed it before it mounted, on T3's default model", async () => {
  using t3 = serveLaunches();
  using shimmed = shim();
  // The fake environment is this client's primary, saved only once the app has booted; a client
  // Spinbox frames has none, and has read what it saved by the time it is ready.
  await (await openApp("launch-boot"))[Symbol.asyncDispose]();
  shimmed.keep(launch("task-early", "thread-early", "Make the flaky test pass"));
  await using _app = await openApp("launch-early");

  await vi.waitFor(() => expect(shimmed.heard).toHaveLength(1));
  expect(shimmed.heard).toEqual([{ taskId: "task-early", thread: "thread-early" }]);
  expect(t3.received).toHaveLength(1);
  expect(t3.received[0]).toMatchObject({
    commandId: "spin-launch:task-early",
    threadId: "thread-early",
    title: "Make the flaky test pass",
    generateTitle: true,
    modelSelection: { instanceId: "codex", model: "gpt-5.4" },
    workspaceStrategy: { type: "root" },
    initialMessage: { text: "Make the flaky test pass", attachments: [] },
  });
  expect(t3.received[0]?.workspaceStrategy).toEqual({ type: "root" });
  expect(window.spinboxLaunches).toEqual([]);
});

it("launches each task the page sends, and one sent again under the same command", async () => {
  using t3 = serveLaunches();
  using shimmed = shim();
  await using _app = await openApp("launch-later");
  const opus = { instanceId: "claudeAgent", model: "claude-opus-4-6" };
  const task = { ...launch("task-later", "thread-later", "Rename the flag"), modelSelection: opus };

  shimmed.send(task);
  await vi.waitFor(() => expect(shimmed.heard).toHaveLength(1));
  shimmed.send(task);
  await vi.waitFor(() => expect(shimmed.heard).toHaveLength(2));

  expect(shimmed.heard).toEqual([
    { taskId: "task-later", thread: "thread-later" },
    { taskId: "task-later", thread: "thread-later" },
  ]);
  expect(t3.received.map(({ commandId, threadId }) => [commandId, threadId])).toEqual([
    ["spin-launch:task-later", "thread-later"],
    ["spin-launch:task-later", "thread-later"],
  ]);
  expect(t3.received[0]?.modelSelection).toEqual(opus);
});

// oxlint-disable t3code/no-mock-soup-in-tests -- the app is real; its socket is the one fake layer (test/fakeEnvironment)
import { createMemoryHistory } from "@tanstack/react-router";
import type { OrchestrationV2Command } from "@t3tools/contracts/orchestrationV2";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { AppRoot } from "~/AppRoot";
// Its first transform takes seconds; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  dispatchedCommands,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  rejectPendingCommand,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render, stubGlobal } from "../../test/render";
import type { SpinboxDeleted } from "./delete";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const workspaceId = "01a1f54c-0b33-7b64-ae5d-36864dcaf9cb";
const dir = "/workspace/render";

// What the shim defines before the client's scripts run: framed, the workspace the page tells, ready
// and already paired as the fake environment, the deletes it kept, and where answers go.
function shim() {
  const heard: SpinboxDeleted[] = [];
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
  stack.use(stubGlobal("spinboxDeletes", []));
  stack.use(stubGlobal("spinboxDeleted", (answer: SpinboxDeleted) => heard.push(answer)));
  return {
    heard,
    send(taskId: string, thread: string) {
      window.spinboxDeletes?.push({ taskId, workspaceId, thread });
      window.dispatchEvent(new Event("spinbox:delete"));
    },
    [Symbol.dispose]: () => stack.dispose(),
  };
}

const deletes = () =>
  dispatchedCommands().filter(
    (c): c is Extract<OrchestrationV2Command, { type: "thread.delete" }> =>
      c.type === "thread.delete",
  );

// The app open at the fake environment's one thread; held, a delete waits for the test's answer.
// One thread for every test: the client keeps the environment's thread list from the first.
async function openApp(options: { holdDeletes?: boolean } = {}) {
  const thread = threadWithHistory("delete-me", 1);
  const environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    ...(options.holdDeletes ? { holdCommand: (c) => c.type === "thread.delete" } : {}),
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
  return { thread: thread.id, app: stack.move() };
}

it("deletes the thread the page asks it to, under the task's command id however often asked", async () => {
  using shimmed = shim();
  const { thread, app } = await openApp();
  await using _app = app;

  shimmed.send("task-asked", thread);
  await vi.waitFor(() => expect(shimmed.heard).toHaveLength(1));
  shimmed.send("task-asked", thread);
  await vi.waitFor(() => expect(shimmed.heard).toHaveLength(2));

  expect(shimmed.heard).toEqual([{ taskId: "task-asked" }, { taskId: "task-asked" }]);
  expect(deletes().map(({ commandId, threadId }) => [commandId, threadId])).toEqual([
    ["spin-delete:task-asked", thread],
    ["spin-delete:task-asked", thread],
  ]);
  expect(window.spinboxDeletes).toEqual([]);
});

it("answers that T3 has no thread where it refused one it never made", async () => {
  using shimmed = shim();
  const { app } = await openApp({ holdDeletes: true });
  await using _app = app;

  shimmed.send("task-none", "thread-never-made");
  await vi.waitFor(() => expect(deletes()).toHaveLength(1));
  await rejectPendingCommand("Failed to load orchestration projection for thread.");

  await vi.waitFor(() => expect(shimmed.heard).toEqual([{ taskId: "task-none" }]));
});

it("answers why T3 kept a thread it has", async () => {
  using shimmed = shim();
  const { thread, app } = await openApp({ holdDeletes: true });
  await using _app = app;

  shimmed.send("task-kept", thread);
  await vi.waitFor(() => expect(deletes()).toHaveLength(1));
  await rejectPendingCommand("The thread is busy.");

  await vi.waitFor(() => expect(shimmed.heard).toHaveLength(1));
  expect(shimmed.heard).toEqual([
    { taskId: "task-kept", error: expect.stringContaining("The thread is busy.") },
  ]);
});

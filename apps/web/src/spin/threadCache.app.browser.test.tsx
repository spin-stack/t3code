// oxlint-disable t3code/no-mock-soup-in-tests -- the app is real; its socket is the one fake layer (test/fakeEnvironment)
import { createMemoryHistory } from "@tanstack/react-router";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { AppRoot } from "~/AppRoot";
// Its first transform takes seconds; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentThreadStateAtom } from "~/state/threads";
import {
  answerRpc,
  ENVIRONMENT_ID,
  installFakeEnvironment,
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

// T3 has the chat's own copy and no live list of the workspace's chats, as before its server answers.
it("a chat T3's list does not have says its workspace's state until the list is live", async () => {
  const thread = threadWithHistory("waking-chat", 1);
  using _pair = stubGlobal("spinboxPair", () => new Promise(() => {}));
  using _told = stubGlobal("spinboxEnvironments", [
    {
      workspaceId: "w1",
      environmentId: ENVIRONMENT_ID,
      label: "w1",
      state: "waking",
      httpBaseUrl: "https://w1.spinbox.invalid",
      wsBaseUrl: "wss://w1.spinbox.invalid",
      dir: "/workspace",
    },
  ]);
  using _environment = installFakeEnvironment([thread]);
  using _shell = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribeShell, () => Stream.never);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1280, 800);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false }); // AppRoot brings its own

  // The chat's own copy is here, which T3 would open in its place.
  await vi.waitFor(() => {
    const copy = appAtomRegistry.get(environmentThreadStateAtom(ENVIRONMENT_ID, thread.id));
    expect(Option.isSome(AsyncResult.getOrThrow(copy).data)).toBe(true);
  });
  await expect.element(page.getByRole("status").filter({ hasText: "Starting" })).toBeVisible();
  await expect.element(page.getByTestId("composer-editor")).not.toBeInTheDocument();
});

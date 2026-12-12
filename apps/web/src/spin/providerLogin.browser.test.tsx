import { createMemoryHistory } from "@tanstack/react-router";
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
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

// The shim defines window.spinboxModelKeys before the client's scripts run, and the client reads
// it as it loads: so here, before the imports above are evaluated.
vi.hoisted(() => {
  window.spinboxModelKeys = () => {};
});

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

// Its own file: the app's server config outlives a test, and the model picker's is another
// (providerLogin.picker.browser.test.tsx).
it("with no CLI it can use, the composer says to add a model key", async () => {
  // Neither CLI has a model key, so T3 has neither to offer.
  const noKey = {
    status: "error",
    auth: { status: "unauthenticated" },
    availability: "unavailable",
  };
  const thread = threadWithHistory("model-keys-none", 1);
  using _environment = installFakeEnvironment([thread], {
    providers: [
      { ...CODEX_PROVIDER, ...noKey, setup: { canAuthenticate: true, canInstall: true } },
      { ...CLAUDE_PROVIDER, ...noKey },
    ],
  });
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
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  await expect
    .element(page.getByText("Add a model key for Claude Code or Codex to send a message"))
    .toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Add a model key", exact: true }))
    .toBeEnabled();
  await expect.element(page.getByText(/sign in|Enable a provider/i)).not.toBeInTheDocument();
});

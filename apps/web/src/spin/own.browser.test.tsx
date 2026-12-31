// oxlint-disable t3code/no-mock-soup-in-tests -- the app is real; its socket is the one fake layer (test/fakeEnvironment)
import { createMemoryHistory } from "@tanstack/react-router";
import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  BearerConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { KeybindingRule } from "@t3tools/contracts/keybindings";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { compileResolvedKeybindingsConfig } from "@t3tools/shared/keybindings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { AppRoot } from "~/AppRoot";
// Its first transform takes seconds; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
import { environmentCatalog } from "~/connection/catalog";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import {
  ENVIRONMENT_ID,
  type FakeDriver,
  type FakeThread,
  installFakeEnvironment,
  threadWithHistory,
} from "../../test/fakeEnvironment";
import { render, stubGlobal } from "../../test/render";

/** The other workspace's server: what it binds keys to. */
const other = vi.hoisted(() => ({ keybindings: [] as KeybindingRule[] }));
const OTHER = EnvironmentId.make("environment-other");

// Whether Spinbox frames the client is read as it loads (noPrimary.ts), so before any import.
vi.hoisted(() => {
  window.spinboxPair = () => Promise.reject(new Error("no pairing"));
});

// The socket is the only fake layer: both workspaces have the same chats, each its own key bindings.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  const connect: FakeDriver["connect"] = (entry) =>
    Effect.map(fakeDriver.connect(entry), (lease) => {
      if (entry.target.environmentId !== OTHER) return lease;
      const keybindings = compileResolvedKeybindingsConfig(other.keybindings);
      const { session } = lease;
      return {
        ...lease,
        session: {
          ...session,
          initialConfig: Effect.map(session.initialConfig, (config) => ({
            ...config,
            keybindings,
          })),
          subscribeServerConfig: () =>
            Stream.map(session.subscribeServerConfig(), (event) =>
              event.type === "snapshot"
                ? { ...event, config: { ...event.config, keybindings } }
                : event,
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
  await userEvent.keyboard("help");
  await expect.element(composer).toHaveTextContent("hlp");

  await app.router.navigate({ href: `/${ENVIRONMENT_ID}/${ours.id}` });
  await expect.element(page.getByText(`Answer 0 for ${ours.id}.`)).toBeVisible();
  await composer.click();
  await userEvent.keyboard("help");
  await expect.element(composer).toHaveTextContent("help");
});

it("framed, the settings of one workspace open at the one on screen", async () => {
  await using app = await openApp(ENVIRONMENT_ID, [threadWithHistory("own-settings", 1)]);
  await app.router.navigate({ href: "/settings/providers" });
  await expect
    .element(page.getByRole("button", { name: `Environment scope: ${ENVIRONMENT_ID}` }))
    .toBeVisible();
});

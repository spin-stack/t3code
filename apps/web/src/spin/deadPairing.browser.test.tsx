// oxlint-disable t3code/no-mock-soup-in-tests -- the app is real; its socket is the one fake layer (test/fakeEnvironment)
import { createMemoryHistory } from "@tanstack/react-router";
import { AuthStandardClientScopes } from "@t3tools/contracts/auth";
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
  ENVIRONMENT_ID,
  type FakeDriver,
  installFakeEnvironment,
  threadWithHistory,
} from "../../test/fakeEnvironment";
import { render, stubGlobal } from "../../test/render";

/** The workspace's server: whether it takes the session last paired, or any, and its open sockets. */
const server = vi.hoisted(() => ({
  revoked: false,
  refusesAll: false,
  refused: 0,
  connected: 0,
  drop: [] as Array<() => void>,
}));

// Whether Spinbox frames the client is read as it loads (noPrimary.ts), so before any import.
const pair = vi.hoisted(() => {
  const asked = vi.fn(async (_workspaceId: string) => {
    server.revoked = false;
    return `${window.location.origin}/pair#token=code`;
  });
  window.spinboxPair = asked;
  return asked;
});

// The socket is the only fake layer: a server that refuses a session it ended, and closes sockets.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, model, Effect, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("../../../../packages/client-runtime/src/connection/model"),
    import("effect/Effect"),
    import("effect/Layer"),
  ]);
  const refused = new model.ConnectionBlockedError({
    reason: "authentication",
    detail: "This session was revoked.",
    hop: "server",
    via: "direct",
    failureCause: "session_revoked",
  });
  const lost = new model.ConnectionTransientError({
    reason: "transport",
    detail: "Socket closed.",
  });
  const connect: FakeDriver["connect"] = (entry) =>
    Effect.suspend(() => {
      if (server.revoked || server.refusesAll) {
        server.refused += 1;
        return Effect.fail(refused);
      }
      server.connected += 1;
      const dropped = new Promise<void>((resolve) => server.drop.push(resolve));
      const closed = Effect.andThen(
        Effect.promise(() => dropped),
        Effect.fail(lost),
      );
      return Effect.map(fakeDriver.connect(entry), (lease) => ({
        ...lease,
        session: { ...lease.session, closed },
      }));
    });
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, { ...fakeDriver, connect }) };
});

const endSession = () => {
  server.revoked = true;
  for (const drop of server.drop.splice(0)) drop();
};

it("a chat on screen has its workspace paired again when the server ends its session, a few times at most", async () => {
  await using stack = new AsyncDisposableStack();
  const opened = vi.fn<(workspaceId: string, error?: string) => void>();
  stack.use(stubGlobal("spinboxOpened", opened));
  stack.use(
    stubGlobal("spinboxEnvironments", [
      {
        workspaceId: "w1",
        environmentId: ENVIRONMENT_ID,
        label: "ledger",
        state: "ready",
        httpBaseUrl: window.location.origin,
        wsBaseUrl: window.location.origin.replace(/^http/, "ws"),
        dir: "/workspace/render",
      },
    ]),
  );
  window.dispatchEvent(new Event("spinbox:environments"));
  const thread = threadWithHistory("dead-pairing", 1);
  const environment = installFakeEnvironment([thread]);
  stack.defer(() => environment[Symbol.dispose]());
  const served = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    return url.pathname === "/oauth/token"
      ? Response.json({
          access_token: "session",
          issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
          token_type: "Bearer",
          expires_in: 3600,
          scope: AuthStandardClientScopes.join(" "),
        })
      : served(input, init);
  };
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
  expect(pair.mock.calls).toEqual([["w1"]]);
  expect(server.connected).toBe(1);

  // Another workspace told with the same id, before it: the chat is still the one paired here.
  const told = window.spinboxEnvironments as Array<Record<string, string>>;
  const another = { ...told[0], workspaceId: "w0", httpBaseUrl: "https://w0.spinbox.invalid" };
  window.spinboxEnvironments = [another, ...told];
  window.dispatchEvent(new Event("spinbox:environments"));

  endSession();
  await expect.poll(() => server.connected).toBe(2);
  expect(pair.mock.calls).toEqual([["w1"], ["w1"]]);
  await expect.poll(() => opened.mock.calls).toEqual([["w1"], ["w1"]]);
  await expect.element(page.getByText("Disconnect server")).not.toBeInTheDocument();

  // Refused with the new pairing too: the chat says why, and nothing more is asked for.
  server.refusesAll = true;
  server.refused = 0;
  endSession();
  await expect.poll(() => server.refused).toBe(2);
  await expect
    .element(page.getByText("This device's access to ledger was revoked").first())
    .toBeVisible();
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  expect(pair).toHaveBeenCalledTimes(3);
  expect(server.refused).toBe(2);

  // Opening it again is the person's to do, and pairs it again.
  const openIt = () =>
    window.dispatchEvent(
      new CustomEvent("spinbox:open", { detail: { workspaceId: "w1", thread: thread.id } }),
    );
  const revoked = page.getByText("This device's access to ledger was revoked").first();
  server.refusesAll = false;
  openIt();
  await expect.poll(() => server.connected).toBe(3);
  expect(pair).toHaveBeenCalledTimes(4);
  await expect.element(revoked).not.toBeInTheDocument();

  // The server takes each new pairing and ends its session again. The chat asked twice by itself
  // above: it asks a third time, and then says why.
  endSession();
  await expect.poll(() => server.connected).toBe(4);
  expect(pair).toHaveBeenCalledTimes(5);
  await expect.element(revoked).not.toBeInTheDocument();
  endSession();
  await expect.element(revoked).toBeVisible();
  expect(pair).toHaveBeenCalledTimes(5);
  expect(server.connected).toBe(4);

  openIt();
  await expect.poll(() => server.connected).toBe(5);
  expect(pair).toHaveBeenCalledTimes(6);
});

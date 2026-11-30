import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { AppRoot } from "~/AppRoot";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
// Its first transform takes seconds; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
import { ThreadFindBar } from "~/components/chat/ThreadFindBar";
import { useCommandPaletteStore } from "~/commandPaletteStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { installChatRouteCommands } from "~/shortcuts/chatRouteCommands";
import { installCommandPaletteCommands } from "~/shortcuts/commandPaletteCommands";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render, stubGlobal } from "../../test/render";
import { type SpinboxKeyPress, startSpinboxKeys } from "./keys";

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

// What the shim defines before the client's scripts run: how it pairs, when framed, and where
// the page's keys go.
function shim({ framed }: { framed: boolean }) {
  const sent: SpinboxKeyPress[] = [];
  const stack = new DisposableStack();
  if (framed) stack.use(stubGlobal("spinboxPair", () => Promise.reject(new Error("no pairing"))));
  stack.use(stubGlobal("spinboxKey", (press: SpinboxKeyPress) => sent.push(press)));
  return { sent, [Symbol.dispose]: () => stack.dispose() };
}

async function openThread(name: string) {
  const thread = threadWithHistory(name, 1);
  const environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1280, 800);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  // The key commands startAppServices installs.
  const commands = new DisposableStack();
  commands.defer(installChatRouteCommands(router));
  commands.defer(installCommandPaletteCommands(router));
  commands.defer(startSpinboxKeys());
  const container = document.createElement("div");
  container.style.cssText = "height: 800px; width: 1280px;";
  // AppRoot brings its own router, the app's.
  const screen = await render(<AppRoot router={router} />, { container, router: false });
  const answer = page.getByText(`Answer 0 for ${thread.id}.`);
  await expect.element(answer).toBeVisible();
  return {
    answer,
    composer: page.getByTestId("composer-editor"),
    async [Symbol.asyncDispose]() {
      await screen[Symbol.asyncDispose]();
      commands.dispose();
      environment[Symbol.dispose]();
    },
  };
}

it("framed, ⌘K, g i and Escape reach the page, and a j typed into the composer does not", async () => {
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
  using shimmed = shim({ framed: true });
  await using app = await openThread("framed-keys");

  await app.answer.click();
  await userEvent.keyboard("gi{Escape}{Control>}k{/Control}");
  await app.composer.click();
  await userEvent.keyboard("j");

  await expect.element(app.composer).toHaveTextContent("j");
  expect(shimmed.sent.map((press) => press.key)).toEqual(["g", "i", "Escape", "k"]);
  expect(shimmed.sent.at(-1)).toMatchObject({ key: "k", ctrlKey: true });
  expect(useCommandPaletteStore.getState().open).toBe(false);
});

const noop = () => {};

it("framed, Escape and letters stay T3's while it has a popover or its find bar open", async () => {
  using shimmed = shim({ framed: true });
  await using app = await openThread("framed-open");
  // T3's popover and find bar as its views draw them, above the app. A popover claims no letter
  // itself, as a menu does, and the fake server has no find.
  const above = document.createElement("div");
  above.style.cssText = "position: fixed; top: 8px; left: 50%; z-index: 100;";
  await using overlay = await render(
    <Popover>
      <PopoverTrigger>Details</PopoverTrigger>
      <PopoverPopup>Run details</PopoverPopup>
    </Popover>,
    { container: above, router: false }, // no routes involved
  );

  await page.getByRole("button", { name: "Details" }).click();
  await expect.element(page.getByText("Run details")).toBeVisible();
  await userEvent.keyboard("j{Escape}");
  await expect.element(page.getByText("Run details")).not.toBeInTheDocument();

  await overlay.rerender(
    <ThreadFindBar
      open
      query=""
      matchCount={0}
      status={null}
      onRetry={noop}
      activeIndex={0}
      navigationId={0}
      settled
      focusRequestId={0}
      onQueryChange={noop}
      onNext={noop}
      onPrevious={noop}
      onClose={noop}
    />,
  );
  await app.answer.click();
  await userEvent.keyboard("j{Escape}");
  expect(shimmed.sent).toEqual([]);

  await overlay.rerender(<div />);
  await userEvent.keyboard("g");
  expect(shimmed.sent.map((press) => press.key)).toEqual(["g"]);
});

it("unframed, ⌘K opens T3's palette and a letter typed outside the composer goes into it", async () => {
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
  using shimmed = shim({ framed: false });
  await using app = await openThread("unframed-keys");

  await app.answer.click();
  await userEvent.keyboard("g");
  await expect.element(app.composer).toHaveTextContent("g");
  await userEvent.keyboard("{Control>}k{/Control}");

  await vi.waitFor(() => expect(useCommandPaletteStore.getState().open).toBe(true));
  expect(shimmed.sent).toEqual([]);
});

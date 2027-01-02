// oxlint-disable t3code/no-mock-soup-in-tests -- the app is real; its socket is the one fake layer (test/fakeEnvironment)
import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { AppRoot } from "~/AppRoot";
// Its first transform takes seconds; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { act, render, stubGlobal } from "../../test/render";
import type { SpinboxWorkspace } from "./workspace";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const WORKSPACE = "01a1f54c-0b33-7b64-ae5d-36864dcaf9cb";

const running: SpinboxWorkspace = {
  workspaceId: WORKSPACE,
  environmentId: ENVIRONMENT_ID,
  what: "Workspace",
  name: "calm-lynx",
  tone: "good",
  state: "Running",
  says: "4 cores, 8 GB. Up 2 h.",
  blocks: [
    {
      as: "list",
      rows: [
        { id: "page", name: "Its page", icon: "monitor", href: "https://app.example/w/1" },
        {
          id: "port:3000",
          name: "Preview",
          label: "Preview, port 3000",
          icon: "app",
          note: "3000",
          href: "https://preview.example/",
          tab: true,
        },
      ],
    },
    { as: "foot", rows: [{ id: "stop", name: "Stop", icon: "stop" }] },
  ],
};

const suspended: SpinboxWorkspace = {
  ...running,
  tone: "suspended",
  state: "Suspended",
  says: "Resume takes it up where it was, and this chat goes on.",
  blocks: [{ as: "buttons", rows: [{ id: "resume", name: "Resume", strong: true }] }],
};

const refused: SpinboxWorkspace = {
  ...running,
  waits: "Site refused",
  blocks: [
    {
      as: "buttons",
      about: { tone: "waiting", name: "pypi.org", says: "Its network refused this site." },
      rows: [
        { id: "allow", name: "Allow", label: "Allow pypi.org", strong: true },
        { id: "ignore", name: "Ignore", label: "Ignore pypi.org" },
      ],
    },
    ...running.blocks,
  ],
};

/** A chat, in a client that the page tells of `told`. */
async function openChat(name: string, told?: unknown) {
  const thread = threadWithHistory(name, 1);
  const stack = new AsyncDisposableStack();
  const press = vi.fn();
  stack.use(stubGlobal("spinboxPair", () => Promise.reject(new Error("no pairing"))));
  stack.use(stubGlobal("spinboxPress", press));
  stack.use(stubGlobal("spinboxWorkspace", told));
  const environment = installFakeEnvironment([thread]);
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
  stack.use(await render(<AppRoot router={router} />, { router: false })); // AppRoot brings its own
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const tells = (next: unknown) =>
    act(() => {
      window.spinboxWorkspace = next;
      window.dispatchEvent(new Event("spinbox:workspace"));
    });
  return { press, tells, [Symbol.asyncDispose]: () => stack.disposeAsync() };
}

const chip = (name: string) => page.getByRole("button", { name, exact: true });
const card = page.getByRole("region", { name: "Workspace calm-lynx" });
const plain = page.getByRole("button", { name: "Toggle thread details panel" });

it("a chat says its workspace and its state, and its card what can be done there", async () => {
  await using chat = await openChat("workspace-card", running);
  await expect.element(chip("calm-lynx, Running")).toBeVisible();
  await expect.element(card).toBeVisible();
  await expect.element(card.getByText("4 cores, 8 GB. Up 2 h.")).toBeVisible();
  // T3's own word of the computer would be a second one.
  expect(document.querySelector("[data-thread-details-block-id='environment']")).toBeNull();

  await card.getByRole("button", { name: "Stop" }).click();
  await card.getByRole("link", { name: "Its page" }).click();
  expect(chat.press.mock.calls).toEqual([
    [WORKSPACE, "stop"],
    [WORKSPACE, "page"],
  ]);
});

it("another tab is the browser's to open, and the page is not told", async () => {
  await using chat = await openChat("workspace-tab", running);
  await expect.element(card).toBeVisible();
  // Held here, so that no tab opens; what is read is whether the client left it to the browser.
  const left: boolean[] = [];
  const hold = (event: MouseEvent) => {
    left.push(!event.defaultPrevented);
    event.preventDefault();
  };
  window.addEventListener("click", hold);
  using _held = { [Symbol.dispose]: () => window.removeEventListener("click", hold) };

  const preview = card.getByRole("link", { name: "Preview, port 3000" });
  await expect.element(preview).toHaveAttribute("href", "https://preview.example/");
  await expect.element(preview).toHaveAttribute("rel", "noreferrer");
  await preview.click();
  await userEvent.keyboard("{Control>}");
  await card.getByRole("link", { name: "Its page" }).click();
  await userEvent.keyboard("{/Control}");
  expect(left).toEqual([true, true]);
  expect(chat.press).not.toHaveBeenCalled();
});

it("what it says follows the page's word, and what waits is in the header and the card", async () => {
  await using chat = await openChat("workspace-changes", running);
  await chat.tells(suspended);
  await expect.element(chip("calm-lynx, Suspended")).toBeVisible();
  await expect.element(card.getByRole("button", { name: "Stop" })).not.toBeInTheDocument();
  await card.getByRole("button", { name: "Resume" }).click();
  expect(chat.press).toHaveBeenLastCalledWith(WORKSPACE, "resume");

  await chat.tells(refused);
  await expect.element(chip("calm-lynx, Running, Site refused")).toBeVisible();
  const name = chip("calm-lynx, Running, Site refused").getByText("calm-lynx").element();
  expect(name.scrollWidth).toBeLessThanOrEqual(name.clientWidth);
  await expect.element(card.getByRole("status").getByText("pypi.org")).toBeVisible();
  await card.getByRole("button", { name: "Allow pypi.org" }).click();
  expect(chat.press).toHaveBeenLastCalledWith(WORKSPACE, "allow");
});

it("on a phone the header keeps the state, and its card opens by it", async () => {
  await using _chat = await openChat("workspace-phone", running);
  await page.viewport(390, 844);
  const state = chip("calm-lynx, Running");
  await expect.element(state.getByText("Running")).toBeVisible();
  await expect.element(state.getByText("calm-lynx")).not.toBeVisible();
  // The chat's own title has what room there is, and not its project's name.
  const trail = page.getByRole("navigation", { name: "Thread breadcrumb" });
  await expect.element(trail.getByText("Thread workspace-phone")).toBeVisible();
  await expect
    .element(trail.getByRole("button", { name: /^New thread in/ }))
    .not.toBeInTheDocument();
  await state.click();
  const stop = card.getByRole("button", { name: "Stop" });
  await expect.element(stop).toBeVisible();
  // As it is laid out: the card grows to its size as it opens.
  expect((stop.element() as HTMLElement).offsetHeight).toBeGreaterThanOrEqual(44);
});

it("a chat of another workspace, or a word that is not whole, leaves T3's own", async () => {
  await using chat = await openChat("workspace-none");
  await expect.element(plain).toBeVisible();
  for (const told of [
    { ...running, environmentId: "another" },
    { ...running, name: undefined },
  ]) {
    await chat.tells(told);
    await expect.element(plain).toBeVisible();
    await expect.element(card).not.toBeInTheDocument();
  }
  expect(document.querySelector("[data-thread-details-block-id='environment']")).not.toBeNull();
});

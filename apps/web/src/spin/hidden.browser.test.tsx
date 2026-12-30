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
import { openCommandPalette } from "~/commandPaletteBus";
import { useCommandPaletteStore } from "~/commandPaletteStore";
import { useThemeEditorStore } from "~/components/settings/themeEditorStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render, stubGlobal } from "../../test/render";
import { HIDDEN_PATHS, HIDDEN_SETTINGS_PATHS } from "./hidden";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

async function routerAt(address: string) {
  const router = getRouter(createMemoryHistory({ initialEntries: [address] }));
  await router.load();
  return router;
}

async function openApp(name: string) {
  const thread = threadWithHistory(name, 1);
  const stack = new AsyncDisposableStack();
  stack.use(stubGlobal("spinboxPair", () => Promise.reject(new Error("no pairing"))));
  const environment = installFakeEnvironment([thread]);
  stack.defer(() => environment[Symbol.dispose]());
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1280, 800);
  const router = await routerAt(`/${ENVIRONMENT_ID}/${thread.id}`);
  stack.use(await render(<AppRoot router={router} />, { router: false })); // AppRoot brings its own
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  return { router, thread, [Symbol.asyncDispose]: () => stack.disposeAsync() };
}

// Each is asked for as a person would type it: by its path, by the names it had before, under
// another case, which the router reads as the same page, and with more behind it.
const addresses = [
  ...HIDDEN_SETTINGS_PATHS,
  ...HIDDEN_PATHS,
  "/settings/integrations",
  "/settings/beta",
  "/settings/storage",
  "/Settings/Connections",
  "/settings/connections?add=1",
  "/USAGE",
  "/pair",
  "/pair?host=https%3A%2F%2Felsewhere.example&token=PAIRCODE",
  "/Pair?host=https%3A%2F%2Felsewhere.example#token=PAIRCODE",
];

it("each hidden page lands on the client's start by its address", async () => {
  await using app = await openApp("hidden-addresses");
  for (const address of addresses) {
    await app.router.navigate({ href: address });
    const at = app.router.state.location.pathname;
    expect(at === "/" || at.startsWith("/draft/"), `${address} lands on ${at}`).toBe(true);
    expect(app.router.state.matches.map((match) => match.fullPath)).not.toContain("/pair");
  }
});

it("no shortcut of T3's leads to a hidden page or feature", async () => {
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
  await using app = await openApp("hidden-shortcuts");
  const mode = localStorage.getItem("t3code:theme-appearance-mode");
  await page.getByText(`Answer 0 for ${app.thread.id}.`).click();

  for (const keys of [
    "{Control>}u{/Control}",
    "{Control>}{Alt>}a{/Alt}{/Control}",
    "{Control>}{Alt>}{Shift>}a{/Shift}{/Alt}{/Control}",
    "{Control>}{Alt>}{Shift>}t{/Shift}{/Alt}{/Control}",
  ]) {
    await userEvent.keyboard(keys);
  }

  expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${app.thread.id}`);
  expect(useCommandPaletteStore.getState().open).toBe(false);
  expect(useThemeEditorStore.getState()).toEqual(useThemeEditorStore.getInitialState());
  expect(localStorage.getItem("t3code:theme-appearance-mode")).toBe(mode);
});

const HIDDEN_NAMES = [
  "Open pull requests",
  "Open usage",
  "Open Wrapped 2026",
  "Open issues",
  "Change theme",
  "Change appearance",
  "Theme editor",
  "Connect an environment",
];

it("T3's palette offers no hidden action, whatever is searched for", async () => {
  await using _app = await openApp("hidden-palette");
  openCommandPalette();
  const search = page.getByRole("dialog").getByRole("combobox");
  for (const query of [
    "pull",
    "usage",
    "review",
    "issues",
    "theme",
    "appearance",
    "environment",
    "connect",
  ]) {
    await search.fill(query);
    const offered = [...document.querySelectorAll("[role=dialog] [role=option]")].map(
      (option) => option.querySelector("span.truncate")?.textContent ?? "",
    );
    expect(offered.length, `nothing is read for ${query}`).toBeGreaterThan(0);
    expect(
      offered.filter((title) => HIDDEN_NAMES.includes(title)),
      query,
    ).toEqual([]);
  }
});

it("neither the sidebar nor the composer's commands lead to a hidden page", async () => {
  await using _app = await openApp("hidden-entries");
  const sidebar = page.getByRole("button", { name: "Settings", exact: true });
  await expect.element(sidebar).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Usage", exact: true }))
    .not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: "Wrapped 2026" })).not.toBeInTheDocument();

  await page.getByTestId("composer-editor").click();
  await userEvent.keyboard("/");
  await expect.element(page.getByText("/model", { exact: true })).toBeVisible();
  await expect.element(page.getByText("/wrapped", { exact: true })).not.toBeInTheDocument();
});

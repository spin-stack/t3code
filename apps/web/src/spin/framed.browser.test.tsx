import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/jetbrains-mono/400.css";
import "~/index.css";
import "~/brand.css";
import { AppRoot } from "~/AppRoot";
// Its first transform takes seconds; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { refreshTheme } from "~/hooks/useTheme";
import { getRouter } from "~/router";
import {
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

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const SHOTS = import.meta.env.VITE_SPIN_SHOTS as string | undefined;
const shot = async (name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
};

// What the shim defines before the client's scripts run, framed by the dashboard.
function framedBySpinbox(): Disposable {
  return stubGlobal("spinboxPair", () => Promise.reject(new Error("no pairing in this test")));
}

function storedTheme(theme: string, mode: string): Disposable {
  localStorage.setItem("t3code:theme", theme);
  localStorage.setItem("t3code:theme-appearance-mode", mode);
  return {
    [Symbol.dispose]() {
      localStorage.removeItem("t3code:theme");
      localStorage.removeItem("t3code:theme-appearance-mode");
      refreshTheme();
    },
  };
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
  const container = document.createElement("div");
  container.style.cssText = "height: 800px; width: 1280px;";
  // AppRoot brings its own router, the app's.
  const screen = await render(<AppRoot router={router} />, { container, router: false });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  return {
    async [Symbol.asyncDispose]() {
      await screen[Symbol.asyncDispose]();
      environment[Symbol.dispose]();
    },
  };
}

const sidebar = () => page.getByRole("navigation", { name: "Threads" });
const header = () => page.elementLocator(document.querySelector("[data-chat-header]")!);
const rootColor = (name: string) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim().toUpperCase();

it("framed by Spinbox, the client draws no sidebar and no header of its own", async () => {
  using _framed = framedBySpinbox();
  await using _app = await openThread("framed-chrome");

  await expect.element(sidebar()).not.toBeInTheDocument();
  await expect.element(header()).not.toBeVisible();
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
});

it("unframed, the client draws its sidebar and header", async () => {
  await using _app = await openThread("unframed-chrome");

  await expect.element(sidebar()).toBeVisible();
  await expect.element(header()).toBeVisible();
  await shot("unframed");
});

it("framed, the client draws in the page's theme over a palette stored from earlier use", async () => {
  using _stored = storedTheme("grove", "system");
  using _framed = framedBySpinbox();
  using _told = stubGlobal("spinboxTheme", "dark");
  await using _app = await openThread("framed-theme");

  await vi.waitFor(() => expect(document.documentElement.classList.contains("dark")).toBe(true));
  expect(document.documentElement.dataset.themeId).toBeUndefined();
  expect(rootColor("--background")).toBe("#09101F");
  await shot("framed-dark");

  window.spinboxTheme = "light";
  window.dispatchEvent(new CustomEvent("spinbox:theme", { detail: "light" }));
  await vi.waitFor(() => expect(document.documentElement.classList.contains("dark")).toBe(false));
  expect(rootColor("--background")).toBe("#FFFFFF");
  await shot("framed-light");
});

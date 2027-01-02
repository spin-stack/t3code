// oxlint-disable t3code/no-mock-soup-in-tests -- the app is real; its socket is the one fake layer (test/fakeEnvironment)
import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import "~/brand.css";
import { AppRoot } from "~/AppRoot";
// Its first transform takes seconds; importing it here keeps that out of the test's timeout.
import "~/components/HostedEmptyState";
import { openCommandPalette } from "~/commandPaletteBus";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import type { FakeDriver } from "../../test/fakeEnvironment";
import { render, stubGlobal } from "../../test/render";

// Whether Spinbox frames the client is read as it loads (noPrimary.ts), so before any import.
const pair = vi.hoisted(() => {
  const asked = vi.fn((_workspaceId: string) => Promise.reject(new Error("not in this test")));
  window.spinboxPair = asked;
  return asked;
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

const SHOTS = import.meta.env.VITE_SPIN_SHOTS as string | undefined;

// A workspace whose agent never ran: Spinbox knows no T3 id for it.
const workspace = (label: string, state: string) => ({
  workspaceId: `id-of-${label}`,
  environmentId: "",
  label,
  project: "payments",
  projectId: "p1",
  state,
  httpBaseUrl: `https://${label}.spinbox.invalid`,
  wsBaseUrl: `wss://${label}.spinbox.invalid`,
  dir: "/workspace/render",
});

/** The Agents page of a person who has these workspaces, and opened no agent in any. */
async function openAgents(name: string, told: ReadonlyArray<ReturnType<typeof workspace>>) {
  await using stack = new AsyncDisposableStack();
  pair.mockClear();
  stack.use(stubGlobal("spinboxProjects", []));
  stack.use(stubGlobal("spinboxEnvironments", told));
  window.dispatchEvent(new Event("spinbox:environments"));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1280, 800);
  const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
  await router.load();
  const container = document.createElement("div");
  container.style.cssText = "height: 800px; width: 1280px;";
  stack.use(await render(<AppRoot router={router} />, { container, router: false }));
  await expect.element(page.getByText("No chat open")).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/home-${name}.png` });
  return stack.move();
}

/** What T3 Code offers instead, which nobody in Spinbox can take. */
async function expectNoneOfT3s() {
  for (const words of ["No projects yet", "Add project", "Connect an environment"]) {
    await expect.element(page.getByText(words)).not.toBeInTheDocument();
  }
}

it("sends a person to their workspaces, where none has had its agent opened", async () => {
  await using _ = await openAgents("workspaces", [workspace("ledger", "ready")]);
  await expect.element(page.getByText(/^Open a chat from the list\. New chat, /)).toBeVisible();
  await expectNoneOfT3s();
  await page.getByRole("button", { name: "New chat in ledger" }).click();
  await expect.poll(() => pair.mock.calls).toEqual([["id-of-ledger"]]);
});

it("says how to have a workspace where none opens an agent", async () => {
  await using _ = await openAgents("none", [workspace("broken", "failed")]);
  await expect.element(page.getByText(/^No workspace of yours .* makes one\.$/)).toBeVisible();
  await expectNoneOfT3s();
  openCommandPalette({ open: "add-project" });
  // The palette's row, which nothing chooses: the home's sentence is longer.
  await expect
    .element(page.getByText("No workspace of yours can open an agent.", { exact: true }))
    .toBeVisible();
  await expect.element(page.getByRole("option")).not.toBeInTheDocument();
});

it("opens a workspace where Add project has none open to add it to", async () => {
  await using _ = await openAgents("add-project", [
    workspace("ledger", "asleep"),
    workspace("broken", "failed"),
  ]);
  openCommandPalette({ open: "add-project" });
  const rows = page.getByRole("option");
  await expect.element(rows).toHaveAccessibleName(/^Open ledger/);
  await rows.click();
  await expect.poll(() => pair.mock.calls).toEqual([["id-of-ledger"]]);
});

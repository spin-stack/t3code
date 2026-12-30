import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import type { Locator } from "vite-plus/test/browser";

import "~/index.css";
import { render, stubGlobal } from "../../test/render";
import { SpinboxCachedThread } from "./threadCache";

const threadRef = { environmentId: EnvironmentId.make("e1"), threadId: ThreadId.make("t1") };

// One workspace as the page tells it, in the page's own words for its state.
const workspace = (state: string, extra: Record<string, unknown> = {}) => ({
  workspaceId: "w1",
  environmentId: "e1",
  label: "w1",
  state,
  httpBaseUrl: "https://w1.spinbox.invalid",
  wsBaseUrl: "wss://w1.spinbox.invalid",
  dir: "/workspace",
  ...extra,
});

// What the shim does each time the page tells the environments again.
function tell(...environments: unknown[]) {
  window.spinboxEnvironments = environments;
  window.dispatchEvent(new Event("spinbox:environments"));
}

async function cachedView() {
  // A bare view of the chat: nothing in it links or navigates.
  return render(<SpinboxCachedThread threadRef={threadRef} />, { router: false });
}

async function says(status: Locator, text: string) {
  await vi.waitFor(() => expect(status.element().textContent).toBe(text));
}

it("says its workspace's state in the dashboard's word, as the page tells it now", async () => {
  using _told = stubGlobal("spinboxEnvironments", [workspace("asleep")]);
  await using screen = await cachedView();
  const status = screen.getByRole("status");
  for (const [state, word] of [
    ["asleep", "Stopped"],
    ["waking", "Starting"],
    ["ready", "Running"],
    ["failed", "Failed"],
  ] as const) {
    tell(workspace(state));
    await says(status, word);
  }
});

it("says why a stopped or failed workspace is so, and never that it is waking", async () => {
  using _told = stubGlobal("spinboxEnvironments", [
    workspace("asleep", { why: "It is stopping." }),
  ]);
  await using screen = await cachedView();
  const status = screen.getByRole("status");
  await says(status, "StoppedIt is stopping.");
  tell(workspace("failed", { why: "Its machine could not boot." }));
  await says(status, "FailedIts machine could not boot.");
});

it("says no state for a workspace the page has not told", async () => {
  using _told = stubGlobal("spinboxEnvironments", [
    workspace("waking", { workspaceId: "w2", environmentId: "e2" }),
  ]);
  await using screen = await cachedView();
  await says(screen.getByRole("status"), "");
});

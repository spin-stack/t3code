import { createMemoryHistory } from "@tanstack/react-router";
import { WS_METHODS, type ReviewDiffPreviewResult } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { AppRoot } from "~/AppRoot";
// Their first transforms take seconds; importing them here keeps that out of the test's timeout.
import "~/components/ChatView";
import "~/components/DiffPanel";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  answerRpc,
  dispatchedCommands,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";
import { chatLocation } from "./environments";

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

const FILE = "src/greeting.ts";
const ADDED = "hello there";

// What the agent changed on its branch, as the environment's review RPC answers it.
const preview: ReviewDiffPreviewResult = {
  cwd: "/workspace",
  generatedAt: DateTime.makeUnsafe("2026-11-30T00:00:00Z"),
  sources: [
    {
      id: "branch",
      kind: "branch-range",
      title: "Changes",
      baseRef: "main",
      headRef: "agent",
      diff: [
        `diff --git a/${FILE} b/${FILE}`,
        `--- a/${FILE}`,
        `+++ b/${FILE}`,
        "@@ -1,3 +1,3 @@",
        " export const name = 'world';",
        "-export const greeting = 'hi';",
        `+export const greeting = '${ADDED}';`,
        " export const done = true;",
        "",
      ].join("\n"),
      diffHash: "greeting",
      truncated: false,
    },
  ],
};

it("shows the thread's diff alone, and a comment on a line goes with the chat's next message", async () => {
  const thread = threadWithHistory("changes-comment", 1);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  using _preview = answerRpc(WS_METHODS.reviewGetDiffPreview, () => Effect.succeed(preview));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1100, 700);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}?view=changes`] }),
  );
  await router.load();
  // AppRoot brings its own router, the app's.
  await using _app = await render(<AppRoot router={router} />, { router: false });

  const changes = page.getByRole("main", { name: "Changes" });
  await userEvent.click(changes.getByRole("button", { name: `Expand ${FILE}` }));
  const added = changes.getByText(ADDED);
  await expect.element(added).toBeVisible();
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).not.toBeInTheDocument();
  await expect.element(page.getByTestId("composer-editor")).not.toBeInTheDocument();

  // The pointer on a line shows the gutter's comment button on it; @pierre/diffs gives it no name.
  await userEvent.hover(added);
  const commentButton = await vi.waitFor(() => {
    const button = document
      .querySelector("diffs-container")
      ?.shadowRoot?.querySelector<HTMLButtonElement>("[data-utility-button]");
    if (!button?.checkVisibility()) throw new Error("no comment button on the line");
    return button;
  });
  await userEvent.click(page.elementLocator(commentButton));
  await userEvent.type(changes.getByRole("textbox", { name: /^Comment on lines/ }), "Say hi back");
  await userEvent.click(changes.getByRole("button", { name: "Comment", exact: true }));
  await expect.element(changes.getByText("Say hi back")).toBeVisible();

  // The task page's Chat tab: the same frame, opened on the whole chat.
  await router.navigate(chatLocation(ENVIRONMENT_ID, { to: "chat", threadId: thread.id }));
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("Please fix it{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "message.dispatch",
        threadId: thread.id,
        text: expect.stringContaining("Please fix it"),
        context: expect.objectContaining({
          records: [
            expect.objectContaining({
              kind: "review-comment",
              filePath: FILE,
              rangeLabel: "+2",
              text: "Say hi back",
            }),
          ],
        }),
      }),
    ),
  );
});

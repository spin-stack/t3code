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
// Its first transform takes seconds; importing it here keeps that out of the test's timeout.
import "~/components/DiffPanel";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { registerCommands } from "~/shortcuts/dispatcher";
import {
  ENVIRONMENT_ID,
  answerRpc,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

// The socket is the only fake layer; see test/appScenarios.renders.tsx. A file apart from
// changes.browser.test.tsx: after a test there, a second one in that file still saw its threads.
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

// New files, each longer than the frame is tall, so showing one scrolls to it.
const FILES = ["src/a.ts", "src/b.ts", "src/c.ts"];
const newFile = (path: string) => [
  `diff --git a/${path} b/${path}`,
  "new file mode 100644",
  "--- /dev/null",
  `+++ b/${path}`,
  "@@ -0,0 +1,60 @@",
  ...Array.from({ length: 60 }, (_, line) => `+export const line${line} = ${line};`),
];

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
      diff: [...FILES.flatMap(newFile), ""].join("\n"),
      diffHash: "files",
      truncated: false,
    },
  ],
};

it("j, k and the page's word show the next and the previous file, and j and k stay in the frame", async () => {
  const thread = threadWithHistory("changes-files", 1);
  using _environment = installFakeEnvironment([thread]);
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
  // What spin/keys.ts hands the page, framed: each keydown no scope of T3's consumed.
  const passed: string[] = [];
  using _observer = {
    [Symbol.dispose]: registerCommands(
      {},
      { observe: (event, consumed) => void (consumed || passed.push(event.key)) },
    ),
  };

  const changes = page.getByRole("main", { name: "Changes" });
  const toggle = (path: string) =>
    changes.getByRole("button", { name: new RegExp(`^(Expand|Collapse) ${path}$`) });
  const [first, second, third] = FILES as [string, string, string];
  await expect.element(toggle(third)).toBeVisible();
  // The file shown: open, its header at the top of the panel's files, and its toggle alone marked.
  const shows = (path: string) =>
    vi.waitFor(() => {
      for (const other of FILES) {
        const button = toggle(other).query();
        const marked = !!button && getComputedStyle(button).backgroundColor !== "rgba(0, 0, 0, 0)";
        expect(marked, other).toBe(other === path);
      }
      const header = toggle(path).element();
      expect(header.getAttribute("aria-label")).toBe(`Collapse ${path}`);
      const top =
        header.getBoundingClientRect().top - changes.element().getBoundingClientRect().top;
      expect(top).toBeLessThan(120);
    });
  const pageSays = (file: string) =>
    window.dispatchEvent(new CustomEvent("spinbox:show-file", { detail: { file } }));

  pageSays("next");
  await shows(first);
  await userEvent.keyboard("j");
  await shows(second);
  pageSays("next");
  await shows(third);
  // Past the last, j stays on it: the k after it lands on the one before.
  await userEvent.keyboard("jk");
  await shows(second);
  pageSays("previous");
  await shows(first);

  await userEvent.keyboard("g");
  expect(passed).toEqual(["g"]);
});

import { createMemoryHistory } from "@tanstack/react-router";
import {
  NodeId,
  ProviderSessionId,
  RunId,
  RuntimeRequestId,
  TurnItemId,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2TurnItem,
  type ThreadId,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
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
  dispatchedCommands,
  emitThreadEvent,
  installFakeEnvironment,
  isThreadSubscribed,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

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

const at = (minute: number) => DateTime.makeUnsafe(Date.UTC(2026, 2, 17, 19, minute));
const COMMAND = "pnpm test --filter @t3tools/web";
const QUESTION = "Which database should the migration run against?";

type Asked =
  | { readonly kind: "approval"; readonly minute: number }
  | { readonly kind: "question"; readonly minute: number };

function asked(thread: FakeThread, { kind, minute }: Asked) {
  const requestId = RuntimeRequestId.make(`${thread.id}-${kind}`);
  const base = {
    id: TurnItemId.make(requestId),
    threadId: thread.id,
    runId: RunId.make(`${thread.id}-run-0`),
    nodeId: NodeId.make(requestId),
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: thread.items.length + minute,
    status: "completed" as const,
    title: null,
    startedAt: at(minute),
    completedAt: at(minute),
    updatedAt: at(minute),
  };
  const item: OrchestrationV2TurnItem =
    kind === "approval"
      ? { ...base, type: "approval_request", requestId, requestKind: "command", prompt: COMMAND }
      : {
          ...base,
          type: "user_input_request",
          requestId,
          questions: [
            {
              id: "db",
              header: "Database",
              question: QUESTION,
              options: [{ label: "Local", description: "The dev database" }],
            },
          ],
        };
  const request: OrchestrationV2RuntimeRequest = {
    id: requestId,
    nodeId: NodeId.make(requestId),
    providerTurnId: null,
    nativeRequestRef: null,
    kind: kind === "approval" ? "command" : "user_input",
    status: "pending",
    responseCapability: { type: "live", providerSessionId: ProviderSessionId.make("session") },
    createdAt: at(minute),
    resolvedAt: null,
  };
  return { requestId, item, request };
}

function threadAsking(name: string, ...requests: ReadonlyArray<Asked>): FakeThread {
  const thread = threadWithHistory(name, 1);
  const made = requests.map((entry) => asked(thread, entry));
  return {
    ...thread,
    items: [...thread.items, ...made.map((entry) => entry.item)],
    runtimeRequests: made.map((entry) => entry.request),
  };
}

async function openCompact(threadId: ThreadId) {
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  // The Inbox's side panel is about this size.
  await page.viewport(420, 640);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${threadId}?view=compact`] }),
  );
  await router.load();
  const container = document.createElement("div");
  container.style.cssText = "height: 640px; width: 420px;";
  return render(<AppRoot router={router} />, { container, router: false });
}

const panel = () => page.getByRole("main", { name: "Pending request" });

// The view is the panel alone: none of the chat's history or its composer.
async function expectNoChat(thread: FakeThread) {
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).not.toBeInTheDocument();
  await expect.element(page.getByTestId("composer-editor")).not.toBeInTheDocument();
}

it("shows a pending command approval, and Approve answers it", async () => {
  const thread = threadAsking("compact-approval", { kind: "approval", minute: 1 });
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openCompact(thread.id);

  await expect.element(panel().getByText(COMMAND)).toBeVisible();
  await expect.element(panel().getByRole("button", { name: "Decline" })).toBeVisible();
  await expect
    .element(panel().getByRole("button", { name: "More approval options" }))
    .toBeVisible();
  await expectNoChat(thread);
  await shot("approval");

  await userEvent.click(panel().getByRole("button", { name: "Approve" }));
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "runtime-request.respond",
        threadId: thread.id,
        requestId: RuntimeRequestId.make(`${thread.id}-approval`),
        decision: "accept",
      }),
    ),
  );
});

it("answers a question with text typed in its own field", async () => {
  const thread = threadAsking("compact-question", { kind: "question", minute: 1 });
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openCompact(thread.id);

  await expect.element(panel().getByText(QUESTION)).toBeVisible();
  await expectNoChat(thread);
  await userEvent.type(panel().getByRole("textbox", { name: "Your answer" }), "The staging one");
  await shot("question");
  await userEvent.click(panel().getByRole("button", { name: "Submit" }));

  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "runtime-request.respond",
        threadId: thread.id,
        requestId: RuntimeRequestId.make(`${thread.id}-question`),
        answers: { db: "The staging one" },
      }),
    ),
  );
});

it("of two pending requests shows the older, whichever kind it is", async () => {
  const questionFirst = threadAsking(
    "compact-question-first",
    { kind: "approval", minute: 2 },
    { kind: "question", minute: 1 },
  );
  const approvalFirst = threadAsking(
    "compact-approval-first",
    { kind: "question", minute: 2 },
    { kind: "approval", minute: 1 },
  );
  using _environment = installFakeEnvironment([questionFirst, approvalFirst]);
  {
    await using _app = await openCompact(questionFirst.id);
    await expect.element(panel().getByText(QUESTION)).toBeVisible();
    await expect.element(panel().getByText(COMMAND)).not.toBeInTheDocument();
    await shot("two-requests");
  }
  await using _app = await openCompact(approvalFirst.id);
  await expect.element(panel().getByText(COMMAND)).toBeVisible();
  await expect.element(panel().getByText(QUESTION)).not.toBeInTheDocument();
});

it("shows nothing while no request is pending, and follows requests as they come and go", async () => {
  const thread = threadWithHistory("compact-idle", 1);
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openCompact(thread.id);
  await vi.waitFor(() => expect(isThreadSubscribed(thread.id)).toBe(true));
  await expect.element(panel()).toBeEmptyDOMElement();
  await expectNoChat(thread);
  await shot("none");

  const { item, request } = asked(thread, { kind: "approval", minute: 1 });
  await emitThreadEvent(thread.id, { type: "turn-item.updated", payload: item });
  await emitThreadEvent(thread.id, { type: "runtime-request.updated", payload: request });
  await expect.element(panel().getByText(COMMAND)).toBeVisible();

  await emitThreadEvent(thread.id, {
    type: "runtime-request.updated",
    payload: { ...request, status: "resolved", resolvedAt: at(2), decision: "accept" },
  });
  await expect.element(panel()).toBeEmptyDOMElement();
});

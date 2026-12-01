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
import { useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  dispatchedCommands,
  emitThreadEvent,
  installFakeEnvironment,
  isThreadSubscribed,
  rejectPendingCommand,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "../../test/fakeEnvironment";
import { render, stubGlobal } from "../../test/render";
import type { SpinboxShowing } from "./pendingRequest.logic";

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

const at = (minute: number) => DateTime.makeUnsafe(Date.UTC(2026, 2, 17, 19, minute));
const COMMAND = "pnpm test --filter @t3tools/web";
const QUESTION = "Which database should the migration run against?";

type Asked = {
  readonly kind: "approval" | "question";
  readonly minute: number;
  readonly id?: string;
};

function asked(thread: FakeThread, { kind, minute, id = kind }: Asked) {
  const requestId = RuntimeRequestId.make(`${thread.id}-${id}`);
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

async function resolve(thread: FakeThread, entry: Asked) {
  const { request } = asked(thread, entry);
  await emitThreadEvent(thread.id, {
    type: "runtime-request.updated",
    payload: { ...request, status: "resolved", resolvedAt: at(9), decision: "accept" },
  });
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
  // AppRoot brings its own router, the app's.
  return render(<AppRoot router={router} />, { container, router: false });
}

// What the shim hands the client before its scripts run, framed: the page's workspace for the
// fake environment, and where what the client tells the page goes.
function shim() {
  const showings: SpinboxShowing[] = [];
  const answers: Array<[string, string?]> = [];
  const stack = new DisposableStack();
  stack.use(
    stubGlobal("spinboxEnvironments", [
      {
        workspaceId: "w1",
        environmentId: ENVIRONMENT_ID,
        label: "w1",
        state: "ready",
        httpBaseUrl: "https://w1.spinbox.invalid/",
        wsBaseUrl: "wss://w1.spinbox.invalid/",
        dir: "/workspace",
      },
    ]),
  );
  stack.use(stubGlobal("spinboxShowing", (showing: SpinboxShowing) => showings.push(showing)));
  stack.use(
    stubGlobal("spinboxAnswered", (requestId: string, error?: string) =>
      answers.push(error === undefined ? [requestId] : [requestId, error]),
    ),
  );
  return { showings, answers, [Symbol.dispose]: () => stack.dispose() };
}

// The page's `a`, as the shim hands it over.
const approve = (thread: FakeThread, requestId: string) =>
  window.dispatchEvent(
    new CustomEvent("spinbox:approve", {
      detail: { workspaceId: "w1", thread: thread.id, requestId },
    }),
  );

const responses = () =>
  dispatchedCommands().filter((command) => command.type === "runtime-request.respond");

const panel = () => page.getByRole("main", { name: "Pending request" });

// Busy until the thread has loaded: before that, nothing pending is not yet known.
const loaded = () => expect.element(panel()).toHaveAttribute("aria-busy", "false");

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

  await userEvent.click(panel().getByRole("button", { name: "Approve" }));
  await vi.waitFor(() =>
    expect(responses()).toContainEqual(
      expect.objectContaining({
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
  await userEvent.click(panel().getByRole("button", { name: "Submit" }));

  await vi.waitFor(() =>
    expect(responses()).toContainEqual(
      expect.objectContaining({
        threadId: thread.id,
        requestId: RuntimeRequestId.make(`${thread.id}-question`),
        answers: { db: "The staging one" },
      }),
    ),
  );
});

it("keeps typed text an option then replaces in the thread's own draft, for the whole chat", async () => {
  const thread = threadAsking("compact-set-aside", { kind: "question", minute: 1 });
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openCompact(thread.id);

  const field = panel().getByRole("textbox", { name: "Your answer" });
  await userEvent.type(field, "The staging one");
  await userEvent.click(panel().getByRole("button", { name: /Local/ }));

  await expect.element(field).toHaveValue("");
  await expect.element(page.getByText("Your typed text was set aside")).toBeVisible();
  const draft = useComposerDraftStore
    .getState()
    .getComposerDraft({ environmentId: ENVIRONMENT_ID, threadId: thread.id });
  expect(draft?.prompt).toContain("The staging one");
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
  }
  await using _app = await openCompact(approvalFirst.id);
  await expect.element(panel().getByText(COMMAND)).toBeVisible();
  await expect.element(panel().getByText(QUESTION)).not.toBeInTheDocument();
});

it("shows nothing while no request is pending, and follows requests as they come and go", async () => {
  const thread = threadWithHistory("compact-idle", 1);
  using shimmed = shim();
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openCompact(thread.id);
  await loaded();
  expect(isThreadSubscribed(thread.id)).toBe(true);
  await expect.element(panel()).toBeEmptyDOMElement();
  await expectNoChat(thread);

  const approval: Asked = { kind: "approval", minute: 1 };
  const { item, request } = asked(thread, approval);
  await emitThreadEvent(thread.id, { type: "turn-item.updated", payload: item });
  await emitThreadEvent(thread.id, { type: "runtime-request.updated", payload: request });
  await expect.element(panel().getByText(COMMAND)).toBeVisible();

  await resolve(thread, approval);
  await expect.element(panel()).toBeEmptyDOMElement();
  const chat = { workspaceId: "w1", thread: thread.id };
  expect(shimmed.showings).toEqual([
    { ...chat, requestId: null, count: 0 },
    { ...chat, requestId: request.id, kind: "approval", count: 1 },
    { ...chat, requestId: null, count: 0 },
  ]);
  // Resolved here as from anywhere: T3 committed an answer to the request the panel showed.
  expect(shimmed.answers).toEqual([[request.id]]);
});

it("accepts the page's approve of the approval on screen, as one command, and says so", async () => {
  const thread = threadAsking(
    "compact-page-approves",
    { kind: "approval", minute: 1, id: "first" },
    { kind: "question", minute: 2 },
  );
  const first = RuntimeRequestId.make(`${thread.id}-first`);
  using shimmed = shim();
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openCompact(thread.id);
  const chat = { workspaceId: "w1", thread: thread.id };
  await loaded();
  // Once the thread has loaded, and not before.
  await vi.waitFor(() =>
    expect(shimmed.showings).toEqual([{ ...chat, requestId: first, kind: "approval", count: 2 }]),
  );

  approve(thread, first);
  await vi.waitFor(() =>
    expect(responses()).toEqual([
      expect.objectContaining({
        threadId: thread.id,
        requestId: first,
        decision: "accept",
        commandId: `spin-respond:${first}:accept`,
      }),
    ]),
  );
  await resolve(thread, { kind: "approval", minute: 1, id: "first" });
  await expect.element(panel().getByText(QUESTION)).toBeVisible();
  expect(shimmed.answers).toEqual([[first]]);
  expect(shimmed.showings.at(-1)).toEqual({
    ...chat,
    requestId: RuntimeRequestId.make(`${thread.id}-question`),
    kind: "question",
    count: 1,
  });
});

it("does nothing for the page's approve of a request no longer on screen", async () => {
  const thread = threadAsking(
    "compact-page-approves-gone",
    { kind: "approval", minute: 1, id: "gone" },
    { kind: "approval", minute: 2, id: "next" },
  );
  const gone = RuntimeRequestId.make(`${thread.id}-gone`);
  const next = RuntimeRequestId.make(`${thread.id}-next`);
  using shimmed = shim();
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openCompact(thread.id);
  await loaded();
  await vi.waitFor(() => expect(shimmed.showings.at(-1)?.requestId).toBe(gone));
  await resolve(thread, { kind: "approval", minute: 1, id: "gone" });
  await vi.waitFor(() => expect(shimmed.showings.at(-1)?.requestId).toBe(next));

  approve(thread, gone);
  // Given after it, in the panel: the only answer T3 is sent.
  await userEvent.click(panel().getByRole("button", { name: "Decline" }));
  await vi.waitFor(() =>
    expect(responses()).toEqual([
      expect.objectContaining({ requestId: next, decision: "decline" }),
    ]),
  );
});

it("tells the page, and shows, why T3 did not take its approve", async () => {
  const thread = threadAsking("compact-page-approve-fails", { kind: "approval", minute: 1 });
  const requestId = RuntimeRequestId.make(`${thread.id}-approval`);
  using shimmed = shim();
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openCompact(thread.id);
  await loaded();
  await vi.waitFor(() => expect(shimmed.showings.at(-1)?.requestId).toBe(requestId));

  approve(thread, requestId);
  await vi.waitFor(() => expect(responses()).toHaveLength(1));
  const why = "The provider is no longer running.";
  await rejectPendingCommand(why);

  await expect.element(panel().getByRole("alert")).toHaveTextContent(why);
  expect(shimmed.answers).toEqual([[requestId, why]]);
  // The error was about that request: answered elsewhere, it goes with it.
  await resolve(thread, { kind: "approval", minute: 1 });
  await expect.element(panel()).toBeEmptyDOMElement();
});

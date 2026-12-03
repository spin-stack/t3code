import { RuntimeRequestId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { PendingApproval, PendingUserInput } from "../session-logic";
import { approvalToAccept, oldestRequest, readApprove, showingOf } from "./pendingRequest.logic";

const chat = { workspaceId: "w1", thread: "t1" };

const approval = (
  requestKind: PendingApproval["requestKind"],
  extra: Partial<PendingApproval> = {},
): PendingApproval => ({
  requestId: RuntimeRequestId.make(`r-${requestKind}`),
  requestKind,
  createdAt: "2026-03-17T19:01:00.000Z",
  responseCapability: "live",
  ...extra,
});

const question = (createdAt: string): PendingUserInput => ({
  requestId: RuntimeRequestId.make("r-question"),
  createdAt,
  questions: [],
  responseCapability: "live",
  dismissible: false,
});

describe("oldestRequest", () => {
  it("is the older of the oldest approval and the oldest question, whichever kind it is", () => {
    const command = approval("command");
    const earlier = question("2026-03-17T19:00:00.000Z");
    const later = question("2026-03-17T19:02:00.000Z");
    expect(oldestRequest(command, later)).toBe(command);
    expect(oldestRequest(command, earlier)).toBe(earlier);
    expect(oldestRequest(command, null)).toBe(command);
    expect(oldestRequest(null, later)).toBe(later);
    expect(oldestRequest(null, null)).toBeNull();
  });
});

describe("showingOf", () => {
  it("names a command, file read, file change or permission an approval", () => {
    for (const kind of ["command", "file-read", "file-change", "permission"] as const) {
      expect(showingOf(chat, approval(kind), 2), kind).toEqual({
        ...chat,
        requestId: `r-${kind}`,
        kind: "approval",
        count: 2,
      });
    }
  });

  it("names a question, and an app's request for access, a question", () => {
    const elicitation = approval("mcp-elicitation");
    expect(showingOf(chat, elicitation, 1)).toMatchObject({ kind: "question" });
    expect(showingOf(chat, question("2026-03-17T19:00:00.000Z"), 1)).toMatchObject({
      kind: "question",
    });
  });

  it("names no request and none pending while nothing is", () => {
    expect(showingOf(chat, null, 0)).toEqual({ ...chat, requestId: null, count: 0 });
  });
});

describe("approvalToAccept", () => {
  const asked = { ...chat, requestId: "r-command" };

  it("is the approval on screen in this chat, while its provider can hear the answer", () => {
    const shown = approval("command");
    expect(approvalToAccept(asked, chat, shown)).toBe(shown);
  });

  it("is none for a request the panel no longer shows, or shows in another chat", () => {
    expect(approvalToAccept(asked, chat, null)).toBeUndefined();
    expect(approvalToAccept(asked, chat, approval("file-change"))).toBeUndefined();
    expect(approvalToAccept(asked, { ...chat, thread: "t2" }, approval("command"))).toBeUndefined();
    expect(
      approvalToAccept(asked, { ...chat, workspaceId: "w2" }, approval("command")),
    ).toBeUndefined();
  });

  it("is none for a question, an app's request for access, or an approval whose run is gone", () => {
    const requestId = RuntimeRequestId.make(asked.requestId);
    const shownQuestion = { ...question("2026-03-17T19:00:00.000Z"), requestId };
    expect(approvalToAccept(asked, chat, shownQuestion)).toBeUndefined();
    expect(
      approvalToAccept(asked, chat, approval("mcp-elicitation", { requestId })),
    ).toBeUndefined();
    const gone = approval("command", { responseCapability: "not_resumable" });
    expect(approvalToAccept(asked, chat, gone)).toBeUndefined();
  });
});

describe("readApprove", () => {
  it("takes an approve whole, and nothing else of it", () => {
    expect(readApprove({ ...chat, requestId: "r1", extra: 1 })).toEqual({
      ...chat,
      requestId: "r1",
    });
  });

  it.each([
    ["no request", { ...chat }],
    ["an empty request", { ...chat, requestId: "" }],
    ["no thread", { workspaceId: "w1", requestId: "r1" }],
    ["no workspace", { thread: "t1", requestId: "r1" }],
    ["not an object", "r1"],
    ["null", null],
  ])("is nothing for %s", (_, told) => {
    expect(readApprove(told)).toBeUndefined();
  });
});

// The compact view's messages, as the shim relays them (spin's dashboard/src/agents/
// bridge-protocol.ts, shapes mirrored without their `t`): window.spinboxShowing is
// spin-agent-showing, window.spinboxAnswered spin-agent-answered, and the page's
// spin-agent-approve arrives as a "spinbox:approve" event with the request as its detail.
import { CommandId, type ProviderRequestKind, type RuntimeRequestId } from "@t3tools/contracts";

import type { PendingApproval, PendingUserInput } from "../session-logic";

/**
 * What a pending request asks of the person, as the page acts on it. The view names only the two
 * it draws: a secret and a link are cards in the chat's timeline, which the page opens for them.
 */
export type SpinboxRequestKind = "approval" | "question" | "secret" | "link";

/** Which chat the view shows: the workspace, as the page names it, and T3's thread. */
export interface SpinboxChat {
  readonly workspaceId: string;
  readonly thread: string;
}

/** spin-agent-showing: the thread's oldest pending request and how many it has, or none. */
export type SpinboxShowing =
  | (SpinboxChat & { readonly requestId: null; readonly count: 0 })
  | (SpinboxChat & {
      readonly requestId: string;
      readonly kind: SpinboxRequestKind;
      readonly count: number;
    });

/** spin-agent-approve: the page's word to accept the request a showing named. */
export interface SpinboxApprove extends SpinboxChat {
  readonly requestId: string;
}

declare global {
  interface Window {
    spinboxShowing?: (showing: SpinboxShowing) => void;
    spinboxAnswered?: (requestId: string, error?: string) => void;
  }
}

export type ShownRequest = PendingApproval | PendingUserInput;

/** The thread's oldest pending request: the older of T3's two heads, each list oldest first. */
export function oldestRequest(
  approval: PendingApproval | null,
  question: PendingUserInput | null,
): ShownRequest | null {
  if (approval === null) return question;
  return question === null || approval.createdAt <= question.createdAt ? approval : question;
}

// What `a` accepts as it stands. An app asking for access (mcp-elicitation) is answered in the
// panel, with T3's own choices for it.
const APPROVALS: ReadonlySet<ProviderRequestKind> = new Set([
  "command",
  "file-read",
  "file-change",
  "permission",
]);

function kindOf(request: ShownRequest): SpinboxRequestKind {
  return "requestKind" in request && APPROVALS.has(request.requestKind) ? "approval" : "question";
}

export function showingOf(
  chat: SpinboxChat,
  shown: ShownRequest | null,
  count: number,
): SpinboxShowing {
  return shown === null
    ? { ...chat, requestId: null, count: 0 }
    : { ...chat, requestId: shown.requestId, kind: kindOf(shown), count };
}

const text = (v: unknown): v is string => typeof v === "string" && v !== "";

/** The page's approve as the shim hands it over, whole, or undefined: another origin's word. */
export function readApprove(told: unknown): SpinboxApprove | undefined {
  if (typeof told !== "object" || told === null) return undefined;
  const r = told as Record<string, unknown>;
  if (!text(r.workspaceId) || !text(r.thread) || !text(r.requestId)) return undefined;
  return { workspaceId: r.workspaceId, thread: r.thread, requestId: r.requestId };
}

/**
 * The approval an approve accepts: the request on screen in this chat, of a kind `a` accepts, that
 * its provider can still hear. A request that left the panel since the page saw it, a question,
 * or one whose run is gone is never answered unseen.
 */
export function approvalToAccept(
  asked: SpinboxApprove,
  chat: SpinboxChat,
  shown: ShownRequest | null,
): PendingApproval | undefined {
  if (asked.workspaceId !== chat.workspaceId || asked.thread !== chat.thread) return undefined;
  if (shown === null || shown.requestId !== asked.requestId || !("requestKind" in shown)) {
    return undefined;
  }
  return kindOf(shown) === "approval" && shown.responseCapability === "live" ? shown : undefined;
}

/** One command per request: T3 replays a command id it has committed, so `a` twice accepts once. */
export const acceptCommandId = (requestId: RuntimeRequestId): CommandId =>
  CommandId.make(`spin-respond:${requestId}:accept`);

// An Enter pressed before the workspace's T3 has said what this client may do in it: the page has just
// loaded, or the workspace just opened. T3's composer lets go of it with no word, and the text stays.
import { useAtomValue } from "@effect/atom-react";
import { sessionDeniesScope } from "@t3tools/client-runtime/state/session";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg, useMessages } from "gt-react";
import { useEffect, useState } from "react";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { useStableCallback } from "../hooks/useStableCallback";
import { environmentSession, sessionHasScope } from "../state/session";

/** What a person whom a workspace lets read, and no more, is told of their message. */
export const onlyReads = msg("You may read this workspace's threads, and not write in them.");
/** And of one whose workspace never said. */
export const neverSaid = msg("Its workspace did not answer in time. Send it again.");
/** How long a message waits for that. */
export const answersWithin = 30_000;

/**
 * useEarlySend keeps the message of composer target that was sent too early, and has it sent once: when
 * the environment's T3 lets this client write and the composer is blocked by nothing else. One whose text
 * changes meanwhile is the person's again, as where T3 waits for an image.
 */
export function useEarlySend(
  environmentId: EnvironmentId,
  target: string,
  text: string,
  blocked: boolean,
): { readonly held: boolean; readonly hold: (send: () => void) => void } {
  const m = useMessages();
  const session = useAtomValue(environmentSession.sessionStateAtom(environmentId));
  const denied = sessionDeniesScope(session, AuthOrchestrationOperateScope);
  const ready = !blocked && sessionHasScope(session, AuthOrchestrationOperateScope);
  const [early, setEarly] = useState<{
    readonly target: string;
    readonly text: string;
    readonly send: () => void;
  } | null>(null);
  if (early !== null && (early.target !== target || early.text !== text)) setEarly(null);
  const refuse = useStableCallback((why: typeof onlyReads | typeof neverSaid) => {
    setEarly(null);
    toastManager.add(
      stackedThreadToast({ type: "error", title: m(msg("Message not sent")), description: m(why) }),
    );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sends what the person sent, or says why not, once the server has answered
  useEffect(() => {
    if (early === null) return;
    if (denied) return refuse(onlyReads);
    if (!ready) return;
    let goes = true;
    // After the composer's later effects have synced its draft refs to this render.
    queueMicrotask(() => {
      if (!goes) return;
      setEarly(null);
      early.send();
    });
    return () => void (goes = false);
  }, [early, denied, ready, refuse]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the message's own deadline
  useEffect(() => {
    if (early === null) return;
    const late = setTimeout(() => refuse(neverSaid), answersWithin);
    return () => clearTimeout(late);
  }, [early, refuse]);
  return { held: early !== null, hold: (send) => setEarly({ target, text, send }) };
}

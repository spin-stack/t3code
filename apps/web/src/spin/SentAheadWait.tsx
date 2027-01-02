// What stands under a message sent before its workspace runs (spin/draftWorkspace).
import { formatWholeSecondsDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { useMessages } from "gt-react";
import { useEffect } from "react";

import { announce, cancelAnnouncement } from "../lib/announce";
import { tickTextContent } from "../lib/tickTextContent";
import type { SentAhead } from "./draftWorkspace";

const spoken = "spinbox-sent-ahead";

/** What the message waits for and for how long, the first said aloud as it changes. */
export function SentAheadWait({ message, waitsFor }: SentAhead) {
  const m = useMessages();
  const since = Date.parse(message.createdAt);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- speaks each step once, in the app's own live region, which the seconds are not in
  useEffect(() => {
    announce(waitsFor, spoken);
    return () => cancelAnnouncement(spoken);
  }, [waitsFor]);
  return (
    <div className="chat-content-lane">
      <p className="px-1 pt-1 text-sm leading-relaxed text-muted-foreground tabular-nums">
        {waitsFor},{" "}
        <span ref={tickTextContent((now) => formatWholeSecondsDuration(now - since, m), true)} />
      </p>
    </div>
  );
}

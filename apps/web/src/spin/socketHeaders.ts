// Framed by Spinbox's dashboard, a workspace's server is reached over the person's own SSH session,
// where a WebSocket carries headers as a browser's does not: window.spinboxSocketHeaders says which do
// (spin's dashboard/src/agents/shim.ts). The client proves itself there in the upgrade's headers, as on
// any request, and waits for no ticket first. Anywhere else it takes a ticket, as T3 does.
import * as Layer from "effect/Layer";
import * as Socket from "effect/socket/Socket";

declare global {
  interface Window {
    spinboxSocketHeaders?: (url: string) => boolean;
  }
}

export const carriesSocketHeaders = (wsBaseUrl: string): boolean =>
  window.spinboxSocketHeaders?.(wsBaseUrl) === true;

/** The page's WebSocket, handed headers where carriesSocketHeaders says it takes them. */
export const layerWebSocketConstructor = Layer.succeed(Socket.WebSocketConstructor)(
  (url, options) => new globalThis.WebSocket(url, options as string | Array<string> | undefined),
);

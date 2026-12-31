import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Socket from "effect/socket/Socket";
import { vi } from "vite-plus/test";

import * as Story from "../../../../packages/client-runtime/testkit/story/Story";
import { carriesSocketHeaders, layerWebSocketConstructor } from "./socketHeaders";

const { Auth, Connection } = Story;
const TICKET = "/api/auth/websocket-ticket/rpc";

const workspace = Story.Host.define("env-w1", {
  label: "w1",
  httpBaseUrl: "https://w1.spinbox.invalid",
  dpopEnabled: true,
});

const pairedIn = (window: object) => {
  vi.stubGlobal("window", window);
  return Story.make({
    name: "a workspace's socket",
    connection: { directDpopWebSocketHeaders: carriesSocketHeaders },
    hosts: [workspace],
  });
};

const paired = [
  Story.Client.pair(workspace),
  Story.Client.awaitConnected(workspace, { minGeneration: 1 }),
];
const dropped = [Story.Host.dropSockets(workspace, { code: 1012 }), Story.advance("10 seconds")];

/** A page or a server that takes no headers on an upgrade: the socket fails, and says no more. */
const refuseHeaders = Story.do("refuse a socket with headers", (state) => {
  const host = state.host(workspace);
  const open = host.openSocket;
  vi.spyOn(host, "openSocket").mockImplementation((url, headers) => {
    host.endpointBehavior().failSocketOpen = headers !== undefined;
    return open(url, headers);
  });
});

describe("a workspace's socket", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.effect("carries its token in a header, with no ticket, where the page says it does", () =>
    pairedIn({ spinboxSocketHeaders: (url: string) => url === "wss://w1.spinbox.invalid/" })(
      ...paired,
      Connection.expectTransport(workspace, { httpRequests: { pathname: TICKET, count: 0 } }),
      Story.do("read the upgrade", (state) => {
        const socket = state.host(workspace).sockets[0]!;
        const proof = state.dpopSigner.proofs.at(-1)!;
        expect(proof).toMatchObject({ method: "GET", url: "https://w1.spinbox.invalid/ws" });
        expect(socket.headers).toEqual({
          authorization: `DPoP ${proof.accessToken}`,
          dpop: proof.proof,
        });
        expect(socket.url).not.toContain(proof.accessToken);
      }),
    ),
  );

  it.effect("takes a ticket where the page says nothing of headers", () =>
    pairedIn({})(
      ...paired,
      Connection.expectTransport(workspace, { httpRequests: { pathname: TICKET, count: 1 } }),
      Story.do("read the upgrade", (state) => {
        expect(state.host(workspace).sockets[0]!.headers).toBeUndefined();
      }),
    ),
  );

  it.effect("takes a ticket after headers failed, and says why the server refuses one", () =>
    pairedIn({ spinboxSocketHeaders: () => true })(
      ...paired,
      refuseHeaders,
      ...dropped,
      Story.Client.awaitConnected(workspace, { minGeneration: 2 }),
      Connection.expectTransport(workspace, { httpRequests: { pathname: TICKET, count: 1 } }),
      Auth.setHostFault(workspace, {
        wsTicket: { status: 401, credentialFailureReason: "session_revoked" },
      }),
      ...dropped,
      Story.Client.awaitPhase(workspace, "blocked"),
      Connection.expectState(workspace, {
        phase: "blocked",
        failure: { reason: "authentication", failureCause: "session_revoked" },
      }),
    ),
  );

  it.effect("is the page's WebSocket, handed the headers", () =>
    Effect.gen(function* () {
      const opened = vi.fn(function () {});
      vi.stubGlobal("WebSocket", opened);
      const open = yield* Socket.WebSocketConstructor;
      const headers = { authorization: "DPoP token" };
      open("wss://w1.spinbox.invalid/ws", { headers });
      expect(opened).toHaveBeenCalledWith("wss://w1.spinbox.invalid/ws", { headers });
    }).pipe(Effect.provide(layerWebSocketConstructor)),
  );
});

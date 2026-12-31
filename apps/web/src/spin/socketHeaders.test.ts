import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Logger from "effect/Logger";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Socket from "effect/socket/Socket";
import { vi } from "vite-plus/test";

import * as ConnectionDriver from "../../../../packages/client-runtime/src/connection/driver";
import { describeOutdatedHost } from "../../../../packages/client-runtime/src/connection/outdatedHostUpdate";
import { connectionRoutes } from "../../../../packages/client-runtime/src/connection/routes";
import { RpcSessionFactory } from "../../../../packages/client-runtime/src/rpc/session";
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

const headersSent = Story.do("read the last upgrade", (state) => {
  expect(state.host(workspace).sockets.at(-1)!.headers).toBeDefined();
});
const tickets = (count: number) =>
  Connection.expectTransport(workspace, { httpRequests: { pathname: TICKET, count } });

/** Fails each socket opened with headers: the server refused it with status, or answered nothing. */
const failHeaders = (status?: number) =>
  Story.do("fail a socket with headers", (state) => {
    const host = state.host(workspace);
    const open = host.openSocket;
    vi.spyOn(host, "openSocket").mockImplementation((url, headers) => {
      host.endpointBehavior().failSocketOpen = headers !== undefined;
      const socket = open(url, headers);
      const listen = socket.addEventListener.bind(socket);
      socket.addEventListener = (type, listener) =>
        listen(type, (event) =>
          listener(
            type === "error" && status ? Object.assign({ error: { status } }, event) : event,
          ),
        );
      return socket;
    });
  });
const takeHeaders = Story.do("take a socket with headers", (state) => {
  vi.mocked(state.host(workspace).openSocket).mockRestore();
  state.host(workspace).endpointBehavior().failSocketOpen = false;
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

  it.effect("opens with tickets once its headers were refused, and warns of it once", () => {
    const warned: Array<unknown> = [];
    const log = Logger.make(({ logLevel, message }) => {
      if (logLevel === "Warn") warned.push(message);
    });
    return pairedIn({ spinboxSocketHeaders: () => true })(
      ...paired,
      failHeaders(401),
      ...dropped,
      Story.Client.awaitConnected(workspace, { minGeneration: 2 }),
      tickets(1),
      ...dropped,
      Story.Client.awaitConnected(workspace, { minGeneration: 3 }),
      tickets(2),
      Story.do("count the sockets opened with headers", (state) => {
        const { sockets } = state.host(workspace);
        expect(sockets.map(({ headers }) => headers !== undefined)).toEqual([
          true, // paired
          true, // refused
          false,
          false,
        ]);
        expect(warned).toHaveLength(1);
      }),
      Auth.setHostFault(workspace, {
        wsTicket: { status: 401, credentialFailureReason: "session_revoked" },
      }),
      ...dropped,
      Story.Client.awaitPhase(workspace, "blocked"),
      Connection.expectState(workspace, {
        phase: "blocked",
        failure: { reason: "authentication", failureCause: "session_revoked" },
      }),
    ).pipe(Effect.provide(Logger.layer([log])));
  });

  it.effect(
    "keeps its headers, and asks for no ticket, where the server could not be reached",
    () =>
      pairedIn({ spinboxSocketHeaders: () => true })(
        ...paired,
        failHeaders(),
        ...dropped,
        Story.Client.awaitPhase(workspace, "backoff"),
        takeHeaders,
        Story.advance("30 seconds"),
        Story.Client.awaitConnected(workspace, { minGeneration: 2 }),
        headersSent,
        tickets(0),
      ),
  );

  it.effect("keeps its headers where it was the token the server refused", () =>
    pairedIn({ spinboxSocketHeaders: () => true })(
      ...paired,
      failHeaders(401),
      Auth.setHostFault(workspace, { wsTicket: { status: 401, once: true } }),
      ...dropped,
      Story.Client.awaitConnected(workspace, { minGeneration: 2 }),
      tickets(2), // the refused token's, and the renewed one's
      takeHeaders,
      ...dropped,
      Story.Client.awaitConnected(workspace, { minGeneration: 3 }),
      headersSent,
      tickets(2),
    ),
  );

  // Neither opens the session a refusal of the headers would fall back from.
  it.effect("has a route's check and an outdated host's update take a ticket", () =>
    pairedIn({ spinboxSocketHeaders: () => true })(
      ...paired,
      tickets(0),
      Story.do("reach the host to update it", (state) =>
        describeOutdatedHost(workspace.environmentId).pipe(
          Effect.asVoid,
          Effect.provide(state.runtimeContext()),
        ),
      ),
      tickets(1),
      Story.do("check the route", (state) =>
        Effect.gen(function* () {
          const entries = yield* SubscriptionRef.get(state.registry().entries);
          const entry = entries.get(workspace.environmentId)!;
          const driver = yield* ConnectionDriver.make;
          expect(yield* driver.preflight(entry, connectionRoutes(entry)[0]!)).toBe("ready");
        }).pipe(
          Effect.provideService(RpcSessionFactory, {
            connect: () => Effect.die("a check opens no session"),
          }),
          Effect.provide(state.runtimeContext()),
        ),
      ),
      tickets(2),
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

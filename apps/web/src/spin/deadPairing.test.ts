// A pairing this client saved can be one the workspace's T3 no longer takes: its token ran out, its
// session was revoked, or the agent's home was made again and the server is another one. Opening the
// workspace pairs it again then, with nothing for the person to do, and never for a server that only
// could not be reached.
import { afterEach, describe, expect, it } from "@effect/vitest";
import {
  ConnectionOnboarding,
  connectionRoutes,
  routeHttpBaseUrl,
} from "@t3tools/client-runtime/connection";
import { createEnvironmentCatalogAtoms } from "@t3tools/client-runtime/state/connections";
import {
  createRuntimeCommand,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";

import {
  type ClientStoryState,
  makeAtomRuntime,
} from "../../../../packages/client-runtime/testkit/story/Runner";
import * as Story from "../../../../packages/client-runtime/testkit/story/Story";
import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import {
  connectAgain,
  connectNow,
  createSpinboxOpener,
  hasUnsentWords,
  pairingAnswer,
} from "./environments";
import { carriesSocketHeaders } from "./socketHeaders";

const { Auth, Client, Connection, Host } = Story;

type Landing = Parameters<ReturnType<typeof createSpinboxOpener>>[1];
const CHAT: Landing = { to: "chat", threadId: "t1" };

const address = "https://w1.spinbox.invalid";
const workspace = Story.Host.define("env-w1", {
  label: "w1",
  httpBaseUrl: address,
  dpopEnabled: true,
});

/** Another workspace of the person's. */
const other = Story.Host.define("env-w2", {
  label: "w2",
  httpBaseUrl: "https://w2.spinbox.invalid",
  dpopEnabled: true,
});

/** An address of the person's own, which no workspace has. */
const elsewhere = Story.Host.define("env-elsewhere", { httpBaseUrl: "https://dev.example.com" });

/** The page framing the client: one workspace, in state, whose T3 it last heard named told. */
function framedBy(told = "env-w1", state = "ready") {
  let codes = 0;
  const window = Object.assign(new EventTarget(), {
    spinboxEnvironments: [
      {
        workspaceId: "w1",
        environmentId: told,
        label: "dev",
        state,
        httpBaseUrl: address,
        wsBaseUrl: "wss://w1.spinbox.invalid",
        dir: "/workspace/dev",
      },
    ],
    spinboxPair: vi.fn(async (_: string) => `${address}/pair#token=code-${++codes}`),
    spinboxOpened: vi.fn<(workspaceId: string, error?: string) => void>(),
    spinboxSocketHeaders: () => true,
  });
  vi.stubGlobal("window", window);
  return window;
}

/** The connection as the client makes it where Spinbox frames it (connection/runtime.ts). */
const connection = { directDpopWebSocketHeaders: carriesSocketHeaders, learnsRoutes: false };

const story = Story.make({
  name: "a pairing the workspace's T3 no longer takes",
  connection,
  hosts: [workspace, other, elsewhere],
});

const paired = [Client.pair(workspace), Client.awaitConnected(workspace)];
const otherPaired = [Client.pair(other), Client.awaitConnected(other)];

/** The saved token is past its time: the next connection renews it at /oauth/token. */
const ranOut = Auth.seedDirectDpop(workspace, { accessToken: "ran-out", expiresInMs: 0 });

/**
 * The server ends the session this client was given: its token is refused from here on, by the
 * socket's upgrade and by the ticket asked for after it. every: and so is each session after it.
 */
const revoked = (every = false) =>
  Story.do("revoke the session", (state) => {
    const host = state.host(workspace);
    const dead = [...state.storage.credentials.values()].flatMap((saved) =>
      saved._tag === "DpopConnectionCredential" ? [`DPoP ${saved.accessToken}`] : [],
    );
    const isDead = (authorization: string | null | undefined) =>
      typeof authorization === "string" && (every || dead.includes(authorization));
    const open = host.openSocket;
    vi.spyOn(host, "openSocket").mockImplementation((url, headers) => {
      const refuses = isDead(headers?.authorization);
      host.endpointBehavior().failSocketOpen = refuses;
      const socket = open(url, headers);
      host.endpointBehavior().failSocketOpen = false;
      const listen = socket.addEventListener.bind(socket);
      socket.addEventListener = (type, listener) =>
        listen(type, (event) =>
          listener(
            type === "error" && refuses ? Object.assign({ error: { status: 401 } }, event) : event,
          ),
        );
      return socket;
    });
    host.setHttpHandler("/api/auth/websocket-ticket/rpc", ({ headers }) =>
      Effect.succeed(
        isDead(headers.get("authorization"))
          ? Response.json(
              {
                _tag: "EnvironmentAuthInvalidError",
                code: "auth_invalid",
                reason: "invalid_credential",
                credentialFailureReason: "session_revoked",
                traceId: "trace-revoked",
              },
              { status: 401 },
            )
          : Response.json({ ticket: "ticket", expiresAt: "2100-01-01T00:00:00.000Z" }),
      ),
    );
  });

/** What the client itself makes of the refusal: it stops there, and tries no more by itself. */
const refused = Client.awaitPhase(
  workspace,
  "blocked",
  (state) => state.lastFailure?.reason === "authentication",
);

/** Opens the workspace as the client does (useOpenSpinboxEnvironment), over this story's client. */
const opens = (
  landing: Landing,
  landed: Array<[string, Landing["to"]]> = [],
  ended = (_opened: Awaited<ReturnType<ReturnType<typeof createSpinboxOpener>>>) => {},
) =>
  Story.do(`open the workspace, landing ${landing.to}`, (state) =>
    Effect.gen(function* () {
      const registry = state.atomRegistry;
      const runtime = yield* makeAtomRuntime(state);
      const catalog = createEnvironmentCatalogAtoms(runtime);
      const connect = createRuntimeCommand(runtime, {
        label: "connect-pairing",
        execute: (input: ConnectionOnboarding.PairingConnectionInput) =>
          ConnectionOnboarding.ConnectionOnboarding.pipe(
            Effect.flatMap((onboarding) => onboarding.registerPairing(input)),
          ),
      });
      const open = createSpinboxOpener({
        catalog: () =>
          vi.waitUntil(() => {
            const saved = registry.get(catalog.catalogValueAtom);
            return saved.isReady && saved;
          }),
        connect: async (input) => {
          const pairing = await runAtomCommand(registry, connect, input, { reportFailure: false });
          if (pairing._tag === "Failure") throw squashAtomCommandFailure(pairing);
          return pairing.value;
        },
        land: async (opened, at) => {
          landed.push([opened.environmentId, at.to]);
        },
        connectNow: (environmentId) =>
          connectNow(registry, catalog.stateAtom(environmentId), () =>
            runAtomCommand(registry, catalog.retryNow, environmentId),
          ),
        answer: (environmentId, withinMs) =>
          pairingAnswer(registry, catalog.stateAtom(environmentId), withinMs),
        onScreen: (environmentId) => landed.at(-1)?.[0] === environmentId,
        forget: (environmentId, routeId) =>
          runAtomCommand(registry, catalog.removeRoute, { environmentId, routeId }),
      });
      void open("w1", landing).then(ended);
    }),
  );

/** Waits for what the page framing the client was asked and told. */
const page = (label: string, check: () => void) =>
  Story.do(label, () => Effect.promise(() => vi.waitFor(check)));

const connected = (id: string) =>
  Story.do(`${id} is connected`, (state) =>
    state.awaitState(EnvironmentId.make(id), ({ phase }) => phase === "connected"),
  );

const onlySaved = (id: string) =>
  Story.do(`${id} is all this client has saved`, (state) =>
    SubscriptionRef.changes(state.registry().entries).pipe(
      Stream.filter((saved) => [...saved.keys()].join() === id),
      Stream.runHead,
    ),
  );

/** Why a workspace that answers with the id of another one is not opened. */
const REFUSED =
  "This workspace answers as the same agent environment as another workspace already open in this browser.";

/** The other workspace's server says it is also at this one's address. */
const reportsAddress = Connection.pushDiscovery(other, {
  directEndpoints: [{ kind: "tailnet", httpBaseUrl: address }],
});

/** Each environment this client has saved, with the addresses it has for it. */
const addressesSaved = (state: ClientStoryState) =>
  Effect.map(SubscriptionRef.get(state.registry().entries), (saved) =>
    Object.fromEntries(
      [...saved].map(([id, entry]) => [id, connectionRoutes(entry).map(routeHttpBaseUrl)]),
    ),
  );

/** Counts what the client asks of the workspace's server from here on, attempt by attempt. */
const counted = () => {
  let asked = () => 0;
  let before = 0;
  const count = () => asked() - before;
  return {
    count,
    from: Story.do("count its attempts", (state) => {
      asked = () =>
        state
          .host(workspace)
          .httpRequests.filter((r) => r.pathname === "/.well-known/t3/environment").length;
      before = asked();
    }),
    is: (times: number) => page(`it tried ${times} times`, () => expect(count()).toBe(times)),
    isOver: (times: number) =>
      page(`it tried more than ${times} times`, () => expect(count()).toBeGreaterThan(times)),
  };
};

/** Five minutes, in which a client that cannot reach its server tries again and again. */
const fiveMinutes = Array.from({ length: 300 }, () => Story.advance("1 second"));

describe("opening a workspace whose T3 no longer takes the saved pairing", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.effect.each([
    [
      "the renewal of its token, which ran out",
      [ranOut, Auth.setHostFault(workspace, { tokenExchange: { status: 401, once: true } })],
    ],
    ["the socket's upgrade, and then its ticket: a session revoked", [revoked()]],
  ] as const)("pairs it again where the server refuses %s", ([, refusal]) => {
    const window = framedBy();
    const landed: Array<[string, Landing["to"]]> = [];
    return story(
      ...paired,
      ...refusal,
      Client.restart(),
      refused,
      opens(CHAT, landed),
      page("the page was asked", () => {
        expect(window.spinboxPair.mock.calls).toEqual([["w1"]]);
      }),
      connected("env-w1"),
      onlySaved("env-w1"),
      Story.do("the chats and drafts kept for it are still its own", (state) => {
        expect(state.storage.ownedDataCleared).toEqual([]);
      }),
      page("where it landed, and what the page was told", () => {
        expect(landed).toEqual([["env-w1", "chat"]]);
        expect(window.spinboxOpened.mock.calls.at(-1)).toEqual(["w1"]);
      }),
    );
  });

  // The agent's home was made again: another T3 answers at the workspace's address. The page knows
  // its id once the workspace has said it, which may be after this opening.
  it.effect.each([
    ["does not know its id", ""],
    ["still tells the id it had", "env-w1"],
    ["tells its new id", "env-new"],
  ] as const)("pairs the server a home made again has, where the page %s", ([, told]) => {
    const window = framedBy(told);
    const landed: Array<[string, Landing["to"]]> = [];
    return story(
      ...paired,
      Auth.setIdentity(workspace, "env-new"),
      Client.restart(),
      Client.awaitPhase(workspace, "blocked"),
      opens(CHAT, landed),
      page("the page was asked", () => {
        expect(window.spinboxPair.mock.calls).toEqual([["w1"]]);
      }),
      connected("env-new"),
      onlySaved("env-new"),
      page("where it landed, and what the page was told", () => {
        expect(landed.at(-1)).toEqual(["env-new", "chat"]);
        expect(window.spinboxOpened.mock.calls.at(-1)).toEqual(["w1"]);
      }),
    );
  });
});

// The page carries nothing to a workspace nobody has opened, so each attempt at its connection is given
// up and the client waits longer after each, up to five minutes. The person opening it waits for none.
describe("opening a workspace whose connection waits to try again", () => {
  afterEach(() => vi.unstubAllGlobals());
  const shown: Landing = { to: "shown", environmentId: workspace.environmentId };

  const holds = (httpSilent: boolean) =>
    Story.do(`the page ${httpSilent ? "holds" : "carries"} what it is asked`, (state) => {
      state.host(workspace).endpointBehavior().httpSilent = httpSilent;
    });
  /** Time passes until the client is at phase, with minutes of its longest waits behind it. */
  const until = (phase: "connecting" | "backoff") =>
    Story.do(`until ${phase}`, (state) =>
      Effect.gen(function* () {
        const now = yield* Effect.clockWith((clock) => clock.currentTimeMillis);
        const at = yield* state.currentState(workspace.environmentId);
        const long = (at?.retryAt ?? 0) - now > 60_000;
        if (at?.phase === phase && (phase === "connecting" || long)) return true;
        yield* TestClock.adjust("1 second");
        return false;
      }).pipe(Effect.repeat({ until: (there) => there }), Effect.asVoid),
    );
  const heldLong = [...paired, holds(true), Client.restart(), ...fiveMinutes, ...fiveMinutes];

  // No time passes between the opening and the connection: the story's clock moves by its steps alone.
  it.effect.each([
    ["one of its chats, by the page", CHAT],
    ["a new chat, by the page or the command palette", { to: "new" }],
    ["it, to send a draft there", { to: "here" }],
  ] as const)("connects at once for %s", ([, landing]) => {
    const window = framedBy();
    return story(
      ...heldLong,
      until("backoff"),
      holds(false),
      opens(landing),
      connected("env-w1"),
      Story.do("with the pairing it had", () => {
        expect(window.spinboxPair).not.toHaveBeenCalled();
      }),
    );
  });

  // Its requests are given up after 10 seconds, and nothing answered them until then.
  it.effect("leaves an attempt under way to end, and tries again at once if it is given up", () => {
    const window = framedBy();
    const tried = counted();
    const seconds = (n: number) => Array.from({ length: n }, () => Story.advance("1 second"));
    return story(
      ...heldLong,
      until("connecting"),
      tried.from,
      opens(CHAT),
      page("it is open", () => expect(window.spinboxOpened).toHaveBeenCalled()),
      Story.settle(),
      tried.is(0),
      ...seconds(11),
      holds(false),
      ...seconds(4),
      connected("env-w1"),
    );
  });

  it.effect(
    "does not ask one that refused the pairing again: the page is asked for another",
    () => {
      const window = framedBy();
      const answered = Promise.withResolvers<string>();
      window.spinboxPair.mockReturnValue(answered.promise);
      const tried = counted();
      return story(
        ...paired,
        ranOut,
        Auth.setHostFault(workspace, { tokenExchange: { status: 401 } }),
        Client.restart(),
        refused,
        tried.from,
        opens(CHAT),
        page("the page was asked", () => expect(window.spinboxPair).toHaveBeenCalledTimes(1)),
        Story.settle(),
        tried.is(0),
        // Else the next story's opening would wait on this one's.
      ).pipe(Effect.ensuring(Effect.sync(() => answered.reject(new Error("It could not wake.")))));
    },
  );

  it.effect("tries at once for each opening, and no sooner for the chat on screen", () => {
    framedBy();
    const landed: Array<[string, Landing["to"]]> = [];
    const tried = counted();
    return story(
      ...heldLong,
      until("backoff"),
      holds(false),
      Story.do("the server cannot be reached", (state) => {
        state.host(workspace).endpointBehavior().httpNetworkError = true;
      }),
      tried.from,
      opens(shown, landed),
      page("the chat on screen is looked at", () => expect(landed).toHaveLength(1)),
      Story.settle(),
      tried.is(0),
      opens(CHAT),
      tried.is(1),
      Story.settle(),
      tried.is(1),
      opens(CHAT),
      tried.is(2),
      // Its waits start over: the one it was in was of minutes.
      Story.advance("5 seconds"),
      Story.settle(),
      tried.isOver(2),
    );
  });
});

// The page carries the connection over a session it has to the workspace. As that ends the connection
// is lost with it, which may be seconds after the last loss, and the client's own waits grow with each.
describe("a workspace on screen whose session the page lost", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  // What the story's clock has moved by, which is not the one connectAgain reads.
  let passed = 0;
  const now = Date.now;
  const second = [
    Story.advance("1 second"),
    Story.do("a second", () => {
      passed += 1_000;
    }),
  ];
  const seconds = (n: number) => Array.from({ length: n }, () => second).flat();

  /** The workspace is on screen, and the client follows it as it does then (useConnectAgain). */
  const onScreen = ({ visibilityState = "visible", follows = true } = {}) => {
    const window = framedBy();
    vi.stubGlobal("document", { visibilityState });
    vi.spyOn(Date, "now").mockImplementation(() => now() + passed);
    const tried = counted();
    return {
      tried,
      shown: [
        ...paired,
        Story.do("it comes on screen", (state) =>
          Effect.gen(function* () {
            const catalog = createEnvironmentCatalogAtoms(yield* makeAtomRuntime(state));
            const { atomRegistry } = state;
            const connection = catalog.stateAtom(workspace.environmentId);
            if (follows) {
              connectAgain(atomRegistry, connection, "w1", () =>
                runAtomCommand(atomRegistry, catalog.retryNow, workspace.environmentId),
              );
            }
            const said = yield* Effect.promise(() =>
              pairingAnswer(atomRegistry, connection, 1_000),
            );
            expect(said).toBe("taken");
          }),
        ),
        tried.from,
      ],
      /** The page has a session to a workspace again, and says so. */
      opened: (workspaceId = "w1", asked = () => true) =>
        Story.do(`the page opened a session to ${workspaceId}`, () => {
          if (!asked()) return;
          window.dispatchEvent(new CustomEvent("spinbox:session", { detail: workspaceId }));
        }),
    };
  };
  const lost = [Host.dropSockets(workspace), Story.settle()];
  const server = (fault: { httpNetworkError?: boolean; httpSilent?: boolean }) =>
    Story.do(`the page carries as ${JSON.stringify(fault)}`, (state) => {
      Object.assign(state.host(workspace).endpointBehavior(), fault);
    });
  const waits = [Story.settle(), Client.awaitPhase(workspace, "backoff")];

  // No time passes but where the story says so.
  it.effect("is connected again at once, three times until a connection lasts", () => {
    const { opened, shown, tried } = onScreen();
    return story(
      ...shown,
      ...[1, 2, 3].flatMap((times) => [
        opened(),
        ...lost,
        tried.is(times),
        connected("env-w1"),
        ...seconds(29),
      ]),
      opened(),
      ...lost,
      ...waits,
      tried.is(3),
      ...seconds(1),
      connected("env-w1"),
      tried.is(4),
      ...seconds(30),
      ...lost,
      tried.is(5),
      connected("env-w1"),
    );
  });

  // Its session ends each time the client has connected, and the page has another as the client asks.
  it.effect.each([
    ["the page says each", true, 1],
    ["the page says each, some seconds apart", true, 3],
    ["the page says none", false, 1],
  ] as const)(
    "is tried a few times more than the client would where none of its sessions lasts: %s",
    ([, says, every]) => {
      const tenMinutes = (follows: boolean, over: (tries: number) => void) => {
        const { opened, shown, tried } = onScreen({ follows });
        let sessions = 0;
        const asked = () => says && tried.count() > sessions && (sessions = tried.count()) > 0;
        return story(
          ...shown,
          ...Array.from({ length: 600 / every }, () => [
            ...lost,
            opened("w1", asked),
            Story.settle(),
            ...seconds(every),
          ]).flat(),
          Story.do("it is counted", () => over(tried.count())),
        );
      };
      return Effect.gen(function* () {
        let own = 0;
        yield* tenMinutes(false, (tries) => (own = tries));
        yield* tenMinutes(true, (tries) => {
          expect(own).toBeGreaterThan(5);
          expect(tries).toBeLessThanOrEqual(own + (says ? 3 : 1));
        });
      });
    },
  );

  it.effect("is left as it is where the page opens another session beside the one it has", () => {
    const { opened, shown, tried } = onScreen();
    return story(
      ...shown,
      ...[1, 2, 3, 4].flatMap(() => [opened(), Story.settle(), ...seconds(1)]),
      connected("env-w1"),
      tried.is(0),
      ...lost,
      tried.is(1),
    );
  });

  it.effect("is tried once for each session, and then as the client would", () => {
    const { opened, shown, tried } = onScreen();
    return story(
      ...shown,
      ...lost,
      tried.is(1),
      connected("env-w1"),
      // Its server closes each connection, over the session there is.
      ...lost,
      tried.is(1),
      ...seconds(1),
      connected("env-w1"),
      tried.is(2),
      ...lost,
      ...seconds(1),
      ...waits,
      tried.is(2),
      opened(),
      tried.is(3),
      connected("env-w1"),
    );
  });

  it.effect("is tried at once as the page has a session again, minutes from the next try", () => {
    const { opened, shown } = onScreen();
    return story(
      ...shown,
      server({ httpNetworkError: true }),
      ...lost,
      ...fiveMinutes,
      server({ httpNetworkError: false }),
      opened("w2"),
      ...waits,
      opened(),
      connected("env-w1"),
    );
  });

  it.effect("is left to the try under way as the page opens a session for it", () => {
    const { opened, shown, tried } = onScreen();
    return story(
      ...shown,
      server({ httpSilent: true }),
      ...lost,
      opened(),
      ...seconds(9),
      tried.from,
      server({ httpSilent: false, httpNetworkError: true }),
      ...seconds(1),
      ...waits,
      tried.is(0),
    );
  });

  it.effect("is not tried where its server refused the pairing", () => {
    const { opened, shown, tried } = onScreen();
    return story(
      ...shown,
      revoked(true),
      ...lost,
      refused,
      tried.from,
      opened(),
      Story.settle(),
      refused,
      tried.is(0),
    );
  });

  it.effect("is left to the client's own tries in a hidden tab", () => {
    const { opened, shown, tried } = onScreen({ visibilityState: "hidden" });
    return story(
      ...shown,
      server({ httpNetworkError: true }),
      ...lost,
      tried.is(0),
      ...fiveMinutes,
      server({ httpNetworkError: false }),
      opened(),
      ...waits,
    );
  });
});

// The chat on screen has a workspace that went to sleep woken, a few times at most: one that never
// stays awake is not woken for ever. The person coming to it, or opening it, always wakes it.
describe("a chat on screen whose workspace sleeps", () => {
  afterEach(() => vi.unstubAllGlobals());
  const shown: Landing = { to: "shown", environmentId: workspace.environmentId };

  it.effect("has it woken three times by itself, and each time the person asks", () => {
    const window = framedBy("env-w1", "asleep");
    const woken = (times: number) =>
      page(`woken ${times} times`, () => {
        expect(window.spinboxPair).toHaveBeenCalledTimes(times);
        expect(window.spinboxOpened).toHaveBeenCalledTimes(times);
      });
    return story(
      ...paired,
      opens(shown),
      woken(1),
      opens(shown),
      woken(2),
      opens(shown),
      woken(3),
      opens(shown),
      opens(shown),
      ...fiveMinutes,
      woken(3),
      opens({ ...shown, came: true }),
      woken(4),
      opens(CHAT),
      woken(5),
      onlySaved("env-w1"),
    );
  });
});

// A chat's address names an environment. Where this client paired none under that id, the page's word
// alone says whose it is, and the workspace's server may answer another.
describe("a chat's address whose environment this client never paired", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.effect.each([
    ["stays where it is where the workspace answers another", "env-new", []],
    ["is the workspace's where it answers that id", "env-w1", ["env-w1"]],
  ] as const)("%s", ([, answers, landedIn]) => {
    const window = framedBy("env-w1");
    const landed: Array<[string, Landing["to"]]> = [];
    return story(
      Auth.setIdentity(workspace, answers),
      opens(
        { to: "shown", environmentId: workspace.environmentId, came: true, told: true },
        landed,
      ),
      page("the page is told it is open", () => {
        expect(window.spinboxOpened.mock.calls).toEqual([["w1"]]);
      }),
      connected(answers),
      Story.do("where it landed", () => {
        expect(landed.map(([id]) => id)).toEqual(landedIn);
      }),
    );
  });
});

describe("an environment also paired at another address", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.effect("goes on there once another server has the workspace's", () => {
    framedBy("env-new");
    return story(
      ...paired,
      Auth.setIdentity(elsewhere, "env-w1"),
      Client.registerBearer(workspace, {
        httpBaseUrl: "https://dev.example.com/",
        bearerToken: "elsewhere",
      }),
      Connection.reverseRoutes(workspace),
      Auth.setIdentity(workspace, "env-new"),
      Client.restart(),
      opens(CHAT),
      connected("env-new"),
      Client.awaitConnected(workspace),
      Story.do("only the workspace's address is taken from it", (state) =>
        Effect.map(addressesSaved(state), (saved) => {
          expect(saved).toEqual({
            "env-w1": ["https://dev.example.com/"],
            "env-new": ["https://w1.spinbox.invalid/"],
          });
          expect(state.storage.ownedDataCleared).toEqual([]);
          expect([...state.storage.credentials.values()]).toContainEqual(
            expect.objectContaining({ token: "elsewhere" }),
          );
        }),
      ),
    );
  });
});

// Opening a workspace that is asleep pairs it, whatever was saved: the same server, or a new one.
describe("opening a workspace that is asleep", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.effect.each([
    ["the server it had", "env-w1", "env-w1"],
    ["a new server, the page telling the id before", "env-new", "env-w1"],
    ["a new server, the page telling none", "env-new", ""],
    ["a new server, the page telling its id", "env-new", "env-new"],
  ] as const)("pairs it with %s", ([, answers, told]) => {
    const window = framedBy(told, "asleep");
    return story(
      ...paired,
      Auth.setIdentity(workspace, answers),
      Client.restart(),
      opens(CHAT),
      page("the page is told it is open", () => {
        expect(window.spinboxOpened.mock.calls).toEqual([["w1"]]);
      }),
      connected(answers),
      onlySaved(answers),
    );
  });
});

// What a workspace is saved as is its address: the id the page tells, or its server answers, can be
// the one another workspace was saved with, and never opens it as that one, or adds it to it.
describe("a workspace with the id another one is saved with", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.effect.each(["asleep", "ready"])(
    "is saved as its own where only the page says so: %s",
    (at) => {
      const window = framedBy("env-w2", at);
      const landed: Array<[string, Landing["to"]]> = [];
      return story(
        ...otherPaired,
        opens(CHAT, landed),
        page("the page is told it is open", () => {
          expect(window.spinboxOpened.mock.calls).toEqual([["w1"]]);
        }),
        connected("env-w1"),
        Story.do("each has its own address, and it landed in its own", (state) =>
          Effect.map(addressesSaved(state), (saved) => {
            expect(landed).toEqual([["env-w1", "chat"]]);
            expect(saved).toEqual({
              "env-w1": ["https://w1.spinbox.invalid/"],
              "env-w2": ["https://w2.spinbox.invalid/"],
            });
          }),
        ),
      );
    },
  );

  it.effect.each([
    ["never paired, asleep, told the other's id", [], "asleep", "env-w2"],
    ["never paired, asleep, told no id", [], "asleep", ""],
    ["never paired, asleep, told its own id", [], "asleep", "env-w1"],
    ["never paired, running, told the other's id", [], "ready", "env-w2"],
    ["paired before, asleep, told the other's id", paired, "asleep", "env-w2"],
    ["paired before, running, told the id it had", paired, "ready", "env-w1"],
  ] as const)("is refused where its server says so: %s", ([, before, at, told]) => {
    const window = framedBy(told, at);
    const landed: Array<[string, Landing["to"]]> = [];
    let addresses: unknown;
    let credentials: unknown;
    const codesSpent = (state: ClientStoryState) =>
      state.host(workspace).httpRequests.filter((r) => r.pathname === "/oauth/token").length;
    let spent = 0;
    return story(
      ...before,
      ...otherPaired,
      reportsAddress,
      ...fiveMinutes,
      Auth.setIdentity(workspace, "env-w2"),
      Client.restart(),
      Story.do("what is saved before", (state) =>
        Effect.map(addressesSaved(state), (saved) => {
          addresses = saved;
          credentials = [...state.storage.credentials];
          spent = codesSpent(state);
        }),
      ),
      opens(CHAT, landed),
      page("the page is told why", () => {
        expect(window.spinboxPair).toHaveBeenCalledTimes(1);
        expect(window.spinboxOpened.mock.calls.at(-1)).toEqual(["w1", REFUSED]);
      }),
      ...fiveMinutes,
      opens(CHAT, landed),
      page("and told so again, opening it again", () => {
        expect(window.spinboxPair).toHaveBeenCalledTimes(2);
        expect(window.spinboxOpened.mock.calls.at(-1)).toEqual(["w1", REFUSED]);
      }),
      Story.do("all that was saved is as it was, and no code of the page's was spent", (state) =>
        Effect.map(addressesSaved(state), (saved) => {
          expect(landed.map(([id]) => id)).not.toContain("env-w2");
          expect(saved).toEqual(addresses);
          expect(saved["env-w2"]).toEqual(["https://w2.spinbox.invalid/"]);
          expect([...state.storage.credentials]).toEqual(credentials);
          expect(state.storage.ownedDataCleared).toEqual([]);
          expect(codesSpent(state)).toBe(spent);
        }),
      ),
    );
  });
});

// An environment's addresses are the ones paired through the page: a server that says it is at
// another one, as T3 has them say, adds none.
describe("a server that says it is at another workspace's address", () => {
  afterEach(() => vi.unstubAllGlobals());

  const onlyItsOwn = (state: ClientStoryState) =>
    Effect.map(addressesSaved(state), (saved) => {
      expect(saved).toEqual({ "env-w2": ["https://w2.spinbox.invalid/"] });
    });

  it.effect.each(["asleep", "ready"])("adds it to none while that one is paired: %s", (at) => {
    const window = framedBy("env-w2", at);
    let reports = 0;
    const report = (state: ClientStoryState) =>
      state.host(other).pushServerConfig({
        version: 1,
        type: "discoveryUpdated",
        payload: {
          directEndpoints: [
            { kind: "tailnet", httpBaseUrl: address },
            { kind: "tailnet", httpBaseUrl: `https://r${++reports}.example.ts.net` },
          ],
        },
      });
    return story(
      ...otherPaired,
      Auth.setIdentity(workspace, "env-w2"),
      Story.do("it says so at each step of the pairing", (state) => {
        const host = state.host(workspace);
        window.spinboxPair.mockImplementation(async () => {
          report(state);
          return `${address}/pair#token=code`;
        });
        host.setHttpHandler("/.well-known/t3/environment", () => {
          report(state);
          // The client hears it before this answers.
          return Effect.yieldNow.pipe(
            Effect.repeat({ times: 100 }),
            Effect.map(() => Response.json(host.descriptor)),
          );
        });
      }),
      opens(CHAT),
      page("the page is told why", () => {
        expect(reports).toBeGreaterThan(1);
        expect(window.spinboxOpened.mock.calls).toEqual([["w1", REFUSED]]);
      }),
      ...fiveMinutes,
      Story.do("it has its own address, and the code was not spent", (state) => {
        expect(state.host(workspace).httpRequests.map((r) => r.pathname)).not.toContain(
          "/oauth/token",
        );
        return onlyItsOwn(state);
      }),
    );
  });

  it.effect("has it taken from what an earlier client saved", () => {
    const window = framedBy("env-w2");
    return story(
      ...otherPaired,
      Story.do("a client that learned addresses", (state) =>
        state.restart({ ...connection, learnsRoutes: true }),
      ),
      Client.awaitConnected(other),
      reportsAddress,
      Story.do("saved it", (state) =>
        SubscriptionRef.changes(state.registry().entries).pipe(
          Stream.filter((saved) => connectionRoutes(saved.get(other.environmentId)!).length === 2),
          Stream.runHead,
        ),
      ),
      Client.restart(),
      Client.awaitConnected(other),
      Story.do("it has its own address", onlyItsOwn),
      Auth.setIdentity(workspace, "env-w2"),
      opens(CHAT),
      page("the page is told why", () => {
        expect(window.spinboxOpened.mock.calls).toEqual([["w1", REFUSED]]);
      }),
      Story.do("it still has its own alone", onlyItsOwn),
    );
  });
});

describe("a pairing refused once the workspace is open", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.effect("is asked for again, the chat landed on meanwhile", () => {
    const window = framedBy();
    const landed: Array<[string, Landing["to"]]> = [];
    return story(
      ...paired,
      revoked(),
      Story.do("the server does not answer", (state) => {
        state.host(workspace).endpointBehavior().httpNetworkError = true;
      }),
      Client.restart(),
      opens(CHAT, landed),
      ...fiveMinutes,
      Story.do("it is open, with no pairing", (state) => {
        expect(landed).toEqual([["env-w1", "chat"]]);
        expect(window.spinboxOpened.mock.calls).toEqual([["w1"]]);
        expect(window.spinboxPair).not.toHaveBeenCalled();
        state.host(workspace).endpointBehavior().httpNetworkError = false;
      }),
      ...fiveMinutes,
      page("the page was asked", () => {
        expect(window.spinboxPair.mock.calls).toEqual([["w1"]]);
      }),
      connected("env-w1"),
      page("the page is told again, since it was asked again", () => {
        expect(window.spinboxOpened.mock.calls).toEqual([["w1"], ["w1"]]);
      }),
    );
  });

  it.effect("is not asked for again once the person has gone elsewhere", () => {
    const window = framedBy();
    const landed: Array<[string, Landing["to"]]> = [];
    return story(
      ...paired,
      revoked(),
      Story.do("the server does not answer", (state) => {
        state.host(workspace).endpointBehavior().httpNetworkError = true;
      }),
      Client.restart(),
      opens(CHAT, landed),
      ...fiveMinutes,
      Story.do("they open another workspace, and then the server answers", (state) => {
        expect(landed).toEqual([["env-w1", "chat"]]);
        landed.push(["env-w2", "chat"]);
        state.host(workspace).endpointBehavior().httpNetworkError = false;
      }),
      ...fiveMinutes,
      refused,
      Story.do("they are left where they are", () => {
        expect(window.spinboxPair).not.toHaveBeenCalled();
        expect(landed.at(-1)).toEqual(["env-w2", "chat"]);
      }),
    );
  });

  // A send and a delete stay where they are, and go to the environment the opening answers.
  it.effect("answers a send the server a home made again has", () => {
    framedBy("");
    const ended = vi.fn();
    return story(
      ...paired,
      Auth.setIdentity(workspace, "env-new"),
      Client.restart(),
      opens({ to: "here" }, [], ended),
      page("the send goes on", () => {
        expect(ended.mock.calls).toEqual([[expect.objectContaining({ environmentId: "env-new" })]]);
      }),
      connected("env-new"),
    );
  });

  it.effect("leaves the chat on screen as it is, while the page tells the id before", () => {
    const window = framedBy("env-w1");
    const landed: Array<[string, Landing["to"]]> = [];
    return story(
      ...paired,
      Auth.setIdentity(workspace, "env-new"),
      Client.restart(),
      opens(CHAT, landed),
      connected("env-new"),
      onlySaved("env-new"),
      opens({ to: "shown", environmentId: EnvironmentId.make("env-new") }, landed),
      page("the chat on screen is looked at", () => {
        expect(landed.at(-1)).toEqual(["env-new", "shown"]);
      }),
      ...fiveMinutes,
      Story.do("one pairing did", () => {
        expect(window.spinboxPair).toHaveBeenCalledTimes(1);
      }),
    );
  });
});

describe("words typed to a server that is gone", () => {
  afterEach(() => useComposerDraftStore.setState(useComposerDraftStore.getInitialState()));
  const environmentId = EnvironmentId.make("env-w1");

  it("keep what was saved of it until they are sent", () => {
    const chat = scopeThreadRef(environmentId, ThreadId.make("t1"));
    const elsewhere = scopeThreadRef(EnvironmentId.make("env-w2"), ThreadId.make("t1"));
    const { setPrompt } = useComposerDraftStore.getState();
    setPrompt(elsewhere, "Make refunds idempotent");
    expect(hasUnsentWords(environmentId)).toBe(false);
    setPrompt(chat, "Make refunds idempotent");
    expect(hasUnsentWords(environmentId)).toBe(true);
    setPrompt(chat, "");
    expect(hasUnsentWords(environmentId)).toBe(false);
  });

  it("are a new chat's too", () => {
    const draftId = DraftId.make("draft-1");
    const store = useComposerDraftStore.getState();
    store.setProjectDraftThreadId(scopeProjectRef(environmentId, ProjectId.make("p1")), draftId, {
      threadId: ThreadId.make("t1"),
    });
    expect(hasUnsentWords(environmentId)).toBe(false);
    store.setPrompt(draftId, "Make refunds idempotent");
    expect(hasUnsentWords(environmentId)).toBe(true);
  });
});

describe("a server that refuses the new pairing too", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.effect("is asked for once, and the page told why, where it refuses the page's code", () => {
    const window = framedBy();
    return story(
      ...paired,
      ranOut,
      Auth.setHostFault(workspace, { tokenExchange: { status: 401 } }),
      Client.restart(),
      refused,
      opens(CHAT),
      page("the page is told why", () => {
        expect(window.spinboxPair).toHaveBeenCalledTimes(1);
        expect(window.spinboxOpened.mock.calls.at(-1)).toEqual(["w1", expect.any(String)]);
      }),
      ...fiveMinutes,
      refused,
      Story.do("no more was asked", () => {
        expect(window.spinboxPair).toHaveBeenCalledTimes(1);
      }),
    );
  });

  it.effect("is asked for once, and the client says why, where it refuses the new session", () => {
    const window = framedBy();
    return story(
      ...paired,
      revoked(true),
      Client.restart(),
      refused,
      opens(CHAT),
      page("the page was asked, and told it is open", () => {
        expect(window.spinboxPair).toHaveBeenCalledTimes(1);
        expect(window.spinboxOpened.mock.calls).toEqual([["w1"], ["w1"]]);
      }),
      refused,
      opens({ to: "shown", environmentId: workspace.environmentId }),
      ...fiveMinutes,
      refused,
      Story.do("no more was asked, not by the chat on screen either", () => {
        expect(window.spinboxPair).toHaveBeenCalledTimes(1);
      }),
      opens(CHAT),
      page("opening it again asks once more", () => {
        expect(window.spinboxPair).toHaveBeenCalledTimes(2);
      }),
    );
  });
});

describe("opening a workspace whose T3 did not answer", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.effect.each([
    ["the page lets no request through yet", { httpNetworkError: true }],
    ["its server answers unavailable", { descriptorStatus: 503 }],
    ["its server is still starting, which holds what it is asked", { httpSilent: true }],
    ["its socket does not open", { failSocketOpen: true }],
  ] as const)("keeps its pairing where %s", ([, fault]) => {
    const window = framedBy();
    let kept: unknown;
    return story(
      ...paired,
      Story.do("the server does not answer", (state) => {
        kept = [...state.storage.credentials.values()];
        Object.assign(state.host(workspace).endpointBehavior(), fault);
      }),
      Client.restart(),
      opens(CHAT),
      ...fiveMinutes,
      Story.do("the client is still trying, and the server answers at last", (state) =>
        Effect.map(state.currentState(workspace.environmentId), (now) => {
          expect(["connecting", "backoff"]).toContain(now?.phase);
          Object.assign(state.host(workspace).endpointBehavior(), {
            httpNetworkError: false,
            descriptorStatus: null,
            httpSilent: false,
            failSocketOpen: false,
          });
        }),
      ),
      ...fiveMinutes,
      Client.awaitConnected(workspace),
      Story.do("the same pairing, never asked for again", (state) => {
        expect(window.spinboxPair).not.toHaveBeenCalled();
        expect([...state.storage.credentials.values()]).toEqual(kept);
      }),
    );
  });
});

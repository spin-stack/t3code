// T3 Code's server makes the id of its environment, a UUID, and keeps it. Framed by Spinbox every
// environment is a workspace's server, and the client has none with an id of another form.
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SubscriptionRef from "effect/SubscriptionRef";

import type { ClientStoryState } from "../../../../packages/client-runtime/testkit/story/Runner";
import * as Story from "../../../../packages/client-runtime/testkit/story/Story";
import { isServerId } from "./serverId";

const { Auth, Client } = Story;

const ID = "0b6f3c1e-5a5e-4d0e-9a3b-2f5f3c9d7e10";
const workspace = Story.Host.define(ID, {
  label: "w1",
  httpBaseUrl: "https://w1.spinbox.invalid",
});

/** The connection as the client makes it where Spinbox frames it (connection/runtime.ts). */
const connection = { takesEnvironmentId: isServerId };
const story = Story.make({
  name: "the id of a workspace's server",
  connection,
  hosts: [workspace],
});

/** What pairing with the server at the workspace's address is refused with. */
const pairing = (state: ClientStoryState) =>
  state
    .onboarding()
    .registerPairing({ host: "https://w1.spinbox.invalid", pairingCode: "code" })
    .pipe(Effect.flip);

const saved = (state: ClientStoryState) =>
  Effect.map(SubscriptionRef.get(state.registry().entries), (entries) => [...entries.keys()]);

const codesSpent = (state: ClientStoryState) =>
  state.host(workspace).httpRequests.filter((r) => r.pathname === "/oauth/token").length;

const REFUSED = "That address answers with an environment id that T3 Code does not make.";

describe.each([
  ["a word", "workspace"],
  ["another's with a word after it", `${ID}:mcp`],
])("framed, an environment whose id is %s", (_, id) => {
  it.effect("is not paired, and the code is kept", () =>
    story(
      Auth.setIdentity(workspace, id),
      Story.do("pair with it", (state) =>
        Effect.gen(function* () {
          expect((yield* pairing(state)).message).toBe(REFUSED);
          expect(codesSpent(state)).toBe(0);
          expect(yield* saved(state)).toEqual([]);
        }),
      ),
    ),
  );

  it.effect("is not there where it was saved before", () =>
    story(
      Story.do("a client that takes any id", (state) => state.restart({})),
      Auth.setIdentity(workspace, id),
      Client.pair(workspace),
      Story.do("it is saved, and then the client is this one", (state) =>
        Effect.gen(function* () {
          expect(yield* saved(state)).toEqual([id]);
          yield* state.restart(connection);
          expect(yield* saved(state)).toEqual([]);
        }),
      ),
    ),
  );

  it.effect("is not taken in place of the one that was paired there", () =>
    story(
      Client.pair(workspace),
      Client.awaitConnected(workspace),
      Auth.setIdentity(workspace, id),
      Client.restart(),
      Client.awaitPhase(workspace, "blocked"),
      Story.do("pair with it again", (state) =>
        Effect.gen(function* () {
          const before = codesSpent(state);
          expect((yield* pairing(state)).message).toBe(REFUSED);
          expect(codesSpent(state)).toBe(before);
          expect(yield* saved(state)).toEqual([ID]);
        }),
      ),
    ),
  );
});

it.effect("outside Spinbox, an environment has the id its server says", () =>
  Story.make({ name: "any id", hosts: [workspace] })(
    Auth.setIdentity(workspace, "workspace"),
    Client.pair(workspace),
    Story.do("it is saved", (state) =>
      Effect.map(saved(state), (ids) => expect(ids).toEqual(["workspace"])),
    ),
  ),
);

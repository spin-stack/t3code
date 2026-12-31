// oxlint-disable t3code/no-mock-soup-in-tests -- the reporter is real; what it asks a session to send is read instead
import {
  BearerConnectionProfile,
  BearerConnectionTarget,
  EnvironmentRegistry,
} from "@t3tools/client-runtime/connection";
import type { ClientActivityReportInput } from "@t3tools/contracts/background";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";

vi.mock("@t3tools/client-runtime/rpc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@t3tools/client-runtime/rpc")>()),
  request: (_method: string, input: ClientActivityReportInput) => input,
}));

import { layer } from "../lib/backgroundActivityReporter.ts";
import { createSpinboxForgetter } from "./environments.ts";
import { setShown } from "./inFront.ts";

const A = EnvironmentId.make("a");
const B = EnvironmentId.make("b");

const addressOf = (environmentId: EnvironmentId) => `https://${environmentId}.spinbox.invalid`;
/** A workspace as the page tells it. */
const told = (environmentId: EnvironmentId) => ({
  workspaceId: environmentId,
  environmentId,
  label: environmentId,
  state: "ready",
  httpBaseUrl: addressOf(environmentId),
  wsBaseUrl: addressOf(environmentId).replace(/^http/, "ws"),
  dir: "/workspace",
});
/** The environment saved for it. */
const paired = (environmentId: EnvironmentId) => {
  const named = { environmentId, label: environmentId, connectionId: environmentId };
  const { httpBaseUrl, wsBaseUrl } = told(environmentId);
  const profile = new BearerConnectionProfile({ ...named, httpBaseUrl, wsBaseUrl });
  const target = new BearerConnectionTarget(named);
  return [environmentId, { target, profile: Option.some(profile), enabled: true }] as const;
};

describe("what each environment's server is told of the client", () => {
  let visibilityState: "visible" | "hidden";
  let reports: ClientActivityReportInput[];
  let storage: Map<string, string>;

  beforeEach(() => {
    visibilityState = "visible";
    reports = [];
    storage = new Map();
    const target = new EventTarget();
    vi.stubGlobal("document", {
      addEventListener: target.addEventListener.bind(target),
      removeEventListener: target.removeEventListener.bind(target),
      get visibilityState() {
        return visibilityState;
      },
      hasFocus: () => true,
    });
  });
  afterEach(() => {
    setShown(undefined);
    vi.unstubAllGlobals();
  });

  /** Starts the client's reporter, connected to both environments. */
  const start = (page: { readonly framed: boolean }) =>
    Effect.gen(function* () {
      const target = new EventTarget();
      vi.stubGlobal("window", {
        addEventListener: target.addEventListener.bind(target),
        removeEventListener: target.removeEventListener.bind(target),
        localStorage: {
          getItem: (key: string) => storage.get(key) ?? null,
          setItem: (key: string, value: string) => void storage.set(key, value),
          removeItem: (key: string) => void storage.delete(key),
        },
        ...(page.framed ? { spinboxPair: async () => "" } : {}),
      });
      const registry = EnvironmentRegistry.EnvironmentRegistry.of({
        entries: yield* SubscriptionRef.make(new Map([A, B].map((id) => [id, { enabled: true }]))),
        run: (_id: EnvironmentId, report: ClientActivityReportInput) =>
          Effect.sync(() => void reports.push(report)),
      } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);
      yield* Layer.build(
        layer.pipe(Layer.provide(Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, registry))),
      );
    });
  /** What was reported since, a second from now. */
  const said = Effect.gen(function* () {
    yield* TestClock.adjust("1 second");
    return reports
      .splice(0)
      .map(
        (r) =>
          `${r.environmentId} ${r.appState}${r.visible ? " visible" : ""}${r.focused ? " focused" : ""}`,
      )
      .toSorted();
  });

  it.effect("framed by Spinbox, a move tells the one left and the one come to, once each", () =>
    Effect.gen(function* () {
      yield* start({ framed: true });
      expect(yield* said).toEqual(["a background", "b background"]);
      setShown(A);
      expect(yield* said).toEqual(["a active visible focused"]);
      // As a component does it: what it said is taken back first.
      setShown(undefined);
      setShown(B);
      expect(yield* said).toEqual(["a background", "b active visible focused"]);
    }),
  );

  it.effect("outside Spinbox, a move sends nothing", () =>
    Effect.gen(function* () {
      yield* start({ framed: false });
      expect(yield* said).toEqual(["a active visible focused", "b active visible focused"]);
      // Past the time in which one that says the same is held back.
      yield* TestClock.adjust("20 seconds");
      setShown(A);
      expect(yield* said).toEqual([]);
    }),
  );

  it.effect("outside Spinbox, a hidden client that has the focus says it has", () =>
    Effect.gen(function* () {
      visibilityState = "hidden";
      yield* start({ framed: false });
      expect(yield* said).toEqual(["a background focused", "b background focused"]);
    }),
  );

  /** The id each server has the client by, in a client opened now and closed. */
  const ids = (page: { readonly framed: boolean }) =>
    Effect.gen(function* () {
      yield* start(page);
      yield* TestClock.adjust("1 second");
      const told = new Map(reports.splice(0).map((r) => [r.environmentId, r.clientId]));
      return [told.get(A), told.get(B)];
    }).pipe(Effect.scoped);

  it.effect("framed by Spinbox, each has the client by an id of its own, kept over a reload", () =>
    Effect.gen(function* () {
      const [a, b] = yield* ids({ framed: true });
      expect(a).toBeTruthy();
      expect(b).toBeTruthy();
      expect(a).not.toBe(b);
      expect(yield* ids({ framed: true })).toEqual([a, b]);
    }),
  );

  it.effect("framed by Spinbox, the id of a workspace that is forgotten goes with it", () =>
    Effect.gen(function* () {
      const [, b] = yield* ids({ framed: true });
      const remove = vi.fn(async (_: EnvironmentId) => {});
      const saved = { isReady: true, entries: new Map([paired(A), paired(B)]) };
      createSpinboxForgetter(remove)(saved, [told(B)]);
      yield* Effect.promise(() => remove.mock.results[0]!.value);
      expect([...storage.values()]).toEqual([b]);
    }),
  );

  it.effect("outside Spinbox, they all have the client by one id, kept over a reload", () =>
    Effect.gen(function* () {
      storage.set("t3.backgroundActivity.clientId", "saved");
      expect(yield* ids({ framed: false })).toEqual(["saved", "saved"]);
    }),
  );
});

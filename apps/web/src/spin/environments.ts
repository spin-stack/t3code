// The environments are Spinbox's: every workspace of the person's, told by the dashboard framing this
// client (window.spinboxEnvironments, "spinbox:environments"). None is added by hand: opening one pairs
// it through window.spinboxPair, which wakes it, and again where its server refuses what was saved. One
// saved for a workspace the page no longer tells, or for a server it no longer has, is forgotten.
import { useAtomValue } from "@effect/atom-react";
import {
  type ConnectionAttemptError,
  type ConnectionRoute,
  connectionRouteId,
  connectionRoutes,
  isHostCredentialRefusal,
  isLearned,
  routeHttpBaseUrl,
  type SupervisorConnectionState,
} from "@t3tools/client-runtime/connection";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentCatalogState } from "@t3tools/client-runtime/state/connections";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useParams, useRouter, useRouterState } from "@tanstack/react-router";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import {
  composerDraftHasUserContent,
  draftKeyBelongsToEnvironment,
  useComposerDraftStore,
} from "../composerDraftStore";
import { environmentCatalog } from "../connection/catalog";
import { connectPairing } from "../connection/onboarding";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useStableCallback } from "../hooks/useStableCallback";
import { forgetClientId } from "../lib/backgroundActivityReporter";
import { front, onShown, useInFront } from "./inFront";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentProjects } from "../state/projects";
import { useAtomCommand } from "../state/use-atom-command";
import { waitForAtomValue } from "../state/waitForAtomValue";
import type { ThreadRouteTarget } from "../threadRoutes";

export type SpinboxEnvironmentState = "asleep" | "waking" | "ready" | "failed";

/** One environment as Spinbox tells it. */
export interface SpinboxEnvironment {
  /** The workspace it is: what its base URLs route by, and what a pairing names. */
  readonly workspaceId: string;
  /** T3's own id for it, once its server has said it; empty before. */
  readonly environmentId: string;
  readonly label: string;
  readonly project?: string;
  /** The Spinbox project it is a workspace of, by id: what a new one is asked of. */
  readonly projectId?: string;
  readonly state: SpinboxEnvironmentState;
  readonly why?: string;
  /** What a push of its agent's is refused with, where it may not write on GitHub. */
  readonly pushRefused?: string;
  readonly httpBaseUrl: string;
  readonly wsBaseUrl: string;
  /** Where its agent works: the workspace root of the T3 project made for the workspace. */
  readonly dir: string;
}

/**
 * Where opening a workspace lands: one of its chats, a new chat in its project, where it is, or on
 * the chat on screen, whose address names environmentId.
 */
type SpinboxLanding =
  | { readonly to: "chat"; readonly threadId: string }
  | { readonly to: "new" }
  | { readonly to: "here" }
  | {
      readonly to: "shown";
      readonly environmentId: EnvironmentId;
      /** The person has just come to it, rather than been there as its connection was lost. */
      readonly came?: boolean;
      /** The page's word alone says whose it is: this client paired nothing under that id. */
      readonly told?: boolean;
    };

declare global {
  interface Window {
    spinboxEnvironments?: unknown;
    spinboxPair?: (workspaceId: string) => Promise<string>;
    spinboxOpening?: unknown;
    spinboxOpened?: (workspaceId: string, error?: string) => void;
  }
}

const states: ReadonlySet<string> = new Set(["asleep", "waking", "ready", "failed"]);
const text = (v: unknown): v is string => typeof v === "string";

/** readSpinboxEnvironment is one entry of what the page told, whole, or undefined. */
export function readSpinboxEnvironment(e: unknown): SpinboxEnvironment | undefined {
  if (typeof e !== "object" || e === null) return undefined;
  const r = e as Record<string, unknown>;
  if (
    !text(r.workspaceId) ||
    r.workspaceId === "" ||
    !text(r.environmentId) ||
    !text(r.label) ||
    !text(r.state) ||
    !states.has(r.state) ||
    !text(r.httpBaseUrl) ||
    !text(r.wsBaseUrl) ||
    !text(r.dir) ||
    r.dir === ""
  ) {
    return undefined;
  }
  return {
    workspaceId: r.workspaceId,
    environmentId: r.environmentId,
    label: r.label,
    ...(text(r.project) ? { project: r.project } : {}),
    ...(text(r.projectId) ? { projectId: r.projectId } : {}),
    state: r.state as SpinboxEnvironmentState,
    ...(text(r.why) ? { why: r.why } : {}),
    ...(text(r.pushRefused) ? { pushRefused: r.pushRefused } : {}),
    httpBaseUrl: r.httpBaseUrl,
    wsBaseUrl: r.wsBaseUrl,
    dir: r.dir,
  };
}

/**
 * readSpinboxEnvironments is what the page told, as this client takes it: each entry whole or not
 * at all. The list is another origin's word; one malformed entry is dropped, not the client.
 */
export function readSpinboxEnvironments(told: unknown): SpinboxEnvironment[] {
  if (!Array.isArray(told)) return [];
  return told.flatMap((e) => {
    const environment = readSpinboxEnvironment(e);
    return environment === undefined ? [] : [environment];
  });
}

/** Whether this client is framed by Spinbox's dashboard, which pairs environments for it. */
function inSpinbox(): boolean {
  return typeof window !== "undefined" && typeof window.spinboxPair === "function";
}

// What the page last told, read once per telling: the shim replaces window.spinboxEnvironments and
// then says so, so the parse is kept until the list it was made from changes.
let readFrom: unknown;
let read: SpinboxEnvironment[] = [];
/** The environments Spinbox has told, as it last did. */
export function readToldEnvironments(): SpinboxEnvironment[] {
  const told = typeof window === "undefined" ? undefined : window.spinboxEnvironments;
  if (told !== readFrom) {
    readFrom = told;
    read = readSpinboxEnvironments(told);
  }
  return read;
}
function subscribe(changed: () => void): () => void {
  window.addEventListener("spinbox:environments", changed);
  return () => window.removeEventListener("spinbox:environments", changed);
}
/** The environments Spinbox has told, kept current as it tells them again. */
export function useSpinboxEnvironments(): SpinboxEnvironment[] {
  return useSyncExternalStore(subscribe, readToldEnvironments, readToldEnvironments);
}

/** The workspace as Spinbox tells it, waiting a while for a telling that has it: one just made. */
function toldEnvironment(workspaceId: string): Promise<SpinboxEnvironment> {
  const find = () => readToldEnvironments().find((e) => e.workspaceId === workspaceId);
  const now = find();
  if (now !== undefined) return Promise.resolve(now);
  return new Promise((resolve, reject) => {
    const done = () => {
      clearTimeout(timer);
      window.removeEventListener("spinbox:environments", heard);
    };
    const heard = () => {
      const told = find();
      if (told === undefined) return;
      done();
      resolve(told);
    };
    const timer = setTimeout(() => {
      done();
      reject(new Error("Spinbox has not told this client of that workspace."));
    }, 30_000);
    window.addEventListener("spinbox:environments", heard);
  });
}

// T3 saves the address it paired at in its own form: a trailing slash the page's has not.
function sameBase(a: string | null, b: string): boolean {
  try {
    return a !== null && new URL(a).href === new URL(b).href;
  } catch {
    return false;
  }
}

/**
 * savedEnvironmentId is the environment this client paired at a workspace's address, with T3's id
 * where the page told one. The id alone names none: it can be the one another workspace has.
 */
export function savedEnvironmentId(
  catalog: EnvironmentCatalogState,
  environment: SpinboxEnvironment,
): EnvironmentId | undefined {
  const told = environment.environmentId;
  return pairedAt(catalog, environment)
    .map((route) => route.target.environmentId)
    .find((id) => told === "" || id === told);
}

/**
 * The Spinbox project whose checkout is at dir in a saved environment: undefined for a workspace of
 * no project, and for another folder of the workspace, which a new one would not have.
 */
export function spinboxProjectAt(
  environmentId: EnvironmentId,
  dir: string | undefined,
  environments: ReadonlyArray<SpinboxEnvironment>,
  catalog: EnvironmentCatalogState,
): string | undefined {
  return environments.find((e) => e.dir === dir && savedEnvironmentId(catalog, e) === environmentId)
    ?.projectId;
}

/**
 * Each route this client paired at the workspace's address, which only its server answers. Not one
 * T3 learned that address for: that is the word of another workspace's server.
 */
function pairedAt(
  catalog: EnvironmentCatalogState,
  environment: SpinboxEnvironment,
): ConnectionRoute[] {
  return [...catalog.entries.values()]
    .flatMap(connectionRoutes)
    .filter(
      (route) => !isLearned(route) && sameBase(routeHttpBaseUrl(route), environment.httpBaseUrl),
    );
}

/** Whether an address is one the page gives a workspace: <workspace>.spinbox.invalid. */
function isPageAddress(httpBaseUrl: string): boolean {
  try {
    return new URL(httpBaseUrl).hostname.endsWith(".spinbox.invalid");
  } catch {
    return false;
  }
}

/**
 * Each environment saved at a page address that no workspace the page told has; undefined before it
 * told a list. By address, not T3's id: the id is kept in the agent's home, which another workspace
 * may mount, so one saved for a deleted workspace would block that one's pairing.
 */
function unlistedEnvironmentIds(
  catalog: EnvironmentCatalogState,
  told: unknown,
): EnvironmentId[] | undefined {
  if (!Array.isArray(told)) return undefined;
  const addresses = readSpinboxEnvironments(told).map((e) => e.httpBaseUrl);
  const unlisted: EnvironmentId[] = [];
  for (const [id, entry] of catalog.entries) {
    const profile = Option.getOrUndefined(entry.profile);
    const at = profile?._tag === "BearerConnectionProfile" ? profile.httpBaseUrl : undefined;
    if (at === undefined || !isPageAddress(at)) continue;
    if (!addresses.some((address) => sameBase(address, at))) unlisted.push(id);
  }
  return unlisted;
}

/**
 * createSpinboxForgetter forgets for good each environment unlistedEnvironmentIds names, by remove -
 * the client's own removal, which takes its pairing, credential, what was kept of it and its drafts
 * with it, and by forgetClientId. One removal per environment at a time; one that failed is asked
 * again on the next change.
 */
export function createSpinboxForgetter(remove: (environmentId: EnvironmentId) => Promise<unknown>) {
  const removing = new Set<EnvironmentId>();
  return (saved: EnvironmentCatalogState, told: unknown): void => {
    if (!saved.isReady) return;
    for (const environmentId of unlistedEnvironmentIds(saved, told) ?? []) {
      if (removing.has(environmentId)) continue;
      removing.add(environmentId);
      void remove(environmentId).finally(() => {
        removing.delete(environmentId);
        forgetClientId(environmentId);
      });
    }
  };
}

/**
 * wantsPairing is whether opening this environment pairs it: one this client has not, or one it
 * has whose workspace is not ready. Spinbox wakes a workspace only for a pairing and refuses this
 * client's own reconnects while it does not run; the page wakes one asleep, answers one starting
 * once it runs, and says why one failed.
 */
export function wantsPairing(wanted: SpinboxEnvironment | undefined, saved: boolean): boolean {
  if (wanted === undefined) return false;
  return !saved || wanted.state !== "ready";
}

/**
 * Whether a saved environment's server refuses its pairing, where only a new one helps: it refused the
 * token, or another server is there now.
 */
function refusesPairing({ phase, lastFailure }: SupervisorConnectionState): boolean {
  return (
    phase === "blocked" &&
    lastFailure !== null &&
    (isHostCredentialRefusal(lastFailure) || lastFailure.failureCause === "environment_replaced")
  );
}

/**
 * Whether the client waits to try an environment again, or for its own network. One switched off, or whose
 * state is not known yet, waits for nothing, and a server that refused the pairing would again.
 */
function waitsToTry(state: SupervisorConnectionState): boolean {
  const { phase } = state;
  return (
    (phase === "backoff" || phase === "offline" || phase === "blocked") && !refusesPairing(state)
  );
}

/**
 * connectNow has a saved environment that is not connected try again now, by retry: its own next try
 * can be minutes away. The client's waits between tries start over too, from a second. An attempt under
 * way is left to end, as it may be the one that connects, and a server that refused the pairing is not
 * asked again: pairingAnswer says it did.
 */
export async function connectNow(
  registry: AtomRegistry.AtomRegistry,
  connection: Atom.Atom<AsyncResult.AsyncResult<SupervisorConnectionState, unknown>>,
  retry: () => unknown,
): Promise<void> {
  let waits = false;
  await waitForAtomValue({
    registry,
    atom: connection,
    predicate: (result) => {
      const state = Option.getOrUndefined(AsyncResult.value(result));
      // "available" is an environment switched off, and what one reads as before its state is known.
      if (!state || state.phase === "available" || state.phase === "connecting") return false;
      waits = waitsToTry(state);
      return true;
    },
    timeoutMs: 30_000,
  });
  if (waits) retry();
}

// connectAgain tries at once so many times until a connection has lasted, by the measure at which the
// client's own waits start over (BACKOFF_RESET_AFTER_MS in client-runtime's supervisor).
const TRIES_AT_ONCE = 3;
const LASTS_MS = 30_000;

/**
 * connectAgain has the environment on screen try again at once, by retry, as its connection is lost and as
 * the page says it has a session to workspaceId again ("spinbox:session"): once for each session, and
 * TRIES_AT_ONCE times until a connection has lasted LASTS_MS. The client's own waits start over with each,
 * and come after those. Not in a hidden tab: what the client reads counts as use of the workspace.
 */
export function connectAgain(
  registry: AtomRegistry.AtomRegistry,
  connection: Atom.Atom<AsyncResult.AsyncResult<SupervisorConnectionState, unknown>>,
  workspaceId: string,
  retry: () => unknown,
): () => void {
  let state: SupervisorConnectionState | undefined;
  // A session opened before this listened is one not tried over either.
  let untried = true;
  let left = TRIES_AT_ONCE;
  let connectedAt = 0;
  const tryOver = () => {
    if (!untried || left === 0 || !state || !waitsToTry(state)) return;
    if (document.visibilityState === "hidden") return;
    untried = false;
    left -= 1;
    retry();
  };
  const unsubscribe = registry.subscribe(
    connection,
    (result) => {
      const was = state?.phase;
      state = Option.getOrUndefined(AsyncResult.value(result));
      if (was === state?.phase) return;
      if (state?.phase === "connected") connectedAt = Date.now();
      if (was !== "connected") return;
      if (Date.now() - connectedAt >= LASTS_MS) left = TRIES_AT_ONCE;
      tryOver();
    },
    { immediate: true },
  );
  const opened = (event: Event) => {
    if ((event as CustomEvent<unknown>).detail !== workspaceId) return;
    untried = true;
    tryOver();
  };
  window.addEventListener("spinbox:session", opened);
  return () => {
    unsubscribe();
    window.removeEventListener("spinbox:session", opened);
  };
}

/**
 * pairingAnswer is what a saved environment's server says of its pairing: "taken" once connected,
 * "refused" where only a new pairing helps (refusesPairing). undefined where it said neither within
 * withinMs: one that cannot be reached, or that is still starting, refuses nothing, and the client's
 * own reconnects go on.
 */
export async function pairingAnswer(
  registry: AtomRegistry.AtomRegistry,
  connection: Atom.Atom<AsyncResult.AsyncResult<SupervisorConnectionState, unknown>>,
  withinMs: number,
): Promise<"taken" | "refused" | undefined> {
  let answer: "taken" | "refused" | undefined;
  await waitForAtomValue({
    registry,
    atom: connection,
    predicate: (result) => {
      const state = Option.getOrUndefined(AsyncResult.value(result));
      if (state?.phase === "connected") answer = "taken";
      else if (state !== undefined && refusesPairing(state)) answer = "refused";
      return answer !== undefined;
    },
    timeoutMs: withinMs,
  });
  return answer;
}

// `t3 thread start` names its thread mcp:<uuid>, so a colon is part of an id; a slash never is.
const threadIdPattern = /^[A-Za-z0-9_:-]+$/;

/**
 * readOpening is what the page asked to open: the workspace, and the chat its thread id names or a
 * new one. undefined where it named no workspace; a landing of undefined where the thread is no id.
 */
export function readOpening(
  told: unknown,
): { workspaceId: string; landing: SpinboxLanding | undefined } | undefined {
  if (typeof told !== "object" || told === null) return undefined;
  const r = told as Record<string, unknown>;
  if (!text(r.workspaceId) || r.workspaceId === "") return undefined;
  if (r.thread === undefined) return { workspaceId: r.workspaceId, landing: { to: "new" } };
  return {
    workspaceId: r.workspaceId,
    landing:
      text(r.thread) && threadIdPattern.test(r.thread)
        ? { to: "chat", threadId: r.thread }
        : undefined,
  };
}

interface Opened {
  readonly environmentId: EnvironmentId;
  readonly environment: SpinboxEnvironment;
  /** Whether this opening paired it, rather than found it saved. */
  readonly paired: boolean;
}

// What opening each workspace waits on - told, saved, paired where it has to be - one at a time
// each, across openers: the layout remounts, and the page may ask again while a pairing is out.
const opening = new Map<string, Promise<Opened>>();
// Each workspace a pairing was asked for, and whose chat has not been seen connected since. Its
// server refusing that one too is for the chat's own banner to say: the chat asks for no more.
const unproven = new Set<string>();
// How many pairings each workspace's chat asked for by itself since this client opened: to replace one
// its server refused, and to wake it. Three covers a session that ran out, one revoked and a home made
// again; after that the person opening it asks, or, to wake it, coming to its chat. Counted apart, so
// a workspace that slept a few times still has a refused pairing replaced.
const repairedByChat = new Map<string, number>();
const wokenByChat = new Map<string, number>();
const MOST_ASKED_BY_CHAT = 3;

/** Whether a workspace's chat has one more pairing to ask for by itself, which it then has asked. */
function chatAsks(asked: Map<string, number>, workspaceId: string): boolean {
  const times = asked.get(workspaceId) ?? 0;
  if (times === MOST_ASKED_BY_CHAT) return false;
  asked.set(workspaceId, times + 1);
  return true;
}

/**
 * createSpinboxOpener opens Spinbox workspaces: each paired where this client has not saved it or
 * it is not ready, then the landing shown, and the page told how it went (window.spinboxOpened).
 * One saved lands at once, and is paired again, once, where its server then refuses what was saved.
 */
export function createSpinboxOpener(deps: {
  /** The saved environments, once this client has read them. */
  readonly catalog: () => Promise<EnvironmentCatalogState>;
  /** Pairs as registerPairing does, answering the environment saved. */
  readonly connect: (input: { readonly pairingUrl: string }) => Promise<EnvironmentId>;
  readonly land: (opened: Opened, landing: SpinboxLanding) => Promise<void>;
  /** Has the environment connect now where it is not connected (connectNow). */
  readonly connectNow: (environmentId: EnvironmentId) => unknown;
  /** What the environment's server says of its pairing (pairingAnswer). */
  readonly answer: (
    environmentId: EnvironmentId,
    withinMs: number,
  ) => ReturnType<typeof pairingAnswer>;
  /** Whether a chat in the environment, or a new one for it, is on screen. */
  readonly onScreen: (environmentId: EnvironmentId) => boolean;
  /**
   * Forgets a route whose server is gone, and with its last one the environment (T3's removeRoute),
   * unless words wait there to be sent.
   */
  readonly forget: (environmentId: EnvironmentId, routeId: string) => Promise<unknown>;
}) {
  const pair = async (environment: SpinboxEnvironment, { to }: SpinboxLanding): Promise<Opened> => {
    if (!window.spinboxPair) throw new Error("This client is not framed by Spinbox.");
    // Before the pairing: its connection can be up before T3 answers that it is saved.
    unproven.add(environment.workspaceId);
    // drawn: a message sent from a draft waits in its thread, which the page covers only to say what
    // stopped it.
    const ask: (workspaceId: string, drawn?: true) => Promise<string> = window.spinboxPair;
    const pairingUrl = await (to === "here"
      ? ask(environment.workspaceId, true)
      : ask(environment.workspaceId));
    // Without the id the page told, which can be old, or another workspace's. T3 goes by the one the
    // server answers, and refuses one saved at another address before it spends the code. Its words
    // for that lead to a settings page Spinbox hides.
    const environmentId = await deps.connect({ pairingUrl }).catch((error: unknown) => {
      throw (error as ConnectionAttemptError | null)?.failureCause === "environment_saved_elsewhere"
        ? new Error(
            "This workspace answers as the same agent environment as another workspace already open in this browser.",
          )
        : error;
    });
    return { environmentId, environment, paired: true };
  };
  const savedOrPaired = async (workspaceId: string, landing: SpinboxLanding): Promise<Opened> => {
    const environment = await toldEnvironment(workspaceId);
    const catalog = await deps.catalog();
    // The chat on screen is in the environment its address names, whose server says whether it is
    // still the workspace's: the id the page told may be the one before it, or after.
    const saved =
      landing.to === "shown" &&
      pairedAt(catalog, environment).some((r) => r.target.environmentId === landing.environmentId)
        ? landing.environmentId
        : savedEnvironmentId(catalog, environment);
    if (saved !== undefined && !wantsPairing(environment, true)) {
      return { environmentId: saved, environment, paired: false };
    }
    if (landing.to === "shown" && !landing.came && !chatAsks(wokenByChat, workspaceId)) {
      return { environmentId: saved ?? landing.environmentId, environment, paired: false };
    }
    return pair(environment, landing);
  };
  const shared = (workspaceId: string, start: () => Promise<Opened>): Promise<Opened> => {
    const under = opening.get(workspaceId);
    if (under !== undefined) return under;
    const pending = start();
    opening.set(workspaceId, pending);
    const settled = () => opening.delete(workspaceId);
    void pending.then(settled, settled);
    return pending;
  };
  // Once the server at a workspace's address is known, each other one paired there is gone.
  const forgetReplaced = async (known: Opened) => {
    const there = pairedAt(await deps.catalog(), known.environment);
    const others = there.filter((route) => route.target.environmentId !== known.environmentId);
    if (!known.paired && others.length === there.length) return;
    for (const { target } of others) {
      await deps.forget(target.environmentId, connectionRouteId(target));
    }
  };
  const failed = (error: unknown) => ({
    error: error instanceof Error ? error.message : String(error),
  });
  // An open resolves to the workspace opened, or to why it was not, which the page has been told.
  return async (
    workspaceId: string,
    landing: SpinboxLanding,
  ): Promise<Opened | { readonly error: string }> => {
    // The page hears of what it asked to open, and of each pairing it was asked for: from the open
    // that asked, not from one that only joined it.
    const asked = landing.to === "chat" || landing.to === "new";
    let joined = opening.has(workspaceId);
    const tell = (error?: string) => {
      if (!asked && joined) return;
      if (error === undefined) window.spinboxOpened?.(workspaceId);
      else window.spinboxOpened?.(workspaceId, error);
    };
    let left = () => false;
    try {
      const opened = await shared(workspaceId, () => savedOrPaired(workspaceId, landing));
      const land = async (at: Opened) => {
        if (landing.to === "here") return;
        // A chat goes with its workspace to a new server's id, but not on the page's word alone.
        const moves = landing.to === "shown" && landing.environmentId !== at.environmentId;
        if (!moves || !landing.told) await deps.land(at, landing);
      };
      const landed = land(opened);
      if (opened.paired) {
        await landed;
        tell();
        void forgetReplaced(opened);
        return opened;
      }
      // The chat on screen has it done as the person comes to it (SpinboxPairing).
      if (landing.to !== "shown") void deps.connectNow(opened.environmentId);
      // A server that does not answer is waited on while its chat is on screen. A caller that starts
      // something there waits once: not on a dead network.
      const answer = (async () => {
        for (;;) {
          const said = await deps.answer(opened.environmentId, 30_000);
          if (said !== undefined || landing.to === "here" || left()) return said;
        }
      })();
      // What is saved shows before its server answers; a new chat may wait for that server.
      if ((await Promise.race([answer, landed])) !== "refused") {
        await landed;
        if (landing.to !== "shown") tell();
        if (landing.to !== "here") left = () => !deps.onScreen(opened.environmentId);
      }
      const said = await answer;
      if (said === "taken") void forgetReplaced(opened);
      joined = opening.has(workspaceId);
      // One the person has left by now is not brought back: going there again opens it again.
      if (said !== "refused" || left()) return opened;
      if (landing.to === "shown" && !joined) {
        if (unproven.has(workspaceId) || !chatAsks(repairedByChat, workspaceId)) return opened;
      }
      const again = await shared(workspaceId, () => pair(opened.environment, landing));
      if (again.environmentId === opened.environmentId) await landed.catch(() => land(again));
      else {
        landed.catch(() => {});
        await land(again);
      }
      tell();
      void forgetReplaced(again);
      return again;
    } catch (error) {
      left = () => true;
      const why = failed(error);
      tell(why.error);
      return why;
    }
  };
}

/** The T3 project at dir in environment, once that environment's shell has it. */
export async function projectAt(environmentId: EnvironmentId, dir: string) {
  const find = () =>
    appAtomRegistry
      .get(environmentProjects.projectsAtom)
      .find((p) => p.environmentId === environmentId && p.workspaceRoot === dir);
  // A workspace just woken is paired before its shell has streamed its projects.
  const seen = await waitForAtomValue({
    registry: appAtomRegistry,
    atom: environmentProjects.projectsAtom,
    predicate: () => find() !== undefined,
    timeoutMs: 30_000,
  });
  const project = seen ? find() : undefined;
  if (!project) throw new Error(`The workspace's checkout ${dir} did not appear as a project.`);
  return project;
}

/** Whether words typed to an environment's agent wait there to be sent. */
export function hasUnsentWords(environmentId: EnvironmentId): boolean {
  const { draftsByThreadKey, draftThreadsByThreadKey } = useComposerDraftStore.getState();
  return Object.entries(draftsByThreadKey).some(
    ([key, draft]) =>
      composerDraftHasUserContent(draft) &&
      (draftThreadsByThreadKey[key]?.environmentId === environmentId ||
        draftKeyBelongsToEnvironment(key, environmentId)),
  );
}

/** useConnectNow is connectNow for a saved environment by its id. */
function useConnectNow() {
  const retryNow = useAtomCommand(environmentCatalog.retryNow, { reportFailure: false });
  return (environmentId: EnvironmentId) =>
    connectNow(appAtomRegistry, environmentCatalog.stateAtom(environmentId), () =>
      retryNow(environmentId),
    );
}

/** useConnectAgain is connectAgain for the workspace whose chat, or whose settings, are on screen. */
function useConnectAgain() {
  const environments = useSpinboxEnvironments();
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  // Another one on a redraw would have connectAgain begin anew, with all its tries.
  const retryNow = useStableCallback(
    useAtomCommand(environmentCatalog.retryNow, { reportFailure: false }),
  );
  const shown = useSyncExternalStore(onShown, front, front);
  const workspaceId = environments.find((e) =>
    pairedAt(catalog, e).some((route) => route.target.environmentId === shown),
  )?.workspaceId;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens to the page framing this client and to the connection, outside React
  useEffect(() => {
    if (shown === undefined || workspaceId === undefined) return;
    return connectAgain(appAtomRegistry, environmentCatalog.stateAtom(shown), workspaceId, () =>
      retryNow(shown),
    );
  }, [shown, workspaceId, retryNow]);
}

/** useOpenSpinboxEnvironment opens a Spinbox workspace at a landing (createSpinboxOpener). */
export function useOpenSpinboxEnvironment() {
  const connect = useAtomCommand(connectPairing, { reportFailure: false });
  const removeRoute = useAtomCommand(environmentCatalog.removeRoute, { reportFailure: false });
  const connectNow = useConnectNow();
  const router = useRouter();
  const handleNewThread = useNewThreadHandler();
  return createSpinboxOpener({
    catalog: async () => {
      await waitForAtomValue({
        registry: appAtomRegistry,
        atom: environmentCatalog.catalogValueAtom,
        predicate: (catalog) => catalog.isReady,
        timeoutMs: 30_000,
      });
      return appAtomRegistry.get(environmentCatalog.catalogValueAtom);
    },
    connect: async (input) => {
      const paired = await connect(input);
      if (paired._tag === "Failure") throw squashAtomCommandFailure(paired);
      return paired.value;
    },
    land: async ({ environmentId, environment }, landing) => {
      if (landing.to === "chat") {
        await router.navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId, threadId: landing.threadId },
        });
      } else if (landing.to === "new") {
        const project = await projectAt(environmentId, environment.dir);
        await handleNewThread(scopeProjectRef(project.environmentId, project.id));
      } else if (landing.to === "shown" && landing.environmentId !== environmentId) {
        const shown = router.state.matches
          .map((match) => match.params as { environmentId?: string; threadId?: string })
          .find((params) => params.environmentId === landing.environmentId);
        if (shown?.threadId === undefined) return;
        await router.navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId, threadId: shown.threadId },
          replace: true,
        });
      }
    },
    connectNow,
    answer: (environmentId, withinMs) =>
      pairingAnswer(appAtomRegistry, environmentCatalog.stateAtom(environmentId), withinMs),
    onScreen: (environmentId) =>
      router.state.matches.some((match) => {
        const at = match.params as { environmentId?: string; draftId?: string };
        const { draftThreadsByThreadKey: drafts } = useComposerDraftStore.getState();
        const shown = at.draftId === undefined ? at : drafts[at.draftId];
        return shown?.environmentId === environmentId;
      }),
    forget: async (environmentId, routeId) => {
      if (!hasUnsentWords(environmentId)) await removeRoute({ environmentId, routeId });
    },
  });
}

const NO_CONNECTION = Atom.make(AsyncResult.initial<SupervisorConnectionState>());

/**
 * SpinboxPairing opens the workspace whose chat is on screen each time it is not connected: a chat
 * of another workspace, opened by its link, is that workspace chosen, and woken, and one whose
 * server no longer takes what this client saved is paired again. It draws nothing; a pairing refused
 * is left to the chat's own banner, or to the address's own "not found".
 */
export function SpinboxPairing({ environmentId }: { environmentId: string | undefined }) {
  const { threadId } = useParams({ strict: false }) as { threadId?: string };
  const environments = useSpinboxEnvironments();
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const open = useOpenSpinboxEnvironment();
  const connectNow = useConnectNow();
  const entry = useRouterState({ select: ({ location }) => location.state.__TSR_index });
  // The workspace this client paired under that id. Where it paired none, the one told with it, if
  // it is one alone: an id two workspaces are told with says neither.
  const shown = environmentId as EnvironmentId | undefined;
  const told = shown !== undefined && !catalog.entries.has(shown);
  const named = environments.filter((e) =>
    told
      ? e.environmentId === shown
      : pairedAt(catalog, e).some((route) => route.target.environmentId === shown),
  );
  const wanted = told && named.length > 1 ? undefined : named[0];
  const connected = useAtomValue(
    shown && catalog.entries.has(shown) ? environmentCatalog.stateAtom(shown) : NO_CONNECTION,
    (state) => Option.getOrUndefined(AsyncResult.value(state))?.phase === "connected",
  );
  // The workspace and state it last opened for: every telling renders this again, and a workspace
  // that failed is still failed once the page refused its pairing.
  const asked = useRef<string | undefined>(undefined);
  // The workspace whose chat was last on screen: another one is the person coming to it.
  const at = useRef<string | undefined>(undefined);
  // The chat last on screen and its place in the history. A person coming to another takes another
  // place; the client moving by itself, as its server's list of chats changes, keeps the one it has.
  const last = useRef<{ chat?: string | undefined; entry?: number }>({});
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens another workspace's server, once per state it is told in and each time its connection is lost, while this chat's address names it
  useEffect(() => {
    if (!inSpinbox() || !catalog.isReady) return;
    if (wanted && connected) unproven.delete(wanted.workspaceId);
    const lost = wanted !== undefined && (!connected || wantsPairing(wanted, true));
    const chat = wanted && `${wanted.workspaceId} ${threadId}`;
    if (chat !== last.current.chat) {
      const byPerson = entry !== last.current.entry;
      last.current = { chat, entry };
      if (byPerson && lost && shown && !told) void connectNow(shown);
    }
    const came = wanted?.workspaceId !== at.current;
    at.current = wanted?.workspaceId;
    const ask = lost ? `${wanted.workspaceId} ${wanted.state}` : undefined;
    if (ask === asked.current) return;
    asked.current = ask;
    if (lost && shown) {
      void open(wanted.workspaceId, { to: "shown", environmentId: shown, came, told });
    }
  });
  return null;
}

/**
 * SpinboxOpen opens what the page asks it to (window.spinboxOpening, "spinbox:open"): a workspace,
 * at a chat of it or a new one. It draws nothing; the page hears how it went (spinboxOpened).
 */
export function SpinboxOpen() {
  const openNow = useOpenSpinboxEnvironment();
  const open = useStableCallback(openNow);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens to the page framing this client, outside React, and takes what it asked before this mounted
  useEffect(() => {
    if (!inSpinbox()) return;
    const take = (told: unknown) => {
      window.spinboxOpening = undefined;
      const asked = readOpening(told);
      if (asked === undefined) return;
      if (asked.landing === undefined) {
        window.spinboxOpened?.(asked.workspaceId, "The chat asked for is not a thread id.");
        return;
      }
      void open(asked.workspaceId, asked.landing);
    };
    const heard = (event: Event) => take((event as CustomEvent<unknown>).detail);
    window.addEventListener("spinbox:open", heard);
    if (window.spinboxOpening !== undefined) take(window.spinboxOpening);
    return () => window.removeEventListener("spinbox:open", heard);
  }, [open]);
  return null;
}

const NOTHING_READ: EnvironmentCatalogState = { isReady: false, entries: new Map() };
const toldList = () => (typeof window === "undefined" ? undefined : window.spinboxEnvironments);

/**
 * SpinboxForget forgets each environment saved for a workspace the page no longer tells
 * (createSpinboxForgetter), from the catalog as saved rather than as the client shows it. It draws
 * nothing.
 */
export function SpinboxForget() {
  const saved = useAtomValue(environmentCatalog.catalogAtom);
  const told = useSyncExternalStore(subscribe, toldList, toldList);
  const removeNow = useAtomCommand(environmentCatalog.remove, { reportFailure: false });
  const remove = useStableCallback(removeNow);
  const [forget] = useState(() => createSpinboxForgetter(remove));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- removes from the client's saved environments what the page framing it no longer lists
  useEffect(() => {
    forget(
      AsyncResult.getOrElse(saved, () => NOTHING_READ),
      told,
    );
  }, [forget, saved, told]);
  return null;
}

/**
 * SpinboxInFront says whose chat is on screen, so that only that workspace's server is told that the
 * client is in front (inFront), and has it connected again as the page is (connectAgain). It draws
 * nothing.
 */
export function SpinboxInFront({ target }: { readonly target: ThreadRouteTarget | null }) {
  const drafted = useComposerDraftStore((store) =>
    target?.kind === "draft" ? store.getDraftSession(target.draftId)?.environmentId : undefined,
  );
  // A linked chat is read through another workspace's server, which its address names.
  const { viaEnvironmentId } = useParams({ strict: false }) as { viaEnvironmentId?: EnvironmentId };
  const own = target?.kind === "server" ? target.threadRef.environmentId : drafted;
  useInFront(own ?? viaEnvironmentId);
  useConnectAgain();
  return null;
}

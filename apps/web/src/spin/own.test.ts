import {
  BearerConnectionTarget,
  type SupervisorConnectionState,
} from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig } from "@t3tools/contracts/server";
import { compileResolvedKeybindingsConfig } from "@t3tools/shared/keybindings";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { environmentCatalog } from "../connection/catalog";
import { resolveShortcutCommand } from "../keybindings";
import { primaryServerKeybindingsAtom, serverEnvironment } from "../state/server";
import { setShown } from "./inFront";

const A = EnvironmentId.make("a");
const B = EnvironmentId.make("b");
const LOADING = EnvironmentId.make("loading");

let registry: AtomRegistry.AtomRegistry;
/** Opens the client, framed by Spinbox or not, with what it holds of its environments. */
const open = (
  page: { readonly framed: boolean },
  initialValues: ReadonlyArray<readonly [Atom.Atom<any>, unknown]>,
) => {
  vi.stubGlobal("window", page.framed ? { spinboxPair: async () => "" } : {});
  registry = AtomRegistry.make({ initialValues });
};
afterEach(() => {
  setShown(undefined);
  setShown(undefined, "settings");
  registry.dispose();
  vi.unstubAllGlobals();
});

const catalog = {
  isReady: true,
  entries: new Map(
    [B, A, LOADING].map((environmentId) => [
      environmentId,
      {
        target: new BearerConnectionTarget({
          environmentId,
          label: environmentId,
          connectionId: environmentId,
        }),
        profile: Option.none(),
        enabled: true,
      },
    ]),
  ),
};
const connected = AsyncResult.success({
  desired: true,
  network: "online",
  phase: "connected",
} as SupervisorConnectionState);

describe("the key bindings of the tab", () => {
  const config = (key: string, command: "sidebar.toggle" | "chat.newLocal") =>
    ({
      keybindings: compileResolvedKeybindingsConfig([{ key, command }]),
    }) as unknown as ServerConfig;

  /** What a press of e, and of mod+n, does. */
  const keys = () => {
    const bindings = registry.get(primaryServerKeybindingsAtom);
    const press = (key: string, ctrlKey: boolean) =>
      resolveShortcutCommand(
        { key, ctrlKey, metaKey: false, shiftKey: false, altKey: false },
        bindings,
        { platform: "Linux x86_64" },
      );
    return [press("e", false), press("n", true)];
  };
  const openWithKeys = (page: { readonly framed: boolean }) => {
    open(page, [
      [environmentCatalog.catalogValueAtom, catalog],
      ...[A, B, LOADING].map((id) => [environmentCatalog.stateAtom(id), connected] as const),
      [serverEnvironment.configValueAtom(A), config("mod+n", "chat.newLocal")],
      [serverEnvironment.configValueAtom(B), config("e", "sidebar.toggle")],
      [serverEnvironment.configValueAtom(LOADING), null],
    ]);
    registry.mount(primaryServerKeybindingsAtom);
  };

  it("framed, are those of the workspace on screen, and T3's own where none is", () => {
    openWithKeys({ framed: true });
    expect(keys()).toEqual([null, "chat.new"]);
    setShown(A);
    expect(keys()).toEqual([null, "chat.newLocal"]);
    setShown(B);
    expect(keys()).toEqual(["sidebar.toggle", "chat.new"]);
    setShown(LOADING);
    expect(keys()).toEqual([null, "chat.new"]);
    setShown(undefined);
    expect(keys()).toEqual([null, "chat.new"]);
  });

  it("framed, are those of the workspace whose settings are open over a chat", () => {
    openWithKeys({ framed: true });
    setShown(A);
    setShown(B, "settings");
    expect(keys()).toEqual(["sidebar.toggle", "chat.new"]);
    setShown(undefined, "settings");
    expect(keys()).toEqual([null, "chat.newLocal"]);
  });

  it("outside Spinbox, are upstream's, whichever is on screen", () => {
    openWithKeys({ framed: false });
    expect(keys()).toEqual(["sidebar.toggle", "chat.new"]);
    setShown(A);
    expect(keys()).toEqual(["sidebar.toggle", "chat.new"]);
  });
});

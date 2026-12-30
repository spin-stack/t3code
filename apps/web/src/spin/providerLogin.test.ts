import {
  BearerConnectionProfile,
  BearerConnectionTarget,
  RelayConnectionTarget,
} from "@t3tools/client-runtime/connection";
import type { EnvironmentCatalogState } from "@t3tools/client-runtime/state/connections";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { openSpinboxModelKeys } from "./providerLogin";

const paired = EnvironmentId.make("environment-paired");
const relayed = EnvironmentId.make("environment-relayed");
const connectionId = "bearer:environment-paired";
const catalog: EnvironmentCatalogState = {
  isReady: true,
  entries: new Map([
    [
      paired,
      {
        target: new BearerConnectionTarget({ environmentId: paired, label: "dev", connectionId }),
        profile: Option.some(
          new BearerConnectionProfile({
            connectionId,
            environmentId: paired,
            label: "dev",
            httpBaseUrl: "https://dev.agents.spin.example/",
            wsBaseUrl: "wss://dev.agents.spin.example/",
          }),
        ),
        enabled: true,
      },
    ],
    [
      relayed,
      {
        target: new RelayConnectionTarget({ environmentId: relayed, label: "laptop" }),
        profile: Option.none(),
        enabled: true,
      },
    ],
  ]),
};

// Inside Spinbox a provider gets its credential from the team's model keys, which the page shows
// for the environment named by the address this client paired it at. T3's own settings are the
// way only outside it.
describe("setting up a provider", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("inside Spinbox asks the page for the model keys of the environment paired at its address", () => {
    const modelKeys = vi.fn();
    vi.stubGlobal("window", { spinboxModelKeys: modelKeys });
    expect(openSpinboxModelKeys(catalog, paired)).toBe(true);
    expect(modelKeys.mock.calls).toEqual([["https://dev.agents.spin.example/"]]);
  });

  it("outside Spinbox is T3's settings", () => {
    vi.stubGlobal("window", {});
    expect(openSpinboxModelKeys(catalog, paired)).toBe(false);
  });

  it.each([
    ["one not paired at an address", relayed],
    ["one this client has not", EnvironmentId.make("environment-unknown")],
  ])("inside Spinbox is T3's settings for %s", (_, environmentId) => {
    const modelKeys = vi.fn();
    vi.stubGlobal("window", { spinboxModelKeys: modelKeys });
    expect(openSpinboxModelKeys(catalog, environmentId)).toBe(false);
    expect(modelKeys).not.toHaveBeenCalled();
  });
});

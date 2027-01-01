// What a composer with no server behind it is told in the place of one (standIn): Claude Code and
// Codex, each with the models of T3 Code's own list, which the workspace's server starts from too.
import { BearerConnectionTarget } from "@t3tools/client-runtime/connection";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@t3tools/contracts/chatAttachment";
import { ModelCapabilities } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider, ServerProviderModel } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import manifest from "../../../server/src/provider/model-manifest.json" with { type: "json" };
import { APP_VERSION } from "../branding";
import type { EnvironmentPresentation } from "../state/environments";
import { STAND_IN } from "./standIn";

const readCapabilities = Schema.decodeUnknownSync(ModelCapabilities);

type Manifest = (typeof manifest)["providers"]["claudeAgent" | "codex"];

interface ManifestModel {
  readonly slug: string;
  readonly name: string;
  readonly aliases?: ReadonlyArray<string>;
  readonly status: string;
  readonly profile?: string;
}

const models = ({ defaults, profiles, models }: Manifest): ServerProviderModel[] => {
  const byName: Readonly<Record<string, { readonly capabilities?: unknown }>> = profiles;
  return models.map((model: ManifestModel) => {
    const capabilities = model.profile ? byName[model.profile]?.capabilities : undefined;
    return {
      slug: model.slug,
      name: model.name,
      ...(model.aliases ? { aliases: model.aliases } : {}),
      isCustom: false,
      ...(model.slug === defaults.chat ? { isDefault: true } : {}),
      ...(model.status === "legacy" ? { isLegacy: true } : {}),
      capabilities: capabilities ? readCapabilities(capabilities) : null,
    };
  });
};

const provider = (driver: "claudeAgent" | "codex"): ServerProvider => ({
  instanceId: ProviderInstanceId.make(driver),
  driver: ProviderDriverKind.make(driver),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "unknown" },
  checkedAt: "1970-01-01T00:00:00.000Z",
  models: models(manifest.providers[driver]),
  slashCommands: [],
  skills: [],
});

/** Claude first: Spinbox starts a task on it where the task names no model. */
const PROVIDERS: ReadonlyArray<ServerProvider> = [provider("claudeAgent"), provider("codex")];

/** The model a stand-in's composer shows where none was picked. */
export const STAND_IN_MODEL: ModelSelection = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: manifest.providers.claudeAgent.defaults.chat,
};

/** providers, and the stand-in's beside them. */
export const withStandInProviders = (
  providers: ReadonlyMap<EnvironmentId, ReadonlyArray<ServerProvider>>,
): ReadonlyMap<EnvironmentId, ReadonlyArray<ServerProvider>> =>
  new Map([...providers, [STAND_IN, PROVIDERS]]);

export const STAND_IN_ENVIRONMENT: EnvironmentPresentation = {
  environmentId: STAND_IN,
  // Never drawn: what would say it says "New workspace" (draftWorkspace).
  label: STAND_IN,
  displayUrl: null,
  relayManaged: false,
  pinned: false,
  entry: {
    target: new BearerConnectionTarget({
      environmentId: STAND_IN,
      connectionId: STAND_IN,
      label: STAND_IN,
    }),
    profile: Option.none(),
    enabled: true,
  },
  connection: { phase: "connected", error: null, traceId: null },
  refusedRouteIds: [],
  serverConfig: {
    environment: {
      environmentId: STAND_IN,
      label: STAND_IN,
      platform: { os: "linux", arch: "x64" },
      serverVersion: APP_VERSION,
      // A file attached here waits for the workspace's server, which says what it takes.
      capabilities: {
        repositoryIdentity: true,
        fileAttachments: { maxUploadBytes: PROVIDER_SEND_TURN_MAX_FILE_BYTES },
      },
    },
    auth: {
      policy: "remote-reachable",
      bootstrapMethods: [],
      sessionMethods: [],
      sessionCookieName: STAND_IN,
    },
    cwd: "/",
    keybindingsConfigPath: "/",
    keybindings: DEFAULT_RESOLVED_KEYBINDINGS,
    issues: [],
    availableEditors: [],
    observability: {
      logsDirectoryPath: "/",
      localTracingEnabled: false,
      otlpTracesEnabled: false,
      otlpMetricsEnabled: false,
      otlpLogsEnabled: false,
    },
    settings: DEFAULT_SERVER_SETTINGS,
  },
};

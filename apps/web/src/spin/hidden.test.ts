// oxlint-disable effecttsgo/node-builtin-import -- reads the client's sources, outside any Effect
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import {
  HIDDEN_COMMANDS,
  HIDDEN_PALETTE_ACTIONS,
  HIDDEN_PATHS,
  HIDDEN_SETTINGS,
  HIDDEN_SETTINGS_PATHS,
  isHiddenPath,
} from "./hidden";
import { searchSettings } from "../components/settings/settingsSearch";

// Upstream's own sources: every file of the web client's but this directory's and the tests.
function upstreamSources(dir: string): string[] {
  return NodeFS.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = NodePath.join(dir, entry.name);
    if (entry.isDirectory()) return path === import.meta.dirname ? [] : upstreamSources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

const upstream = upstreamSources(NodePath.join(import.meta.dirname, ".."))
  .map((path) => NodeFS.readFileSync(path, "utf8"))
  .join("\n");

// What Spinbox hides is named as upstream names it. A rename upstream - a page moved, an action
// renamed - leaves this branch merging cleanly while the renamed thing shows again; this is what
// says so when the stack is moved to a new tag.
describe("what Spinbox hides is still upstream's", () => {
  it.each([
    ...HIDDEN_SETTINGS_PATHS,
    ...HIDDEN_SETTINGS,
    ...HIDDEN_PATHS,
    ...HIDDEN_PALETTE_ACTIONS,
    ...HIDDEN_COMMANDS,
  ])("%s", (hidden) => {
    expect(upstream.includes(`"${hidden}"`), `upstream names no "${hidden}" any more`).toBe(true);
  });
});

describe("a hidden page's address", () => {
  it.each([
    "/settings/connections",
    "/settings/connections/",
    "/Settings/Connections",
    "/USAGE",
    "/connect",
  ])("%s is hidden", (path) => expect(isHiddenPath(path)).toBe(true));

  it.each(["/", "/settings/general", "/settings/connectionsx", "/environment/thread"])(
    "%s is not",
    (path) => expect(isHiddenPath(path)).toBe(false),
  );
});

it("a search of the settings finds no switch that updates the agents' CLIs", () => {
  const found = searchSettings("provider").map((item) => item.id);
  expect(found).toContain("provider-health-check-interval");
  expect(found).not.toContain("provider-auto-update");
});

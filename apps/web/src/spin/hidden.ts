// What Spinbox hides of T3 Code's web client: the pages and entry points of features a Spinbox
// workspace gives some other way, or does not offer. One list, so each upstream file this branch
// touches only imports it.

/** Settings pages Spinbox hides. */
export const HIDDEN_SETTINGS_PATHS: ReadonlySet<string> = new Set([
  "/settings/appearance",
  "/settings/snap-shot",
  "/settings/browser",
  "/settings/devices",
  "/settings/scheduled-tasks",
  "/settings/source-control",
  "/settings/connections",
  "/settings/access",
  "/settings/maintenance",
  "/settings/labs",
]);

/** groups without the hidden pages, and without a group left empty by them. */
export function visibleNavGroups<
  G extends { readonly heading: string | null; readonly paths: ReadonlyArray<string> },
>(groups: ReadonlyArray<G>): ReadonlyArray<G> {
  return groups
    .map((group) => ({ ...group, paths: group.paths.filter((p) => !HIDDEN_SETTINGS_PATHS.has(p)) }))
    .filter((group) => group.paths.length > 0);
}

/** Pages Spinbox hides besides settings: a link to one lands on the app's start instead. */
export const HIDDEN_PATHS: ReadonlySet<string> = new Set([
  "/pull-requests",
  "/issues",
  "/workflows",
  "/usage",
  "/wrapped",
  "/connect",
  "/connect-agent",
  "/guest",
]);

/**
 * The page that adds an environment by the address and token in its own address. Hidden where Spinbox
 * frames the client: Spinbox alone says which environments a person has, and pairs each without it.
 */
const PAIRING_PATH = "/pair";
/** Whether Spinbox frames the client. Here, where no module is loaded with it: names.ts has many. */
export const framed = () =>
  typeof window !== "undefined" &&
  typeof (window as { spinboxPair?: unknown }).spinboxPair === "function";

/** Whether pathname is a page Spinbox hides, or a page under one. The router reads no case. */
export function isHiddenPath(pathname: string): boolean {
  const path = pathname.toLowerCase();
  return [...HIDDEN_PATHS, ...HIDDEN_SETTINGS_PATHS, ...(framed() ? [PAIRING_PATH] : [])].some(
    (hidden) => path === hidden || path.startsWith(`${hidden}/`),
  );
}

/** Settings Spinbox hides on a page it shows: T3 Code updating the agents' CLIs, which Spinbox pins. */
export const HIDDEN_SETTINGS: ReadonlySet<string> = new Set(["provider-auto-update"]);

/** items without the hidden settings, and the ones that lead to a hidden page. */
export function visibleSearchItems<I extends { readonly id: string; readonly to: string }>(
  items: ReadonlyArray<I>,
): ReadonlyArray<I> {
  return items.filter((item) => !HIDDEN_SETTINGS.has(item.id) && !isHiddenPath(item.to));
}

/** Command palette actions Spinbox hides: they lead to hidden pages or features. */
export const HIDDEN_PALETTE_ACTIONS: ReadonlySet<string> = new Set([
  "action:pull-requests",
  "action:open-thread-pull-requests",
  "action:link-pull-request",
  "action:usage",
  "action:wrapped",
  "action:issues",
  "action:workflows",
  "action:share-thread-with-guest",
  "action:add-project:connect-environment",
  "action:add-project:wsl-folder",
  "action:change-theme",
  "action:change-appearance",
  "action:theme-editor",
  "action:triage",
]);

/** items without the hidden actions. */
export function visiblePaletteActions<I extends { readonly value: string }>(
  items: ReadonlyArray<I>,
): Array<I> {
  return items.filter((item) => !HIDDEN_PALETTE_ACTIONS.has(item.value));
}

/** Keyboard commands Spinbox hides: each leads where a hidden page or palette action does. */
export const HIDDEN_COMMANDS: ReadonlySet<string> = new Set([
  "usage.open",
  "theme.select",
  "themeEditor.toggle",
  "appearance.cycle",
]);

/** commands without the hidden ones, whose keys are then nobody's. */
export function visibleCommands<C extends Readonly<Record<string, unknown>>>(commands: C): C {
  return Object.fromEntries(
    Object.entries(commands).filter(([name]) => !HIDDEN_COMMANDS.has(name)),
  ) as C;
}

/** T3 Code's own update notices and controls: Spinbox pins the server and the agents' CLIs. */
export const SHOW_UPDATE_NOTICES = false;

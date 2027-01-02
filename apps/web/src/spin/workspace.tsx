// The workspace the chat on screen works in, as the page framing this client says it
// (window.spinboxWorkspace, "spinbox:workspace" on a change). This client draws the page's rows and
// says which was pressed (window.spinboxPress): what a press does, and whether the person is asked
// first, is the page's.
import { useParams } from "@tanstack/react-router";
import { useGT } from "gt-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  ActivityIcon,
  AppWindowIcon,
  CircleIcon,
  Code2Icon,
  type LucideIcon,
  MonitorIcon,
  PauseIcon,
  PlayIcon,
  ScrollTextIcon,
  SquareIcon,
  SquareTerminalIcon,
} from "lucide-react";
import { type MouseEvent, type ReactNode, useSyncExternalStore } from "react";

import type {
  ThreadDetailsItemId,
  ThreadDetailsVisibility,
} from "../components/chat/threadDetailsItems";
import { cn } from "../lib/utils";

export interface SpinboxRow {
  readonly id: string;
  readonly name: string;
  /** Its whole name, where `name` leans on what is beside it. */
  readonly label?: string;
  readonly icon?: string;
  /** A word at its end. */
  readonly note?: string;
  /** Where it goes: for a press that asks for another tab, and for any press where `tab` is set. */
  readonly href?: string;
  readonly tab?: boolean;
  readonly strong?: boolean;
}

export interface SpinboxBlock {
  readonly as: "buttons" | "list" | "foot";
  /** What its rows answer: a name as it was written, and what became of it. */
  readonly about?: { readonly tone: string; readonly name: string; readonly says: string };
  readonly rows: ReadonlyArray<SpinboxRow>;
}

export interface SpinboxWorkspace {
  readonly workspaceId: string;
  /** This client's id for it: the chats of that environment are its. */
  readonly environmentId: string;
  readonly what: string;
  readonly name: string;
  readonly tone: string;
  readonly state: string;
  /** What of it waits for the person. */
  readonly waits?: string;
  readonly says: string;
  readonly blocks: ReadonlyArray<SpinboxBlock>;
}

declare global {
  interface Window {
    spinboxWorkspace?: unknown;
    spinboxPress?: (workspaceId: string, row: string) => void;
  }
}

const isText = (v: unknown): v is string => typeof v === "string";
const isOptionalText = (v: unknown) => v === undefined || isText(v);
const fieldsOf = (v: unknown) =>
  typeof v === "object" && v !== null ? (v as Record<string, unknown>) : undefined;

const isRow = (v: unknown): v is SpinboxRow => {
  const row = fieldsOf(v);
  return (
    row !== undefined &&
    isText(row.id) &&
    isText(row.name) &&
    [row.label, row.icon, row.note, row.href].every(isOptionalText)
  );
};

const isBlock = (v: unknown): v is SpinboxBlock => {
  const block = fieldsOf(v);
  if (!block || !Array.isArray(block.rows) || !block.rows.every(isRow)) return false;
  if (block.as !== "buttons" && block.as !== "list" && block.as !== "foot") return false;
  const about = fieldsOf(block.about);
  return block.about === undefined || [about?.tone, about?.name, about?.says].every(isText);
};

/** What the page told, or nothing of it where it is not whole: another origin's word. */
export function readSpinboxWorkspace(told: unknown): SpinboxWorkspace | undefined {
  const w = fieldsOf(told);
  if (!w || !Array.isArray(w.blocks) || !w.blocks.every(isBlock) || !isOptionalText(w.waits)) {
    return undefined;
  }
  const texts = [w.workspaceId, w.environmentId, w.what, w.name, w.tone, w.state, w.says];
  return texts.every(isText) ? (w as unknown as SpinboxWorkspace) : undefined;
}

const subscribe = (changed: () => void) => {
  window.addEventListener("spinbox:workspace", changed);
  return () => window.removeEventListener("spinbox:workspace", changed);
};
// Read once for each word of the page's, which is an object of its own.
let last: { readonly told: unknown; readonly read: SpinboxWorkspace | undefined } | undefined;
const current = () => {
  const told = window.spinboxWorkspace;
  if (last?.told !== told) last = { told, read: readSpinboxWorkspace(told) };
  return last?.read;
};

/** The workspace of `environmentId`, where the page says that it is the one on screen. */
export function useSpinboxWorkspace(
  environmentId: EnvironmentId | string | undefined,
): SpinboxWorkspace | undefined {
  const told = useSyncExternalStore(subscribe, current, current);
  return environmentId !== undefined && told?.environmentId === environmentId ? told : undefined;
}

/** The workspace of the chat that the address names, for what is drawn outside that chat's own parts. */
export function useSpinboxWorkspaceHere(): SpinboxWorkspace | undefined {
  const { environmentId } = useParams({ strict: false }) as { environmentId?: string };
  return useSpinboxWorkspace(environmentId);
}

// The thread details' own rows of a computer and a checkout, which the page's word says already.
const SAID: ReadonlySet<ThreadDetailsItemId> = new Set(["environment", "workspace", "machineLoad"]);

/** Whether the page says what the thread details' `item` does. */
export const saidBySpinbox = (item: ThreadDetailsItemId): boolean =>
  window.spinboxWorkspace !== undefined && SAID.has(item);

export const withoutSaid = (shown: ThreadDetailsVisibility): ThreadDetailsVisibility => ({
  ...shown,
  environment: false,
  workspace: false,
  machineLoad: false,
});

const ICONS: Readonly<Record<string, LucideIcon>> = {
  activity: ActivityIcon,
  app: AppWindowIcon,
  code: Code2Icon,
  log: ScrollTextIcon,
  monitor: MonitorIcon,
  pause: PauseIcon,
  play: PlayIcon,
  stop: SquareIcon,
  terminal: SquareTerminalIcon,
};

function RowIcon({ name, className }: { readonly name: string; readonly className?: string }) {
  const Icon = ICONS[name] ?? CircleIcon;
  return <Icon aria-hidden className={cn("size-4 shrink-0", className)} />;
}

// The page's marks (spin-stack/spin, components/ui/status-mark), a shape each so that a state reads
// without its colour, with the tint each stands on.
const TONES: Readonly<Record<string, { readonly mark: string; readonly tint: string }>> = {
  good: { mark: "rounded-full bg-success", tint: "bg-success/12" },
  waiting: { mark: "rotate-45 scale-90 bg-warning", tint: "bg-warning/12" },
  degraded: {
    mark: "bg-warning [clip-path:polygon(50%_0,100%_100%,0_100%)]",
    tint: "bg-warning/12",
  },
  moving: {
    mark: "rounded-full border-2 border-dashed border-muted-foreground",
    tint: "bg-muted",
  },
  rest: { mark: "rounded-full border-2 border-muted-foreground", tint: "bg-muted" },
  suspended: { mark: "border-x-[3px] border-muted-foreground", tint: "bg-muted" },
  failed: { mark: "bg-error", tint: "bg-error/12" },
};
const UNKNOWN = { mark: "h-0.5 self-center rounded-full bg-muted-foreground", tint: "bg-muted" };

function Mark({ tone, className }: { readonly tone: string; readonly className?: string }) {
  return (
    <span aria-hidden className={cn("size-2 shrink-0", (TONES[tone] ?? UNKNOWN).mark, className)} />
  );
}

/** One row's press: told to the page, but for a press that asks for another tab, which the browser opens. */
function Press({
  row,
  workspaceId,
  className,
  children,
}: {
  readonly row: SpinboxRow;
  readonly workspaceId: string;
  readonly className: string;
  readonly children: ReactNode;
}) {
  const press = () => window.spinboxPress?.(workspaceId, row.id);
  if (row.href === undefined) {
    return (
      <button type="button" aria-label={row.label} className={className} onClick={press}>
        {children}
      </button>
    );
  }
  const go = (event: MouseEvent) => {
    if (row.tab || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    press();
  };
  return (
    <a
      href={row.href}
      target="_blank"
      rel="noreferrer"
      aria-label={row.label}
      className={className}
      onClick={go}
    >
      {children}
    </a>
  );
}

const PRESSED =
  "cursor-pointer outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
const HOVERED = "hover:bg-black/[0.035] dark:hover:bg-white/[0.08]";

const drawn: Readonly<
  Record<
    SpinboxBlock["as"],
    { readonly group: string; readonly icon: string; readonly row: (row: SpinboxRow) => string }
  >
> = {
  buttons: {
    group: "flex flex-wrap gap-2 px-2.5 pb-2",
    icon: "size-3.5",
    row: (row) =>
      cn(
        PRESSED,
        "inline-flex h-8 items-center gap-1.5 rounded-md border px-3 text-sm font-medium max-md:h-11",
        row.strong
          ? "border-transparent bg-primary text-primary-foreground hover:bg-primary/90"
          : "border-input bg-card text-foreground hover:bg-accent",
      ),
  },
  list: {
    group: "flex flex-col",
    icon: "text-muted-foreground",
    row: () =>
      cn(
        PRESSED,
        HOVERED,
        "flex h-8 w-full min-w-0 items-center gap-2.5 rounded-lg px-2.5 text-left text-sm font-medium text-foreground/80 max-md:h-11",
      ),
  },
  foot: {
    group: "mt-1 flex items-center gap-1 px-1",
    icon: "size-3.5",
    row: () =>
      cn(
        PRESSED,
        HOVERED,
        "inline-flex h-8 items-center gap-1.5 rounded-md px-1.5 text-sm font-medium text-muted-foreground hover:text-foreground max-md:h-11",
      ),
  },
};

/** The workspace at the head of the thread details: what it is, how it is, and what to do there. */
export function SpinboxWorkspaceCard({ workspace }: { readonly workspace: SpinboxWorkspace }) {
  const gt = useGT();
  const { workspaceId, what, name, tone, state, says, blocks } = workspace;
  return (
    <section
      aria-label={gt`Workspace ${{ name }}`}
      className="border-b border-border/65 px-2 pt-2 pb-2.5"
    >
      <div className="px-2.5 pt-1.5 pb-2">
        <p className="text-2xs font-medium text-muted-foreground select-none">{what}</p>
        <div className="mt-1.5 flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
          <span className="max-w-full text-sm font-semibold wrap-anywhere text-foreground">
            {name}
          </span>
          <span
            className={cn(
              "inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full pr-2.5 pl-2 text-xs font-medium text-foreground",
              (TONES[tone] ?? UNKNOWN).tint,
            )}
          >
            <Mark tone={tone} />
            {state}
          </span>
        </div>
        <p className="mt-1.5 text-xs leading-relaxed [overflow-wrap:anywhere] text-muted-foreground">
          {says}
        </p>
      </div>
      {blocks.map(({ as, about, rows }) => {
        const look = drawn[as];
        return (
          <div key={`${as}:${about?.name ?? ""}`}>
            {about ? (
              <div role="status" className="px-2.5 pb-2 text-xs leading-relaxed">
                <p className="flex items-baseline gap-1.5 font-mono font-medium break-all text-foreground">
                  <Mark tone={about.tone} className="translate-y-px" />
                  {about.name}
                </p>
                <p className="mt-0.5 [overflow-wrap:anywhere] text-muted-foreground">
                  {about.says}
                </p>
              </div>
            ) : null}
            <div className={look.group}>
              {rows.map((row) => (
                <Press key={row.id} row={row} workspaceId={workspaceId} className={look.row(row)}>
                  {row.icon ? <RowIcon name={row.icon} className={look.icon} /> : null}
                  <span className="truncate">{row.name}</span>
                  {row.note ? (
                    <span className="ml-auto shrink-0 font-mono text-xs font-normal text-muted-foreground">
                      {row.note}
                    </span>
                  ) : null}
                </Press>
              ))}
            </div>
          </div>
        );
      })}
    </section>
  );
}

/** The workspace's state as it is read out: its name, its state, and what waits. */
export const spinboxWorkspaceSays = ({ name, state, waits }: SpinboxWorkspace): string =>
  `${name}, ${[state, waits].filter(Boolean).join(", ")}`;

/** The workspace in the chat's header, always in sight: on a phone its state, or what waits, alone. */
export function SpinboxWorkspaceChip({ workspace }: { readonly workspace: SpinboxWorkspace }) {
  const { name, tone, state, waits } = workspace;
  return (
    <span className="flex max-w-55 min-w-0 items-center gap-1.5 px-1 text-sm lg:max-w-72">
      <Mark tone={tone} />
      <span className="min-w-0 truncate font-medium text-foreground max-md:hidden">{name}</span>
      <span
        className={cn(
          "shrink-0 text-muted-foreground max-md:font-medium max-md:text-foreground",
          waits && "max-md:hidden",
        )}
      >
        {state}
      </span>
      {waits ? (
        <span className="shrink-0 text-foreground max-md:font-medium">
          <span aria-hidden className="max-md:hidden">
            ·{" "}
          </span>
          {waits}
        </span>
      ) : null}
    </span>
  );
}

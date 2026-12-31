// Where this client has no workspace open, T3 Code asks for a computer to connect, and for a project
// on it. A person of Spinbox's has workspaces instead, which the list beside opens (spin/threads).
import { type M, msg, T, useGT, useMessages } from "gt-react";
import { BoxIcon } from "lucide-react";

import { ITEM_ICON_CLASS, type CommandPaletteActionItem } from "../components/CommandPalette.logic";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../components/ui/empty";
import { type SpinboxEnvironment, useSpinboxEnvironments } from "./environments";

const NONE = msg("No workspace of yours can open an agent.");
const MAKE_ONE = msg("New workspace, on Spinbox's Workspaces page, makes one.");

/** Each workspace an agent opens in: one asleep wakes for it, and one that failed does not. */
const opensAgent = (environments: ReadonlyArray<SpinboxEnvironment>) =>
  environments.filter((e) => e.state !== "failed");

/** SpinboxHome is what no chat open shows: where the person's workspaces are, or how to have one. */
export function SpinboxHome() {
  const workspaces = opensAgent(useSpinboxEnvironments());
  const gt = useGT();
  const m = useMessages();
  return (
    <Empty className="flex-1">
      <EmptyHeader>
        <EmptyTitle>
          <T>No chat open</T>
        </EmptyTitle>
        <EmptyDescription>
          {workspaces.length > 0
            ? gt`Open a chat from the list. New chat, beside a workspace there, starts one in it.`
            : `${m(NONE)} ${m(MAKE_ONE)}`}
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

/**
 * spinboxAddProjectItems is "Add project" where no workspace is open. T3 Code adds one to a computer
 * it is connected to, which a workspace is once it is opened: each row opens one.
 */
export function spinboxAddProjectItems(
  environments: ReadonlyArray<SpinboxEnvironment>,
  open: (workspaceId: string) => Promise<unknown>,
  m: M,
): CommandPaletteActionItem[] {
  const row = (id: string, title: string, description: string, run: () => Promise<unknown>) => ({
    kind: "action" as const,
    value: `add-project-in-spinbox:${id}`,
    searchTerms: [title, description, "Spinbox"],
    title,
    description,
    icon: <BoxIcon className={ITEM_ICON_CLASS} />,
    run: async () => void (await run()),
  });
  const rows = opensAgent(environments).map((e) =>
    row(
      e.workspaceId,
      m(msg`Open ${{ workspace: e.label }}`),
      e.project ?? m(msg("Spinbox workspace")),
      () => open(e.workspaceId),
    ),
  );
  if (rows.length > 0) return rows;
  return [{ ...row("none", m(NONE), m(MAKE_ONE), async () => {}), disabled: true }];
}

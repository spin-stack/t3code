// Where no chat is open, a person of Spinbox's has one begun in the first of their projects, which is the
// one Spinbox says they used last. One with no project has workspaces, which the list beside opens
// (spin/threads), where T3 Code asks for a computer to connect, and for a project on it.
import { useAtomValue } from "@effect/atom-react";
import { useRouter } from "@tanstack/react-router";
import { type M, msg, T, useGT, useMessages } from "gt-react";
import { BoxIcon } from "lucide-react";
import { useEffect } from "react";

import { ITEM_ICON_CLASS, type CommandPaletteActionItem } from "../components/CommandPalette.logic";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../components/ui/empty";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useStableCallback } from "../hooks/useStableCallback";
import { draftLeftWaiting } from "./draftWorkspace";
import { type SpinboxEnvironment, useSpinboxEnvironments } from "./environments";
import { spinboxStartingAtom, useSpinboxProjects } from "./projects";
import { standInRef } from "./standIn";

const NONE = msg("No workspace of yours can open an agent.");
const MAKE_ONE = msg("New workspace, on Spinbox's Workspaces page, makes one.");

/** Each workspace an agent opens in: one asleep wakes for it, and one that failed does not. */
const opensAgent = (environments: ReadonlyArray<SpinboxEnvironment>) =>
  environments.filter((e) => e.state !== "failed");

/**
 * SpinboxHome is what no chat open shows: the one whose message waited as the page was loaded again
 * (draftWorkspace), or a new one in the first of the person's projects, and without
 * a project, where their workspaces are, or how to have one.
 */
export function SpinboxHome() {
  const workspaces = opensAgent(useSpinboxEnvironments());
  const projects = useSpinboxProjects();
  const projectId = projects[0]?.id;
  const starting = useAtomValue(spinboxStartingAtom) !== undefined;
  const router = useRouter();
  const newThread = useStableCallback(useNewThreadHandler());
  const gt = useGT();
  const m = useMessages();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens a draft and goes to it, as T3's own start does, unless the person has gone elsewhere
  useEffect(() => {
    if (projectId === undefined || starting || router.state.location.pathname !== "/") return;
    const draftId = draftLeftWaiting(projects);
    if (draftId !== undefined) {
      void router.navigate({ to: "/draft/$draftId", params: { draftId }, replace: true });
      return;
    }
    void newThread(standInRef(projectId), { replace: true });
  }, [projects, projectId, starting, newThread, router]);
  if (projectId !== undefined || starting) return null;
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
 * spinboxAddProjectItems is "Add project" where no workspace is open and no project is listed. T3 Code
 * adds one to a computer it is connected to, which a workspace is once it is opened: each row opens one.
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

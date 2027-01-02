// The project a new chat is of, as what it is: a control that changes it. Over the chat it is a button in
// the title, as large as the title's words. Under the composer it is the first of what says where the chat
// runs: project, workspace, permissions.
import { ChevronDownIcon } from "lucide-react";
import type { ComponentProps } from "react";

import { ComposerContextLabel } from "../components/ComposerContextLabel";
import { DraftProjectName } from "../components/chat/DraftProjectName";
import { ProjectFavicon } from "../components/ProjectFavicon";
import { textDirection } from "../textDirection";

export const TITLE_PROJECT_CLASS =
  "pointer-events-auto relative inline-flex min-w-0 max-w-full cursor-pointer items-center gap-[0.3em] rounded-[0.35em] border border-input bg-popover px-[0.35em] py-[0.05em] align-middle font-medium text-foreground shadow-xs/5 transition-colors hover:bg-accent/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-popup-open:bg-accent/50 dark:bg-input/32 dark:hover:bg-input/64 dark:data-popup-open:bg-input/64 pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:h-full pointer-coarse:after:min-h-11";

/** The arrow of a control that opens a list, under the composer. */
export function OpensList() {
  return <ChevronDownIcon aria-hidden className="size-3" data-composer-control-chevron />;
}

interface DraftProjectProps {
  readonly name: string;
  /** What gives the icon: none, for a chat of no project. */
  readonly icon: Pick<
    ComponentProps<typeof ProjectFavicon>,
    "project" | "fallbackProjects"
  > | null;
}

export function TitleProject({ name, icon }: DraftProjectProps) {
  return (
    <>
      {icon ? <ProjectFavicon {...icon} className="size-[0.85em] shrink-0" /> : null}
      <DraftProjectName value={name} singleLine />
      <ChevronDownIcon
        aria-hidden
        className="size-[max(0.6em,0.875rem)] shrink-0 text-muted-foreground"
      />
    </>
  );
}

export function ComposerProject({ name, icon }: DraftProjectProps) {
  return (
    <>
      {icon ? <ProjectFavicon {...icon} className="size-3.5 shrink-0" /> : null}
      <ComposerContextLabel>
        <span dir={textDirection(name)}>{name}</span>
      </ComposerContextLabel>
      <OpensList />
    </>
  );
}

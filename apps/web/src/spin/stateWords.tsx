// A workspace's state in the four words Spinbox's dashboard lists workspaces in (spin-stack/spin,
// internal/words/words.json, workspace_state_in_lists), each with the dashboard's mark: a filled
// circle runs, a dashed ring is on its way, a ring is at rest, a square failed. The page tells each
// environment's state in its own words (window.spinboxEnvironments), one for each of the four.
import type { SpinboxEnvironmentState } from "./environments";

const STATES: Record<SpinboxEnvironmentState, { word: string; mark: string }> = {
  ready: { word: "Running", mark: "rounded-full bg-success" },
  waking: { word: "Starting", mark: "rounded-full border-2 border-dashed border-muted-foreground" },
  asleep: { word: "Stopped", mark: "rounded-full border-2 border-muted-foreground" },
  failed: { word: "Failed", mark: "bg-error" },
};

/** A workspace's state as the dashboard says it: its mark, then its word. */
export function SpinboxState({ state }: { state: SpinboxEnvironmentState }) {
  const { word, mark } = STATES[state];
  return (
    <p className="flex items-center gap-1.5">
      <span aria-hidden className={`inline-flex size-2.5 shrink-0 ${mark}`} />
      {word}
    </p>
  );
}

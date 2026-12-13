// How a task page's Changes tab moves between its changed files (spin-stack/spin#2064): the page's
// j and k reach the client as spin-agent-show-file (spin's dashboard/src/agents/bridge-protocol.ts),
// which the shim hands this window as a "spinbox:show-file" event; pressed in the frame, the changes
// view hears them itself, and they never reach the page.

/** Which way a step goes: the page's ShowFileRequest's file. */
export type FileStep = "next" | "previous";

/** A file the diff panel shows: its code view item, and the path it is revealed by. */
export interface ChangedFile {
  readonly fileKey: string;
  readonly filePath: string;
}

/** What the diff panel lends the changes view: its files in their order, and how it shows one. */
export interface ChangedFiles {
  readonly files: ReadonlyArray<ChangedFile>;
  readonly reveal: (filePath: string) => boolean;
}

/**
 * The file a step lands on from the marked one: the next or the previous, none past either end.
 * From none, or from one the diff no longer has, the first or the last.
 */
export function stepFile(
  files: ReadonlyArray<ChangedFile>,
  marked: string | null,
  step: FileStep,
): ChangedFile | undefined {
  const at = marked === null ? -1 : files.findIndex((file) => file.fileKey === marked);
  if (at === -1) return step === "next" ? files[0] : files.at(-1);
  return files[step === "next" ? at + 1 : at - 1];
}

/** The step a "spinbox:show-file" event asks for; undefined for anything else posted. */
export function readFileStep(detail: unknown): FileStep | undefined {
  if (typeof detail !== "object" || detail === null) return undefined;
  const { file } = detail as { readonly file?: unknown };
  return file === "next" || file === "previous" ? file : undefined;
}

/** Where a keydown was pressed: in a field, or with something of T3's open over the panel. */
export interface KeyPlace {
  readonly inField: boolean;
  readonly t3Open: boolean;
}

/** The step a keydown is: j or k alone, typed outside a field, with nothing of T3's open. */
export function keyStep(
  event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "isComposing">,
  place: KeyPlace,
): FileStep | undefined {
  if (place.inField || place.t3Open || event.isComposing) return undefined;
  if (event.metaKey || event.ctrlKey || event.altKey) return undefined;
  return event.key === "j" ? "next" : event.key === "k" ? "previous" : undefined;
}

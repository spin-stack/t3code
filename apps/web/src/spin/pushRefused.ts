// A push Spinbox's egress proxy refuses - its workspace's agent may read on GitHub and not write, or
// has no account there - reaches T3 Code's server as a git failure, and the server drops git's
// remote: line, which said why (spin-stack/spin#3714). Spinbox tells that sentence of each such
// workspace (pushRefused), and a failed push there says it.
import { GitCommandError } from "@t3tools/contracts/git";
import * as Schema from "effect/Schema";

import { environmentCatalog } from "../connection/catalog";
import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  readSpinboxEnvironments,
  savedEnvironmentId,
  type SpinboxEnvironment,
} from "./environments";

const isGitCommandError = Schema.is(GitCommandError);

/** pushRefused is what Spinbox says of error where it is a failed push in told; else undefined. */
export function pushRefused(
  error: unknown,
  told: SpinboxEnvironment | undefined,
): string | undefined {
  return isGitCommandError(error) &&
    error.operation.startsWith("GitVcsDriver.pushCurrentBranch.push")
    ? told?.pushRefused
    : undefined;
}

/** toldWorkspace is the workspace Spinbox tells that this client saved as environmentId. */
export function toldWorkspace(environmentId: string | null): SpinboxEnvironment | undefined {
  if (environmentId === null || typeof window === "undefined") return undefined;
  const catalog = appAtomRegistry.get(environmentCatalog.catalogValueAtom);
  return readSpinboxEnvironments(window.spinboxEnvironments).find(
    (e) => savedEnvironmentId(catalog, e) === environmentId,
  );
}

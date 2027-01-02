// A new chat of a project of Spinbox's begins in a new workspace (standIn), whichever of the project's is
// on screen: two chats in one checkout step on each other. One that runs is chosen in the composer.
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";

import { environmentCatalog } from "../connection/catalog";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readProject } from "../state/entities";
import { readToldEnvironments, spinboxProjectAt } from "./environments";
import { standInRef } from "./standIn";

/** Where a new chat begins that names project, and not a place in it. */
export function inNewWorkspace(project: EnvironmentProject): EnvironmentProject {
  const projectId = spinboxProjectAt(
    project.environmentId,
    project.workspaceRoot,
    readToldEnvironments(),
    appAtomRegistry.get(environmentCatalog.catalogValueAtom),
  );
  // One the page does not tell, as of a project the person left, has no new workspace.
  return (projectId !== undefined && readProject(standInRef(projectId))) || project;
}

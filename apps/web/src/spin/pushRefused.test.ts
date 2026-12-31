import { GitCommandError } from "@t3tools/contracts/git";
import { describe, expect, it } from "vite-plus/test";

import { readSpinboxEnvironments } from "./environments";
import { pushRefused } from "./pushRefused";

const readOnly =
  "This workspace's agent may read on GitHub and not write there. The workspace's owner can change that on its page, or with 'spin workspace github <workspace> full'.";

const env = {
  workspaceId: "01a1f54c-0b33-7b64-ae5d-36864dcaf9cb",
  environmentId: "e1",
  label: "qboot-walk",
  state: "ready",
  httpBaseUrl: "https://01a1f54c-0b33-7b64-ae5d-36864dcaf9cb.spinbox.invalid/",
  wsBaseUrl: "wss://01a1f54c-0b33-7b64-ae5d-36864dcaf9cb.spinbox.invalid/",
  dir: "/workspace/qboot",
};

const failed = (operation: string, reason?: "authentication_failed") =>
  new GitCommandError({
    operation,
    command: "git push",
    cwd: "/workspace/qboot",
    detail: "Git command exited with a non-zero status.",
    ...(reason ? { reason } : {}),
  });

// T3 Code's server reports a push Spinbox refused as a git failure and drops git's remote: line,
// which said why (spin-stack/spin#3714). Spinbox tells the sentence of each workspace whose agent
// may not write on GitHub, and a failed push there says it.
describe("what a failed push says in a Spinbox workspace", () => {
  const [told] = readSpinboxEnvironments([{ ...env, pushRefused: readOnly }]);

  it.each([
    [
      "the push to a new upstream, read only",
      failed("GitVcsDriver.pushCurrentBranch.pushWithUpstream"),
    ],
    [
      "a push with no account",
      failed("GitVcsDriver.pushCurrentBranch.push", "authentication_failed"),
    ],
  ])("is why Spinbox refused it: %s", (_, error) => {
    expect(pushRefused(error, told)).toBe(readOnly);
  });

  it("is git's own where its agent may write", () => {
    const [full] = readSpinboxEnvironments([env]);
    expect(pushRefused(failed("GitVcsDriver.pushCurrentBranch.push"), full)).toBeUndefined();
  });

  it.each([
    ["a probe before the push", failed("GitVcsDriver.pushCurrentBranch.remoteBranchGone")],
    ["a commit", failed("GitVcsDriver.commit")],
    ["not git's", new Error("Git command failed")],
  ])("is git's own for %s", (_, error) => {
    expect(pushRefused(error, told)).toBeUndefined();
  });

  it("is git's own outside Spinbox", () => {
    expect(pushRefused(failed("GitVcsDriver.pushCurrentBranch.push"), undefined)).toBeUndefined();
  });
});

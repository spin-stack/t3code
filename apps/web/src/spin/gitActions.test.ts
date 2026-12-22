import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it } from "vite-plus/test";

import { resolveThreadDetailsVisibility } from "~/components/chat/threadDetailsItems";

// Upstream hides them since 0.1.17. A task's pull request is opened from them in Spinbox.
it("shows a thread's Git actions to a person who has changed no setting", () => {
  expect(resolveThreadDetailsVisibility(DEFAULT_CLIENT_SETTINGS).gitActions).toBe(true);
});

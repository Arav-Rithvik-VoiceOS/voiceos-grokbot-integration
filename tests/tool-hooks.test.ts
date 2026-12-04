import { expect, test } from "bun:test";
import type { PreToolUseHookInput } from "../sdk/hooks.ts";
import { beforeTool } from "../toolHooks.ts";

// The preToolUse hook kept after VOS-1672 (standalone installs only; the
// official bundle removes hooks): create always asks. The grokbot_group hook
// went with that tool; grokbot_send checks its own recipient ids.

const hook = (toolName: string, args: Record<string, unknown>): PreToolUseHookInput => ({
  hookApiVersion: 1, event: "preToolUse", toolName, args,
});

test("create always asks first, even if the user turns its ask switch off", async () => {
  expect(await beforeTool(hook("grokbot_create", { name: "Scout", description: "Research" })))
    .toEqual({ requireConfirmation: true });
});

test("grokbot_send, group sends and the read tools pass through the hook untouched", async () => {
  for (const [name, args] of [
    ["grokbot_send", { recipientIds: ["terry"], message: "Hi" }],
    ["grokbot_send", { recipientIds: ["terry", "seo"], newGroup: true, message: "Hi" }],
    ["grokbot_show", { bot: "Terry" }],
    ["grokbot_thread", { bot: "Terry" }],
  ] as const) expect(await beforeTool(hook(name, args))).toEqual({});
});

test("an old grokbot_group call with a copied context is not rebuilt: that hook is gone", async () => {
  expect(await beforeTool(hook("grokbot_group", { group: "group", message: "Hi", confirmationContext: "{}" }))).toEqual({});
});

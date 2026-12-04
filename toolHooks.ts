/**
 * The preToolUse hook for this integration's own tools (standalone installs
 * only: the official VoiceOS bundle removes all hooks, see
 * scripts/sync-grokbot-release.mjs).
 *
 * grokbot_create always asks first, even when the user turned its ask switch
 * off (a manifest `confirmation` only sets that switch's default).
 *
 * grokbot_send has no hook: it checks its recipient ids against a fresh roster
 * itself. The grokbot_group hook went with that tool (VOS-1672).
 */
import type { PreToolUseHookInput, HookResult } from "./sdk/hooks.ts";
import { log } from "./client.ts";
import { defineHooks } from "./intentSdk.generated.js";

export async function beforeTool(input: PreToolUseHookInput): Promise<HookResult> {
  if (input.toolName === "grokbot_create") return { requireConfirmation: true };
  return {};
}

type HookServer = Parameters<typeof defineHooks>[0];
export function registerToolHooks(server: HookServer): void {
  defineHooks(server, {
    preToolUse: async (input: PreToolUseHookInput) => {
      const result = await beforeTool(input);
      // stderr only: names and shapes, never message text.
      if (result.decision === "block")
        log(`preToolUse blocked ${input.toolName}: ${result.responseText}`, { args: Object.keys(input?.args ?? {}) });
      return result;
    },
  });
}

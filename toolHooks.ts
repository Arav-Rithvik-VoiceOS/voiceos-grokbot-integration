/**
 * The preToolUse hook for this integration's own tools (standalone installs
 * only: the official VoiceOS bundle removes all hooks, see
 * scripts/sync-grokbot-release.mjs).
 *
 * It does two things, both unchanged from before VOS-1672:
 * - grokbot_create always asks first, even when the user turned its ask
 *   switch off (a manifest `confirmation` only sets that switch's default).
 * - grokbot_group: a confirmation context the model copied from
 *   grokbot_prepare_message is rebuilt before it is drawn: the roster comes
 *   from the live roster, and every row is rebuilt from its text.
 *
 * grokbot_send has no hook: it checks its botId against a fresh roster itself.
 */
import type { PreToolUseHookInput, HookResult } from "./sdk/hooks.ts";
import { type Agent, log } from "./client.ts";
import { confirmationContext, confirmationRows, type ConfirmRow } from "./cards.ts";
import { defineHooks } from "./intentSdk.generated.js";

/** How old a roster the hook may draw from before it reads again. */
const ROSTER_MAX_AGE_MS = 90_000;
/** The host gives preToolUse 2 s in all and fails open past it. */
const ROSTER_WAIT_MS = 1_000;

/** The last roster any tool read, so the hook does not wait on the gateway. */
export class RosterCache {
  private agents: Agent[] = [];
  private updatedAt = 0;

  constructor(private readonly read: () => Promise<Agent[]>, private readonly now = Date.now) {}

  note(agents: Agent[]): void {
    this.agents = agents;
    this.updatedAt = this.now();
  }

  /** The cached roster, read again first when it is old. A slow or failed
   * read falls back to the last roster; with none at all, the error is thrown. */
  async fresh(): Promise<Agent[]> {
    if (this.updatedAt && this.now() - this.updatedAt <= ROSTER_MAX_AGE_MS) return this.agents;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      this.note(await Promise.race([
        this.read(),
        new Promise<never>((_, fail) => {
          timer = setTimeout(() => fail(new Error("Grok Bot is slow to answer. Try again in a moment.")), ROSTER_WAIT_MS);
        }),
      ]));
    } catch (error) {
      if (!this.agents.length) throw error;
    } finally {
      clearTimeout(timer);
    }
    return this.agents;
  }
}

/** A model-copied confirmationContext, or undefined when missing or mangled. */
function copiedContext(value: unknown): Record<string, any> | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const context = JSON.parse(value);
    return context && typeof context === "object" && !Array.isArray(context) ? context : undefined;
  } catch { return undefined; }
}

/** A group send's recipients are verified when it runs; here its prepared
 * context is only made safe to draw: roster from the live cache, rows rebuilt. */
async function beforeGroup(input: PreToolUseHookInput, roster: RosterCache): Promise<HookResult> {
  if (input.args.confirmationContext === undefined) return {};
  let agents: Agent[];
  try { agents = await roster.fresh(); }
  catch (error) { return { decision: "block", responseText: (error as Error).message }; }
  const copied = copiedContext(input.args.confirmationContext)?.threads;
  const threads: Record<string, ConfirmRow[]> = {};
  for (const g of agents.filter(a => a.isGroup))
    if (Array.isArray(copied?.[g.id])) threads[g.id] = confirmationRows(copied[g.id], true);
  const members = (Array.isArray(input.args.members) ? input.args.members : String(input.args.members ?? "").split(","))
    .filter((m): m is string => typeof m === "string").map(m => m.trim());
  return { updatedArgs: { ...input.args, confirmationContext: confirmationContext(agents, threads, members) } };
}

export async function beforeTool(input: PreToolUseHookInput, roster: RosterCache): Promise<HookResult> {
  if (input.toolName === "grokbot_create") return { requireConfirmation: true };
  if (input.toolName === "grokbot_group") return beforeGroup(input, roster);
  return {};
}

type HookServer = Parameters<typeof defineHooks>[0];
export function registerToolHooks(server: HookServer, roster: RosterCache): void {
  defineHooks(server, {
    preToolUse: async (input: PreToolUseHookInput) => {
      const result = await beforeTool(input, roster);
      // stderr only: names and shapes, never message text.
      if (result.decision === "block")
        log(`preToolUse blocked ${input.toolName}: ${result.responseText}`, { args: Object.keys(input?.args ?? {}) });
      return result;
    },
  });
}

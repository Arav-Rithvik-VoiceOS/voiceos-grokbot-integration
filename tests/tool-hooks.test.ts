import { expect, test } from "bun:test";
import type { PreToolUseHookInput } from "../sdk/hooks.ts";
import { RosterCache, beforeTool } from "../toolHooks.ts";
import type { Agent } from "../client.ts";

// The preToolUse hook kept after VOS-1672 (standalone installs only; the
// official bundle removes hooks). Moved from intents.test.ts unchanged in intent:
// create always asks, and a copied group context is rebuilt before it is drawn.

const agents: Agent[] = [
  { id: "terry", name: "Terry", avatarColor: "magenta", avatarShape: "pebble" },
  { id: "seo", name: "SEO Master", avatarColor: "green", avatarShape: "hex" },
  { id: "group", name: "Blog Generation", isGroup: true, memberIds: ["terry", "seo"] },
];
const hook = (toolName: string, args: Record<string, unknown>): PreToolUseHookInput => ({
  hookApiVersion: 1, event: "preToolUse", toolName, args,
});
const ctx = (r: { updatedArgs?: Record<string, unknown> }) => JSON.parse(r.updatedArgs!.confirmationContext as string);

test("create always asks first, even if the user turns its ask switch off", async () => {
  expect(await beforeTool(hook("grokbot_create", { name: "Scout", description: "Research" }), new RosterCache(async () => agents)))
    .toEqual({ requireConfirmation: true });
});

test("grokbot_send and the read tools pass through the hook untouched", async () => {
  const roster = new RosterCache(async () => agents);
  for (const name of ["grokbot_send", "grokbot_show", "grokbot_thread"])
    expect(await beforeTool(hook(name, { botId: "terry", message: "Hi" }), roster)).toEqual({});
});

test("copied group rows are rebuilt: markup from their text, roster from the live cache", async () => {
  const roster = new RosterCache(async () => agents);
  const evil = [
    { id: "1", from: 'bot"><img src=x onerror=alert(1)>', text: "**Done**", html: '<img src=x onerror="parent.postMessage(1)">' },
    { id: "2", from: "me", text: "Plan", t: "5m", junk: "<script>" },
  ];
  const group = await beforeTool(hook("grokbot_group", { group: "group", message: "Hi", confirmationContext: JSON.stringify({ bots: [{ id: "terry", name: "Terry", shape: 'x" onmouseover="alert(1)' }], groups: [], threads: { group: evil } }) }), roster);
  const g = ctx(group);
  expect(g.bots.map((b: { shape: string }) => b.shape)).toEqual(["pebble", "hex"]);
  expect(g.groups).toEqual([expect.objectContaining({ id: "group", members: ["terry", "seo"] })]);
  expect(g.threads.group).toEqual([
    { id: "1", from: "bot", text: "**Done**", html: "<p><strong>Done</strong></p>\n" },
    { id: "2", from: "me", t: "5m", text: "Plan" },
  ]);
  expect(JSON.stringify(g)).not.toContain("onerror");
  // No context: the card's own frozen roster applies, untouched.
  expect(await beforeTool(hook("grokbot_group", { group: "group", message: "Hi" }), roster)).toEqual({});
});

test("a stale or failed roster is read again before a group context is drawn, and falls back to the last one", async () => {
  let now = 1000;
  let fail = false;
  let reads = 0;
  const roster = new RosterCache(async () => { reads++; if (fail) throw new Error("gateway down"); return agents; }, () => now);
  const args = { group: "group", message: "Hi", confirmationContext: "{}" };
  expect(ctx(await beforeTool(hook("grokbot_group", args), roster)).groups).toHaveLength(1);
  expect(reads).toBe(1);
  // Fresh enough: no second read.
  await beforeTool(hook("grokbot_group", args), roster);
  expect(reads).toBe(1);
  now += 91_000;
  fail = true;
  expect(ctx(await beforeTool(hook("grokbot_group", args), roster)).groups).toHaveLength(1);
  expect(reads).toBe(2);
  // With no roster at all, the hook blocks and says why.
  const empty = new RosterCache(async () => { throw new Error("gateway down"); });
  expect(await beforeTool(hook("grokbot_group", args), empty)).toEqual({ decision: "block", responseText: "gateway down" });
});

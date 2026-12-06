// VOS-1672: was tests/tool-surfaces.test.ts, moved here unchanged except for its
// "../" paths. ../tool-surfaces.test.ts runs it in its own process.
import { expect, mock, test } from "bun:test";
import manifest from "../../voiceos.integration.json";
import { GET_BOTS_DESCRIPTION, LIST_DESCRIPTION, SEND_DESCRIPTION, SEND_MODEL_DESCRIPTION } from "../../messaging.ts";

// The user reads the manifest's short text. The model reads the longer routing
// text the server registers on each MCP tool. Capture what the server registers.
const configs = new Map<string, { title?: string; description?: string }>();
mock.module("@modelcontextprotocol/sdk/server/mcp.js", () => ({ McpServer: class {
  server = { request: async () => ({}), setNotificationHandler() {}, setRequestHandler() {} };
  registerTool(name: string, config: { title?: string; description?: string }) { configs.set(name, config); return { update() {} }; }
  tool() {}
  sendToolListChanged() {}
  async connect() {}
} }));
await import("../../server.src.ts");

const tools = manifest.tools as Array<{ name: string; title?: string; description: string; visibility?: string }>;
const visible = tools.filter(t => (t.visibility ?? "user") === "user");
const FOUR = ["view_bot_desktop_live", "grokbot_show", "grokbot_send", "grokbot_create"];

test("the user sees exactly four tools", () => {
  expect(visible.map(t => t.name).sort()).toEqual([...FOUR].sort());
  expect(visible.map(t => t.title).sort()).toEqual(["Create a bot", "Message a bot", "Show bots", "View a bot's live screen"]);
});

test("list and help are agent-only but the agent can still call them", () => {
  for (const name of ["grokbot_list", "grokbot_help"]) {
    expect(tools.find(t => t.name === name)?.visibility).toBe("agent");
    expect(configs.has(name)).toBe(true);
  }
});

test("user-visible descriptions are short, plain sentences", () => {
  for (const t of visible) {
    expect(t.description.length).toBeLessThanOrEqual(90);
    expect(t.description.split(/[.!?]\s/).length).toBeLessThanOrEqual(2);
    expect(t.description).not.toMatch(/use when/i);
  }
});

test("the model still gets routing text from the server for every user-visible tool", () => {
  for (const t of visible) {
    const registered = configs.get(t.name)!;
    expect(registered.title).toBe(t.title);
    expect(registered.description).toMatch(/Use when/);
    expect(registered.description!.length).toBeGreaterThan(t.description.length);
  }
  expect(configs.get("grokbot_send")!.description).toBe(SEND_MODEL_DESCRIPTION);
  expect(tools.find(t => t.name === "grokbot_send")!.description).toBe(SEND_DESCRIPTION);
});

test("agent-only tools keep their full routing text in the manifest", () => {
  for (const name of ["grokbot_list", "get_grokbots", "grokbot_help", "grokbot_thread"]) {
    expect(tools.find(t => t.name === name)!.description).toMatch(/Use when|Use for/);
  }
});

// VOS-1672: get_grokbots is the model's own lookup before grokbot_send and
// shows nothing; grokbot_list is the card the user asks for. Each text names
// the other, so the model never swaps them.
test("get_grokbots and grokbot_list each say when to use the other", () => {
  expect(tools.find(t => t.name === "get_grokbots")?.visibility).toBe("agent");
  expect(configs.get("get_grokbots")!.description).toBe(GET_BOTS_DESCRIPTION);
  expect(configs.get("grokbot_list")!.description).toBe(LIST_DESCRIPTION);
  expect(tools.find(t => t.name === "get_grokbots")!.description).toBe(GET_BOTS_DESCRIPTION);
  expect(tools.find(t => t.name === "grokbot_list")!.description).toBe(LIST_DESCRIPTION);
  // Every tool that takes a bot or group id names get_grokbots as its first step (VOS-1672).
  for (const name of ["grokbot_send", "grokbot_show", "grokbot_thread", "view_bot_desktop_live"]) expect(GET_BOTS_DESCRIPTION).toContain(name);
  expect(GET_BOTS_DESCRIPTION).toContain("shows nothing to the user");
  expect(GET_BOTS_DESCRIPTION).toContain("use grokbot_list for that");
  expect(LIST_DESCRIPTION).toContain("Never call it as a step before messaging a bot");
  expect(LIST_DESCRIPTION).toContain("get_grokbots");
  expect(SEND_MODEL_DESCRIPTION).toContain("First call get_grokbots");
  expect(SEND_MODEL_DESCRIPTION).not.toContain("grokbot_list");
});

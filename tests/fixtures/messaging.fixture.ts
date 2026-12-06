// VOS-1672: was tests/messaging.test.ts, moved here unchanged except for its
// "../" paths. ../messaging.test.ts runs it in its own process.
import { beforeEach, expect, mock, test } from "bun:test";
import * as actual from "../../client.ts";
import { toBot } from "../../cards.ts";

// Replace only external boundaries. These tests run the production handlers and cards.
const resolveReal = actual.resolveAgent;
const handlers = new Map<string, (args: any) => Promise<any>>();
const requestHandlers = new Map<string, (req: any) => Promise<any>>();
let openedChats: string[] = [];
const bots: actual.Agent[] = [
  { id: "p", name: "Piper", avatarColor: "orange" },
  { id: "f", name: "Finch", avatarColor: "green" },
  { id: "t", name: "Theo", avatarColor: "blue" },
];
let agents: actual.Agent[], writes: any[], rejectSend: boolean, unknownSend = false, createTimesOut = false;
let rosterError: actual.IntegrationError | undefined;
let signedInState: boolean | undefined;
let connectedBefore = false;
let appOpens = 0;
let rosterReadWakes: boolean[] = [];
let publishCreated = true;
const EARLIER: actual.TranscriptEntry[] = [{ kind: "message", role: "user", content: "Earlier message", id: "old" }];
let tail: actual.TranscriptEntry[] = EARLIER;
let tailCursor: number | undefined;
let tailFails = false;
let desktopProbe: Awaited<ReturnType<typeof actual.agentScreen>>;
let computerWindows: Array<{ botId: string; botName: string; wsUrl: string }>;
mock.module("@modelcontextprotocol/sdk/server/mcp.js", () => ({ McpServer: class {
  server = {
    request: async () => ({ notificationId: "test" }),
    setNotificationHandler() {},
    setRequestHandler(schema: any, handler: any) { requestHandlers.set(schema.shape.method.value, (req) => handler(schema.parse(req))); },
  };
  registerTool(name: string, _schema: any, handler: any) { handlers.set(name, handler); return { update() {} }; }
  tool(name: string, _description: string, _schema: any, handler: any) { handlers.set(name, handler); }
  sendToolListChanged() {}
  async connect() {}
} }));
mock.module("../../client.ts", () => ({
  ...actual,
  log: () => {},
  listAgents: async () => { rosterReadWakes.push(actual.isWaking()); if (rosterError) throw rosterError; return agents; },
  grokBotSignIn: () => signedInState,
  hasGrokBotApp: () => true,
  hasConnectedBefore: () => connectedBefore,
  openGrokBotApp: () => { appOpens++; },
  listAllAutomations: async () => [],
  createAgent: async (name: string) => {
    const bot = { id: "created", name };
    writes.push(["createBot", name]);
    if (publishCreated) agents.push(bot);
    return bot;
  },
  resolveAgent: async (name: string, list = agents) => resolveReal(name, list),
  transcriptTail: async () => {
    if (tailFails) throw new actual.IntegrationError("upstream", "transcript read failed");
    return { entries: tail, ...(tailCursor !== undefined ? { nextBeforeSeq: tailCursor } : {}) };
  },
  agentScreen: async () => desktopProbe,
  openBotChat: async (id: string) => { openedChats.push(id); },
  openComputerWindow: async (input: { botId: string; botName: string; wsUrl: string }) => {
    computerWindows.push(input);
    return { reused: false };
  },
  uploadAttachment: async (id: string, name: string, base64: string) => {
    writes.push(["upload", id, name, base64]);
    return "/bot/uploads/" + name;
  },
  sendPrompt: async (id: string, message: string, files: actual.SentAttachment[] = []) => {
    writes.push(["send", id, message, ...(files.length ? [files] : [])]);
    if (rejectSend) throw new actual.IntegrationError("upstream", "Send failed");
    if (unknownSend) throw new (await import("../../browserSession.ts")).DeliveryUnknown("Delivery is unknown. Check the conversation before sending again.");
    return { accepted: true };
  },
  createGroup: async (name: string, members: string[]) => {
    writes.push(["create", name, members]);
    if (createTimesOut) throw new actual.IntegrationError("timeout", "Grok Bot didn't respond in time. Try again in a moment.");
    const group = { id: "new", name, isGroup: true, memberIds: members };
    agents.push(group); return group;
  },
  setGroupMembers: async (id: string, members: string[]) => {
    writes.push(["members", id, members]);
    agents.find(a => a.id === id)!.memberIds = members;
  },
  renameGroup: async (group: actual.Agent, name: string) => {
    writes.push(["name", group.id, name]);
    group.name = name;
  },
}));
// server.ts is the published bundle (client.ts inlined), so mocks never reach it.
await import("../../server.src.ts");
// grokbot_send takes the exact recipientIds the model copied from
// get_grokbots's result (botList.ts); nothing prepares or pins them first (VOS-1672).
const call = async (name: string, args: any, metadata?: Record<string, unknown>) => {
  try {
    const handler = handlers.get(name)! as (args: any, extra: any) => Promise<any>;
    const response = await handler(args, { _meta: metadata });
    return { ...JSON.parse(response.content[0].text), isError: response.isError };
  } catch (error) { return { isError: true, error: String(error) }; }
};
const demoOf = (html: string) => JSON.parse(html.match(/const DEMO=(.*);/)![1]);
const cardData = (r: any) => demoOf(r._voiceos_glance.blocks[0].html);
beforeEach(() => {
  // These tests are about who gets a send, so "Ask before sending" is off
  // here; send-bot-id.test.ts covers the setting itself (VOS-1672).
  process.env.ASK_BEFORE_SENDING = "false";
  agents = [...bots.map(a => ({ ...a })), { id: "g", name: "Study group", isGroup: true, memberIds: ["p", "f"] }];
  writes = []; rejectSend = false; unknownSend = false; createTimesOut = false;
  rosterError = undefined; signedInState = undefined; connectedBefore = false; appOpens = 0; rosterReadWakes = [];
  publishCreated = true;
  tail = EARLIER;
  tailCursor = undefined;
  tailFails = false;
  desktopProbe = { live: false, boxState: "absent" };
  computerWindows = [];
  openedChats = [];
});

test("notch attachment bytes upload to the chosen bot or group before a single message", async () => {
  const bytes = Buffer.from([0, 255, 128, 1, 0]);
  const meta = { "com.voiceos/attachments": { attached_file_0: { name: "proof.bin", base64: bytes.toString("base64") } } };
  for (const [tool, recipient, id] of [["grokbot_send", { recipientIds: ["p"] }, "p"], ["grokbot_send", { recipientIds: ["g"] }, "g"]] as const) {
    writes.length = 0;
    const r = await call(tool, { ...recipient, files: ["attached_file_0"] }, meta);
    expect(r.sent).toBe(true);
    expect(writes).toEqual([
      ["upload", id, "proof.bin", bytes.toString("base64")],
      ["send", id, "", [{ name: "proof.bin", path: "/bot/uploads/proof.bin", sha256: expect.any(String) }]],
    ]);
  }
  writes.length = 0;
  for (const args of [
    { recipientIds: ["p"], files: ["attached_file_1"] },
    { recipientIds: ["p"], files: ["/private/secret"] },
    // A name is not an id: with files, the user must say which bot.
    { recipientIds: ["Piper"], files: ["attached_file_0"] },
  ]) expect((await call("grokbot_send", args, meta)).isError).toBe(true);
  expect(writes).toEqual([]);
});

test("a card or notch cannot send a file one byte over the 4 MB limit", async () => {
  const bytes = Buffer.alloc(4 * 1024 * 1024 + 1, 128);
  const base64 = bytes.toString("base64");
  expect((await call("grokbot_send", { recipientIds: ["p"], files: ["attached_file_0"] }, {
    "com.voiceos/attachments": { attached_file_0: { name: "big.mov", base64 } },
  })).isError).toBe(true);
  const r = await call("grokbot_card_upload", { bot: "p", uploadId: "big", name: "big.mov", total: base64.length, offset: 0, chunk: base64 });
  expect(r).toMatchObject({ ok: false, message: expect.stringContaining("4 MB") });
  expect(writes).toEqual([]);
});

test("an offline bot returns a clear result without opening a computer window", async () => {
  const r = await call("grokbot_open_computer_window", { bot: "Piper" });
  expect(r).toMatchObject({
    opened: false,
    bot: "Piper",
    live: false,
    message: "Piper's computer is not running right now.",
  });
  expect(computerWindows).toEqual([]);
  expect(r._voiceos_glance).toBeUndefined();
});

test("a live bot opens one native interactive computer window with plain JSON", async () => {
  const wsUrl = "wss://pod.cursorvm.com/websockify?token=5&network_token=secret";
  desktopProbe = { live: true, wsUrl, viewerUrl: "https://pod.cursorvm.com/vnc.html" };
  const r = await call("grokbot_open_computer_window", { bot: "Piper" });
  expect(computerWindows).toEqual([{ botId: "p", botName: "Piper", botColor: toBot(bots[0]).color, botShape: toBot(bots[0]).shape, wsUrl }]);
  expect(r).toMatchObject({
    opened: true,
    bot: "Piper",
    live: true,
    viewOnly: false,
    message: "Opened Piper's computer in an interactive window.",
  });
  expect(r._voiceos_glance).toBeUndefined();
});

test("the computer-window tool accepts the exact bot ID carried by a screen card", async () => {
  const wsUrl = "wss://pod.cursorvm.com/websockify?token=5&network_token=secret";
  desktopProbe = { live: true, wsUrl, viewerUrl: "https://pod.cursorvm.com/vnc.html" };

  const r = await call("grokbot_open_computer_window", { bot: "p" });

  expect(r.opened).toBe(true);
  expect(r.bot).toBe("Piper");
  expect(computerWindows).toEqual([{ botId: "p", botName: "Piper", botColor: toBot(bots[0]).color, botShape: toBot(bots[0]).shape, wsUrl }]);
});

test("asking for a bot's screen opens the roster card on its screen pane", async () => {
  desktopProbe = {
    live: true,
    wsUrl: "wss://pod.cursorvm.com/websockify?token=5&network_token=secret",
    viewerUrl: "https://pod.cursorvm.com/vnc.html",
  };

  const r = await call("view_bot_desktop_live", { bot: "p" });
  const html = r._voiceos_glance.blocks[0].html;
  const manifest = await Bun.file(new URL("../../voiceos.integration.json", import.meta.url)).json();
  const tool = manifest.tools.find((candidate: any) => candidate.name === "grokbot_open_computer_window");

  expect(r.live).toBe(true);
  expect(tool.uiCallable).toBe(true);
  expect(tool.confirmation).toBeUndefined();
  // One card for the screen: the show card (with its back button), opened on Piper's screen pane.
  expect(html).toContain('"open":{"bot":"p","screen":true}');
  expect(html).toContain("const ScreenPane=");
  expect(html).toContain("grokbot_open_computer_window");
  // The pane fetches the feed itself; the card never carries the socket's token.
  expect(html).not.toContain("network_token=secret");
});

test("a name or a partial name is never a recipient id: the bot list opens and nothing is sent", async () => {
  agents.push({ id: "j", name: "Jameson" });
  for (const id of ["James", "Jameson", "jam", "Study group", "missing-id", ""]) {
    const r = await call("grokbot_send", { recipientIds: [id], message: "Hello" });
    expect(r).toMatchObject({ opened: true, sent: false, needsBot: true });
    expect(cardData(r).data.bots.length).toBeGreaterThan(0);
  }
  expect(writes).toEqual([]);
});
test("an exact bot id sends to that bot even when two bots share its name", async () => {
  agents.push({ id: "j", name: "Jerome · BISV Hacks", title: "Sponsorships" }, { id: "j2", name: "Jerome · BISV Hacks" });
  expect((await call("grokbot_send", { recipientIds: ["j2"], message: "Hello" })).botId).toBe("j2");
  expect((await call("grokbot_card_send", { bot: "j", message: "Hello" })).botId).toBe("j");
  expect(writes).toEqual([["send", "j2", "Hello."], ["send", "j", "Hello"]]);
});
test("show, read and live screen take only an exact id: a name, part of a name or \"unsure\" finds nothing (VOS-1672)", async () => {
  desktopProbe = { live: false };
  for (const bot of ["Piper", "piper", "Pip", "Study group", "unsure", "missing-id", ""]) {
    for (const tool of ["grokbot_show", "grokbot_thread", "view_bot_desktop_live"]) {
      const r = await call(tool, { bot });
      if (tool === "grokbot_show" && bot === "") { expect(r.isError).toBeFalsy(); continue; } // no bot: the roster
      expect(r.isError).toBe(true);
      expect(JSON.stringify(r)).toContain("Which bot");
    }
  }
  // A group has no computer of its own: the live screen takes bot ids only.
  expect((await call("view_bot_desktop_live", { bot: "g" })).isError).toBe(true);
  expect((await call("grokbot_show", { bot: "g" })).isError).toBeFalsy();
  expect((await call("grokbot_thread", { bot: "g" })).isError).toBeFalsy();
  expect(writes).toEqual([]);
});
test("an exact id opens the right bot even when two bots share its name (VOS-1672)", async () => {
  agents.push({ id: "j", name: "Jerome" }, { id: "j2", name: "Jerome" });
  expect(cardData(await call("grokbot_show", { bot: "j2" })).args.open).toEqual({ bot: "j2" });
  expect((await call("grokbot_thread", { bot: "j2" })).botId).toBe("j2");
});
test("a group edit from the card saves at once, by exact id, with no send (VOS-1672)", async () => {
  const renamed = await call("grokbot_card_group_edit", { group: "g", name: "  Homework crew " });
  expect(renamed).toMatchObject({ ok: true, group: "g", name: "Homework crew", members: ["p", "f"] });
  const moved = await call("grokbot_card_group_edit", { group: "g", members: ["p", "t", "t"] });
  expect(moved).toMatchObject({ ok: true, members: ["p", "t"] });
  // Nothing changed: no write.
  await call("grokbot_card_group_edit", { group: "g", members: ["t", "p"], name: "Homework crew" });
  expect(writes).toEqual([["name", "g", "Homework crew"], ["members", "g", ["p", "t"]]]);
  // Refused: a name or a bot instead of an id, an unknown member, no members, an empty name.
  for (const args of [{ group: "Homework crew", name: "X" }, { group: "p", name: "X" }, { group: "g", members: ["Piper"] }, { group: "g", members: ["g"] }, { group: "g", members: [] }, { group: "g", name: "  " }]) {
    expect(await call("grokbot_card_group_edit", args)).toMatchObject({ ok: false });
  }
  expect(writes).toHaveLength(2);
});
// VOS-1672: a create that timed out may still have made the group, so the
// card is told to check Grok Bot, never to try again.
test("a new-group create that times out answers 'check Grok Bot', not 'try again'", async () => {
  createTimesOut = true;
  const r = await call("grokbot_card_group_create", { members: ["p", "t"], groupName: "Duo" });
  expect(r).toMatchObject({ ok: false, unconfirmed: true });
  expect(r.message).toContain("Check Grok Bot before sending again.");
  expect(r.message).not.toMatch(/try again/i);
  expect(writes).toEqual([["create", "Duo", ["p", "t"]]]);
});
test("creation reports pending registration without inventing a roster entry", async () => {
  publishCreated = false;
  const r = await call("grokbot_create", { name: "James", description: "Help" });
  expect(r.created).toBe(true);
  expect(r.readyToMessage).toBe(false);
  expect(cardData(r).data.bots.some((b: any) => b.name === "James")).toBe(false);
  // Not on the roster yet: its id opens the bot list instead of sending.
  expect(await call("grokbot_send", { recipientIds: ["created"], message: "Hi" })).toMatchObject({ sent: false, needsBot: true });
  agents.push({ id: "created", name: "James" });
  expect(await call("grokbot_send", { recipientIds: ["created"], message: "Hi" })).toMatchObject({ sent: true, botId: "created" });
  expect(writes.filter(w => w[0] === "send")).toEqual([["send", "created", "Hi."]]);
});

test("voice send sends at once and opens the bot's chat pane with the message marked sent (it flies in)", async () => {
  const r = await call("grokbot_send", { recipientIds: ["p"], message: "Hello." });
  expect(writes).toEqual([["send", "p", "Hello."]]);
  expect(r).toMatchObject({ sent: true, bot: "Piper", botId: "p", sentMessage: "Hello." });
  expect(cardData(r).args).toEqual({ open: { bot: "p" }, message: "Hello.", sent: true });
  // History is read before the send, so the card never shows the message twice.
  expect(cardData(r).data.threads.p.map((i: any) => i.text)).not.toContain("Hello.");
  expect(r._voiceos_glance.blocks[0].html).toContain('<title>Your Bots</title>');
});
test("voice to a group id sends to that group at once and opens its chat pane marked sent", async () => {
  const r = await call("grokbot_send", { recipientIds: ["g"], message: "Team note." });
  expect(writes).toEqual([["send", "g", "Team note."]]);
  expect(r).toMatchObject({ sent: true, group: "Study group", groupId: "g", sentMessage: "Team note." });
  expect(cardData(r).args).toEqual({ open: { group: "g" }, message: "Team note.", sent: true });
});
test("voice to two bot ids sends to the group with exactly those bots, and never edits it", async () => {
  const r = await call("grokbot_send", { recipientIds: ["f", "p"], groupName: "Research", message: "Hi." });
  expect(writes).toEqual([["send", "g", "Hi."]]);
  expect(r).toMatchObject({ sent: true, group: "Study group", groupId: "g" });
  expect(cardData(r).data.groups.find((g: any) => g.id === "g").name).toBe("Study group");
});
test("voice to two bot ids with no such group creates the group, sends, and opens its chat", async () => {
  const r = await call("grokbot_send", { recipientIds: ["p", "t"], groupName: "Research", message: "Kickoff." });
  expect(writes).toEqual([["create", "Research", ["p", "t"]], ["send", "new", "Kickoff."]]);
  expect(r).toMatchObject({ sent: true, created: true, group: "Research", groupId: "new", members: ["Piper", "Theo"] });
  expect(cardData(r).args).toEqual({ open: { group: "new" }, message: "Kickoff.", sent: true });
  expect(cardData(r).data.groups.some((g: any) => g.id === "new")).toBe(true);
});
test("voice newGroup keeps the message as a draft on the new-group pane, even with Ask off and a group of those bots", async () => {
  const r = await call("grokbot_send", { recipientIds: ["p", "f"], newGroup: true, groupName: "Research", message: "Draft." });
  expect(writes).toEqual([]);
  expect(r).toMatchObject({ sent: false, drafted: true, newGroup: true, draftMessage: "Draft." });
  expect(cardData(r).args).toEqual({ open: { members: ["p", "f"], groupName: "Research", newGroup: true }, message: "Draft." });
  // The pane's Send makes a new group, not a send to the Study group.
  const sent = await call("grokbot_card_send", { members: ["p", "f"], groupName: "Research", newGroup: true, message: "Draft." });
  expect(sent).toMatchObject({ sent: true, created: true, group: "new" });
  expect(writes).toEqual([["create", "Research", ["p", "f"]], ["send", "new", "Draft."]]);
});
test("host string member edits are saved on an existing group before a card send", async () => {
  const r = await call("grokbot_card_send", { group: "g", members: "p,t", groupName: "Research", message: "Draft" });
  expect(writes).toEqual([["members", "g", ["p", "t"]], ["name", "g", "Research"], ["send", "g", "Draft"]]);
  expect(r.sent).toBe(true);
  expect(r.receipt).toBeUndefined();
});
test("voice send to a bot or a new group with no message still opens (never errors) and never writes", async () => {
  const send = await call("grokbot_send", { recipientIds: ["p"] });
  expect(send).toMatchObject({ opened: true, sent: false, bot: "Piper", botId: "p" });
  const group = await call("grokbot_send", { recipientIds: ["p", "t"] });
  expect(group).toMatchObject({ opened: true, sent: false, newGroup: true, message: "Opened a new group with Piper, Theo. Nothing was sent." });
  expect(writes).toEqual([]);
});
test("card group send persists edited members and name on the same existing group, with no receipt", async () => {
  const r = await call("grokbot_card_send", { group: "g", members: ["p", "t"], groupName: "Research", message: "Edited" });
  expect(writes).toEqual([["members", "g", ["p", "t"]], ["name", "g", "Research"], ["send", "g", "Edited"]]);
  expect(r).toMatchObject({ sent: true, group: "g", groupName: "Research", members: ["p", "t"] });
  expect(r.receipt).toBeUndefined();
  expect(r._voiceos_glance).toBeUndefined();
});
test("unknown members cannot be silently omitted from the recipients", async () => {
  const r = await call("grokbot_card_send", { members: ["p", "t", "missing"], message: "Start" });
  expect(r.isError).toBe(true);
  expect(writes).toEqual([]);
});
test("card send delivers once and returns no receipt; the card stays open", async () => {
  const r = await call("grokbot_card_send", { bot: "Piper", message: "From the card" });
  expect(writes).toEqual([["send", "p", "From the card"]]);
  expect(r).toMatchObject({ sent: true, bot: "Piper", botId: "p", sentMessage: "From the card" });
  expect(r.receipt).toBeUndefined();
  expect(r._voiceos_glance).toBeUndefined();
});
test("card send refuses empty text and unknown bots without sending", async () => {
  expect((await call("grokbot_card_send", { bot: "Piper", message: "   " })).isError).toBe(true);
  expect((await call("grokbot_card_send", { bot: "Nobody", message: "Hi" })).isError).toBe(true);
  expect(writes).toEqual([]);
});
test("a card send on an existing group reports created:false, and a brand-new group's first send reports created:true — neither returns a receipt", async () => {
  const edited = await call("grokbot_card_send", { group: "g", members: ["p", "t"], groupName: "Research", message: "Edited" });
  expect(writes).toEqual([["members", "g", ["p", "t"]], ["name", "g", "Research"], ["send", "g", "Edited"]]);
  expect(edited).toMatchObject({ sent: true, created: false, group: "g", groupName: "Research", members: ["p", "t"], sentMessage: "Edited" });
  expect(edited.receipt).toBeUndefined();
  writes = [];
  const created = await call("grokbot_card_send", { members: ["p", "f"], groupName: "Study", message: "Start" });
  expect(writes).toEqual([["create", "Study", ["p", "f"]], ["send", "new", "Start"]]);
  expect(created).toMatchObject({ sent: true, created: true, group: "new", groupName: "Study", members: ["p", "f"], sentMessage: "Start" });
  expect(created.receipt).toBeUndefined();
  expect((await call("grokbot_card_send", { message: "no recipient" })).isError).toBe(true);
});
test("the roster card sends only through the confirm-less card tool", async () => {
  const adapter = await Bun.file(new URL("../../widgets/show-adapter.js", import.meta.url)).text();
  const show = await Bun.file(new URL("../../widgets/show.html", import.meta.url)).text();
  for (const src of [adapter, show]) {
    expect(src).toContain("'grokbot_card_send'");
    expect(src).not.toMatch(/name: (isGroup \? )?'grokbot_(send|group)'/);
    expect(src).not.toContain("invoke('grokbot_send'");
  }
});
test("card send to a group (picked as bot) sends once with no receipt", async () => {
  const r = await call("grokbot_card_send", { bot: "Study group", message: "From the card" });
  expect(writes).toEqual([["send", "g", "From the card"]]);
  expect(r).toMatchObject({ sent: true, group: "g", groupName: "Study group", sentMessage: "From the card" });
  expect(r.receipt).toBeUndefined();
  expect(r._voiceos_glance).toBeUndefined();
});
test("a follow-up card send on an existing group leaves members and name alone", async () => {
  const r = await call("grokbot_card_send", { group: "g", message: "One more thing" });
  expect(writes).toEqual([["send", "g", "One more thing"]]);
  expect(r.sent).toBe(true);
  expect(r.receipt).toBeUndefined();
});
test("a failed card send never marks sent and never returns a receipt", async () => {
  rejectSend = true;
  const r = await call("grokbot_card_send", { bot: "Piper", message: "Hello" });
  expect(r.isError).toBe(true);
  expect(r.sent).not.toBe(true);
  expect(r.receipt).toBeUndefined();
});

test("a deleted bot's stale id opens the bot list with the message, and never sends", async () => {
  agents = agents.filter(a => a.id !== "p");
  const r = await call("grokbot_send", { recipientIds: ["p"], message: "Hi" });
  expect(r).toMatchObject({ opened: true, sent: false, needsBot: true });
  expect(cardData(r).data.bots.map((b: any) => b.id)).not.toContain("p");
  expect(writes).toEqual([]);
});
test("deleted group members never send", async () => {
  agents = agents.filter(a => a.id !== "p");
  expect(await call("grokbot_send", { recipientIds: ["p", "f"], message: "Hello" })).toMatchObject({ sent: false, needsBot: true });
  expect((await call("grokbot_card_send", { group: "g", message: "Hello" })).isError).toBe(true);
  expect(writes).toEqual([]);
});

test("existing groups keep one member after removal; empty groups cannot send", async () => {
  const empty = await call("grokbot_card_send", { group: "g", members: [], message: "Hi" });
  expect(empty.isError).toBe(true);
  expect(writes).toEqual([]);
  const one = await call("grokbot_card_send", { group: "g", members: ["p"], message: "Hi" });
  expect(one.sent).toBe(true);
  expect(writes).toEqual([["members", "g", ["p"]], ["send", "g", "Hi"]]);
});
test("script-like text and template-token text remain message data", async () => {
  const message = '</script><script>throw new Error("injected")</script> __VOICEOS_RFB__ $&.';
  const r = await call("grokbot_send", { recipientIds: ["p"], message });
  expect(cardData(r).args.message).toBe(message);
  const scripts = [...r._voiceos_glance.blocks[0].html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  expect(scripts).toHaveLength(1);
  expect(() => new Function(scripts[0][1])).not.toThrow();
});
test("a pending connect card reaches the model as where to connect; a connected one stays silent", async () => {
  tail = [
    { kind: "send-message", message: { type: "connector", connector: "Gmail" }, id: "c1" },
    { kind: "send-message", message: { type: "connector", connector: "Google Calendar", variant: "connected" }, id: "c2" },
  ];
  const r = await call("grokbot_thread", { bot: "p" });
  expect(r.thread).toHaveLength(1);
  expect(r.thread[0].text).toContain("connect Gmail");
  expect(r.thread[0].text).toContain("Open in Grok Bot");
});
test("reading a thread gives the model the message text and no card by default", async () => {
  tail = [
    { kind: "message", role: "user", content: "What is my homework?", id: "1", timestampMs: 1_000 },
    { kind: "tool-call", content: "noise", id: "2" },
    { kind: "send-message", message: { type: "text", content: "Math: page 42, due Friday." }, id: "3", timestampMs: 2_000 },
    { kind: "message", role: "user", fromAgent: { id: "f", name: "Finch" }, content: "I can help too.", id: "4" },
  ];
  const r = await call("grokbot_thread", { bot: "p" });
  expect(r).toMatchObject({ bot: "Piper", botId: "p" });
  expect(r._voiceos_glance).toBeUndefined();
  expect(r.thread).toEqual([
    { from: "user", text: "What is my homework?", at: new Date(1_000).toISOString() },
    { from: "Piper", text: "Math: page 42, due Friday.", at: new Date(2_000).toISOString() },
    { from: "Finch", text: "I can help too." },
  ]);
  expect(r.truncated).toBe(false);
});
test("reading a thread shows the card only when the user asks to see it", async () => {
  const r = await call("grokbot_thread", { bot: "p", show: true });
  expect(cardData(r).args.open).toEqual({ bot: "p" });
  expect(r.thread).toEqual([{ from: "user", text: "Earlier message" }]);
});
test("saved bot IDs retain conversation identity after a rename and name reuse", async () => {
  agents.find(a => a.id === "p")!.name = "Piper Renamed";
  agents.push({ id: "new-piper", name: "Piper" });
  const thread = await call("grokbot_thread", { bot: "p", show: true });
  expect(thread).toMatchObject({ bot: "Piper Renamed", botId: "p" });
  expect(cardData(thread).args.open).toEqual({ bot: "p" });
  for (const tool of ["grokbot_send", "grokbot_card_send"]) {
    const sent = await call(tool, { ...(tool === "grokbot_send" ? { recipientIds: ["p"] } : { bot: "p" }), message: "Keep this conversation" });
    expect(sent).toMatchObject({ sent: true, bot: "Piper Renamed", botId: "p" });
  }
  expect(writes.map(write => write[1])).toEqual(["p", "p"]);
});
test("a long thread keeps the newest messages inside the size limit", async () => {
  tail = Array.from({ length: 6 }, (_, i) => ({ kind: "send-message", message: { content: `${i}:` + "x".repeat(4998) }, id: String(i) }));
  const r = await call("grokbot_thread", { bot: "p" });
  expect(r.truncated).toBe(true);
  expect(r.thread.map((m: any) => m.text).join("").length).toBeLessThanOrEqual(12000);
  expect(r.thread.at(-1).text.startsWith("5:")).toBe(true);
  expect(r.thread[0].text.startsWith("0:")).toBe(false);
});
test("manifest advertises exactly the registered server tools", async () => {
  const manifest = await Bun.file(new URL("../../voiceos.integration.json", import.meta.url)).json();
  expect(handlers.has("voiceos_hook_pre_tool_use")).toBe(true);
  expect(manifest.hooks.preToolUse.scope).toBe("own");
  expect(manifest.tools.map((t: any) => t.name).sort()).toEqual([...handlers.keys()].filter(name => !name.startsWith("voiceos_hook_")).sort());
  // The voice send (grokbot_send) and the card's send arrow
  // (grokbot_card_send) send at once — none carry a host confirmation dialog.
  // grokbot_create is the sole survivor: its card asks the user to review a
  // brand-new bot before it exists.
  for (const name of ["grokbot_send", "grokbot_card_send"]) {
    expect(manifest.tools.find((t: any) => t.name === name).confirmation).toBeUndefined();
  }
  // No intents, no transcript hook: the model picks a bot from the live list (VOS-1672).
  expect(manifest.intents).toBeUndefined();
  expect(Object.keys(manifest.hooks)).toEqual(["preToolUse"]);
  expect(handlers.has("voiceos_hook_transcript")).toBe(false);
  const send = manifest.tools.find((t: any) => t.name === "grokbot_send");
  expect(Object.keys(send.inputSchema.properties).sort()).toEqual(["addressedAs", "files", "groupName", "message", "newGroup", "recipientIds", "task"]);
  expect(send.inputSchema.properties.recipientIds).toMatchObject({ type: "array", minItems: 1, items: { type: "string" } });
  // The old group pre-step and group send are gone (VOS-1672).
  expect(manifest.tools.map((t: any) => t.name)).not.toContain("grokbot_group");
  expect(manifest.tools.map((t: any) => t.name)).not.toContain("grokbot_prepare_message");
  expect(send.inputSchema.required).toEqual([]);
  const show = manifest.tools.find((t: any) => t.name === "grokbot_show");
  expect(Object.keys(show.inputSchema.properties).sort()).toEqual(["bot"]);
  expect(show.confirmation).toBeUndefined();
  const create = manifest.tools.find((t: any) => t.name === "grokbot_create");
  expect(create.confirmation.schemaVersion).toBe(1);
  expect(create.confirmation.root.type).toBe("widget");
  // The per-bot mute is gone: the global "Show notifications from bots" setting covers it (VOS-1672).
  expect(manifest.tools.map((t: any) => t.name)).not.toContain("grokbot_notifications");
  // grokbot_send is card-callable.
  for (const name of ["grokbot_send"]) {
    expect(manifest.tools.find((t: any) => t.name === name).uiCallable).toBe(true);
  }
  const cardSend = manifest.tools.find((t: any) => t.name === "grokbot_card_send");
  expect(cardSend.uiCallable).toBe(true);
  // Files alone are a send too, so nothing is required; `attachments` are paths grokbot_card_upload returned.
  expect(cardSend.inputSchema.required).toEqual([]);
  // heldFiles: notch files Grok Bot holds for a drafted voice message (Ask before sending).
  expect(Object.keys(cardSend.inputSchema.properties).sort()).toEqual(["attachments", "bot", "group", "groupName", "heldFiles", "members", "message", "newGroup"]);
  // "Ask before sending" is the user's own setting, on by default.
  expect(manifest.preferences.find((p: any) => p.name === "ASK_BEFORE_SENDING")).toMatchObject({ type: "boolean", default: true });
  const upload = manifest.tools.find((t: any) => t.name === "grokbot_card_upload");
  expect(upload.uiCallable).toBe(true);
  expect(upload.confirmation).toBeUndefined();
  expect(upload.inputSchema.required).toEqual(["bot", "uploadId", "name", "offset", "total", "chunk"]);
  // No tool declares the old card-origin `via` metadata any more.
  for (const name of ["grokbot_send"]) {
    expect(Object.keys(manifest.tools.find((t: any) => t.name === name).inputSchema.properties)).not.toContain("via");
  }
});

const PICTURE: actual.TranscriptEntry = {
  kind: "send-message", id: "pic", timestampMs: Date.now() - 3 * 60_000,
  message: { type: "text", content: "**Done.** Here it is", images: [{ url: "file:///home/box/secret/a.png", alt: "Shot" }] },
};
test("the roster card opens chat panes populated with card items and their cursors", async () => {
  tail = [...EARLIER, PICTURE];
  tailCursor = 31;
  const r = await call("grokbot_show", {});
  const data = cardData(r).data;
  expect(data.bots.map((b: any) => b.id)).toEqual(["p", "f", "t"]);
  expect(data.threads.p.map((i: any) => i.id)).toEqual(["old", "pic"]);
  expect(data.threads.g).toHaveLength(2);
  expect(data.threads.p[1]).toMatchObject({ html: expect.stringContaining("<strong>Done.</strong>"), media: [{ kind: "image", name: "Shot", index: 0 }], t: expect.stringMatching(/^(Today|Yesterday) \d{1,2}:\d{2}/) });
  expect(data.nextBeforeSeqs).toMatchObject({ p: 31, g: 31 });
  expect(JSON.stringify(data)).not.toContain("file://");
  expect(r.groups).toEqual([{ name: "Study group", members: ["p", "f"] }]);
});
test("grokbot_list, the list_bots intent's own tool, returns the same roster as grokbot_show", async () => {
  tail = [...EARLIER, PICTURE];
  tailCursor = 31;
  const list = await call("grokbot_list", {});
  const show = await call("grokbot_show", {});
  expect(list.bots).toEqual(show.bots);
  expect(list.groups).toEqual(show.groups);
  expect(list.message).toBe(show.message);
  expect(cardData(list).data.bots.map((b: any) => b.id)).toEqual(["p", "f", "t"]);
  expect(cardData(list).args.open).toBeUndefined();
});
test("showing one bot opens its conversation on the roster card; a group opens in group mode", async () => {
  tailCursor = 8;
  const one = await call("grokbot_show", { bot: "p" });
  expect(one.focus).toBe("Piper");
  expect(cardData(one).args.open).toEqual({ bot: "p" });
  expect(cardData(one).data.threads.p[0]).toMatchObject({ id: "old", from: "me", text: "Earlier message" });
  expect(cardData(one).data.nextBeforeSeqs.p).toBe(8);
  expect(one._voiceos_glance.blocks[0].html).toContain("<title>Your Bots</title>");
  const group = await call("grokbot_show", { bot: "g" });
  expect(cardData(group).args.open).toEqual({ group: "g" });
  expect(cardData(group).data.threads.g[0]).toMatchObject({ id: "old" });
});
test("a pending request on an older gateway still marks its bot as needing you", async () => {
  tail = [{ kind: "send-message", id: "ask", message: { type: "widget", widget: { prompt: "Pick", options: [{ label: "A", value: "A" }] } } }];
  const r = await call("grokbot_show", {});
  expect(r.bots.find((b: any) => b.name === "Piper").status).toBe("waiting for you");
  agents[0].awaitingUserResponse = false;
  expect((await call("grokbot_show", {})).bots.find((b: any) => b.name === "Piper").status).toBe("idle");
});
test("the card snapshot returns roster shapes and card items without presentation time", async () => {
  tail = [...EARLIER, PICTURE];
  tailCursor = 12;
  const r = await call("grokbot_card_snapshot", { bot: "p" });
  expect(r.ok).toBe(true);
  expect(r.bots.map((b: any) => b.id)).toEqual(["p", "f", "t"]);
  expect(r.groups).toEqual([expect.objectContaining({ id: "g", members: ["p", "f"] })]);
  expect(r.thread.map((i: any) => i.id)).toEqual(["old", "pic"]);
  expect(r.thread.every((i: any) => !("t" in i))).toBe(true);
  expect(r.nextBeforeSeq).toBe(12);
  expect(JSON.stringify(r)).not.toContain("file://");
  expect(r._voiceos_glance).toBeUndefined();
  expect(await call("grokbot_card_snapshot", { bot: "missing" })).toMatchObject({ ok: false, message: expect.stringContaining("no longer available") });
});
test("reading a thread with show:true opens a group in group mode", async () => {
  const r = await call("grokbot_thread", { bot: "g", show: true });
  expect(cardData(r).args.open).toEqual({ group: "g" });
});
test("a group named like a bot does not stop a send to that bot", async () => {
  agents.push({ id: "g2", name: "Piper", isGroup: true, memberIds: ["f", "t"] });
  const r = await call("grokbot_send", { recipientIds: ["p"], message: "Hi." });
  expect(r).toMatchObject({ sent: true, bot: "Piper" });
  expect(writes).toEqual([["send", "p", "Hi."]]);
});
test("showing one bot opens its conversation even when its history cannot be read", async () => {
  tailFails = true;
  const r = await call("grokbot_show", { bot: "p" });
  expect(r.isError).toBeFalsy();
  expect(r).toMatchObject({ focus: "Piper", historyUnavailable: true });
  expect(cardData(r).args.open).toEqual({ bot: "p" });
  // showCard only bakes a conversation into `threads` when it has entries, so
  // an empty (failed-read) history for the focused bot leaves its key absent.
  expect(cardData(r).data.threads.p).toBeUndefined();
  tailFails = false;
  expect((await call("grokbot_show", { bot: "p" })).historyUnavailable).toBeUndefined();
});

const clickReminder = (actionId: string, data?: Record<string, unknown>) =>
  requestHandlers.get("voiceos/reminders/action")!({
    method: "voiceos/reminders/action",
    params: { notificationId: "n1", actionId, ...(data ? { data } : {}) },
  });

test("reminder Open returns that bot's conversation card for the notch, marked from newSince", async () => {
  const r = await clickReminder("open_chat", { botId: "p", newSince: 1234 });
  expect(r.ok).toBe(true);
  // No fallback text: the host would draw it above the card and cap the card's height.
  expect(r.responseText).toBeUndefined();
  expect(r.view.blocks).toHaveLength(1);
  expect(r.view.blocks[0].type).toBe("widget");
  expect(cardData({ _voiceos_glance: r.view }).args.open).toEqual({ bot: "p", newSince: 1234 });
  // The card is the notch's view now; nothing opens the Grok Bot app.
  expect(openedChats).toEqual([]);
});

test("reminder Open without newSince opens the plain conversation; Close just dismisses", async () => {
  const r = await clickReminder("open_chat", { botId: "p" });
  expect(cardData({ _voiceos_glance: r.view }).args.open).toEqual({ bot: "p" });
  expect(await clickReminder("close")).toEqual({ ok: true });
});

test("reminder Open for a deleted bot fails instead of opening an empty card", async () => {
  await expect(clickReminder("open_chat", { botId: "gone" })).rejects.toThrow("no longer exists");
});

test("an unknown reminder button fails instead of claiming success", async () => {
  await expect(clickReminder("delete_all")).rejects.toThrow("no longer available");
});

test("a spoken message is tidied before it goes out; typed card sends are sent as typed", async () => {
  const { tidySpoken } = await import("../../messaging.ts");
  expect(tidySpoken("how's the screen test going")).toBe("How's the screen test going?");
  expect(tidySpoken("check the latest build")).toBe("Check the latest build.");
  expect(tidySpoken("iPhone build looks off")).toBe("iPhone build looks off.");
  expect(tidySpoken("Done!")).toBe("Done!");
  // A long pasted task keeps its paragraphs; only spaces and blank-line runs shrink.
  expect(tidySpoken("  run  the radar.\r\n\n\n\nReply-review phase:  \n check replies ")).toBe("Run the radar.\n\nReply-review phase:\ncheck replies.");
  const r = await call("grokbot_send", { recipientIds: ["p"], message: "how's the screen test going" });
  expect(writes).toEqual([["send", "p", "How's the screen test going?"]]);
  expect(cardData(r).args.message).toBe("How's the screen test going?");
  writes = [];
  await call("grokbot_card_send", { bot: "Piper", message: "lowercase on purpose" });
  expect(writes).toEqual([["send", "p", "lowercase on purpose"]]);
});


test("a parked connection failure does not become a Connect card", async () => {
  rosterError = new actual.IntegrationError("session_unavailable", "Grok Bot's local connection isn't available.");
  const r = await call("grokbot_show", {});
  expect(r).toMatchObject({ isError: true, error: expect.stringContaining("local connection") });
  expect(r.needsSetup).toBeUndefined();
  expect(r._voiceos_glance).toBeUndefined();
  expect(appOpens).toBe(0);
});

test("an explicit desktop sign-out still explains how to sign in without a card", async () => {
  rosterError = new actual.IntegrationError("setup", "Grok Bot is signed out.");
  const r = await call("grokbot_show", {});
  expect(r).toMatchObject({ ok: false, needsSetup: true, message: "Grok Bot is signed out." });
  expect(r._voiceos_glance).toBeUndefined();
  expect(appOpens).toBe(1);
});

test("a sign-out after a past connection says so without the Connect card (VOS-1616)", async () => {
  connectedBefore = true;
  rosterError = new actual.IntegrationError("setup", "Grok Bot is signed out.");
  const r = await call("grokbot_show", {});
  expect(r).toMatchObject({ isError: true });
  expect(r.error).toContain("Grok Bot is signed out.");
  expect(r.needsSetup).toBeUndefined();
  expect(appOpens).toBe(1);
});

test("the setup guide keeps sign-in checked while the local connection is unavailable", async () => {
  signedInState = true;
  rosterError = new actual.IntegrationError("session_unavailable", "Grok Bot's local connection isn't available.");
  const r = await call("grokbot_help", {});
  expect(cardData(r).data.setup.signedIn).toBe(true);
  expect(r.botsUnknown).toBe(true);
  expect(r.needsSetup).toBeUndefined();
  expect(appOpens).toBe(0);
});


test("automatic card refreshes cannot wake a parked connection or open a setup card", async () => {
  rosterError = new actual.IntegrationError("setup", "Grok Bot is signed out.");
  const r = await call("grokbot_card_snapshot", {});
  expect(r).toMatchObject({ ok: false, message: "Grok Bot is signed out." });
  expect(rosterReadWakes).toEqual([false]);
  expect(r.needsSetup).toBeUndefined();
  expect(appOpens).toBe(0);
});

test("passive reply checks do not open the app when a session is rejected", async () => {
  rosterError = new actual.IntegrationError("not_connected", "Grok Bot rejected the session.");
  const r = await call("grokbot_reply_check", { bot: "Piper" });
  expect(r.isError).toBe(true);
  expect(rosterReadWakes).toEqual([false]);
  expect(r.needsSetup).toBeUndefined();
  expect(appOpens).toBe(0);
});

// VOS-1672 review: a send Grok Bot never confirmed may have arrived. The card
// must say "not confirmed" and keep the text out of the box, never "Not sent".
test("an unconfirmed card send is reported as unknown, not as not sent", async () => {
  unknownSend = true;
  const r = await call("grokbot_card_send", { bot: "Piper", message: "From the card" });
  expect(r).toMatchObject({ ok: false, deliveryUnknown: true });
  expect(r.sent).toBeUndefined();
  const adapter = await Bun.file(new URL("../../widgets/show-adapter.js", import.meta.url)).text();
  // The one chat send (gbSend) treats it as unconfirmed. The new-group pane sends through
  // gbSend too, after its group create, which treats an unconfirmed create the same way.
  expect(adapter.match(/if\(body&&body\.deliveryUnknown\)throw \{status:'unknown'\}/g)?.length).toBe(1);
  expect(adapter).toContain("if(body&&body.unconfirmed)throw {status:'unknown'}");
  expect(adapter).toContain("gbSend(p,v,files)");
});

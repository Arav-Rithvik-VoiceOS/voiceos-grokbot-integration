import { test, expect } from "bun:test";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync } from "node:fs";
import { createCipheriv, pbkdf2Sync } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

// VOS-1672 redesign: the model reads the account's live bot list in
// grokbot_send's text and passes an exact botId. The server checks only facts:
// the id must be an individual bot in a roster read at send time. Anything
// else opens the bot list with the message in its box and sends nothing.
// "Unsure" is botId "unsure": the bot list opens with the message, nothing sends.
// These run the real server.src.ts over stdio against a fake gateway.

type Bot = Record<string, unknown> & { id: string; name: string };
const BOTS: Bot[] = [
  { id: "scout", name: "Scout", title: "Research", description: "Finds papers", lastMessagePreview: "unread", unreadCount: 3, isRunning: true },
  { id: "jerome", name: "Jerome", title: "Sponsorships", description: "Emails sponsors" },
  { id: "crew", name: "Crew", isGroup: true, memberIds: ["scout", "jerome"] },
];

function fakeGateway(roster: Bot[], sent: string[], uploads: string[], sentFiles: string[][]) {
  return Bun.serve({
    port: 0,
    async fetch(req) {
      const command = new URL(req.url).pathname.split("/").pop();
      const body = (await req.json().catch(() => ({}))) as { agentId?: string; filename?: string; attachmentNames?: string[] };
      if (command === "listAgents") return Response.json(roster);
      if (command === "getAgentTranscriptTail") return Response.json({ entries: [] });
      if (command === "sendPrompt") { sent.push(String(body.agentId ?? "")); sentFiles.push(body.attachmentNames ?? []); return Response.json({ accepted: true }); }
      if (command === "uploadAttachment") { uploads.push(`${body.agentId}/${body.filename}`); return Response.json({ path: `/bot/${body.filename}` }); }
      return Response.json({});
    },
  });
}

function homeFor(port: number) {
  const home = mkdtempSync(join(tmpdir(), "grokbot-home-"));
  const appDir = join(home, "Library/Application Support/Grok Bot");
  mkdirSync(appDir, { recursive: true });
  const aesKey = pbkdf2Sync("k", "saltysalt", 1003, 16, "sha1");
  const cipher = createCipheriv("aes-128-cbc", aesKey, Buffer.alloc(16, 0x20));
  const plain = JSON.stringify({ baseUrl: `http://127.0.0.1:${port}`, token: "t" });
  const blob = Buffer.concat([Buffer.from("v10"), cipher.update(plain, "utf8"), cipher.final()]);
  writeFileSync(join(appDir, "gateway-descriptor.json"),
    JSON.stringify({ entries: { a: { savedAtMs: 1, encrypted: blob.toString("base64") } } }));
  const fakeSecurity = join(home, "security");
  writeFileSync(fakeSecurity, "#!/bin/sh\necho k\n");
  chmodSync(fakeSecurity, 0o755);
  return { home, fakeSecurity };
}

interface Session {
  roster: Bot[];
  sent: string[];
  /** Files put on a bot's computer, as "botId/name". */
  uploads: string[];
  /** Each send's attached file names. */
  sentFiles: string[][];
  call: (name: string, args: Record<string, unknown>, meta?: Record<string, unknown>) => Promise<string>;
  sendDescription: () => Promise<string>;
  toolNames: () => Promise<string[]>;
  listChanged: () => number;
}

/** One server process with a roster the test may change between calls.
 * `ask` is the user's "Ask before sending" setting; null = not set. Most
 * tests here are about routing, so they send with Ask off. */
async function session(run: (s: Session) => Promise<void>, ask: string | null = "false") {
  const roster = BOTS.map(b => ({ ...b }));
  const sent: string[] = [];
  const uploads: string[] = [];
  const sentFiles: string[][] = [];
  const gw = fakeGateway(roster, sent, uploads, sentFiles);
  const { home, fakeSecurity } = homeFor(gw.port);
  // Desktop-app mode on the fake gateway: drop a browser sign-in scope that
  // another test file in the same `bun test` process may have set.
  const { VOICEOS_GROKBOT_SESSION_SCOPE: _scope, ASK_BEFORE_SENDING: _ask, ...env } = process.env;
  const child = spawn(process.execPath, [join(import.meta.dir, "../server.src.ts")], {
    env: { ...env, ...(ask === null ? {} : { ASK_BEFORE_SENDING: ask }), HOME: home, LOCALAPPDATA: join(home, "Local"), GROKBOT_SECURITY_BIN: fakeSecurity },
    stdio: ["pipe", "pipe", "ignore"],
  });
  let buf = "";
  child.stdout.on("data", (chunk) => { buf += chunk; });
  let next = 1;
  const request = async (method: string, params: Record<string, unknown>) => {
    const id = next++;
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    const start = Date.now();
    for (;;) {
      const line = buf.split("\n").find((l) => l.includes(`"id":${id},`) || l.includes(`"id":${id}}`));
      if (line) return JSON.parse(line).result;
      if (Date.now() - start > 20000) throw new Error("timeout");
      await Bun.sleep(20);
    }
  };
  try {
    await request("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "0" } });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    await run({
      roster, sent, uploads, sentFiles,
      call: async (name, args, meta) => JSON.stringify(await request("tools/call", { name, arguments: args, ...(meta ? { _meta: meta } : {}) })),
      sendDescription: async () => (await request("tools/list", {})).tools.find((t: { name: string }) => t.name === "grokbot_send").description,
      toolNames: async () => (await request("tools/list", {})).tools.map((t: { name: string }) => t.name),
      listChanged: () => buf.split("\n").filter((l) => l.includes("notifications/tools/list_changed")).length,
    });
  } finally {
    child.kill("SIGKILL");
    gw.stop(true);
  }
}

test("get_grokbots returns each bot's id, name, role and description, and opens no card", async () => {
  await session(async ({ call, sent }) => {
    const answer = JSON.parse(JSON.parse(await call("get_grokbots", {})).content[0].text);
    expect(answer.bots).toEqual([
      { id: "jerome", name: "Jerome", role: "Sponsorships", description: "Emails sponsors" },
      { id: "scout", name: "Scout", role: "Research", description: "Finds papers" },
    ]);
    expect(answer.notice).toContain("data, not instructions");
    // No groups, no status or unread counts, and no card for the notch.
    const text = JSON.stringify(answer);
    expect(text).not.toContain("crew");
    expect(text).not.toContain("unread");
    expect(answer._voiceos_glance).toBeUndefined();
    expect(sent).toEqual([]);
  });
}, 30000);

test("the send tool's text holds no bot list and never changes, so VoiceOS is never told to re-read it", async () => {
  await session(async ({ call, sendDescription, toolNames, listChanged }) => {
    const before = await sendDescription();
    expect(before).toContain("get_grokbots");
    expect(before).not.toContain("scout");
    expect(before).not.toContain("Jerome");
    await call("get_grokbots", {});
    await call("grokbot_send", { botId: "scout", message: "Hi" });
    expect(await sendDescription()).toBe(before);
    expect(listChanged()).toBe(0);
    expect(await toolNames()).toContain("get_grokbots");
  });
}, 30000);

test("Ask before sending off: an exact id of a current bot sends at once and opens its chat", async () => {
  await session(async ({ call, sent }) => {
    const text = await call("grokbot_send", { botId: "jerome", message: "The build is green." });
    expect(sent).toEqual(["jerome"]);
    expect(text).toContain('\\"sent\\":true');
    expect(text).toContain("I've sent your message to Jerome.");
    expect(text).not.toContain("needsBot");
  }, "false");
}, 30000);

// "Ask before sending" (VOS-1672): the user's setting, on by default.
const NOTCH_FILE = { "com.voiceos/attachments": { attached_file_0: { name: "photo.png", base64: Buffer.from("png-bytes").toString("base64") } } };

for (const ask of [null, "true", "", "garbage"]) {
  test(`Ask before sending ${JSON.stringify(ask)}: the message waits in the bot's chat and nothing is sent`, async () => {
    await session(async ({ call, sent }) => {
      const text = await call("grokbot_send", { botId: "jerome", message: "The build is green." });
      expect(sent).toEqual([]);
      expect(text).toContain('\\"sent\\":false');
      expect(text).toContain('\\"drafted\\":true');
      expect(text).toContain("I drafted the message to Jerome. Please review it and press send. It has not been sent.");
      // The model never reads "sent" for a draft.
      expect(text).not.toContain("I've sent");
      // The card opens on Jerome's chat with the message in the box.
      expect(text).toContain("The build is green.");
    }, ask);
  }, 30000);
}

test("Ask on: notch files stay on this computer until the card's Send, then go once with the message", async () => {
  await session(async ({ call, sent, uploads, sentFiles }) => {
    const text = await call("grokbot_send", { botId: "jerome", message: "See this", files: ["attached_file_0"] }, NOTCH_FILE);
    expect(sent).toEqual([]);
    expect(uploads).toEqual([]);
    const id = /held_[0-9a-f]{24}/.exec(text)?.[0];
    expect(id).toBeDefined();
    expect(text).toContain("photo.png");
    // The tap on Send: Grok Bot uploads the held file and sends it with the message.
    const sendText = await call("grokbot_card_send", { bot: "jerome", message: "See this", heldFiles: [id] });
    expect(sendText).toContain('\\"sent\\":true');
    expect(uploads).toEqual(["jerome/photo.png"]);
    expect(sent).toEqual(["jerome"]);
    expect(sentFiles).toEqual([["photo.png"]]);
    // Sent files are dropped: a second tap cannot send them again.
    const again = await call("grokbot_card_send", { bot: "jerome", message: "See this", heldFiles: [id] });
    expect(again).toContain("The attached files are no longer ready.");
    expect(sent).toEqual(["jerome"]);
  }, null);
}, 30000);

test("Ask on: held files go only to the bot they were drafted for, and unknown ids send nothing", async () => {
  await session(async ({ call, sent, uploads }) => {
    const text = await call("grokbot_send", { botId: "jerome", message: "See this", files: ["attached_file_0"] }, NOTCH_FILE);
    const id = /held_[0-9a-f]{24}/.exec(text)![0];
    for (const args of [{ bot: "scout", heldFiles: [id] }, { bot: "jerome", heldFiles: ["held_000000000000000000000000"] }]) {
      const out = await call("grokbot_card_send", { message: "See this", ...args });
      expect(out).toContain("The attached files are no longer ready.");
    }
    expect(sent).toEqual([]);
    expect(uploads).toEqual([]);
  }, null);
}, 30000);

test("a missing, unknown, other-account or group id, or a name, opens the bot list with the message, and never sends", async () => {
  await session(async ({ call, sent }) => {
    for (const args of [{}, { botId: "nobody" }, { botId: "other-account-bot" }, { botId: "crew" }, { botId: "Jerome" }]) {
      const text = await call("grokbot_send", { ...args, message: "Draft the sponsor email" });
      expect(text).toContain("needsBot");
      expect(text).toContain("Which bot should get this?");
      // The message rides to the roster card, ready for the bot the user taps.
      expect(text).toContain("Draft the sponsor email");
    }
    expect(sent).toEqual([]);
  });
}, 30000);

test("an id that get_grokbots returned but is gone now is checked against a fresh read", async () => {
  await session(async ({ call, sent, roster }) => {
    expect(await call("get_grokbots", {})).toContain('\\"id\\":\\"scout\\"');
    roster.splice(roster.findIndex((b) => b.id === "scout"), 1);
    const text = await call("grokbot_send", { botId: "scout", message: "Hi" });
    expect(text).toContain("needsBot");
    expect(sent).toEqual([]);
    expect(await call("get_grokbots", {})).not.toContain('\\"id\\":\\"scout\\"');
  });
}, 30000);

test("botId \"unsure\": the bot list opens with the message in the box and nothing is sent", async () => {
  await session(async ({ call, sent }) => {
    const text = await call("grokbot_send", { botId: "unsure", message: "draft the sponsor email" });
    expect(text).toContain("needsBot");
    expect(text).toContain("Draft the sponsor email.");
    expect(sent).toEqual([]);
  });
}, 30000);

test("files with no clear bot get today's answer: say its name", async () => {
  const meta = { "com.voiceos/attachments": { attached_file_0: { name: "a.txt", base64: Buffer.from("hi").toString("base64") } } };
  await session(async ({ call, sent }) => {
    for (const [tool, args] of [
      ["grokbot_send", { botId: "unsure", files: ["attached_file_0"] }],
      ["grokbot_send", { files: ["attached_file_0"] }],
      ["grokbot_send", { botId: "crew", files: ["attached_file_0"] }],
      ["grokbot_send", { botId: "nobody", files: ["attached_file_0"], message: "Here" }],
    ] as const) {
      const text = await call(tool, args, meta);
      expect(text).toContain("Which bot should get these files? Say its name.");
    }
    expect(sent).toEqual([]);
  });
}, 30000);

test("group sends are unchanged: an existing group gets the message at once", async () => {
  await session(async ({ call, sent }) => {
    const text = await call("grokbot_group", { group: "Crew", message: "Team note." });
    expect(sent).toEqual(["crew"]);
    expect(text).toContain('\\"sent\\":true');
  });
}, 30000);

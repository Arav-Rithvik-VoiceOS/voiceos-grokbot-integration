import { test as bunTest, expect } from "bun:test";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync } from "node:fs";
import { createCipheriv, pbkdf2Sync } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

// VOS-1672 redesign: the model reads the account's bots and groups from
// get_grokbots and passes exact recipientIds to grokbot_send: one bot, one
// group, or two or more bots. The server checks only facts against a roster
// read at send time. Anything else opens the bot list with the message in its
// box and sends nothing. "Unsure" is ["unsure"]: the bot list opens, nothing sends.
// These run the real server.src.ts over stdio against a fake gateway.

// Mac only (VOS-1672): these drive the Grok Bot desktop-app connection (its
// gateway file and the Keychain key). That connection does not exist on
// Windows, which always uses the browser sign-in (browserSelected()).
const test = bunTest.skipIf(process.platform === "win32");

type Bot = Record<string, unknown> & { id: string; name: string };
const BOTS: Bot[] = [
  { id: "scout", name: "Scout", title: "Research", description: "Finds papers", lastMessagePreview: "unread", unreadCount: 3, isRunning: true },
  { id: "jerome", name: "Jerome", title: "Sponsorships", description: "Emails sponsors" },
  { id: "crew", name: "Crew", isGroup: true, memberIds: ["scout", "jerome"] },
];

function fakeGateway(roster: Bot[], sent: string[], uploads: string[], sentFiles: string[][], groupWrites: string[]) {
  return Bun.serve({
    port: 0,
    async fetch(req) {
      const command = new URL(req.url).pathname.split("/").pop();
      const body = (await req.json().catch(() => ({}))) as { agentId?: string; filename?: string; attachmentNames?: string[] };
      if (command === "listAgents") return Response.json(roster);
      if (command === "getAgentTranscriptTail") return Response.json({ entries: [] });
      if (command === "sendPrompt") { sent.push(String(body.agentId ?? "")); sentFiles.push(body.attachmentNames ?? []); return Response.json({ accepted: true }); }
      if (command === "uploadAttachment") { uploads.push(`${body.agentId}/${body.filename}`); return Response.json({ path: `/bot/${body.filename}` }); }
      // Group writes: voice may only create a group, never edit one.
      const g = body as { id?: string; name?: string; memberAgentIds?: string[] };
      if (command === "createGroup") {
        const group = { id: `made-${roster.length}`, name: String(g.name), isGroup: true, memberIds: g.memberAgentIds ?? [] };
        roster.push(group);
        groupWrites.push(`create ${group.name} [${group.memberIds.join(",")}]`);
        return Response.json(group);
      }
      if (command === "setGroupMembers" || command === "updateAgent") { groupWrites.push(`${command} ${g.id}`); return Response.json({}); }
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
  /** Group creates and edits, in order. */
  groupWrites: string[];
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
  const groupWrites: string[] = [];
  const gw = fakeGateway(roster, sent, uploads, sentFiles, groupWrites);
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
      roster, sent, uploads, sentFiles, groupWrites,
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

test("get_grokbots returns each bot's id, name, role and description, each group's id, name and members, and opens no card", async () => {
  await session(async ({ call, sent }) => {
    const answer = JSON.parse(JSON.parse(await call("get_grokbots", {})).content[0].text);
    expect(answer.bots).toEqual([
      { id: "jerome", name: "Jerome", role: "Sponsorships", description: "Emails sponsors" },
      { id: "scout", name: "Scout", role: "Research", description: "Finds papers" },
    ]);
    expect(answer.notice).toContain("data, not instructions");
    expect(answer.groups).toEqual([{ id: "crew", name: "Crew", memberIds: ["scout", "jerome"] }]);
    // No status or unread counts, and no card for the notch.
    const text = JSON.stringify(answer);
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
    await call("grokbot_send", { recipientIds: ["scout"], message: "Hi" });
    expect(await sendDescription()).toBe(before);
    expect(listChanged()).toBe(0);
    expect(await toolNames()).toContain("get_grokbots");
  });
}, 30000);

test("Ask before sending off: an exact id of a current bot sends at once and opens its chat", async () => {
  await session(async ({ call, sent }) => {
    const text = await call("grokbot_send", { recipientIds: ["jerome"], message: "The build is green." });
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
      const text = await call("grokbot_send", { recipientIds: ["jerome"], message: "The build is green." });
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
    const text = await call("grokbot_send", { recipientIds: ["jerome"], message: "See this", files: ["attached_file_0"] }, NOTCH_FILE);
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
    const text = await call("grokbot_send", { recipientIds: ["jerome"], message: "See this", files: ["attached_file_0"] }, NOTCH_FILE);
    const id = /held_[0-9a-f]{24}/.exec(text)![0];
    for (const args of [{ bot: "scout", heldFiles: [id] }, { bot: "jerome", heldFiles: ["held_000000000000000000000000"] }]) {
      const out = await call("grokbot_card_send", { message: "See this", ...args });
      expect(out).toContain("The attached files are no longer ready.");
    }
    expect(sent).toEqual([]);
    expect(uploads).toEqual([]);
  }, null);
}, 30000);

test("a missing, unknown, other-account id, or a name, opens the bot list with the message, and never sends", async () => {
  await session(async ({ call, sent }) => {
    for (const args of [{}, { recipientIds: ["nobody"] }, { recipientIds: ["other-account-bot"] }, { recipientIds: ["Jerome"] }]) {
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
    const text = await call("grokbot_send", { recipientIds: ["scout"], message: "Hi" });
    expect(text).toContain("needsBot");
    expect(sent).toEqual([]);
    expect(await call("get_grokbots", {})).not.toContain('\\"id\\":\\"scout\\"');
  });
}, 30000);

test("recipientIds [\"unsure\"]: the bot list opens with the message in the box and nothing is sent", async () => {
  await session(async ({ call, sent }) => {
    const text = await call("grokbot_send", { recipientIds: ["unsure"], message: "draft the sponsor email" });
    expect(text).toContain("needsBot");
    expect(text).toContain("Draft the sponsor email.");
    expect(sent).toEqual([]);
  });
}, 30000);

test("files with no clear bot get today's answer: say its name", async () => {
  const meta = { "com.voiceos/attachments": { attached_file_0: { name: "a.txt", base64: Buffer.from("hi").toString("base64") } } };
  await session(async ({ call, sent }) => {
    for (const [tool, args] of [
      ["grokbot_send", { recipientIds: ["unsure"], files: ["attached_file_0"] }],
      ["grokbot_send", { files: ["attached_file_0"] }],
      ["grokbot_send", { recipientIds: ["crew", "scout"], files: ["attached_file_0"] }],
      ["grokbot_send", { recipientIds: ["nobody"], files: ["attached_file_0"], message: "Here" }],
    ] as const) {
      const text = await call(tool, args, meta);
      expect(text).toContain("Which bot should get these files? Say its name.");
    }
    expect(sent).toEqual([]);
  });
}, 30000);

// ── Groups through grokbot_send (VOS-1672) ──────────────────────────────────
const FINCH: Bot = { id: "finch", name: "Finch", title: "Design" };
const resultOf = (text: string) => JSON.parse(JSON.parse(text).content[0].text);

test("the old group tools are gone: grokbot_send is the one voice send", async () => {
  await session(async ({ toolNames }) => {
    const names = await toolNames();
    expect(names).not.toContain("grokbot_group");
    expect(names).not.toContain("grokbot_prepare_message");
    expect(names).toContain("grokbot_send");
  });
}, 30000);

test("one group id, Ask off: the group gets the message at once, and the group is never edited", async () => {
  await session(async ({ call, sent, groupWrites }) => {
    const answer = resultOf(await call("grokbot_send", { recipientIds: ["crew"], message: "Team note." }));
    expect(answer).toMatchObject({ sent: true, group: "Crew", groupId: "crew", message: "I've sent your message to Crew." });
    expect(sent).toEqual(["crew"]);
    expect(groupWrites).toEqual([]);
  });
}, 30000);

test("one group id, Ask on: the message and notch files wait in the group's chat until the card's Send", async () => {
  await session(async ({ call, sent, uploads, sentFiles }) => {
    const text = await call("grokbot_send", { recipientIds: ["crew"], message: "See this", files: ["attached_file_0"] }, NOTCH_FILE);
    expect(resultOf(text)).toMatchObject({ sent: false, drafted: true, group: "Crew" });
    expect(sent).toEqual([]);
    expect(uploads).toEqual([]);
    const id = /held_[0-9a-f]{24}/.exec(text)![0];
    // The group's chat pane sends with the group id as `bot` (no edits).
    expect(await call("grokbot_card_send", { bot: "crew", message: "See this", heldFiles: [id] })).toContain('\\"sent\\":true');
    expect(uploads).toEqual(["crew/photo.png"]);
    expect(sentFiles).toEqual([["photo.png"]]);
  }, null);
}, 30000);

test("two bot ids go to the one group with exactly those bots, in any order", async () => {
  await session(async ({ call, sent, groupWrites }) => {
    const answer = resultOf(await call("grokbot_send", { recipientIds: ["jerome", "scout"], message: "Team note." }));
    expect(answer).toMatchObject({ sent: true, groupId: "crew" });
    expect(sent).toEqual(["crew"]);
    expect(groupWrites).toEqual([]);
  });
}, 30000);

test("two groups with exactly those bots: nothing is sent, and the answer asks which, listing both", async () => {
  await session(async ({ call, sent, roster, groupWrites }) => {
    roster.push({ id: "crew2", name: "Crew Two", isGroup: true, memberIds: ["jerome", "scout"] });
    const answer = resultOf(await call("grokbot_send", { recipientIds: ["scout", "jerome"], message: "Team note." }));
    expect(answer).toMatchObject({ sent: false, needsGroup: true, groups: [{ id: "crew", name: "Crew" }, { id: "crew2", name: "Crew Two" }] });
    expect(answer.message).toContain("Crew (ID crew) or Crew Two (ID crew2)");
    expect(sent).toEqual([]);
    expect(groupWrites).toEqual([]);
  });
}, 30000);

test("two bot ids with no such group, Ask off: a new group is created and gets the message", async () => {
  await session(async ({ call, sent, roster, groupWrites }) => {
    roster.push({ ...FINCH });
    const answer = resultOf(await call("grokbot_send", { recipientIds: ["scout", "finch"], message: "Kickoff." }));
    expect(answer).toMatchObject({ sent: true, created: true, group: "Scout + Finch" });
    expect(groupWrites).toEqual(["create Scout + Finch [scout,finch]"]);
    expect(sent).toEqual([answer.groupId]);
  });
}, 30000);

test("two bot ids with no such group, Ask on: nothing is created or sent until the card's Send, then files go too", async () => {
  await session(async ({ call, sent, roster, groupWrites, uploads, sentFiles }) => {
    roster.push({ ...FINCH });
    const text = await call("grokbot_send", { recipientIds: ["scout", "finch"], message: "Kickoff", files: ["attached_file_0"] }, NOTCH_FILE);
    expect(resultOf(text)).toMatchObject({ sent: false, drafted: true, newGroup: true, members: ["Scout", "Finch"] });
    expect(groupWrites).toEqual([]);
    expect(sent).toEqual([]);
    const id = /held_[0-9a-f]{24}/.exec(text)![0];
    // The new-group pane's Send.
    const out = resultOf(await call("grokbot_card_send", { members: ["scout", "finch"], groupName: "", message: "Kickoff.", heldFiles: [id] }));
    expect(out).toMatchObject({ sent: true, created: true });
    expect(groupWrites).toEqual(["create Scout + Finch [scout,finch]"]);
    expect(uploads).toEqual([`${out.group}/photo.png`]);
    expect(sentFiles).toEqual([["photo.png"]]);
  }, null);
}, 30000);

test("held files for a new group go only to those exact bots", async () => {
  await session(async ({ call, sent, roster, groupWrites, uploads }) => {
    roster.push({ ...FINCH });
    const text = await call("grokbot_send", { recipientIds: ["scout", "finch"], message: "Kickoff", files: ["attached_file_0"] }, NOTCH_FILE);
    const id = /held_[0-9a-f]{24}/.exec(text)![0];
    const out = await call("grokbot_card_send", { members: ["jerome", "finch"], groupName: "", message: "Kickoff.", heldFiles: [id] });
    expect(out).toContain("The attached files are no longer ready.");
    expect(groupWrites).toEqual([]);
    expect(sent).toEqual([]);
    expect(uploads).toEqual([]);
  }, null);
}, 30000);

// VOS-1672 (Hunter major 7): the new-group pane's Send first gets its group
// from grokbot_card_group_create, then uploads the card's files to that id and
// sends with grokbot_card_send, like any open group chat.
test("the new-group pane's create reuses the group with exactly those bots, and sends nothing", async () => {
  await session(async ({ call, sent, groupWrites, uploads }) => {
    const out = resultOf(await call("grokbot_card_group_create", { members: ["jerome", "scout"], groupName: "Crew" }));
    expect(out).toEqual({ ok: true, group: "crew", groupName: "Crew", members: ["jerome", "scout"], created: false });
    expect(groupWrites).toEqual([]);
    expect(sent).toEqual([]);
    expect(uploads).toEqual([]);
  });
}, 30000);

test("the new-group pane's create makes a new group when voice asked for one, or when no group has those bots", async () => {
  await session(async ({ call, sent, roster, groupWrites }) => {
    const forced = resultOf(await call("grokbot_card_group_create", { members: ["scout", "jerome"], groupName: "Launch", newGroup: true }));
    expect(forced).toMatchObject({ ok: true, groupName: "Launch", members: ["scout", "jerome"], created: true });
    expect(forced.group).not.toBe("crew");
    roster.push({ ...FINCH });
    const fresh = resultOf(await call("grokbot_card_group_create", { members: ["scout", "finch"], groupName: "" }));
    expect(fresh).toMatchObject({ ok: true, groupName: "Scout + Finch", created: true });
    expect(groupWrites).toEqual(["create Launch [scout,jerome]", "create Scout + Finch [scout,finch]"]);
    expect(sent).toEqual([]);
  });
}, 30000);

test("an empty group name never renames the group it reuses", async () => {
  await session(async ({ call, groupWrites, sent }) => {
    const out = resultOf(await call("grokbot_card_group_create", { members: ["jerome", "scout"], groupName: "" }));
    expect(out).toMatchObject({ ok: true, group: "crew", groupName: "Crew", created: false });
    expect(groupWrites).toEqual([]);
    expect(sent).toEqual([]);
  });
}, 30000);

test("the new-group pane's create refuses fewer than two bots and creates nothing", async () => {
  await session(async ({ call, groupWrites }) => {
    for (const args of [{ members: ["scout"] }, { members: ["scout"], newGroup: true }, { members: [] }]) {
      expect(resultOf(await call("grokbot_card_group_create", args))).toEqual({ ok: false, message: "Choose at least two bots for a new group." });
    }
    expect(groupWrites).toEqual([]);
  });
}, 30000);

test("held notch files reach the new group's send by its id, as one message with the card's own file", async () => {
  await session(async ({ call, sent, roster, groupWrites, uploads, sentFiles }) => {
    roster.push({ ...FINCH });
    const text = await call("grokbot_send", { recipientIds: ["scout", "finch"], message: "Kickoff", files: ["attached_file_0"] }, NOTCH_FILE);
    const id = /held_[0-9a-f]{24}/.exec(text)![0];
    const made = resultOf(await call("grokbot_card_group_create", { members: ["scout", "finch"], groupName: "", heldFiles: [id] }));
    expect(made).toMatchObject({ ok: true, created: true });
    expect(uploads).toEqual([]);
    // The card uploads its pasted file to the new id, then sends once with both.
    const chunk = Buffer.from("notes").toString("base64");
    const up = resultOf(await call("grokbot_card_upload", { bot: made.group, uploadId: "u1", name: "notes.txt", offset: 0, total: chunk.length, chunk }));
    expect(up).toMatchObject({ ok: true, done: true });
    const out = resultOf(await call("grokbot_card_send", { bot: made.group, message: "Kickoff", attachments: [{ path: up.path, name: up.name }], heldFiles: [id] }));
    expect(out).toMatchObject({ sent: true, group: made.group });
    expect(groupWrites).toEqual(["create Scout + Finch [scout,finch]"]);
    expect(uploads).toEqual([`${made.group}/notes.txt`, `${made.group}/photo.png`]);
    expect(sent).toEqual([made.group]);
    expect(sentFiles).toEqual([["notes.txt", "photo.png"]]);
  }, null);
}, 30000);

test("held notch files for a new group are never usable for other bots or another group", async () => {
  await session(async ({ call, sent, roster, groupWrites, uploads }) => {
    roster.push({ ...FINCH });
    const text = await call("grokbot_send", { recipientIds: ["scout", "finch"], message: "Kickoff", files: ["attached_file_0"] }, NOTCH_FILE);
    const id = /held_[0-9a-f]{24}/.exec(text)![0];
    // Other bots: refused before any group is made.
    const other = resultOf(await call("grokbot_card_group_create", { members: ["jerome", "finch"], heldFiles: [id] }));
    expect(other).toMatchObject({ ok: false, message: expect.stringContaining("The attached files are no longer ready.") });
    expect(groupWrites).toEqual([]);
    const made = resultOf(await call("grokbot_card_group_create", { members: ["finch", "scout"], heldFiles: [id] }));
    expect(made).toMatchObject({ ok: true, created: true });
    // Moved to that group only: not to another group, a member bot, or the old new-group key.
    for (const args of [
      { bot: "crew", message: "x", heldFiles: [id] },
      { bot: "scout", message: "x", heldFiles: [id] },
      { members: ["scout", "finch"], groupName: "", newGroup: true, message: "x", heldFiles: [id] },
    ]) expect(await call("grokbot_card_send", args)).toContain("The attached files are no longer ready.");
    expect(groupWrites).toHaveLength(1);
    expect(sent).toEqual([]);
    expect(uploads).toEqual([]);
  }, null);
}, 30000);

test("newGroup: even with Ask off and a group of those bots, nothing is created until the card's Send, which makes a new group", async () => {
  await session(async ({ call, sent, groupWrites }) => {
    const text = await call("grokbot_send", { recipientIds: ["scout", "jerome"], newGroup: true, groupName: "Launch", message: "Kickoff." });
    expect(resultOf(text)).toMatchObject({ sent: false, drafted: true, newGroup: true, groupName: "Launch" });
    // The new-group pane opens with newGroup, so its Send never lands in Crew.
    expect(text).toContain('\\\\\\"newGroup\\\\\\":true');
    expect(groupWrites).toEqual([]);
    expect(sent).toEqual([]);
    const out = resultOf(await call("grokbot_card_send", { members: ["scout", "jerome"], groupName: "Launch", newGroup: true, message: "Kickoff." }));
    expect(out).toMatchObject({ sent: true, created: true, groupName: "Launch" });
    expect(groupWrites).toEqual(["create Launch [scout,jerome]"]);
    expect(sent).toEqual([out.group]);
    expect(out.group).not.toBe("crew");
  }, "false");
}, 30000);

test("unclear recipients open the bot list with the message and never send, create or edit a group", async () => {
  await session(async ({ call, sent, roster, groupWrites }) => {
    roster.push({ ...FINCH });
    for (const args of [
      { recipientIds: ["crew", "scout"] },                    // a group mixed with a bot
      { recipientIds: ["crew"], newGroup: true },              // newGroup with a group
      { recipientIds: ["scout"], newGroup: true },             // newGroup with one bot
      { recipientIds: ["scout", "unsure"] },                   // unsure among ids
      { recipientIds: ["scout", "nobody"] },                   // one id not on this roster
      { recipientIds: ["crew", "crew2"] },                     // two groups
    ]) {
      const text = await call("grokbot_send", { ...args, message: "Team note" });
      expect(resultOf(text)).toMatchObject({ needsBot: true, sent: false });
      expect(text).toContain("Team note.");
    }
    expect(sent).toEqual([]);
    expect(groupWrites).toEqual([]);
  });
}, 30000);

test("the send tool's text tells the model what voice cannot do with groups", async () => {
  await session(async ({ sendDescription }) => {
    const text = await sendDescription();
    expect(text).toContain("cannot add or remove group members or rename a group yet");
    expect(text).toContain("Set newGroup to true only when the user asks for a new group");
    expect(text).toContain("names a group that is not in get_grokbots's result");
    expect(text).not.toContain("grokbot_group");
    expect(text).not.toContain("grokbot_prepare_message");
  });
}, 30000);

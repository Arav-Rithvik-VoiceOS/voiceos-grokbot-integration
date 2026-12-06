// VOS-1672: was tests/browser-session.test.ts, moved here unchanged except for its
// "../" paths. ../browser-session.test.ts runs it in its own process.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const home = mkdtempSync(join(tmpdir(), "grok-browser-test-"));
process.env.HOME = home;
process.env.LOCALAPPDATA = join(home, "Local");
process.env.VOICEOS_GROKBOT_SESSION_SCOPE = "a".repeat(64);
const base =
  process.platform === "win32"
    ? join(home, "Local", "VoiceOS", "GrokBot")
    : join(home, "Library", "Application Support", "VoiceOS", "GrokBot");
const dir = join(base, "accounts", process.env.VOICEOS_GROKBOT_SESSION_SCOPE);
mkdirSync(dir, { recursive: true });
writeFileSync(
  join(base, "browser-session.json"),
  JSON.stringify({ accessToken: "different-local-profile" }),
);
const path = join(dir, "browser-session.json");
// A week-old send record: the first send of this run deletes it.
const oldSend = join(dir, "sends", "old-digest");
mkdirSync(oldSend, { recursive: true });
const eightDaysAgo = (Date.now() - 8 * 24 * 60 * 60_000) / 1000;
utimesSync(oldSend, eightDaysAgo, eightDaysAgo);
/** Makes the newest send claim look `ms` old. */
const ageNewestClaim = (ms: number) => {
  const sends = join(dir, "sends");
  const newest = readdirSync(sends)
    .map((name) => join(sends, name))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
  const claims = readdirSync(newest).filter((f) => f.endsWith(".claim")).sort();
  const at = (Date.now() - ms) / 1000;
  utimesSync(join(newest, claims.at(-1)!), at, at);
};
const seed = () =>
  writeFileSync(
    path,
    JSON.stringify({ accessToken: "test-session", selectedTeamId: 2 }),
  );
const browser = await import("../../browserSession.ts");
const client = await import("../../client.ts");
const calls: { method: string; body: any }[] = [];
const storageHost = "sand-box-stores.s3.us-east-1.amazonaws.com";
let pictureUrl: string | undefined;
let pictureReads = 0;
let unreadCount = 1;
let unknown = false,
  expired = false,
  deliveryStatus = "unknown",
  remoteHost = "account.cursorvm.com";
const originalFetch = globalThis.fetch;
globalThis.fetch = (async (u, init) => {
  const url = new URL(String(u));
  if (url.hostname === storageHost) {
    expect(new Headers(init?.headers).has("authorization")).toBe(false);
    expect(init?.credentials).toBe("omit");
    expect(init?.redirect).toBe("error");
    pictureReads++;
    return new Response(Bun.file(join(import.meta.dir, "../../icon.png")), { headers: { "Content-Type": "image/png" } });
  }
  expect(url.origin).toBe("https://api2.cursor.sh");
  expect(new Headers(init?.headers).get("authorization")).toBe(
    "Bearer test-session",
  );
  const method = url.pathname.split("/").at(-1)!;
  const body = JSON.parse(String(init?.body));
  calls.push({ method, body });
  if (expired)
    return Response.json({ code: "unauthenticated" }, { status: 401 });
  if (method === "SetGrokBotAgentClientState" && body.markRead === true) {
    expect(body).toEqual({ agentId: "assistant", markRead: true });
    unreadCount = 0;
    return Response.json({ state: { agentId: body.agentId } });
  }
  const replies: Record<string, unknown> = {
    ListGrokBotAgents: {
      agents: [
        {
          agentId: "assistant",
          id: "server",
          name: "Assistant",
          viewerSessionId: "chat",
          avatarUrl: pictureUrl,
        },
      ],
    },
    ListGrokBotAgentStatuses: {
      statuses: [
        {
          agentId: "assistant",
          client: { agentId: "assistant", unreadCount },
        },
      ],
    },
    ListGrokBotTranscriptEntries: {
      entries: [
        {
          seq: "1",
          entryId: "e1",
          body: Buffer.from(
            JSON.stringify({
              kind: "message",
              role: "assistant",
              content: "Hello",
            }),
          ).toString("base64"),
        },
      ],
    },
    SendGrokBotUserMessage: { delivery: 1 },
    GetGrokBotSendStatus: { status: deliveryStatus },
    GetGrokBotUserRuntimeSettings: {
      settings: {
        mainAgentId: "assistant",
        pinnedAgents: { agentIds: ["assistant"] },
      },
    },
    UploadGrokBotAgentAttachmentChunk: {
      receivedBytes: String(Number(body.offset || 0) + Buffer.from(body.data || "", "base64").length),
      ...(Number(body.offset || 0) + Buffer.from(body.data || "", "base64").length === Number(body.totalSize)
        ? { path: "/sandbox/" + body.fileName } : {}),
    },
    RespondGrokBotWidget: { accepted: true },
    EnsureSandBox: {
      gatewayUrl: "https://" + remoteHost,
      gatewayToken: "fixture",
      forkVncBaseUrl: "https://fork.cursorvm.com",
      networkToken: "",
      gatewayPortToken: "gateway-pass",
      forkVncPortToken: "fork-pass",
    },
  };
  if (method === "SendGrokBotUserMessage" && unknown)
    return Response.json({ code: "unavailable" }, { status: 503 });
  if (!(method in replies)) throw new Error("Unexpected method " + method);
  return Response.json(replies[method]);
}) as typeof fetch;
afterAll(() => {
  globalThis.fetch = originalFetch;
  rmSync(home, { recursive: true, force: true });
});

test("a new VoiceOS account never imports another profile's session or uses the desktop gateway", async () => {
  expect(client.grokBotSignIn()).toBe(false);
  await expect(client.listAgents()).rejects.toBeInstanceOf(
    browser.BrowserLoginRequired,
  );
  expect(calls.length).toBe(0);
});
test("same cards read browser roster, unread status, history and sidebar settings; send the uploaded server path", async () => {
  seed();
  expect((await client.listAgents())[0]).toMatchObject({
    id: "assistant",
    unreadCount: 1,
  });
  expect((await client.transcriptTail("assistant")).entries?.[0]).toMatchObject(
    { id: "e1", content: "Hello" },
  );
  expect(await browser.browserPrefs()).toMatchObject({
    mainId: "assistant",
    pinnedIds: ["assistant"],
  });
  const path = await client.uploadAttachment("assistant", "proof.txt", "aGk=");
  expect(
    await client.sendPrompt("assistant", "hi", [{ path, name: "proof.txt" }]),
  ).toEqual({ accepted: true });
  expect(
    calls.find((c) => c.method === "SendGrokBotUserMessage")?.body,
  ).toMatchObject({
    agentId: "assistant",
    sessionId: "chat",
    attachmentPaths: ["/sandbox/proof.txt"],
  });
  expect(await client.respondToWidget("assistant", "question", "Yes")).toEqual({
    accepted: true,
  });
});
test("files with no text are sent, with their names as the text (VOS-1672)", async () => {
  seed();
  const sends = () => calls.filter((c) => c.method === "SendGrokBotUserMessage");
  const before = sends().length;
  const path = await client.uploadAttachment("assistant", "only-file.txt", "aGk=");
  expect(
    await client.sendPrompt("assistant", "", [{ path, name: "only-file.txt" }]),
  ).toEqual({ accepted: true });
  expect(sends().length).toBe(before + 1);
  expect(sends().at(-1)?.body).toMatchObject({
    text: "only-file.txt",
    attachmentPaths: ["/sandbox/only-file.txt"],
    attachmentNames: ["only-file.txt"],
  });
});
test("Reconnect in browser mode reads the roster and never touches the desktop app (VOS-1672)", async () => {
  seed();
  process.env.GROKBOT_OSASCRIPT_BIN = "/nonexistent/osascript";
  process.env.GROKBOT_OPEN_BIN = "/nonexistent/open";
  expect(await client.reconnectGrokBot()).toEqual({ bots: 1 });
});
test("reading the roster or history leaves unread alone; only the displayed page clears it", async () => {
  seed();
  unreadCount = 1;
  const { acknowledgeChat, conversationSnapshot } = await import("../../conversationService.ts");
  await conversationSnapshot();
  await conversationSnapshot("assistant");
  const writes = () => calls.filter(row => row.method === "SetGrokBotAgentClientState" && row.body.markRead).length;
  expect(writes()).toBe(0);
  expect(await acknowledgeChat("assistant", "older-message")).toMatchObject({ seen: false });
  expect(writes()).toBe(0);
  expect(await acknowledgeChat("assistant", "e1")).toMatchObject({ seen: true, botId: "assistant", entryId: "e1" });
  expect((await client.listAgents())[0].hasUnread).toBe(false);
  await acknowledgeChat("assistant", "e1");
  expect(writes()).toBe(1);
});
test("cloud profile pictures reach the card without exposing the signed URL", async () => {
  seed();
  pictureUrl = `https://${storageHost}/avatar.png?signature=private`;
  try {
    const agents = await client.listAgents();
    const { avatarMap } = await import("../../cards.ts");
    expect(avatarMap(agents).assistant).toMatch(/^data:image\/png;base64,/);
    expect(JSON.stringify(agents)).not.toContain("signature");
    pictureUrl = `https://${storageHost}/avatar.png?signature=rotated`;
    expect(avatarMap(await client.listAgents())).toEqual(avatarMap(agents));
    expect(pictureReads).toBe(1);
    pictureUrl = "https://untrusted.example/avatar.png";
    expect(avatarMap(await client.listAgents())).toEqual({});
  } finally {
    pictureUrl = undefined;
  }
});
test("an unknown acknowledgement uses the same message ID across retries and never resends until settled", async () => {
  seed();
  calls.length = 0;
  unknown = true;
  deliveryStatus = "unknown";
  await expect(client.sendPrompt("assistant", "once")).rejects.toThrow(
    "Delivery is unknown",
  );
  deliveryStatus = "GROK_BOT_SEND_STATUS_ACCEPTED";
  await expect(client.sendPrompt("assistant", "once")).resolves.toEqual({
    accepted: true,
  });
  expect(
    calls.filter((c) => c.method === "SendGrokBotUserMessage"),
  ).toHaveLength(1);
  const ids = new Set(
    calls.filter((c) => c.body.messageId).map((c) => c.body.messageId),
  );
  expect(ids.size).toBe(1);
  unknown = false;
  await client.sendPrompt("assistant", "once");
  expect(
    calls.filter((c) => c.method === "SendGrokBotUserMessage"),
  ).toHaveLength(2);
});
test("a send Grok Bot never saw is released after a minute, so the same text can be sent again", async () => {
  seed();
  calls.length = 0;
  unknown = true;
  deliveryStatus = "GROK_BOT_SEND_STATUS_NOT_FOUND";
  try {
    await expect(client.sendPrompt("assistant", "ok")).rejects.toThrow("Delivery is unknown");
    // Within the grace period the claim still holds: no second send.
    await expect(client.sendPrompt("assistant", "ok")).rejects.toThrow("Delivery is unknown");
    expect(calls.filter((c) => c.method === "SendGrokBotUserMessage")).toHaveLength(1);
    ageNewestClaim(61_000);
    unknown = false;
    await expect(client.sendPrompt("assistant", "ok")).resolves.toEqual({ accepted: true });
    const sends = calls.filter((c) => c.method === "SendGrokBotUserMessage");
    expect(sends).toHaveLength(2);
    expect(sends[0].body.messageId).not.toBe(sends[1].body.messageId);
  } finally {
    unknown = false;
  }
});
test("a claim stuck pending for over ten minutes is released too", async () => {
  seed();
  calls.length = 0;
  unknown = true;
  deliveryStatus = "GROK_BOT_SEND_STATUS_PENDING";
  try {
    await expect(client.sendPrompt("assistant", "thanks")).rejects.toThrow("Delivery is unknown");
    ageNewestClaim(5 * 60_000);
    await expect(client.sendPrompt("assistant", "thanks")).rejects.toThrow("Delivery is unknown");
    ageNewestClaim(11 * 60_000);
    unknown = false;
    await expect(client.sendPrompt("assistant", "thanks")).resolves.toEqual({ accepted: true });
    expect(calls.filter((c) => c.method === "SendGrokBotUserMessage")).toHaveLength(2);
  } finally {
    unknown = false;
  }
});
// VOS-1672 Hunter: send records belong to the signed-in Grok Bot account. Left
// behind after a sign-out, the next account's same text was "accepted" from
// the old account's record and never sent.
test("signing out deletes send records, so the next account's same text is really sent", async () => {
  seed();
  calls.length = 0;
  unknown = true;
  deliveryStatus = "GROK_BOT_SEND_STATUS_PENDING";
  try {
    await expect(client.sendPrompt("assistant", "hi")).rejects.toThrow("Delivery is unknown");
    unknown = false;
    expect(await browser.browserAccount("disconnect")).toEqual({ state: "signed_out" });
    expect(existsSync(join(dir, "sends"))).toBe(false);
    seed(); // another Grok Bot account signs in
    deliveryStatus = "GROK_BOT_SEND_STATUS_ACCEPTED";
    await expect(client.sendPrompt("assistant", "hi")).resolves.toEqual({ accepted: true });
    expect(calls.filter((c) => c.method === "SendGrokBotUserMessage")).toHaveLength(2);
  } finally {
    unknown = false;
  }
});
test("week-old send records are cleaned up", () => {
  expect(existsSync(oldSend)).toBe(false);
});
test("a 3 MB binary is acknowledged chunk by chunk; re-uploaded bytes share an unresolved send", async () => {
  seed();
  calls.length = 0;
  const { randomBytes, createHash } = await import("node:crypto");
  const bytes = randomBytes(3 * 1024 * 1024);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const name = "video.mp4";
  const path = await client.uploadAttachment("assistant", name, bytes.toString("base64"));
  const chunks = calls.filter(c => c.method === "UploadGrokBotAgentAttachmentChunk").map(c => c.body);
  expect(chunks).toHaveLength(12);
  expect(chunks.every((c, i) => c.offset === String(i * 256 * 1024) && c.sha256Hex === sha256)).toBe(true);
  expect(Buffer.concat(chunks.map(c => Buffer.from(c.data, "base64"))).equals(bytes)).toBe(true);
  unknown = true;
  deliveryStatus = "unknown";
  try {
    await expect(client.sendPrompt("assistant", "Video", [{name, path, sha256}])).rejects.toThrow("Delivery is unknown");
    deliveryStatus = "GROK_BOT_SEND_STATUS_ACCEPTED";
    await expect(client.sendPrompt("assistant", "Video", [{name, path: "/different/upload", sha256}])).resolves.toEqual({accepted:true});
    expect(calls.filter(c => c.method === "SendGrokBotUserMessage")).toHaveLength(1);
  } finally { unknown = false; }
});

test("gateway URLs are restricted, expired credentials ask for browser login, and no unscoped fallback occurs", async () => {
  seed();
  remoteHost = "malicious.example";
  await expect(browser.browserGateway(false)).rejects.toThrow(
    "unknown gateway address",
  );
  remoteHost = "account.cursorvm.com";
  const route = await browser.browserGateway(false);
  expect(route.vncForkBaseUrl).toContain("fork.cursorvm.com");
  // Grok Bot 1.6.0 accounts: an empty network token and two port passes (VOS-1672).
  expect(route.portToken).toBe("gateway-pass");
  expect(route.forkPortToken).toBe("fork-pass");
  expired = true;
  await expect(client.listAgents()).rejects.toBeInstanceOf(
    browser.BrowserLoginRequired,
  );
  expect(client.grokBotSignIn()).toBe(false);
  await expect(client.listAgents()).rejects.toBeInstanceOf(
    browser.BrowserLoginRequired,
  );
});

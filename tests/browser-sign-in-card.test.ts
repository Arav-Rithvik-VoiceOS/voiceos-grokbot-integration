import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import manifest from "../voiceos.integration.json";
import { z } from "zod";

test("signed-out shortcuts point to Apps without a sign-in card or browser launch", async () => {
  const home = mkdtempSync(join(tmpdir(), "grokbot-sign-in-"));
  const client = new Client({ name: "notch-test", version: "1" });
  try {
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [join(import.meta.dir, "../server.ts")],
      env: { HOME: home, LOCALAPPDATA: home, VOICEOS_GROKBOT_SESSION_SCOPE: "a".repeat(64) },
      stderr: "ignore",
    }));
    expect(manifest).not.toHaveProperty("setupGuide");
    const accountState = z.object({ state: z.enum(["signed_out", "pending", "connected"]) });
    for (const action of ["status", "disconnect"]) {
      const reply = await client.request({ method: "voiceos/grokbot/account", params: { action } }, accountState);
      expect(reply).toEqual({ state: "signed_out" });
    }
    // The tools "How do I use Grok Bot" and "Show my bots" reach (no intents since VOS-1672).
    for (const tool of ["grokbot_help", "grokbot_list", "grokbot_show"]) {
      const reply = await client.callTool({ name: tool, arguments: {} });
      expect(reply.isError).not.toBe(true);
      const item = (reply.content as Array<{ type: string; text: string }>)[0];
      const body = JSON.parse(item.text);
      expect(body.ok).not.toBe(false);
      expect(body.needsSetup).toBe(true);
      expect(body.message).toBe("Open Apps, choose Grok Bot, then click Connect.");
      expect(body._voiceos_glance).toBeUndefined();
    }
  } finally {
    await client.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("connecting Grok Bot is left to VoiceOS's own integrations card", () => {
  // No intent phrases at all, so none can catch "connect" or "sign in".
  expect(manifest).not.toHaveProperty("intents");
  const help = manifest.tools.find(t => t.name === "grokbot_help");
  expect(help?.description).toContain("Never for connecting");
});

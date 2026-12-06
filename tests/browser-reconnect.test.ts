import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// VOS-1672: with browser sign-in (always on Windows) there is no desktop app
// to restart, so a parked or moved cloud computer must never show the desktop
// Reconnect card or run osascript / open / pgrep. Each request already asks
// Grok Bot to wake the computer; the user is told to try again instead.
// The fixture mocks shared modules (the MCP server, child_process), so it runs
// in its own process: in this one, the mocks would reach every later test file.
const fixture = fileURLToPath(new URL("./fixtures/browser-reconnect.fixture.ts", import.meta.url));

for (const kind of ["reconnect", "parked"] as const) {
  test(`a ${kind} computer in browser mode says "try again", with no Reconnect card or desktop app`, () => {
    const result = join(mkdtempSync(join(tmpdir(), "grokbot-browser-reconnect-")), "result.json");
    const child = Bun.spawnSync([process.execPath, fixture, kind, result], { stdout: "pipe", stderr: "pipe", timeout: 10_000 });
    expect(child.exitCode, child.stderr.toString()).toBe(0);
    const { out, spawned } = JSON.parse(readFileSync(result, "utf8"));
    const body = JSON.parse(out.content[0].text);
    expect(body).toMatchObject({ ok: false, retry: true });
    expect(body.message).toContain("still starting");
    expect(body.needsReconnect).toBeUndefined();
    expect(JSON.stringify(out)).not.toContain("grokbot_reconnect");
    expect((spawned as string[]).filter((file) => /osascript|pgrep|open$/.test(file))).toEqual([]);
  });
}

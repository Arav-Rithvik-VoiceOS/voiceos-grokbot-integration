/** Process-isolated grokbot_list with a fake MCP server, a parked or moved
 * cloud computer, and browser sign-in. Its module mocks stay in this process. */
import { mock } from "bun:test";
import * as childProcess from "node:child_process";
import { writeFileSync } from "node:fs";

const kind = process.argv[2] as "reconnect" | "parked";
// The server sends console output to stderr (stdout carries MCP), so the
// result goes to the file the test names.
const resultFile = process.argv[3];
const handlers = new Map<string, (args: unknown) => Promise<{ content: Array<{ type: string; text: string }> }>>();
mock.module("@modelcontextprotocol/sdk/server/mcp.js", () => ({ McpServer: class {
  server = { request: async () => ({}), setNotificationHandler() {}, setRequestHandler() {} };
  registerTool(name: string, _config: unknown, handler: (args: unknown) => Promise<never>) { handlers.set(name, handler as never); return { update() {} }; }
  tool() {}
  sendToolListChanged() {}
  async connect() {}
} }));
const spawned: string[] = [];
mock.module("node:child_process", () => ({
  ...childProcess,
  execFile: (file: string, _args: unknown, options: unknown, callback?: (error: Error | null, out: string, err: string) => void) => {
    spawned.push(file);
    (callback ?? (options as typeof callback))?.(Object.assign(new Error("fixture"), { code: 1 }), "", "");
    return {};
  },
}));
const browser = await import("../../browserSession.ts");
mock.module("../../browserSession.ts", () => ({ ...browser, browserSelected: () => true }));
const client = await import("../../client.ts");
const failure = new client.IntegrationError(kind, "desktop wording");
mock.module("../../client.ts", () => ({ ...client, listAgents: async () => { throw failure; } }));
await import("../../server.src.ts");

const out = await handlers.get("grokbot_list")!({});
writeFileSync(resultFile, JSON.stringify({ out, spawned }));
process.exit(0);

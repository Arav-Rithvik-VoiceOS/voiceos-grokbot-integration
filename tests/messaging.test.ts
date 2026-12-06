// VOS-1672: these tests run in their own process
// (fixtures/messaging.fixture.ts) because they mock the MCP server and
// client.ts and set ASK_BEFORE_SENDING, which would leak into later files in
// one shared `bun test` run.
import { runInOwnProcess } from "./fixtures/own-process.ts";

runInOwnProcess("messaging");

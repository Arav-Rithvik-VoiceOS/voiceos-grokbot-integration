// VOS-1672: these tests run in their own process
// (fixtures/connected-before.fixture.ts) because they mock the MCP server and
// node:child_process and set HOME, which would leak into later files in one
// shared `bun test` run.
import { runInOwnProcess } from "./fixtures/own-process.ts";

runInOwnProcess("connected-before");

// VOS-1672: these tests run in their own process
// (fixtures/tool-surfaces.fixture.ts) because they mock the MCP server, which
// would leak into later files in one shared `bun test` run.
import { runInOwnProcess } from "./fixtures/own-process.ts";

runInOwnProcess("tool-surfaces");

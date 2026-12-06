// VOS-1672: these tests run in their own process
// (fixtures/browser-login.fixture.ts) because they mock node:child_process and
// set HOME, LOCALAPPDATA, the session scope and fetch, which would leak into
// later files in one shared `bun test` run.
import { runInOwnProcess } from "./fixtures/own-process.ts";

runInOwnProcess("browser-login");

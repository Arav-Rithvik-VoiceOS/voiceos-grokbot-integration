// VOS-1672: these tests run in their own process
// (fixtures/send-sweep.fixture.ts) because they set HOME, LOCALAPPDATA and the
// session scope before loading browserSession.ts, which would leak into later
// files in one shared `bun test` run.
import { runInOwnProcess } from "./fixtures/own-process.ts";

runInOwnProcess("send-sweep");

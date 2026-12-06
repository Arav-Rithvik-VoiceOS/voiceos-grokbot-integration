// VOS-1672: these tests run in their own process
// (fixtures/browser-session.fixture.ts) because they set HOME, LOCALAPPDATA,
// the session scope and fetch before loading client.ts, which would leak into
// later files in one shared `bun test` run.
import { runInOwnProcess } from "./fixtures/own-process.ts";

runInOwnProcess("browser-session");

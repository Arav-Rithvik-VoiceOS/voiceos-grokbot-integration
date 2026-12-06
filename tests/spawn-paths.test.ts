import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { grokbotDir } from "./fixtures/own-process";

// VOS-1672: `new URL(...).pathname` keeps spaces as %20 and gives /C:/... on
// Windows, so a child process started with it as cwd or script path fails with
// ENOENT. fileURLToPath gives a real OS path.
test("the grokbot folder used as a child's cwd is a real path on disk", () => {
  expect(grokbotDir).not.toContain("%");
  expect(existsSync(join(grokbotDir, "package.json"))).toBe(true);
});

test("a URL with a space becomes a path with a real space, not %20", () => {
  expect(fileURLToPath(new URL("file:///tmp/a%20b/c.ts"))).toBe("/tmp/a b/c.ts");
});

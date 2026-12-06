import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { grokbotDir } from "./fixtures/own-process";

// VOS-1672: `new URL(...).pathname` keeps spaces as %20 and gives /C:/... on
// Windows, so a child process started with it as cwd or script path fails with
// ENOENT. fileURLToPath gives a real OS path.
test("the grokbot folder used as a child's cwd is a real path on disk", () => {
  expect(grokbotDir).not.toContain("%");
  expect(existsSync(join(grokbotDir, "package.json"))).toBe(true);
});

// Built from this OS's own temp folder, so it is a valid path on Mac
// (/var/...) and on Windows (C:\...): a drive-less file:///tmp URL is not.
test("a URL with a space becomes a path with a real space, not %20", () => {
  const path = join(tmpdir(), "a b", "c.ts");
  const url = pathToFileURL(path);
  expect(url.href).toContain("a%20b");
  expect(fileURLToPath(url)).toBe(path);
});

/** VOS-1672: runs one fixture's tests in their own `bun test` process.
 * Some test files replace shared things for the whole process (mock.module,
 * HOME and other env, globalThis.fetch, the cached client.ts). In one shared
 * `bun test` run that reached every later file. Here those changes die with
 * the child process. Each child test comes back as a test of the same name,
 * failing with the child's output, so every original check is still made. */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// fileURLToPath, not .pathname: .pathname keeps %20 for spaces and gives /C:/... on Windows.
export const grokbotDir = fileURLToPath(new URL("../..", import.meta.url));
const unescape = (text: string) =>
  text.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

export function runInOwnProcess(name: string): void {
  const fixture = `./tests/fixtures/${name}.fixture.ts`;
  const dir = mkdtempSync(join(tmpdir(), `grokbot-${name}-`));
  const report = join(dir, "report.xml");
  const child = Bun.spawnSync([process.execPath, "test", fixture, "--reporter=junit", `--reporter-outfile=${report}`], {
    cwd: grokbotDir, stdout: "pipe", stderr: "pipe", timeout: 180_000,
  });
  const output = `${child.stdout.toString()}${child.stderr.toString()}`;
  const xml = existsSync(report) ? readFileSync(report, "utf8") : "";
  rmSync(dir, { recursive: true, force: true });

  // One <testcase> per child test. A passing one has no <failure>, <error> or <skipped> inside.
  const cases = [...xml.matchAll(/<testcase name="([^"]*)" classname="([^"]*)"[^>]*?(?:\/>|>([\s\S]*?)<\/testcase>)/g)];
  test(`${name}: its own process ran every test and exited cleanly`, () => {
    expect(cases.length, output).toBeGreaterThan(0);
    expect(child.exitCode, output).toBe(0);
  });
  for (const [, testName, group, body = ""] of cases) {
    const check = () => expect(/<(failure|error|skipped)\b/.test(body) ? "failed" : "passed", output).toBe("passed");
    if (group) describe(unescape(group), () => test(unescape(testName), check));
    else test(unescape(testName), check);
  }
}

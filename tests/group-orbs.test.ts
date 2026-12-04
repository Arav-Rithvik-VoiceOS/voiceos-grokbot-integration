// VOS-1672: on "Show my bots", a group shows its members' orbs, not an orb of
// its own. A group made from VoiceOS has no color or shape, so its own orb was
// an id-derived one that looked random.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The real row and tile helpers, taken from the card's own script.
const html = readFileSync(join(import.meta.dir, "../widgets/show.html"), "utf8");
const NAMES = ["esc", "EYES", "STAR", "avImg", "av", "dotCls", "orb", "groupOrb", "isGroup", "rowOf", "tileOf"];
const defs = html.split("\n").filter((line) => NAMES.some((name) => line.startsWith(`const ${name}=`))).join("\n");
const load = new Function("D", `${defs};return { rowOf, tileOf };`);

const bots = [
  { id: "p", name: "Piper", color: "#FF6700", shape: "cloud" },
  { id: "f", name: "Finch", color: "#00C853", shape: "hex" },
  { id: "t", name: "Theo", color: "#2962FF", shape: "tablet" },
  { id: "j", name: "Jasper", color: "#FF263C", shape: "star" },
];
const helpers = load({ bots, groups: [] });
const colorsIn = (markup: string) => [...markup.matchAll(/class="av [^"]*"[^>]*--c:(#[0-9A-Fa-f]{6})/g)].map((m) => m[1]);
const group = (members: string[]) => ({ id: "g", name: "Study group", members, color: "#4DB6AC", shape: "blob", last: "" });

test("a group row and tile show each member's orb, not the group's own", () => {
  for (const draw of [helpers.rowOf, helpers.tileOf]) {
    const markup = draw(group(["p", "f"]));
    expect(colorsIn(markup)).toEqual(["#FF6700", "#00C853"]);
    expect(markup).not.toContain("#4DB6AC");
  }
});

test("a big group shows two members and a +N count", () => {
  const markup = helpers.rowOf(group(["p", "f", "t", "j"]));
  expect(colorsIn(markup)).toEqual(["#FF6700", "#00C853"]);
  expect(markup).toContain(">+2<");
  // Three members fit without a count.
  expect(colorsIn(helpers.rowOf(group(["p", "f", "t"])))).toEqual(["#FF6700", "#00C853", "#2962FF"]);
});

test("a group whose members are not on the roster keeps its own orb", () => {
  expect(colorsIn(helpers.rowOf(group(["gone"])))).toEqual(["#4DB6AC"]);
  expect(colorsIn(helpers.rowOf(group([])))).toEqual(["#4DB6AC"]);
});

test("a bot row is unchanged", () => {
  expect(colorsIn(helpers.rowOf({ id: "p", name: "Piper", color: "#FF6700", shape: "cloud", task: "" }))).toEqual(["#FF6700"]);
});

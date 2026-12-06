import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { HeldFiles, HELD_FILES_GONE, HELD_FILES_MAX, HELD_FILE_TTL_MS } from "../heldFiles.ts";

// "Ask before sending" (VOS-1672): notch files for a drafted message wait in
// Grok Bot's memory until the user presses Send on the card.

const file = (name: string) => ({ name, base64: Buffer.from(name).toString("base64") });

test("a held file is returned only for its own bot, and is gone once released", () => {
  const held = new HeldFiles();
  const [info] = held.hold("jerome", [file("photo.png")]);
  expect(info).toEqual({ id: info.id, name: "photo.png", size: "photo.png".length });
  expect(held.get("jerome", [info.id])).toEqual([file("photo.png")]);
  expect(() => held.get("scout", [info.id])).toThrow(HELD_FILES_GONE);
  held.release([info.id]);
  expect(() => held.get("jerome", [info.id])).toThrow(HELD_FILES_GONE);
});

// VOS-1672: the new-group pane made its group, so its bots' files move to the group's id.
test("moving held files re-keys only ids held for the given key", () => {
  const held = new HeldFiles();
  const [mine] = held.hold("new:finch,scout", [file("a.txt")]);
  const [other] = held.hold("new:finch,jerome", [file("b.txt")]);
  held.move([mine.id, other.id, "held_missing"], "new:finch,scout", "group-1");
  expect(held.get("group-1", [mine.id])).toEqual([file("a.txt")]);
  expect(() => held.get("new:finch,scout", [mine.id])).toThrow(HELD_FILES_GONE);
  // Held for other bots: it stays theirs and never reaches group-1.
  expect(() => held.get("group-1", [other.id])).toThrow(HELD_FILES_GONE);
  expect(held.get("new:finch,jerome", [other.id])).toEqual([file("b.txt")]);
});

test("held files expire after 10 minutes", () => {
  let now = 0;
  const held = new HeldFiles(() => now);
  const [info] = held.hold("jerome", [file("a.txt")]);
  now = HELD_FILE_TTL_MS;
  expect(held.get("jerome", [info.id])).toHaveLength(1);
  now = HELD_FILE_TTL_MS + 1;
  expect(() => held.get("jerome", [info.id])).toThrow(HELD_FILES_GONE);
});

test("at most 8 files are held: the oldest go first", () => {
  const held = new HeldFiles();
  const ids = Array.from({ length: HELD_FILES_MAX + 1 }, (_, i) => held.hold("jerome", [file(`${i}.txt`)])[0].id);
  expect(() => held.get("jerome", [ids[0]])).toThrow(HELD_FILES_GONE);
  expect(held.get("jerome", ids.slice(1))).toHaveLength(HELD_FILES_MAX);
});

test("the card recognizes Grok Bot's 'no longer ready' answer", () => {
  const adapter = readFileSync(join(import.meta.dir, "../widgets/show-adapter.js"), "utf8");
  const marker = /const GB_HELD_GONE='([^']+)'/.exec(adapter)?.[1];
  expect(marker).toBeDefined();
  expect(HELD_FILES_GONE.startsWith(marker!)).toBe(true);
});

// VOS-1672: a voice draft to a new group opens the new-group pane. Its held
// notch files show there and go with that pane's Send, and a pane voice opened
// with newGroup keeps that flag (also across a reopened notch). Send gets the
// group first (the held files move to it), then sends there like any group chat.
test("the new-group pane shows held files and sends them, with newGroup when voice asked for one", () => {
  const adapter = readFileSync(join(import.meta.dir, "../widgets/show-adapter.js"), "utf8");
  expect(adapter).toContain("gbShowHeld(c,'new')");
  expect(adapter).toContain("forceNew:!!o.newGroup");
  expect(adapter).toContain("...(gbNew.forceNew?{newGroup:true}:{})");
  expect(adapter).toContain("invoke('grokbot_card_group_create',{members,groupName,...(n.forceNew?{newGroup:true}:{}),...(held.length?{heldFiles:held}:{})})");
  expect(adapter).toContain("gbSend(p,v,files)");
});

// VOS-1672 (Hunter blocker): a group's member edits save one at a time on a
// queue, but Send did not wait for that queue. With the first save slow, a
// send went out between "add C" and "remove A", so A (already removed) got the
// message. Send in a group chat now waits for every queued edit, and sends
// nothing if one of them failed.
// Runs the real show card, with this checkout's show-adapter.js, in happy-dom
// (the same harness as new-group-paste.test.ts, with host replies that can wait).
import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Window } from "happy-dom";
import { showCard, type ShowOpen } from "../cards.ts";
import { SHOW_ADAPTER } from "../assets.generated.ts";
import type { Agent } from "../client.ts";

const source = readFileSync(join(import.meta.dir, "../widgets/show-adapter.js"), "utf8");
// Bots A, B, C and the group "g1" with A and B.
const agents: Agent[] = [
  ...["A", "B", "C"].map((n) => ({ id: `b${n}`, name: `Bot ${n}`, avatarShape: "hex" })),
  { id: "g1", name: "Crew", isGroup: true, memberIds: ["bA", "bB"] },
];
const GLOBALS = ["window", "document", "location", "localStorage", "parent", "addEventListener", "removeEventListener",
  "requestAnimationFrame", "cancelAnimationFrame", "getComputedStyle", "matchMedia", "ResizeObserver", "MutationObserver",
  "Event", "CustomEvent", "File", "Blob", "FileReader", "navigator", "setTimeout", "clearTimeout", "setInterval", "clearInterval"];
let win: Window | undefined;
afterEach(async () => {
  await win?.happyDOM.abort();
  win?.close();
  win = undefined;
});

type Call = { name: string; args: Record<string, any> };
type Body = Record<string, unknown> | { status: string; error?: string };
/** A host answer, or a promise of one: the test holds a reply back by not resolving it yet. */
type Reply = (call: Call) => Body | Promise<Body>;

function host(replies: Record<string, Reply>): Reply {
  return (call) => replies[call.name]?.(call) ?? (call.name === "grokbot_card_snapshot" ? { ok: true, thread: [] } : { ok: true });
}

async function openCard(open: ShowOpen, reply: Reply) {
  const card = showCard(agents, undefined, {}, {}, { open }) as { _voiceos_glance: { blocks: { html: string }[] } };
  const built = card._voiceos_glance.blocks[0].html;
  expect(built).toContain(SHOW_ADAPTER);
  const html = built.replace(SHOW_ADAPTER, () => source);
  const script = /<script>([\s\S]*)<\/script>/.exec(html)!;
  const w = (win = new Window({ url: "https://card.invalid/" }));
  const calls: Call[] = [];
  w.addEventListener("message", async (e: any) => {
    const m = e.data;
    if (!m || m.type !== "voiceos:invokeTool") return;
    calls.push({ name: m.name, args: m.args });
    const body = await reply({ name: m.name, args: m.args });
    const answer = "status" in body && typeof body.status === "string" && !("ok" in body)
      ? { type: "voiceos:toolResult", requestId: m.requestId, status: body.status, error: body.error }
      : { type: "voiceos:toolResult", requestId: m.requestId, status: "completed", result: { content: [{ type: "text", text: JSON.stringify(body) }] } };
    w.setTimeout(() => w.dispatchEvent(new w.MessageEvent("message", { data: answer, source: w as never })), 0);
  });
  w.document.write(html.replace(script[0], ""));
  const value = (key: string) => {
    if (key === "window" || key === "parent") return w;
    if (key === "requestAnimationFrame") return (f: (t: number) => void) => w.setTimeout(() => f(Date.now()), 0);
    if (key === "cancelAnimationFrame") return (id: number) => w.clearTimeout(id);
    const v = (w as any)[key];
    return typeof v === "function" && /^[a-z]/.test(key) ? v.bind(w) : v;
  };
  new Function(...GLOBALS, script[1])(...GLOBALS.map(value));
  w.postMessage({ type: "voiceos:init", capabilities: { invokeTool: true } }, "*");
  await settle();
  return { doc: w.document, calls };
}

const settle = (ms = 50) => new Promise((r) => setTimeout(r, ms));
const GROUP: ShowOpen = { group: "g1" };
const writes = (calls: Call[]) => calls.filter((c) => c.name !== "grokbot_card_snapshot" && c.name !== "grokbot_card_seen");
const order = (calls: Call[]) => writes(calls).map((c) => c.name === "grokbot_card_group_edit" ? `edit ${c.args.members.join("+")}` : c.name);

/** Grok Bot saves the member list it is given, and confirms sends. */
const saved = (c: Call) => ({ ok: true, members: c.args.members, name: "Crew" });
const SENT = () => ({ sent: true });
const UPLOAD = (c: Call) => (c.args.offset + c.args.chunk.length === c.args.total
  ? { ok: true, done: true, path: "/up/" + c.args.name, name: c.args.name }
  : { ok: true, received: c.args.offset + c.args.chunk.length });

function type(doc: Document, text: string) {
  const input = doc.querySelector("#chat #msg") as HTMLInputElement;
  input.value = text;
  input.dispatchEvent(new win!.Event("input", { bubbles: true }) as never);
}
function pressSend(doc: Document) {
  (doc.querySelector("#chat .send") as HTMLButtonElement).click();
}
/** Open the member list and tap a bot's row: it joins or leaves the group, and the edit saves at once. */
function toggleMember(doc: Document, id: string) {
  const list = doc.querySelector("#chat #gb-members") as HTMLElement;
  if (list.hidden) (doc.querySelector("#chat #gb-pick") as HTMLButtonElement).click();
  (doc.querySelector(`#chat [data-pick="${id}"]`) as HTMLButtonElement).click();
}
function pasteFile(doc: Document, name = "notes.txt") {
  const file = new win!.File(["notes"], name, { type: "text/plain" });
  const event = new win!.Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { files: [file], getData: () => "" } });
  doc.querySelector("#chat #msg")!.dispatchEvent(event as never);
}

test("Send waits for queued member edits: a bot removed before Send never gets the message", async () => {
  let release!: () => void;
  const slow = new Promise<void>((r) => { release = r; });
  let edits = 0;
  const { doc, calls } = await openCard(GROUP, host({
    // The first save (add C) is slow; the second (remove A) is quick.
    grokbot_card_group_edit: async (c) => { if (edits++ === 0) await slow; return saved(c); },
    grokbot_card_send: SENT,
  }));
  toggleMember(doc, "bC");
  toggleMember(doc, "bA");
  type(doc, "Hello team");
  pressSend(doc);
  await settle(100);
  // Still waiting on the first save: nothing has been sent yet, and the bubble shows as sending.
  expect(order(calls)).toEqual(["edit bA+bB+bC"]);
  expect((doc.querySelector("#chat .send") as HTMLButtonElement).disabled).toBe(true);
  release();
  await settle(150);
  expect(order(calls)).toEqual(["edit bA+bB+bC", "edit bB+bC", "grokbot_card_send"]);
  expect(writes(calls)[2].args).toEqual({ bot: "g1", message: "Hello team" });
});

test("a failed member edit sends nothing, puts the draft back, and says why", async () => {
  let fail = true;
  const { doc, calls } = await openCard(GROUP, host({
    grokbot_card_group_edit: (c) => fail ? { ok: false, message: "Grok Bot could not save the group." } : saved(c),
    grokbot_card_upload: UPLOAD,
    grokbot_card_send: SENT,
  }));
  toggleMember(doc, "bA");
  pasteFile(doc);
  type(doc, "Hello team");
  pressSend(doc);
  await settle(200);
  expect(calls.filter((c) => c.name === "grokbot_card_send")).toHaveLength(0);
  const input = doc.querySelector("#chat #msg") as HTMLInputElement;
  expect(input.value).toBe("Hello team");
  expect(doc.querySelectorAll("#chat .file").length).toBe(1);
  expect((doc.querySelector("#chat .send") as HTMLButtonElement).disabled).toBe(false);
  expect(doc.querySelector("#chat .lc-st")?.textContent).toBe("The group change didn't save, so nothing was sent. Check the members and try again.");
  // The queue is not stuck: the next edit and the next send both go out.
  fail = false;
  toggleMember(doc, "bC");
  pressSend(doc);
  await settle(200);
  // The upload may run while the edit saves; the send itself comes after the edit.
  const after = order(calls).slice(order(calls).indexOf("edit bA+bB+bC"));
  expect(after.filter((n) => n !== "grokbot_card_upload")).toEqual(["edit bA+bB+bC", "grokbot_card_send"]);
  expect(writes(calls).at(-1)!.args).toEqual({ bot: "g1", message: "Hello team", attachments: [{ path: "/up/notes.txt", name: "notes.txt" }] });
});

test("a send with no pending edits goes at once", async () => {
  const { doc, calls } = await openCard(GROUP, host({ grokbot_card_send: SENT }));
  type(doc, "Hi");
  pressSend(doc);
  await settle(30);
  expect(order(calls)).toEqual(["grokbot_card_send"]);
  expect(writes(calls)[0].args).toEqual({ bot: "g1", message: "Hi" });
});

// VOS-1672 (Hunter major 7): files pasted or picked with + in the new-group
// pane used to show a chip and then vanish on Send, because the group had no id
// to upload them to. Send now gets the group first (grokbot_card_group_create),
// switches to that group's chat, uploads the files to its id and sends text and
// files as one message (grokbot_card_send), like any open group chat.
// Runs the real show card, with this checkout's show-adapter.js, in happy-dom.
import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Window } from "happy-dom";
import { showCard, type ShowOpen } from "../cards.ts";
import { SHOW_ADAPTER } from "../assets.generated.ts";
import type { Agent } from "../client.ts";

const source = readFileSync(join(import.meta.dir, "../widgets/show-adapter.js"), "utf8");
const agents: Agent[] = [0, 1, 2].map((i) => ({ id: `b${i}`, name: `Bot ${i}`, avatarShape: "hex" }));
// The card script reads these as globals. Each comes from the test's own
// window, passed in as a parameter, so nothing is set on globalThis.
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
type Reply = (call: Call) => Record<string, unknown> | { status: string; error?: string };

/** The host's answers to the card's tool calls. Group create and send are set
 * per test; anything else (the live chat's refreshes) gets a plain ok. */
function host(replies: Record<string, Reply>): Reply {
  return (call) => replies[call.name]?.(call) ?? (call.name === "grokbot_card_snapshot" ? { ok: true, thread: [] } : { ok: true });
}

/** The show card opened on `open`, with show-adapter.js from source in place
 * of the built copy. Every tool call it makes is recorded in `calls` and
 * answered by `reply`, the way the VoiceOS host answers a card. */
async function openCard(open: ShowOpen, reply: Reply = host({})) {
  const card = showCard(agents, undefined, {}, {}, { open }) as { _voiceos_glance: { blocks: { html: string }[] } };
  const built = card._voiceos_glance.blocks[0].html;
  expect(built).toContain(SHOW_ADAPTER);
  const html = built.replace(SHOW_ADAPTER, () => source);
  const script = /<script>([\s\S]*)<\/script>/.exec(html)!;
  const w = (win = new Window({ url: "https://card.invalid/" }));
  const calls: Call[] = [];
  w.addEventListener("message", (e: any) => {
    const m = e.data;
    if (!m || m.type !== "voiceos:invokeTool") return;
    calls.push({ name: m.name, args: m.args });
    const body = reply({ name: m.name, args: m.args });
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

function pasteFile(doc: Document, name = "notes.txt") {
  const input = doc.querySelector("#chat #msg");
  expect(input).toBeTruthy();
  const file = new win!.File(["notes"], name, { type: "text/plain" });
  const event = new win!.Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { files: [file], getData: () => "" } });
  input!.dispatchEvent(event as never);
  return event;
}

function type(doc: Document, text: string) {
  const input = doc.querySelector("#chat #msg") as HTMLInputElement;
  input.value = text;
  input.dispatchEvent(new win!.Event("input", { bubbles: true }) as never);
}

function pressSend(doc: Document) {
  (doc.querySelector("#chat .send") as HTMLButtonElement).click();
}

const NEW_PANE: ShowOpen = { members: ["b0", "b1"], groupName: "Test" };
/** Grok Bot's answers for a send that works: the group "g9", an upload, a send. */
const WORKS = {
  grokbot_card_group_create: () => ({ ok: true, group: "g9", groupName: "Test", members: ["b0", "b1"], created: true }),
  grokbot_card_upload: (c: Call) => (c.args.offset + c.args.chunk.length === c.args.total
    ? { ok: true, done: true, path: "/up/" + c.args.name, name: c.args.name }
    : { ok: true, received: c.args.offset + c.args.chunk.length }),
  grokbot_card_send: () => ({ sent: true, group: "g9", groupName: "Test" }),
};
const writes = (calls: Call[]) => calls.filter((c) => c.name !== "grokbot_card_snapshot" && c.name !== "grokbot_card_seen");

test("a pasted file in the new-group pane is uploaded to the new group and sent with the text as one message", async () => {
  const { doc, calls } = await openCard(NEW_PANE, host(WORKS));
  expect(doc.querySelector("#chat #gb-gname")).toBeTruthy();
  const event = pasteFile(doc);
  expect(event.defaultPrevented).toBe(true);
  expect(doc.querySelectorAll("#chat .file").length).toBe(1);
  type(doc, "Kick off");
  pressSend(doc);
  await settle(150);
  expect(writes(calls).map((c) => c.name)).toEqual(["grokbot_card_group_create", "grokbot_card_upload", "grokbot_card_send"]);
  const [create, upload, send] = writes(calls);
  // Always a new group: the pane opened because voice found none with these bots.
  expect(create.args).toEqual({ members: ["b0", "b1"], groupName: "Test", newGroup: true });
  expect(upload.args).toMatchObject({ bot: "g9", name: "notes.txt" });
  expect(send.args).toEqual({ bot: "g9", message: "Kick off", attachments: [{ path: "/up/notes.txt", name: "notes.txt" }] });
  // The pane is the group's own chat now, so a retry goes to that group, never a second create.
  expect(doc.querySelector("#chat #gb-gname")?.getAttribute("aria-label")).toBe("Group name");
  expect(doc.querySelectorAll("#chat .file").length).toBe(0);
});

test("the + button is on in the new-group pane, and a picked file goes with the send", async () => {
  const { doc, calls } = await openCard(NEW_PANE, host(WORKS));
  const plus = doc.querySelector("#chat #attach") as HTMLButtonElement;
  expect(plus.disabled).toBe(false);
  const pick = doc.querySelector("#chat #pick") as HTMLInputElement;
  const file = new win!.File(["x"], "plan.txt", { type: "text/plain" });
  Object.defineProperty(pick, "files", { value: [file], configurable: true });
  pick.dispatchEvent(new win!.Event("change", { bubbles: true }) as never);
  expect(doc.querySelectorAll("#chat .file").length).toBe(1);
  type(doc, "Plan");
  pressSend(doc);
  await settle(150);
  const send = writes(calls).find((c) => c.name === "grokbot_card_send")!;
  expect(send.args).toEqual({ bot: "g9", message: "Plan", attachments: [{ path: "/up/plan.txt", name: "plan.txt" }] });
});

test("files with no text start the group and send", async () => {
  const { doc, calls } = await openCard(NEW_PANE, host(WORKS));
  pasteFile(doc);
  expect((doc.querySelector("#chat .send") as HTMLButtonElement).disabled).toBe(false);
  pressSend(doc);
  await settle(150);
  expect(writes(calls).map((c) => c.name)).toEqual(["grokbot_card_group_create", "grokbot_card_upload", "grokbot_card_send"]);
  expect(writes(calls)[2].args).toEqual({ bot: "g9", message: "", attachments: [{ path: "/up/notes.txt", name: "notes.txt" }] });
});

test("a failed create keeps the text and the files, and sends nothing", async () => {
  const { doc, calls } = await openCard(NEW_PANE, host({
    grokbot_card_group_create: () => ({ ok: false, message: "Choose at least two bots for a new group." }),
  }));
  pasteFile(doc);
  type(doc, "Kick off");
  pressSend(doc);
  await settle(100);
  expect(writes(calls).map((c) => c.name)).toEqual(["grokbot_card_group_create"]);
  expect(doc.querySelector("#chat #gb-gname")?.getAttribute("placeholder")).toBe("Name this group");
  const input = doc.querySelector("#chat #msg") as HTMLInputElement;
  expect(input.value).toBe("Kick off");
  expect(input.disabled).toBe(false);
  expect(doc.querySelectorAll("#chat .file").length).toBe(1);
  expect((doc.querySelector("#chat .send") as HTMLButtonElement).disabled).toBe(false);
  expect(doc.querySelector("#chat .lc-st")?.textContent).toContain("Not sent. Your message is still in the box.");
});

test("a create that timed out says to check Grok Bot first and keeps the draft", async () => {
  const { doc, calls } = await openCard(NEW_PANE, host({
    grokbot_card_group_create: () => ({ ok: false, unconfirmed: true, message: "Grok Bot did not answer in time." }),
  }));
  pasteFile(doc);
  type(doc, "Kick off");
  pressSend(doc);
  await settle(100);
  expect(writes(calls).map((c) => c.name)).toEqual(["grokbot_card_group_create"]);
  expect((doc.querySelector("#chat #msg") as HTMLInputElement).value).toBe("Kick off");
  expect(doc.querySelectorAll("#chat .file").length).toBe(1);
  expect(doc.querySelector("#chat .lc-st")?.textContent).toBe("Not confirmed. Check Grok Bot before sending again.");
});

test("Send stays off while the group is being made, so a second press makes no second group", async () => {
  const { doc, calls } = await openCard(NEW_PANE, host(WORKS));
  type(doc, "Hi");
  // The host answers on a later turn, so both presses land before the create returns.
  pressSend(doc);
  expect((doc.querySelector("#chat .send") as HTMLButtonElement).disabled).toBe(true);
  expect((doc.querySelector("#chat #msg") as HTMLInputElement).disabled).toBe(true);
  pressSend(doc);
  await settle(150);
  expect(calls.filter((c) => c.name === "grokbot_card_group_create")).toHaveLength(1);
  expect(calls.filter((c) => c.name === "grokbot_card_send")).toHaveLength(1);
});

test("a file pasted into a bot's chat still becomes a chip", async () => {
  const { doc } = await openCard({ bot: "b0" });
  expect(doc.querySelector("#chat #gb-gname")).toBeNull();
  pasteFile(doc);
  expect(doc.querySelectorAll("#chat .file").length).toBe(1);
});

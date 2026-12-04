import { IntegrationError, normalize, type Agent, type TranscriptEntry } from "./client.ts";
import { CONNECT_TYPES, entryState } from "./requestState.ts";

// Two surfaces, like the official Claude Code and Manus integrations:
// - SEND_DESCRIPTION is the short plain text the USER reads in the tool list.
//   scripts/build-intents.ts copies it into voiceos.integration.json.
// - SEND_MODEL_DESCRIPTION is the routing text the MODEL reads (when to call it,
//   how to write the message). server.src.ts registers it on the MCP tool. It
//   holds no bot list: the model gets the bots from get_grokbots (VOS-1672).
export const SEND_DESCRIPTION = "Message one of your bots or a group. Its chat opens so you can keep talking.";
export const SEND_MODEL_DESCRIPTION = "Message one Grok Bot, or a group of bots, and open the live chat. The user's own setting decides whether the message is sent now or drafted in the chat for them to review: tell the user exactly what the result says, and never say a drafted message was sent. Use when the user asks to send, tell, ask, or give a task to one bot, to several bots together, or to a group chat. First call get_grokbots to get the user's bots and groups (it shows nothing to the user). Then set recipientIds to exact ids from its result, and only when the user's words and/or the conversation make the recipients clear: one bot's id, one group's id, or the ids of two or more bots addressed together (\"tell Jasper and Finch ...\"). Two or more bot ids go to the group that has exactly those bots, or to a new group if none does. Use the descriptions, roles, names, members, and your context as aid to choose. If you are not sure who the user means, never guess: set recipientIds to [\"unsure\"]. Just because the user says a name that correlates with a bot or group does not always mean they want to message it - look at what they are asking and choose accordingly - it is better to enter \"unsure\" than the wrong recipient. If the user names a group that is not in get_grokbots's result (\"send this to Team X\"), set [\"unsure\"]. Then the bot list opens with the message waiting in its box, the user taps the recipient, and nothing is sent. Set newGroup to true only when the user asks for a new group; then give two or more bot ids, and groupName only if the user said a name. VoiceOS cannot add or remove group members or rename a group yet: if the user asks for that, honestly say VoiceOS can't do that yet, and never use this tool to try. If the result asks which group, ask the user and stop. Write the message to the recipients, keeping the user's meaning and full task.";
/** get_grokbots: the bot and group list for grokbot_send only. It shows
 * nothing, so the model must never use it to answer the user about their bots
 * (VOS-1672). */
export const GET_BOTS_TOOL = "get_grokbots";
export const GET_BOTS_DESCRIPTION = "Internal step before any Grok Bot tool that needs a bot or group id: grokbot_send, grokbot_show, grokbot_thread and view_bot_desktop_live. Returns the signed-in account's bots (id, name, role, description) and group chats (id, name, memberIds) as data so you can pass their exact ids. Use when the user asks to send, tell, ask, or give a task to one bot, several bots, or a group, or names or means one bot or group to show, read, or watch: call this first, then call that tool. It shows nothing to the user. Never use it when the user asks to see, list, or know about their bots or groups: use grokbot_list for that.";
/** grokbot_list: the roster card for the user. Never a step before a send. */
export const LIST_DESCRIPTION = "Show the user every Grok Bot teammate and group chat on one card in the notch. Use when the user asks to see, list, or know what bots or group chats they have. Never call it as a step before messaging a bot: to choose recipients for grokbot_send, use get_grokbots, which shows nothing.";
export const SEND_ADDRESSED_AS_DESCRIPTION = "Fill this first. Break down the request: who is the user asking to RECEIVE this message (one bot, one group, or several bots together), and how do you know? A recipient may be named, implied by a follow-up or the conversation, or the one bot or group whose role, description or members clearly fit the task. Say which. A name that only appears inside the task (e.g. \"draft a message to Jerome\") is part of the task, not the recipient. If the user only says something general like \"Grok Bot\" or \"my bot\", say that no recipient is chosen.";
export const SEND_TASK_DESCRIPTION = "Fill this second. What the user wants the recipients to do, in a few words. Names mentioned inside the task (e.g. \"draft a message to Jerome\") belong here, not in addressedAs.";
export const SEND_RECIPIENT_IDS_DESCRIPTION = "Fill this third. Exact ids from get_grokbots, copied as they are, of the recipients your breakdown in addressedAs points to: one bot id, one group id, or two or more bot ids. Never mix a group id with bot ids. If the breakdown does not point to clear recipients, set [\"unsure\"]. Never a name or a guess.";
export const SEND_NEW_GROUP_DESCRIPTION = "True only when the user asks for a new group. It needs two or more bot ids, and the group is created only when the user presses Send in the chat. Omit otherwise.";
export const SEND_MESSAGE_DESCRIPTION = "The message or task, written TO the recipients the way the user would type it: meaning kept, lead-in verbs like 'tell Piper to' dropped, reported speech made direct ('ask Piper how the test is going' → 'How's the test going?').";
export const SEND_GROUP_NAME_DESCRIPTION = "Only with newGroup: the new group's name, only if the user said one. Omit to name it after its bots.";
/** recipientIds' special value: the model is not sure who, so the bot list
 * opens with the message in the box and nothing is sent (VOS-1672). */
export const UNSURE_BOT_ID = "unsure";
/** Tools that act on one bot or group take its id, never a name (VOS-1672). */
export const ID_PARAM_DESCRIPTION = "The exact id from get_grokbots, copied as it is. Never a name. Use \"unsure\" if no bot clearly fits.";
export const ID_FIRST = "First call get_grokbots, then pass the exact id of the bot the user means.";
/** The answer when files have no clear bot: voice must name it (VOS-1672). */
export const FILES_NEED_BOT = "Which bot should get these files? Say its name.";
/** The answer when a message has no clear bot: the list opens with it in the box. */
export const MESSAGE_NEEDS_BOT = "Which bot should get this? Tap one in the notch: your message will be in its box.";
export const THREAD_DESCRIPTION = "Read what one Grok Bot teammate said, found, or did. " + ID_FIRST + " Use for ANY question about a bot's messages or results: what it said, summarize its work, answer a question from it, or draft something from it. Returns the message text in `thread`; read it and do what the user asked in your own words. Never use this only to open or show a chat: for \"open my Grok Bot\" or \"open Jarvis's chat\" use grokbot_show, which opens the card in the notch. Set show only when the user asks to see the conversation along with a question about it. Accounts a bot needs (Gmail, Google Calendar, Slack, …) cannot be connected by voice or in VoiceOS: tell the user to press \"Open in Grok Bot\" on that request in the bot's card, or open the bot's chat in the Grok Bot app, and connect it there.";
// The card composer's send — the ONLY tool that sends a message. It has no
// confirmation block: the user typed the text and pressed send inside the card,
// which is the approval. The model must not pick it.
export const CARD_SEND_DESCRIPTION = "Internal — called only by the Grok Bot card's message box, never by voice. Do not call this tool; for a spoken request use grokbot_send.";

/** A spoken message goes out at once, with no box to fix it in, so tidy what
 * the voice layer hands over: a capital first letter and end punctuation (a
 * "?" when it opens like a question). Line breaks stay: a long pasted task
 * keeps its paragraphs, so only spaces within a line and blank-line runs are
 * squeezed. Typed card sends are never touched. */
const QUESTION = /^(how|what|what's|whats|why|when|where|who|whose|which|can|could|would|will|should|shall|is|are|am|was|were|do|does|did|have|has|had|may|might|any|how's|hows|where's|who's)\b/i;
export function tidySpoken(text: string): string {
  let t = text.replace(/\r\n?/g, "\n").replace(/[^\S\n]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (!t) return t;
  // "how's it going" → "How's it going"; leave words that already mix case (iPhone, eBay).
  const first = t.match(/^[a-z][a-z']*(?![A-Za-z0-9])/)?.[0];
  if (first) t = first[0].toUpperCase() + t.slice(1);
  if (!/[.?!…)"'”’:]$/.test(t)) t += QUESTION.test(t) ? "?" : ".";
  return t;
}

/** One bot's name, then its role (title and description), so a question
 * about a shared name ("Which one do you mean: …") tells the bots apart. A
 * label is resolved only by exact match against this same function, never
 * parsed. Max 200 chars. */
export function botChoiceLabel(bot: Agent): string {
  const role = [bot.title, bot.description].map(s => (s ?? "").replace(/\s+/g, " ").trim()).filter(Boolean).join(": ");
  const head = `${bot.name} — `;
  if (!role || head.length > 190) return bot.name;
  const label = head + role;
  return label.length <= 200 ? label : label.slice(0, 199).trimEnd() + "…";
}

/** Spoken names use whole words. "Jerome" can identify "Jerome · BISV Hacks";
 * "Jer" cannot. Groups keep their full names and card actions carry stable IDs. */
export function spokenNames(bot: Agent): string[] {
  if (bot.isGroup) return [bot.name];
  const personal = bot.name.split(/\s+[·|—–-]\s+/u)[0].trim();
  const first = personal.split(/\s+/)[0];
  const aliases = /^(?:a|an|the|my|our|grok|bot|agent|team)$/i.test(first) ? [] : [first];
  return [...new Set([bot.name, personal, ...aliases])].filter(Boolean);
}

/** A bot or group by exact ID, or by a name. The card's own sends and the
 * other tools (show, thread, ...) use it. grokbot_send never does: voice sends
 * take exact ids only (pickRecipients, VOS-1672). */
export function resolveMessageRecipient(value: string, agents: Agent[]): Agent {
  const token = value.trim();
  const byId = agents.find(a => a.id === token);
  return byId ?? resolveSpokenRecipient(token, agents);
}

/** A name from the user's speech cannot bypass ambiguity by matching an ID. */
export function resolveSpokenRecipient(token: string, agents: Agent[]): Agent {
  const name = normalize(token);
  const matches = name ? agents.filter(a => spokenNames(a).some(n => normalize(n) === name)) : [];
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    const labels = matches.map(a => botChoiceLabel(a));
    const choices = matches.map((a,i) => labels.indexOf(labels[i]) === labels.lastIndexOf(labels[i]) ? labels[i] : `${labels[i]} (ID ${a.id})`).join(" or ");
    throw new IntegrationError("not_found", `More than one conversation matches "${token}". Which one do you mean: ${choices}?`);
  }
  const labeled = agents.filter(a => botChoiceLabel(a) === token);
  if (labeled.length === 1) return labeled[0];
  throw new IntegrationError("not_found", `I couldn't find a bot or group called "${token}" in the current roster. Which bot did you mean?`);
}

export interface MessageArgs {
  group?: string;
  members?: string | string[];
  groupName?: string;
  message?: string;
  /** The card's new-group pane that voice opened with newGroup: always create
   * a new group, even if one already has the same bots (VOS-1672). */
  newGroup?: boolean;
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every(id => b.includes(id));

/** The card's group sends: an existing group by id, or members for a new one. */
export function resolveMessageGroup(args: MessageArgs, agents: Agent[]) {
  const groups = agents.filter(a => a.isGroup);
  const bots = agents.filter(a => !a.isGroup);
  let existing = args.group !== undefined ? resolveMessageRecipient(args.group, groups) : undefined;
  const tokens = args.members === undefined && existing ? existing.memberIds ?? []
    : (Array.isArray(args.members) ? args.members : String(args.members ?? "").split(",")).map(t => t.trim()).filter(Boolean);
  const memberIds = [...new Set(tokens.map(t => resolveMessageRecipient(t, bots).id))];
  if (!existing && !args.newGroup && memberIds.length >= 2) {
    const matches = groups.filter(a => sameSet(a.memberIds ?? [], memberIds));
    if (matches.length > 1) throw new IntegrationError("not_found", "More than one group has those bots. Name the group you want to message.");
    existing = matches[0];
  }
  return { existing, memberIds, bots, sameSet };
}

/** Who a voice send goes to, from the exact ids the model copied out of
 * get_grokbots (VOS-1672). Only facts are checked, never the user's words:
 * - one bot id: that bot;
 * - one group id: that group;
 * - two or more bot ids: the one group with exactly those bots, else a new
 *   group; two or more such groups: ask which (nothing is sent);
 * - newGroup: always a new group, and it needs two or more bot ids.
 * Anything else ("unsure", an id that is not on this roster now, a group mixed
 * with bots, newGroup with a group or fewer than two bots) is "unclear": the
 * bot list opens and nothing is sent. */
export type Recipients =
  | { kind: "bot"; bot: Agent }
  | { kind: "group"; group: Agent }
  | { kind: "newGroup"; members: Agent[] }
  | { kind: "whichGroup"; groups: Agent[] }
  | { kind: "unclear" };

export function pickRecipients(ids: string[] | undefined, agents: Agent[], newGroup = false): Recipients {
  const wanted = [...new Set((ids ?? []).map(id => String(id).trim()).filter(Boolean))];
  if (!wanted.length || wanted.includes(UNSURE_BOT_ID)) return { kind: "unclear" };
  const picked = wanted.map(id => agents.find(a => a.id === id));
  if (picked.some(a => !a)) return { kind: "unclear" };
  const found = picked as Agent[];
  if (found.some(a => a.isGroup)) return !newGroup && found.length === 1 ? { kind: "group", group: found[0] } : { kind: "unclear" };
  if (newGroup) return found.length >= 2 ? { kind: "newGroup", members: found } : { kind: "unclear" };
  if (found.length === 1) return { kind: "bot", bot: found[0] };
  const same = agents.filter(a => a.isGroup && sameSet(a.memberIds ?? [], wanted));
  if (same.length > 1) return { kind: "whichGroup", groups: same };
  return same.length ? { kind: "group", group: same[0] } : { kind: "newGroup", members: found };
}

/** The bot or group a read tool acts on, from the exact id the model copied
 * out of get_grokbots (VOS-1672). Never a name and never the closest match:
 * "unsure", an id not on this roster now, or a group where only bots fit
 * finds nothing, and the model asks the user which bot. */
export function rosterEntryById(id: string | undefined, agents: Agent[], allowGroups: boolean): Agent {
  const token = id?.trim() ?? "";
  const found = token && token !== UNSURE_BOT_ID ? agents.find(a => a.id === token) : undefined;
  if (found && (allowGroups || !found.isGroup)) return found;
  throw new IntegrationError("not_found", `Which ${allowGroups ? "bot or group" : "bot"} do you mean? Ask the user, then pass its exact id from get_grokbots.`);
}

/** A group edit from the card (VOS-1672): saved the moment the user changes
 * it, no send needed. Exact ids only: the group must be a group on the roster
 * now, every member a bot on it, at least one member kept, and a name of 1 to
 * 80 characters. Returns only what changed. */
export function checkGroupEdit(args: { group: string; members?: string[]; name?: string }, agents: Agent[]) {
  const group = agents.find(a => a.id === args.group && a.isGroup);
  if (!group) throw new IntegrationError("not_found", "This group is no longer in Grok Bot.");
  let members: string[] | undefined;
  if (args.members !== undefined) {
    members = [...new Set(args.members)];
    if (!members.length) throw new IntegrationError("not_found", "Keep at least one bot in the group.");
    if (members.some(id => !agents.some(a => a.id === id && !a.isGroup))) throw new IntegrationError("not_found", "One of those bots is no longer in Grok Bot.");
    if (sameSet(members, group.memberIds ?? [])) members = undefined;
  }
  let name: string | undefined;
  if (args.name !== undefined) {
    name = args.name.trim();
    if (!name || name.length > 80) throw new IntegrationError("not_found", "A group name needs 1 to 80 characters.");
    if (name === group.name) name = undefined;
  }
  return { group, members, name };
}

/** What grokbot_send answers when two or more groups have exactly the bots
 * named: nothing is sent, and the model asks the user which group. */
export function whichGroupQuestion(groups: Agent[]): string {
  const labels = groups.map(g => `${g.name} (ID ${g.id})`).join(" or ");
  return `More than one group has exactly these bots: ${labels}. Ask the user which group should get it. Nothing was sent.`;
}

// ── Thread text for the model ────────────────────────────────────────────────
//
// The model cannot see a card, only the result JSON. So a thread read returns
// the message text itself; the model then answers any question from it. The
// size limit keeps a long research dump from filling the model's context.
export const THREAD_CHAR_BUDGET = 12000;

export interface ThreadLine { from: string; text: string; at?: string }

/** A pending "connect your account" card as a line the model can act on. */
function connectLine(e: TranscriptEntry): string {
  const m = (e.message && typeof e.message === "object" ? e.message : {}) as Record<string, unknown>;
  if (typeof m.type !== "string" || !CONNECT_TYPES.has(m.type) || entryState(e) !== "pending") return "";
  const names = [m.connector, m.provider, m.platform, ...(Array.isArray(m.connectors) ? m.connectors : [])]
    .filter((v): v is string => typeof v === "string" && !!v.trim());
  const what = names.length ? names.join(", ") : "an account";
  return `[Asks the user to connect ${what}. This is done only in the Grok Bot app: "Open in Grok Bot" on this request in the card opens this chat there.]`;
}

/** Transcript entries → plain lines for the model, oldest first. Walks from the
 * newest entry back and stops when the size limit is full, so the newest
 * messages always survive; a message that only fits in part is cut at its end. */
export function threadForModel(bot: Agent, entries: TranscriptEntry[], budget = THREAD_CHAR_BUDGET) {
  const lines: ThreadLine[] = [];
  for (const e of entries) {
    let text = "";
    let from = bot.name;
    if (e.kind === "send-message") {
      const m = e.message;
      text = typeof m === "string" ? m : String((m as Record<string, unknown> | null)?.content ?? "");
      from = e.author?.name ?? bot.name;
      // A connect card has no text, and the model can't see the card. Say what
      // it asks and where it's done, so the answer isn't "do it in the card".
      if (!text.trim()) text = connectLine(e);
    } else if (e.kind === "message") {
      text = String(e.content ?? "");
      const isUser = String(e.role ?? "").toLowerCase() === "user";
      from = isUser ? (e.fromAgent?.name ?? "user") : (e.fromAgent?.name ?? bot.name);
    } else {
      continue; // tool calls and other internal entries are not conversation
    }
    text = text.trim();
    if (!text) continue;
    lines.push({ from, text, ...(e.timestampMs ? { at: new Date(e.timestampMs).toISOString() } : {}) });
  }
  const thread: ThreadLine[] = [];
  let left = budget;
  let truncated = false;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (line.text.length > left) {
      truncated = true;
      if (left >= 200) thread.unshift({ ...line, text: line.text.slice(0, left - 1) + "…" });
      break;
    }
    thread.unshift(line);
    left -= line.text.length;
  }
  return { thread, truncated };
}

import { IntegrationError, normalize, type Agent, type TranscriptEntry } from "./client.ts";
import { CONNECT_TYPES, entryState } from "./requestState.ts";

export const PREPARE_DESCRIPTION = "Use FIRST to verify the recipients of a group send against the live roster: an existing group, or two or more bots for a new group. Pass names exactly as spoken. Respect the recipients returned by this tool. If it asks which bot or group, ask the user and stop. This tool does not send anything. Not for a message to one bot: that is grokbot_send with a botId.";
// Two surfaces, like the official Claude Code and Manus integrations:
// - SEND_DESCRIPTION is the short plain text the USER reads in the tool list.
//   scripts/build-intents.ts copies it into voiceos.integration.json.
// - SEND_MODEL_DESCRIPTION is the routing text the MODEL reads (when to call it,
//   how to write the message). server.src.ts registers it on the MCP tool. It
//   holds no bot list: the model gets the bots from get_grokbots (VOS-1672).
export const SEND_DESCRIPTION = "Ask or tell one of your bots something. Its chat opens so you can keep talking.";
export const SEND_MODEL_DESCRIPTION = "Message one Grok Bot and open its live chat. The user's own setting decides whether the message is sent now or drafted in the chat for them to review: tell the user exactly what the result says, and never say a drafted message was sent. Use when the user asks to send, tell, ask, or give a task to one bot. First call get_grokbots to get the user's bots (it shows nothing to the user). Then set botId to the exact id of one bot from its result, and only when the user's words and/or the conversation make that bot clear. Use the bot's description, role, name, and your context as aid to help choose which bot the user is referring to. If you are not sure which bot to choose, never guess: set botId to \"unsure\". Just because the user says a name that correlates with one of the bots does not always mean they want to send that bot a message - look at what they are asking and choose a bot accordingly - it is better to enter \"unsure\" than the wrong bot. Then the bot list opens with the message waiting in its box, the user taps the bot, and nothing is sent. Write the message to the bot, keeping the user's meaning and full task. Two or more bots addressed together (\"tell Jasper and Finch ...\") are a group message: use grokbot_prepare_message with those members, then grokbot_group, never this tool.";
/** get_grokbots: the bot list for grokbot_send only. It shows nothing, so the
 * model must never use it to answer the user about their bots (VOS-1672). */
export const GET_BOTS_TOOL = "get_grokbots";
export const GET_BOTS_DESCRIPTION = "Internal step for grokbot_send only. Returns the signed-in account's bots as data (id, name, role, description) so you can choose grokbot_send's botId. Use when the user asks to send, tell, ask, or give a task to one bot: call this first, then call grokbot_send. It shows nothing to the user. Never use it when the user asks to see, list, or know about their bots: use grokbot_list for that. Not for group messages.";
/** grokbot_list: the roster card for the user. Never a step before a send. */
export const LIST_DESCRIPTION = "Show the user every Grok Bot teammate and group chat on one card in the notch. Use when the user asks to see, list, or know what bots or group chats they have. Never call it as a step before messaging a bot: to choose a bot for grokbot_send, use get_grokbots, which shows nothing.";
export const SEND_ADDRESSED_AS_DESCRIPTION = "Fill this first. Break down the request: who is the user asking to RECEIVE this message, and how do you know? The bot may be named, implied by a follow-up or the conversation, or the one bot whose role or description clearly fits the task. Say which. A name that only appears inside the task (e.g. \"draft a message to Jerome\") is part of the task, not the recipient. If the user only says something general like \"Grok Bot\" or \"my bot\", say that no bot is chosen.";
export const SEND_TASK_DESCRIPTION = "Fill this second. What the user wants that recipient to do, in a few words. Names mentioned inside the task (e.g. \"draft a message to Jerome\") belong here, not in addressedAs.";
export const SEND_BOT_ID_DESCRIPTION = "Fill this third. The exact id, copied as it is, of the one bot your breakdown in addressedAs points to. If the breakdown does not point to exactly one bot, set \"unsure\". Never a name, a group, or a guess.";
/** botId's special value: the model is not sure which bot, so the bot list
 * opens with the message in the box and nothing is sent (VOS-1672). */
export const UNSURE_BOT_ID = "unsure";
/** The answer when files have no clear bot: voice must name it (VOS-1672). */
export const FILES_NEED_BOT = "Which bot should get these files? Say its name.";
/** The answer when a message has no clear bot: the list opens with it in the box. */
export const MESSAGE_NEEDS_BOT = "Which bot should get this? Tap one in the notch: your message will be in its box.";
export const GROUP_DESCRIPTION = "Send the user's message to a Grok Bot group chat right away (an existing group, or a new one created from two or more named bots), then open that group's live chat. Use when the user asks to message several bots or a group. Spoken member or name changes are saved before it sends. Without a message, or with fewer than two bots for a new group, it only opens the group pane. Use AFTER grokbot_prepare_message succeeds for this request, copying its returned args including resolved group/member IDs, and adding the message. Never call after a missing or ambiguous recipient lookup.";
export const THREAD_DESCRIPTION = "Read what one Grok Bot teammate said, found, or did. Use for ANY question about a bot's messages or results: what it said, summarize its work, answer a question from it, or draft something from it. Returns the message text in `thread`; read it and do what the user asked in your own words. Never use this only to open or show a chat: for \"open my Grok Bot\" or \"open Jarvis's chat\" use grokbot_show, which opens the card in the notch. Set show only when the user asks to see the conversation along with a question about it. Accounts a bot needs (Gmail, Google Calendar, Slack, …) cannot be connected by voice or in VoiceOS: tell the user to press \"Open in Grok Bot\" on that request in the bot's card, or open the bot's chat in the Grok Bot app, and connect it there.";
// The card composer's send — the ONLY tool that sends a message. It has no
// confirmation block: the user typed the text and pressed send inside the card,
// which is the approval. The model must not pick it.
export const CARD_SEND_DESCRIPTION = "Internal — called only by the Grok Bot card's message box, never by voice. Do not call this tool; for a spoken request use grokbot_send or grokbot_group.";
export const CONTEXT_DESCRIPTION = "Internal: copy confirmationContext unchanged from the successful grokbot_prepare_message result, if present. Never compose it yourself.";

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

/** A group, or a group member, by exact ID or by the name the user said.
 * Group sends and the card's own sends use it; a 1:1 voice send takes an exact
 * botId instead (VOS-1672). */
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
}

export function resolveMessageGroup(args: MessageArgs, agents: Agent[]) {
  const groups = agents.filter(a => a.isGroup);
  const bots = agents.filter(a => !a.isGroup);
  const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every(id => b.includes(id));
  let existing = args.group !== undefined ? resolveMessageRecipient(args.group, groups) : undefined;
  const tokens = args.members === undefined && existing ? existing.memberIds ?? []
    : (Array.isArray(args.members) ? args.members : String(args.members ?? "").split(",")).map(t => t.trim()).filter(Boolean);
  const memberIds = [...new Set(tokens.map(t => resolveMessageRecipient(t, bots).id))];
  if (!existing && memberIds.length >= 2) {
    const matches = groups.filter(a => sameSet(a.memberIds ?? [], memberIds));
    if (matches.length > 1) throw new IntegrationError("not_found", "More than one group has those bots. Name the group you want to message.");
    existing = matches[0];
  }
  return { existing, memberIds, bots, sameSet };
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

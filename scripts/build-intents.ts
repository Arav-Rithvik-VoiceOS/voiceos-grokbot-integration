/** Brings voiceos.integration.json in line with the source: the tool text from
 * messaging.ts, the attached-file and message fields, and the preToolUse hook.
 * The name is historical. Grok Bot declares no intents since VOS-1672 (the
 * model picks recipients from get_grokbots's result), but the shipped
 * package.json still runs this file as `build-intents`. */
import { FILES_DESCRIPTION } from "../notchAttachments.ts";
import { CARD_SEND_DESCRIPTION, ID_PARAM_DESCRIPTION, THREAD_DESCRIPTION, GET_BOTS_DESCRIPTION, GET_BOTS_TOOL, LIST_DESCRIPTION, SEND_GROUP_NAME_DESCRIPTION, SEND_MESSAGE_DESCRIPTION, SEND_NEW_GROUP_DESCRIPTION, SEND_RECIPIENT_IDS_DESCRIPTION, SEND_ADDRESSED_AS_DESCRIPTION, SEND_TASK_DESCRIPTION, SEND_DESCRIPTION } from "../messaging.ts";
const path = new URL("../voiceos.integration.json", import.meta.url);
const manifest = await Bun.file(path).json();
delete manifest.intents;
// Only the preToolUse hook is left (create always asks).
manifest.hooks = { preToolUse: { scope: "own" } };
// Any hook needs the transcript permission (sdk/hooks.ts).
if (!manifest.permissions.some((p: { kind: string }) => p.kind === "transcript"))
  manifest.permissions.push({ kind: "transcript", scope: "agent" });
const files = { type: "array", maxItems: 4, items: { type: "string", pattern: "^attached_file_\\d+$" }, description: FILES_DESCRIPTION };
// grokbot_send is the one voice send for bots and groups (VOS-1672): the old
// group pre-step and group send tools are gone, and so is the per-bot
// notifications switch: the "Show notifications from bots" setting covers it.
manifest.tools = manifest.tools.filter((tool: { name: string }) => !["grokbot_prepare_message", "grokbot_group", "grokbot_notifications"].includes(tool.name));
for (const tool of manifest.tools) {
  const props = tool.inputSchema.properties;
  if (tool.name === GET_BOTS_TOOL) tool.description = GET_BOTS_DESCRIPTION;
  if (tool.name === "grokbot_list") tool.description = LIST_DESCRIPTION;
  if (tool.name === "grokbot_card_send") {
    tool.description = CARD_SEND_DESCRIPTION;
    props.newGroup = { type: "boolean", description: "New-group pane that voice opened with newGroup: always create a new group." };
  }
  if (tool.name === "grokbot_show") {
    for (const name of ["message", "withFiles"]) delete props[name];
  }
  // Tools that act on one bot or group take its id from get_grokbots (VOS-1672).
  if (["grokbot_show", "grokbot_thread", "view_bot_desktop_live"].includes(tool.name))
    props.bot.description = ID_PARAM_DESCRIPTION + (tool.name === "grokbot_show" ? " Omit to list every bot." : "");
  if (tool.name === "grokbot_thread") tool.description = THREAD_DESCRIPTION;
  if (tool.name !== "grokbot_send") continue;
  tool.description = SEND_DESCRIPTION;
  tool.inputSchema.properties = {
    addressedAs: { type: "string", description: SEND_ADDRESSED_AS_DESCRIPTION },
    task: { type: "string", description: SEND_TASK_DESCRIPTION },
    recipientIds: { type: "array", minItems: 1, maxItems: 20, items: { type: "string" }, description: SEND_RECIPIENT_IDS_DESCRIPTION },
    newGroup: { type: "boolean", description: SEND_NEW_GROUP_DESCRIPTION },
    groupName: { type: "string", maxLength: 80, description: SEND_GROUP_NAME_DESCRIPTION },
    message: { type: "string", description: SEND_MESSAGE_DESCRIPTION },
    files,
  };
  tool.inputSchema.required = [];
}
await Bun.write(path, JSON.stringify(manifest, null, 2) + "\n");

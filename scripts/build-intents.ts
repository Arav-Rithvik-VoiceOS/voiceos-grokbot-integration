/** Brings voiceos.integration.json in line with the source: the tool text from
 * messaging.ts, the attached-file and message fields, and the preToolUse hook.
 * The name is historical. Grok Bot declares no intents since VOS-1672 (the
 * model picks a bot from the live list in grokbot_send's text), but the shipped
 * package.json still runs this file as `build-intents`. */
import { FILES_DESCRIPTION } from "../notchAttachments.ts";
import { GROUP_DESCRIPTION, PREPARE_DESCRIPTION, SEND_BOT_ID_DESCRIPTION, SEND_ADDRESSED_AS_DESCRIPTION, SEND_TASK_DESCRIPTION, SEND_DESCRIPTION } from "../messaging.ts";
const path = new URL("../voiceos.integration.json", import.meta.url);
const manifest = await Bun.file(path).json();
delete manifest.intents;
// Only the preToolUse hook is left (create always asks; group context is rebuilt).
manifest.hooks = { preToolUse: { scope: "own" } };
// Any hook needs the transcript permission (sdk/hooks.ts).
if (!manifest.permissions.some((p: { kind: string }) => p.kind === "transcript"))
  manifest.permissions.push({ kind: "transcript", scope: "agent" });
const files = { type: "array", maxItems: 4, items: { type: "string", pattern: "^attached_file_\\d+$" }, description: FILES_DESCRIPTION };
for (const tool of manifest.tools) {
  const props = tool.inputSchema.properties;
  if (tool.name === "grokbot_group") {
    tool.description = GROUP_DESCRIPTION;
    props.files = files;
  }
  if (tool.name === "grokbot_prepare_message") {
    tool.description = PREPARE_DESCRIPTION;
    for (const name of ["bot", "requestText", "task"]) delete props[name];
  }
  if (tool.name === "grokbot_show") {
    for (const name of ["message", "withFiles"]) delete props[name];
  }
  if (tool.name !== "grokbot_send") continue;
  tool.description = SEND_DESCRIPTION;
  tool.inputSchema.properties = {
    addressedAs: { type: "string", description: SEND_ADDRESSED_AS_DESCRIPTION },
    task: { type: "string", description: SEND_TASK_DESCRIPTION },
    botId: { type: "string", description: SEND_BOT_ID_DESCRIPTION },
    message: props.message,
    files,
  };
  tool.inputSchema.required = [];
}
await Bun.write(path, JSON.stringify(manifest, null, 2) + "\n");

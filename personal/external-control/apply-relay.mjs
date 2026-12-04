const marker = "// DW subagent relay contracts v1";
const chunkName = "external-control-CwGofQ1g.js";

export const relaySkillAddition = `
## Subagent External Relay (local loopback)

- The relay is disabled by default. Enable it with DEEPWRITE_SUBAGENT_RELAY=1; configure DEEPWRITE_SUBAGENT_RELAY_PORT (default 18960) and DEEPWRITE_SUBAGENT_RELAY_KEY (default dw-local-relay). It binds only 127.0.0.1. The waiting task queue is memory-only; restarting DeepWrite discards pending work, so ask the main agent to spawn it again.
- In the connected MCP client, call list_subagent_relay_tasks, then claim_subagent_relay_task without taskId to claim the oldest pending task. Keep the returned taskId and claimToken for this session. If a response was lost, reclaim with that token; if the token was lost, explicitly specify taskId and reclaimClaimed:true. Submit the completed result with submit_subagent_relay_task using the taskId and claimToken.
- Use task.webPrompt as the complete prompt. For requiredFormat dw_preset_tags, preserve both <推演>...</推演> and <交付>...</交付> in content exactly; never strip these tags or submit only a summary. Long responses may use ordered partIndex segments, followed by final:true and contentChars equal to the combined character count.
- Each content submission is limited to 60,000 characters. Use at most 20 parts (partIndex 0..19), totaling at most 400,000 characters. Missing tags, out-of-order parts or incorrect contentChars leave the request waiting for correction.
- The OpenAI-compatible relay is at http://127.0.0.1:18960/v1 with model gemini-web-relay. GET /v1/models returns its model. Model connection probes reply OK directly. Streamed requests send keep-alive comments while waiting; stream:false cannot send heartbeats and may be interrupted by a client timeout. A disconnected request is cancelled. Tasks are not persisted across restart.
- list_subagent_relay_tasks is read-only. Claim and submit are write operations requiring the existing external-control client authorization; their concurrent dispatch bypasses the operation queue so an active parent waiting on a subagent can receive its result.
`;

function once(source, before, after, label) {
  if (
    !source.includes(before) ||
    source.indexOf(before) !== source.lastIndexOf(before)
  ) {
    throw new Error(`Expected one ${label} in verified 1.9.5 bundle`);
  }
  return source.replace(before, after);
}

const registryEntries = [
  [
    "list_subagent_relay_tasks",
    "List pending subagent relay tasks",
    "Lists local relay tasks and listener status.",
    "ExternalListSubagentRelayTasksInputSchema",
    "READ_ONLY"
  ],
  [
    "claim_subagent_relay_task",
    "Claim a subagent relay task",
    "Claims the oldest pending relay task, or retrieves a specified task using its lease token.",
    "ExternalClaimSubagentRelayTaskInputSchema",
    "{ readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }"
  ],
  [
    "submit_subagent_relay_task",
    "Submit a subagent relay result",
    "Returns completed text or tool calls to the waiting local subagent request.",
    "ExternalSubmitSubagentRelayTaskInputSchema",
    "{ readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }"
  ]
];

export function patchRelayContracts(source) {
  if (source.includes(marker)) return source;
  const insertion = source.indexOf('\n\t{\n\t\tname: "list_agent_teams",');
  if (insertion < 0)
    throw new Error("Missing native tool registry insertion point");
  const entries = registryEntries
    .map(
      ([name, title, description, schema, annotations]) =>
        `{ name: ${JSON.stringify(name)}, title: ${JSON.stringify(title)}, description: ${JSON.stringify(description)}, inputSchema: ${schema}, annotations: ${annotations} }`
    )
    .join(",\n");
  source =
    source.slice(0, insertion) + `\n${entries},` + source.slice(insertion);
  source = once(
    source,
    "var EXTERNAL_CONTROL_TOOLS = [",
    "var { ExternalListSubagentRelayTasksInputSchema, ExternalListSubagentRelayTasksResultSchema, ExternalClaimSubagentRelayTaskInputSchema, ExternalSubmitSubagentRelayTaskInputSchema } = createRelaySchemas({ object, string, number, boolean, array, record, union, unknown, literal, enum: _enum });\nvar EXTERNAL_CONTROL_TOOLS = [",
    "initialized contract registry"
  );
  return `${marker}\nimport { createRelaySchemas } from "../extras/external-control/relay-contracts.mjs";\n${source}\nexport { ExternalListSubagentRelayTasksInputSchema, ExternalListSubagentRelayTasksResultSchema, ExternalClaimSubagentRelayTaskInputSchema, ExternalSubmitSubagentRelayTaskInputSchema };\n`;
}

export function patchRelayMain(source) {
  if (source.includes(marker)) return source;
  const imports = `${marker}
import { SubagentRelayBroker } from "./extras/external-control/subagent-relay.mjs";
import { ExternalListSubagentRelayTasksResultSchema } from "./chunks/${chunkName}";
`;
  const setupAnchor = "var externalControl = createExternalControl({";
  if (!source.includes(setupAnchor))
    throw new Error("Missing external-control Main construction");
  source = once(
    source,
    setupAnchor,
    `var subagentRelayBroker = new SubagentRelayBroker({ ExternalControlError, env: process.env, notify: (notice) => taskNotifier.notifySubagentRelayPending(notice) });
${setupAnchor}`,
    "external-control Main construction"
  );
  source = once(
    source,
    'case "list_agent_teams": return listAgentTeams(await state.agentTeams(), input());',
    `case "list_subagent_relay_tasks": return ExternalListSubagentRelayTasksResultSchema.parse(subagentRelayBroker.list(input()));
case "claim_subagent_relay_task": return subagentRelayBroker.claim(input());
case "submit_subagent_relay_task": return subagentRelayBroker.submit(input());
case "list_agent_teams": return listAgentTeams(await state.agentTeams(), input());`,
    "external-control dispatch anchor"
  );
  source = once(
    source,
    'return tool.annotations.readOnlyHint || ["answer_agent_question", "stop_agent_run"].includes(tool.name) ||',
    'return tool.annotations.readOnlyHint || ["answer_agent_question", "stop_agent_run", "claim_subagent_relay_task", "submit_subagent_relay_task"].includes(tool.name) ||',
    "concurrent dispatch allowlist"
  );
  source = once(
    source,
    "\t\tawait externalControl.stop({",
    "\t\tawait subagentRelayBroker.stop();\n\t\tawait externalControl.stop({",
    "graceful shutdown"
  );
  source = once(
    source,
    "\t\texternalControl.sync(cachedGeneralSettings.externalControlEnabled);",
    "\t\texternalControl.sync(cachedGeneralSettings.externalControlEnabled);\n\t\tvoid subagentRelayBroker.start();",
    "external-control startup"
  );
  const notifierEnd = "\t\tnotifyEnabled() {";
  if (!source.includes(notifierEnd))
    throw new Error("Missing task notifier insertion point");
  source = once(
    source,
    notifierEnd,
    `\t\tnotifySubagentRelayPending(notice) {
\t\t\tif (!notice || !options.isEnabled()) return;
\t\t\tpresent({ title: "子智能体任务等待接单", body: notice.message }, options.onActivate);
\t\t},
\t\tnotifyEnabled() {`,
    "task notifier method"
  );
  return imports + source;
}

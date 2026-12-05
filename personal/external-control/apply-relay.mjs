const marker = "// DW subagent relay contracts v1";
const chunkName = "external-control-CwGofQ1g.js";
const reliabilityMarker = "// DW subagent relay reliability v2";

function upgradeContracts(source) {
  if (source.includes(reliabilityMarker)) return source;
  source = once(
    source,
    "var { ExternalListSubagentRelayTasksInputSchema,",
    "var { ExternalRelayLeaseInputSchema, ExternalListSubagentRelayTasksInputSchema,",
    "relay lease schema"
  );
  source = once(
    source,
    "var EXTERNAL_CONTROL_TOOLS = [",
    `var EXTERNAL_CONTROL_TOOLS = [
{ name: "renew_subagent_relay_lease", title: "Renew a relay lease", description: "Extends the current claim lease; requires its valid token.", inputSchema: ExternalRelayLeaseInputSchema, annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
{ name: "get_subagent_relay_submission", title: "Read received relay parts", description: "Returns received part indexes and character counts for resumable submissions; requires a valid claim token.", inputSchema: ExternalRelayLeaseInputSchema, annotations: READ_ONLY },`,
    "reliability registry"
  );
  return `${reliabilityMarker}\n${source}\nexport { ExternalRelayLeaseInputSchema };\n`;
}

function upgradeMain(source) {
  if (source.includes(reliabilityMarker)) return source;
  source = once(
    source,
    "new SubagentRelayBroker({ ExternalControlError, env: process.env,",
    'new SubagentRelayBroker({ ExternalControlError, storageDirectory: join(app.getPath("userData"), "subagent-relay"), env: process.env,',
    "relay storage directory"
  );
  source = once(
    source,
    'case "submit_subagent_relay_task": return subagentRelayBroker.submit(input());',
    `case "submit_subagent_relay_task": return subagentRelayBroker.submit(input());
case "renew_subagent_relay_lease": return subagentRelayBroker.renewLease(input());
case "get_subagent_relay_submission": return subagentRelayBroker.submissionStatus(input());`,
    "reliability dispatch"
  );
  source = once(
    source,
    '"claim_subagent_relay_task", "submit_subagent_relay_task"',
    '"claim_subagent_relay_task", "submit_subagent_relay_task", "renew_subagent_relay_lease"',
    "lease concurrent dispatch"
  );
  return `${reliabilityMarker}\n${source}`;
}

export function patchRelayRuntime(source) {
  const runtimeMarker = "// DW relay member identity v1";
  if (source.includes(runtimeMarker)) return source;
  source = once(
    source,
    "systemPrompt: compiled.system,",
    "systemPrompt: `${compiled.system}\\n\\n【当前子智能体：${base.name} / ${base.subagentId}】`,",
    "DW preset member identity"
  );
  return `${runtimeMarker}\n${source}`;
}

export const relaySkillAddition = `
## Subagent External Relay (local loopback)

- Enable with DEEPWRITE_SUBAGENT_RELAY=1; listen only on 127.0.0.1. Port defaults to 18960; DEEPWRITE_SUBAGENT_RELAY_KEY sets the bearer key. Use stream:true for heartbeats.
- list_subagent_relay_tasks shows counts, member statistics and interrupted work. Both graceful shutdown and unexpected restart record interrupted metadata; startup reports each interruption once. They cannot resurrect the original HTTP request. Ask the parent to reissue only unfinished work.
- claim_subagent_relay_task leases a pending task for 15 minutes. Retain taskId/claimToken; renew_subagent_relay_lease, accepted parts and identical part retries extend it without extending the overall request timeout. Expiry returns it to pending and invalidates the old token. Explicit taskId/reclaimClaimed:true rotates the token.
- Generate from task.webPrompt. Preserve <推演>...</推演> and <交付>...</交付> when requested. Recommend segments at most 15000 UTF-16 code units, hard limit 60000 each, at most 20 segments and 400000 total. partIndex starts at zero; final:false stores a part. contentChars, when supplied, always means the complete combined UTF-16 length.
- get_subagent_relay_submission returns receivedParts, nextPartIndex and receivedChars. Identical repeated parts are safe; conflicting repeated parts are rejected. Resubmit the saved last part with final:true to finalize without duplicating text; total length and tags are still validated. Earlier parts cannot finalize. Failed final validation can be corrected without resending accepted parts.
- Cancelled/interrupted tasks do not resume; valid late tokens can save raw content locally as an orphan, returning accepted:false and savedAs. The journal excludes prompt text, body text and plain tokens. Terminal records and their files expire after 24 hours or 200 retained records.
- export_member_gem / export_gem_bundle return instructions, optional knowledge files, staticHash and versionHash. Pass the exact staticHash when claiming only after installing those instructions. Hash mismatch returns the full prompt. Each independent task batch uses a new Gem conversation.
- Only if continuing the exact same conversation, pass the returned continuesTaskId and matching staticHash when claiming a matched follow-up; missing or stale hashes return full rules and history. Do not assume a similar task belongs to the same conversation.
- Claim, renewal and submission use existing write authorization/audit and bypass the write queue. No browser automation or website access is performed.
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
  if (source.includes(marker)) return upgradeContracts(source);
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
  return upgradeContracts(
    `${marker}\nimport { createRelaySchemas } from "../extras/external-control/relay-contracts.mjs";\n${source}\nexport { ExternalListSubagentRelayTasksInputSchema, ExternalListSubagentRelayTasksResultSchema, ExternalClaimSubagentRelayTaskInputSchema, ExternalSubmitSubagentRelayTaskInputSchema };\n`
  );
}

export function patchRelayMain(source) {
  if (source.includes(marker)) return upgradeMain(source);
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
  return upgradeMain(imports + source);
}

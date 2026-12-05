import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  patchRelayContracts,
  patchRelayMain,
  patchRelayRuntime,
  relaySkillAddition
} from "./apply-relay.mjs";
import {
  patchOptimizationContracts,
  patchOptimizationMain,
  patchAtomicSchema,
  patchAtomicCore
} from "./apply-optimizations.mjs";

const sourceDirectory = dirname(fileURLToPath(import.meta.url));
const marker = "// DW external preset read tools v1";
const chunkName = "external-control-CwGofQ1g.js";
const compiledSchemas = [
  "ExternalListDwPresetsInputSchema",
  "ExternalListDwPresetsResultSchema",
  "ExternalCompileDwPresetInputSchema",
  "ExternalCompileDwPresetResultSchema",
  "ExternalGetAgentTeamMemberInputSchema",
  "ExternalGetAgentTeamMemberResultSchema",
  "ExternalListAgentTeamsInputSchema",
  "ExternalListAgentTeamsResultSchema",
  "ExternalAgentTeamRosterDetailsSchema"
];

const presetSkillAddition = `
## DW presets and team members (1.9.5)

- Use list_dw_presets to discover native DW presets in the workspace library and enabled teams. source selects all, library or team; teamId selects a particular team, and workType filters team types. The experimentalEnabled field reports the UI switch; false does not block these read tools. Catalogs include modes and group/variant names, without variant content.
- Use compile_dw_preset with presetId or subagentId (exact id or name), task, and optional mode/variants. Without either id, exactly one enabled preset member must be available. The library is preferred for presetId; missing library presets fall back to team copies. Member defaults apply before per-call variants; null disables a group.
- world accepts rules, characters, entries, state and previous as text or ordered arrays. A string beginning with @ref: reads a work document id, exact document title or exact linked material entry title. #tail=N keeps the last 1..100000 Unicode characters. Provide workId for references and targetDocumentId. Missing or ambiguous titles report candidates. References are assembled on the server; the native compiler enforces required inputs and the 60000/80000 character limits.
- dialogueMode defaults to system; messages preserves leading example turns. locale defaults to zh-CN. Consume webPrompt as a single complete prompt, or system/messages for chat APIs. webPrompt always includes the example dialogue, world and task, and the native <推演>/<交付> output boundary. Compilation does not call a model or save text.
- targetDocumentId also returns targetDocument.revision and totalCharacters. After generating the replacement, pass that revision as write_document.baseRevision. If it is stale, recompile/read and redo the edit.
- list_agent_teams with teamId and includePrompts:false returns a compact member roster, revision and parallelSubagents without settings. description is a preview limited to 120 UTF-8 bytes, and dwPresetSummary is limited to 180 bytes, including any ellipsis. Omitted includePrompts keeps the full settings response. get_agent_team_member returns one member by exact id/name, including its full description, systemPrompt and DW metadata; use compile_dw_preset for the actual preset prompt.
- These tools are read-only and run concurrently with active conversations and independent document writes.
`;

const optimizationSkillAddition = `
## Chapter preparation and atomic writes

- prepare_chapter_context(workId, chapterNo, opts?) accepts a one-based narrative chapter position or an exact chapter-card id. It returns document content and baseRevisions, prior handoff/state/tail, matching character profiles/relationships, and matching or explicit ruleFileIds. Inspect omitted/truncated; inferred references may be incomplete. Supply characterIds/ruleFileIds when needed.
- commit_chapter(workId, chapterNo, documents, baseRevisions) writes body and optional handoff, characterState, foreshadowing together through the native Core transaction. Include a revision for every supplied document. A conflict returns applied:false and current revisions; reread and reconcile instead of retrying stale text. It does not create a continuity-ledger review or approve its contents.
- get_agent_team_member accepts sections with exact Markdown heading titles; missing or ambiguous titles are rejected. Exported Gem instructions come from current team presets, not a separately maintained prompt.
`;
export const skillAddition =
  presetSkillAddition + relaySkillAddition + optimizationSkillAddition;

function replaceOnce(source, before, after, label) {
  if (
    !source.includes(before) ||
    source.indexOf(before) !== source.lastIndexOf(before)
  ) {
    throw new Error(`Expected one ${label} in the verified 1.9.5 bundle`);
  }
  return source.replace(before, after);
}

function patchReadContracts(source) {
  if (source.includes(marker)) return source;
  const start = source.indexOf(
    "var ExternalListAgentTeamsInputSchema = object({"
  );
  const end = source.indexOf("var ExternalWorkSummarySchema =", start);
  if (start < 0 || end < 0)
    throw new Error("Missing native read-tool schema region");
  source = `${source.slice(0, start)}var { ${compiledSchemas.join(", ")} } = createReadSchemas({ object, string, number, boolean, array, record, union, unknown, literal, enum: _enum, null: _null }, { WorkTypeSchema: WorkTypeSchema$1 });\n${source.slice(end)}`;
  const resultStart = source.indexOf(
    "var ExternalListAgentTeamsResultSchema = object({"
  );
  const resultEnd = source.indexOf("//#endregion", resultStart);
  if (resultStart < 0 || resultEnd < 0)
    throw new Error("Missing native team result schema");
  source = source.slice(0, resultStart) + source.slice(resultEnd);
  source = replaceOnce(
    source,
    "Lists DeepWrite's agent teams and which ones are enabled. Pass teamId to also get that team's full settings.",
    "Lists agent teams. Pass teamId for full settings, or includePrompts:false with teamId for a compact member roster; get_agent_team_member retrieves one full member.",
    "team tool description"
  );
  const tools = [
    [
      "list_dw_presets",
      "List DW presets",
      "Lists native DW presets from the workspace library and enabled teams, with mode and variant menus but no variant content. The experimental UI switch does not block reading.",
      "ExternalListDwPresetsInputSchema"
    ],
    [
      "compile_dw_preset",
      "Compile a DW preset",
      "Compiles a native DW preset into system/messages and a complete webPrompt. world text may use @ref:documentId/title or linked material titles with #tail=N; workId is required for references or targetDocumentId. Returns the target revision when requested; does not call a model or write documents.",
      "ExternalCompileDwPresetInputSchema"
    ],
    [
      "get_agent_team_member",
      "Get one agent team member",
      "Reads one member by exact id or name from a selected or enabled team. Returns its systemPrompt and DW preset metadata; compile_dw_preset builds the actual prompt.",
      "ExternalGetAgentTeamMemberInputSchema"
    ]
  ]
    .map(
      ([name, title, description, schema]) =>
        `{ name: ${JSON.stringify(name)}, title: ${JSON.stringify(title)}, description: ${JSON.stringify(description)}, inputSchema: ${schema}, annotations: READ_ONLY }`
    )
    .join(",\n");
  const insertion = source.indexOf('\n\t{\n\t\tname: "list_agent_teams",');
  if (insertion < 0)
    throw new Error("Missing native tool registry insertion point");
  source = source.slice(0, insertion) + `\n${tools},` + source.slice(insertion);
  return `${marker}\nimport { createReadSchemas } from "../extras/external-control/read-contracts.mjs";\n${source}\nexport { ${compiledSchemas.join(", ")}, DW_PRESET_WORLD_INPUTS };\n`;
}

function patchReadMain(source) {
  if (source.includes(marker)) return source;
  const imports = `${marker}
import { createTeamReadTools } from "./extras/external-control/team-read-tools.mjs";
import { createPresetReadTools } from "./extras/external-control/preset-read-tools.mjs";
import { An as resolveExternalDwPresetSelection, Dn as compileExternalDwPreset, On as describeExternalDwPresetForRoster } from "./chunks/src-CMVoedQd.js";
import { ExternalListDwPresetsResultSchema, ExternalCompileDwPresetResultSchema, ExternalGetAgentTeamMemberResultSchema, DW_PRESET_WORLD_INPUTS } from "./chunks/${chunkName}";
`;
  const region = source.indexOf(
    "//#region src/extras/external-control/team-read-tools.ts"
  );
  if (region < 0) throw new Error("Missing native team read region");
  const setup = `var externalTeamReads = createTeamReadTools({ ExternalControlError, describeDwPresetForRoster: describeExternalDwPresetForRoster });
var externalPresetReads = createPresetReadTools({ ExternalControlError, DwPresetSchema, DwPresetListResultSchema, DW_PRESET_WORLD_INPUTS, resolveDwPresetSelection: resolveExternalDwPresetSelection, compileDwPreset: compileExternalDwPreset, ExternalListDwPresetsResultSchema, ExternalCompileDwPresetResultSchema, readCore, getWork, getLibrary, readDocument: readDocument$1, readEntry, teamReads: externalTeamReads });
`;
  source = source.slice(0, region) + setup + source.slice(region);
  const start = source.indexOf("function listAgentTeams(snapshot, input) {");
  const end = source.indexOf("//#endregion", start);
  if (start < 0 || end < 0)
    throw new Error("Missing native listAgentTeams implementation");
  source =
    source.slice(0, start) +
    "function listAgentTeams(snapshot, input) {\nreturn ExternalListAgentTeamsResultSchema.parse(externalTeamReads.listAgentTeams(snapshot, input));\n}\n" +
    source.slice(end);
  source = replaceOnce(
    source,
    'case "list_agent_teams": return listAgentTeams(await state.agentTeams(), input());',
    `case "list_dw_presets": return externalPresetReads.listDwPresets(state, input());
case "compile_dw_preset": return externalPresetReads.compileDwPreset(state, input());
case "get_agent_team_member": return ExternalGetAgentTeamMemberResultSchema.parse(externalTeamReads.getAgentTeamMember(await state.agentTeams(), input()));
case "list_agent_teams": return listAgentTeams(await state.agentTeams(), input());`,
    "external dispatch route"
  );
  source = replaceOnce(
    source,
    "generalSettings: () => cachedGeneralSettings,",
    "generalSettings: () => cachedGeneralSettings,\nworkspaceDirectory: async () => (await requireWorkspaceDirectoryStore().list()).path,",
    "external state workspace getter"
  );
  return imports + source;
}

function patchSkill(source, expression) {
  if (!expression.test(source))
    throw new Error("Missing bundled external-control skill");
  return source.replace(expression, (_, prefix, literal) => {
    let content = JSON.parse(literal);
    for (const addition of [
      presetSkillAddition,
      relaySkillAddition,
      optimizationSkillAddition
    ]) {
      const heading = addition.trim().split("\n")[0];
      const start = content.indexOf(heading);
      if (start < 0) content += addition;
      else {
        const end = content.indexOf("\n## ", start + heading.length);
        content =
          content.slice(0, start) +
          addition.trim() +
          "\n" +
          (end < 0 ? "" : content.slice(end));
      }
    }
    return `${prefix}${JSON.stringify(content)};`;
  });
}

export function patchContracts(source) {
  return patchOptimizationContracts(
    patchRelayContracts(patchReadContracts(source))
  );
}

export function patchMain(source) {
  return patchSkill(
    patchOptimizationMain(patchRelayMain(patchReadMain(source))),
    /(var SKILL_default = )("(?:[^"\\]|\\.)*");/u
  );
}

export function applyReadTools(tree, backupDirectory) {
  const runtimeDirectory = "out/main/extras/external-control";
  const updates = new Map([
    [
      `out/main/chunks/${chunkName}`,
      patchContracts(
        readFileSync(join(tree, `out/main/chunks/${chunkName}`), "utf8")
      )
    ],
    [
      "out/main/index.js",
      patchMain(readFileSync(join(tree, "out/main/index.js"), "utf8"))
    ],
    [
      "out/main/chunks/src-LuL8I9Sf.js",
      patchRelayRuntime(
        readFileSync(join(tree, "out/main/chunks/src-LuL8I9Sf.js"), "utf8")
      )
    ],
    [
      "out/main/chunks/src-CMVoedQd.js",
      patchAtomicSchema(
        readFileSync(join(tree, "out/main/chunks/src-CMVoedQd.js"), "utf8")
      )
    ],
    [
      "out/main/utilities/core-entry.js",
      patchAtomicCore(
        readFileSync(join(tree, "out/main/utilities/core-entry.js"), "utf8")
      )
    ]
  ]);
  for (const name of [
    "read-contracts.mjs",
    "team-read-tools.mjs",
    "preset-read-tools.mjs",
    "relay-contracts.mjs",
    "subagent-relay.mjs",
    "relay-storage.mjs",
    "gem-context.mjs",
    "chapter-tools.mjs",
    "optimization-contracts.mjs"
  ]) {
    updates.set(
      `${runtimeDirectory}/${name}`,
      readFileSync(join(sourceDirectory, name), "utf8")
    );
  }
  const skillAsset = "out/renderer/assets/SKILL-DZnM-HA_.js";
  const oldSkill = readFileSync(join(tree, skillAsset), "utf8");
  updates.set(
    skillAsset,
    patchSkill(oldSkill, /^(var e=)("(?:[^"\\]|\\.)*");/u)
  );
  for (const [name, content] of updates) {
    const file = join(tree, name);
    const backup = join(backupDirectory, name);
    if (existsSync(file) && !existsSync(backup)) {
      mkdirSync(dirname(backup), { recursive: true });
      copyFileSync(file, backup);
    }
    mkdirSync(dirname(file), { recursive: true });
    const temporary = `${file}.dw-read-tools-tmp`;
    writeFileSync(temporary, content, "utf8");
    renameSync(temporary, file);
  }
  return [...updates.keys()];
}

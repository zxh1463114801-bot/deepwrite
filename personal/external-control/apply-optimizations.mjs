const marker = "// DW chapter and Gem optimizations v1";
function once(source, before, after) {
  if (source.split(before).length !== 2)
    throw new Error(
      `Missing or ambiguous optimization anchor: ${before.slice(0, 100)}`
    );
  return source.replace(before, after);
}
export function patchOptimizationContracts(source) {
  if (source.includes(marker)) return source;
  const tools = [
    [
      "export_member_gem",
      "ExternalExportMemberGemInputSchema",
      "Export one member Gem from current native presets; returns instructions, knowledge files, staticHash and versionHash.",
      true
    ],
    [
      "export_gem_bundle",
      "ExternalExportGemBundleInputSchema",
      "Export relay member or controller Gem instructions from the selected team. No model credentials are exported.",
      true
    ],
    [
      "prepare_chapter_context",
      "ExternalPrepareChapterContextInputSchema",
      "Read chapter card, current body and revisions, prior handoff and tail, relevant characters and rules within a character budget.",
      true
    ],
    [
      "commit_chapter",
      "ExternalCommitChapterInputSchema",
      "Atomically replace a chapter body and optional handoff, characterState and foreshadowing documents. Requires baseRevisions from prepare_chapter_context. Any conflict writes nothing.",
      false
    ]
  ];
  const schemaNames = tools.map(([, schema]) => schema);
  source = once(
    source,
    "var EXTERNAL_CONTROL_TOOLS = [",
    `var { ${schemaNames.join(", ")} } = createOptimizationSchemas({ object, string, number, boolean, array, record, union, unknown, literal, enum: _enum });\nvar EXTERNAL_CONTROL_TOOLS = [\n${tools.map(([name, schema, description, readOnly]) => `{ name: ${JSON.stringify(name)}, title: ${JSON.stringify(name)}, description: ${JSON.stringify(description)}, inputSchema: ${schema}, annotations: ${readOnly ? "READ_ONLY" : "{ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }"} }`).join(",\n")},`
  );
  return `${marker}\nimport { createOptimizationSchemas } from "../extras/external-control/optimization-contracts.mjs";\n${source}`;
}
export function patchOptimizationMain(source) {
  source = source.replace(
    'import { ni as LongApplyOperationsResultSchema } from "./chunks/src-CMVoedQd.js";\n',
    ""
  );
  if (source.includes(marker)) return source;
  if (!source.includes("ni as LongApplyOperationsResultSchema"))
    throw new Error("Missing native LongApplyOperationsResultSchema import");
  source = once(
    source,
    "var externalControl = createExternalControl({",
    `var externalChapterTools = createChapterTools({ readLongIndex, readDocument: readDocument$1, runCommand, assertLongEditorSaved, LongApplyOperationsResultSchema, ExternalControlError, compileDwPreset: externalPresetReads.compileDwPreset });\nvar externalControl = createExternalControl({`
  );
  source = once(
    source,
    'case "list_dw_presets":',
    `case "export_member_gem": return externalPresetReads.exportMemberGem(state, input());
case "export_gem_bundle": return externalPresetReads.exportGemBundle(state, input());
case "prepare_chapter_context": return externalChapterTools.prepareChapterContext(state, input());
case "commit_chapter": return externalChapterTools.commitChapter(mutation, input());
case "list_dw_presets":`
  );
  return `${marker}\nimport { createChapterTools } from "./extras/external-control/chapter-tools.mjs";\n${source}`;
}
export function patchAtomicSchema(source) {
  const label = "// DW atomic document revision v1";
  if (source.includes(label)) return source;
  return `${label}\n${once(source, "var DocumentWriteProposalBaseShape = {", "var DocumentWriteProposalBaseShape = {\n expectedUpdatedAt: string().optional(),")}`;
}
export function patchAtomicCore(source) {
  const label = "// DW atomic document revision v1";
  if (source.includes(label)) return source;
  return `${label}\n${once(source, "const previousUpdatedAt = currentDescriptor.reference.updatedAt;", "const previousUpdatedAt = currentDescriptor.reference.updatedAt;\n if (proposal.expectedUpdatedAt !== void 0 && proposal.expectedUpdatedAt !== previousUpdatedAt) throw new LongDocumentConflictError();")}`;
}

export function createReadSchemas(z, { WorkTypeSchema }) {
  const id = z.string().trim().min(1).max(512);
  const teamId = z.string().trim().min(1).max(120);
  const nonnegativeInteger = z.number().int().nonnegative();
  const worldKeys = ["rules", "characters", "entries", "state", "previous"];
  const worldInput = z.enum(worldKeys);
  const variants = z.record(z.string().min(1), z.string().nullable());
  const name = z.string().min(1);
  const summary = z.object({ id, name }).strict();
  const mode = summary
    .extend({
      requiredInputs: z.array(worldInput),
      instruction: z.string(),
      selection: variants
    })
    .strict();
  const group = summary.extend({ variants: z.array(summary) }).strict();
  const preset = z
    .object({
      presetId: id,
      name,
      version: z.number().int().positive(),
      description: z.string(),
      personaName: name,
      modes: z.array(mode),
      groups: z.array(group),
      rosterSummary: z.string()
    })
    .strict();
  const teamMember = z
    .object({
      teamId,
      teamName: name,
      enabled: z.boolean(),
      subagentId: id,
      subagentName: name,
      defaultMode: id,
      variantOverrides: variants
    })
    .strict();

  const ExternalListDwPresetsInputSchema = z
    .object({
      source: z
        .enum(["all", "library", "team"])
        .optional()
        .describe(
          "Preset sources to inspect. Omit for the workspace library and enabled teams."
        ),
      teamId: teamId
        .optional()
        .describe("Inspect this team's embedded presets."),
      workType: WorkTypeSchema.optional().describe(
        "Only inspect teams of this work type."
      )
    })
    .strict();
  const ExternalListDwPresetsResultSchema = z
    .object({
      experimentalEnabled: z.boolean(),
      versionHash: z.string().optional(),
      presets: z.array(
        preset
          .extend({
            source: z.enum(["library", "team_member"]),
            teamMember: teamMember.optional()
          })
          .strict()
      )
    })
    .strict();

  const worldValue = z.union([z.string(), z.array(z.string())]);
  const ExternalCompileDwPresetInputSchema = z
    .object({
      presetId: id
        .optional()
        .describe("Preset id from the library or an enabled team member."),
      teamId: teamId.optional(),
      subagentId: id
        .optional()
        .describe(
          "Exact member id or name; supplies its mode and variant defaults."
        ),
      mode: id
        .optional()
        .describe("Mode id or name. Omit for the member or preset default."),
      variants: z
        .union([
          z.array(
            z.object({ group: id, variant: z.string().nullable() }).strict()
          ),
          variants
        ])
        .optional()
        .describe(
          "Group id/name to variant id/name overrides; null disables a group."
        ),
      workId: id
        .optional()
        .describe("Required for @ref: world inputs and targetDocumentId."),
      world: z
        .object(
          Object.fromEntries(
            worldKeys.map((key) => [key, worldValue.optional()])
          )
        )
        .strict()
        .optional()
        .describe(
          "World text or arrays of text; @ref:documentId/title optionally accepts #tail=1..100000."
        ),
      task: z
        .string()
        .min(1)
        .describe("Task instructions for this run; preserved verbatim."),
      dialogueMode: z
        .enum(["system", "messages"])
        .optional()
        .describe(
          "Omit for system. messages preserves the leading example conversation."
        ),
      locale: z
        .enum(["zh-CN", "en-US"])
        .optional()
        .describe("Prompt locale. Omit for zh-CN."),
      targetDocumentId: id
        .optional()
        .describe(
          "Also return this work document's revision and character count."
        )
    })
    .strict();
  const ExternalCompileDwPresetResultSchema = z
    .object({
      selection: z
        .object({
          modeId: id,
          modeName: name,
          groups: z.array(
            z
              .object({
                groupId: id,
                groupName: name,
                variantId: z.string().nullable(),
                variantName: z.string().nullable(),
                source: z.enum(["call", "member", "mode", "none"])
              })
              .strict()
          )
        })
        .strict(),
      system: z.string(),
      messages: z.array(
        z
          .object({
            role: z.enum(["user", "assistant"]),
            content: z.string()
          })
          .strict()
      ),
      webPrompt: z.string(),
      stats: z
        .object({
          fixedCharacters: nonnegativeInteger,
          worldCharacters: nonnegativeInteger,
          segments: z.array(
            z
              .object({
                kind: z.enum([
                  "persona",
                  "dialogue",
                  "variant",
                  "mode",
                  "boundary",
                  "world",
                  "task"
                ]),
                title: z.string(),
                characters: nonnegativeInteger,
                groupId: id.optional(),
                variantId: id.optional()
              })
              .strict()
          ),
          notes: z.array(z.string())
        })
        .strict(),
      targetDocument: z
        .object({
          documentId: id,
          title: z.string(),
          revision: z.string().min(1),
          totalCharacters: nonnegativeInteger
        })
        .strict()
        .optional()
    })
    .strict();

  const teamSummary = z
    .object({
      id: z.string().min(1),
      name,
      type: WorkTypeSchema,
      enabled: z.boolean(),
      fromMarketplace: z.boolean()
    })
    .strict();
  const teamWithRevision = teamSummary
    .extend({ revision: z.string().min(1) })
    .strict();
  const memberFields = {
    id,
    name,
    enabled: z.boolean(),
    agentMode: z.enum(["standard", "pure-read", "pure-bare"]),
    modelMode: z.enum(["inherit", "custom"]),
    modelId: id.optional(),
    description: z.string()
  };
  const ExternalAgentTeamRosterDetailsSchema = teamWithRevision
    .extend({
      parallelSubagents: z.boolean(),
      subagents: z.array(
        z
          .object({
            parentAgentId: id,
            ...memberFields,
            hasDwPreset: z.boolean(),
            dwPresetSummary: z.string().optional()
          })
          .strict()
      )
    })
    .strict();
  const ExternalListAgentTeamsInputSchema = z
    .object({
      type: WorkTypeSchema.optional(),
      teamId: teamId.optional(),
      includePrompts: z
        .boolean()
        .optional()
        .describe(
          "Omit for full settings. With teamId, false returns a compact member roster."
        )
    })
    .strict();
  const ExternalListAgentTeamsResultSchema = z
    .object({
      teams: z.array(teamSummary),
      team: z
        .union([
          teamWithRevision.extend({ settings: z.unknown() }).strict(),
          ExternalAgentTeamRosterDetailsSchema
        ])
        .optional()
    })
    .strict();
  const ExternalGetAgentTeamMemberInputSchema = z
    .object({
      teamId: teamId.optional(),
      type: WorkTypeSchema.optional().describe(
        "Use this work type's enabled team when teamId is omitted."
      ),
      subagentId: id.describe(
        "Exact member id or name, including Chinese names."
      ),
      sections: z
        .array(z.string().trim().min(1).max(200))
        .min(1)
        .max(30)
        .optional()
    })
    .strict();
  const ExternalGetAgentTeamMemberResultSchema = z
    .object({
      team: teamWithRevision
        .extend({ parallelSubagents: z.boolean() })
        .strict(),
      parentAgentId: id,
      member: z
        .object({
          ...memberFields,
          systemPrompt: z.string(),
          dwPreset: z
            .object({
              preset,
              defaultMode: id,
              variantOverrides: variants
            })
            .strict()
            .optional()
        })
        .strict()
    })
    .strict();

  return {
    ExternalListDwPresetsInputSchema,
    ExternalListDwPresetsResultSchema,
    ExternalCompileDwPresetInputSchema,
    ExternalCompileDwPresetResultSchema,
    ExternalListAgentTeamsInputSchema,
    ExternalListAgentTeamsResultSchema,
    ExternalAgentTeamRosterDetailsSchema,
    ExternalGetAgentTeamMemberInputSchema,
    ExternalGetAgentTeamMemberResultSchema
  };
}

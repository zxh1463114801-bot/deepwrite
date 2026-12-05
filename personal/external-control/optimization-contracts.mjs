export function createOptimizationSchemas(z) {
  const id = z.string().trim().min(1).max(512);
  const chapterNo = z.union([z.number().int().min(1), id]);
  const gem = z
    .object({
      teamId: id.optional(),
      memberId: id.optional(),
      subagentId: id.optional(),
      mode: id.optional(),
      instructionLimit: z.number().int().min(1000).max(60000).optional()
    })
    .strict();
  return {
    ExternalExportMemberGemInputSchema: gem,
    ExternalExportGemBundleInputSchema: gem
      .extend({ route: z.enum(["relay", "controller"]).optional() })
      .strict(),
    ExternalPrepareChapterContextInputSchema: z
      .object({
        workId: id,
        chapterNo,
        opts: z
          .object({
            maxCharacters: z.number().int().min(1000).max(100000).optional(),
            previousTailChars: z.number().int().min(1).max(10000).optional(),
            characterIds: z.array(id).max(100).optional(),
            ruleFileIds: z.array(id).max(100).optional(),
            presetMode: id.optional(),
            teamId: id.optional(),
            memberId: id.optional()
          })
          .strict()
          .optional()
      })
      .strict(),
    ExternalCommitChapterInputSchema: z
      .object({
        workId: id,
        chapterNo,
        documents: z
          .object({
            body: z.string().min(1).max(1000000),
            handoff: z.string().max(1000000).optional(),
            characterState: z.string().max(1000000).optional(),
            foreshadowing: z.string().max(1000000).optional()
          })
          .strict(),
        baseRevisions: z.record(z.string(), z.string().min(1))
      })
      .strict()
  };
}

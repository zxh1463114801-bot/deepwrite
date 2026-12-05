export function createRelaySchemas(z) {
  const taskId = z.string().trim().min(1).max(120);
  const relay = z
    .object({
      listening: z.boolean(),
      port: z.number().int().nullable(),
      baseUrl: z.string().nullable(),
      modelId: z.literal("gemini-web-relay"),
      error: z.string().optional(),
      message: z.string().optional(),
      nonStreamingWarning: z.string().optional()
    })
    .strict();
  const counts = z
    .object({
      pending: z.number().int().nonnegative(),
      claimed: z.number().int().nonnegative(),
      completed: z.number().int().nonnegative(),
      cancelled: z.number().int().nonnegative(),
      interrupted: z.number().int().nonnegative()
    })
    .strict();
  const taskSummary = z
    .object({
      taskId,
      status: z.enum([
        "pending",
        "claimed",
        "completed",
        "cancelled",
        "interrupted"
      ]),
      createdAt: z.string(),
      claimedAt: z.string().optional(),
      completedAt: z.string().optional(),
      leaseExpiresAt: z.string().optional(),
      reason: z.string().optional(),
      savedAs: z.string().optional(),
      subagentId: z.string().optional(),
      subagentName: z.string().optional(),
      drawVariant: z.string().optional(),
      requiredFormat: z.enum([
        "dw_preset_tags",
        "tool_or_text",
        "plain_summary"
      ]),
      hasTools: z.boolean(),
      promptChars: z.number().int().nonnegative(),
      taskPreview: z.string(),
      staticHash: z.string().optional(),
      continuesTaskId: z.string().optional()
    })
    .strict();
  const ExternalListSubagentRelayTasksInputSchema = z
    .object({
      status: z
        .enum([
          "active",
          "pending",
          "claimed",
          "completed",
          "cancelled",
          "interrupted",
          "all"
        ])
        .optional()
        .describe(
          "Filter tasks by lifecycle status. Defaults to active (pending + claimed)."
        ),
      limit: z.number().int().min(1).max(200).optional()
    })
    .strict();
  const ExternalListSubagentRelayTasksResultSchema = z
    .object({
      relay,
      counts,
      oldestPendingAgeSec: z.number().int().nonnegative(),
      members: z.array(
        z
          .object({
            subagentId: z.string().optional(),
            subagentName: z.string().optional(),
            pending: z.number().int().nonnegative(),
            claimed: z.number().int().nonnegative(),
            oldestPendingAgeSec: z.number().int().nonnegative()
          })
          .strict()
      ),
      tasks: z.array(taskSummary)
    })
    .strict();
  const ExternalClaimSubagentRelayTaskInputSchema = z
    .object({
      taskId: taskId
        .optional()
        .describe(
          "Specific relay task id. Omit to claim the oldest pending task."
        ),
      reclaimClaimed: z
        .boolean()
        .optional()
        .describe(
          "With taskId and a claimed task, force a reclaim without claimToken (invalidates the previous token). Defaults to false."
        ),
      claimToken: z
        .string()
        .trim()
        .min(1)
        .max(120)
        .optional()
        .describe(
          "Lease token returned by a previous claim of the same task. Required to reclaim a claimed task without forcing."
        ),
      includeMessages: z
        .boolean()
        .optional()
        .describe(
          "Include structured chat messages/tools alongside webPrompt. Defaults to false to save tokens."
        ),
      staticHash: z
        .string()
        .regex(/^[0-9a-f]{64}$/)
        .optional(),
      continuesTaskId: taskId.optional()
    })
    .strict();
  const toolCall = z
    .object({
      id: z.string().trim().min(1).max(120).optional(),
      name: z.string().trim().min(1).max(200),
      arguments: z.union([z.string(), z.record(z.string(), z.unknown())])
    })
    .strict();
  const ExternalSubmitSubagentRelayTaskInputSchema = z
    .object({
      taskId,
      content: z
        .string()
        .max(60_000)
        .optional()
        .describe(
          "Complete assistant text reply, or one segment when partIndex is used. Keep <推演> and <交付> tags intact when requiredFormat is dw_preset_tags."
        ),
      toolCalls: z
        .array(toolCall)
        .max(32)
        .optional()
        .describe(
          "Optional tool calls only when task.hasTools is true and the subagent requests a tool call instead of final text."
        ),
      claimToken: z.string().trim().min(1).max(120).optional(),
      partIndex: z
        .number()
        .int()
        .min(0)
        .max(19)
        .optional()
        .describe(
          "Zero-based segment index when content is submitted in several calls (max 20 segments, 400000 chars total)."
        ),
      final: z
        .boolean()
        .optional()
        .describe(
          "Defaults to true. Set false to save a segment. Resubmit the identical saved last segment with true to finalize; complete length and tags are still validated."
        ),
      contentChars: z
        .number()
        .int()
        .min(0)
        .max(400_000)
        .optional()
        .describe(
          "Total characters the caller intends to deliver; used to detect truncation."
        ),
      error: z
        .string()
        .trim()
        .min(1)
        .max(4_000)
        .optional()
        .describe(
          "Report an execution failure back to DeepWrite instead of completing the task."
        )
    })
    .strict();
  const ExternalRelayLeaseInputSchema = z
    .object({ taskId, claimToken: z.string().trim().min(1).max(120) })
    .strict();
  return {
    ExternalRelayLeaseInputSchema,
    ExternalListSubagentRelayTasksInputSchema,
    ExternalListSubagentRelayTasksResultSchema,
    ExternalClaimSubagentRelayTaskInputSchema,
    ExternalSubmitSubagentRelayTaskInputSchema
  };
}

import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";

export function createTeamReadTools({
  ExternalControlError,
  describeDwPresetForRoster
}) {
  function teamSummary(team, enabledTeamIds) {
    return {
      id: team.id,
      name: team.name,
      type: team.workspaceType,
      enabled: enabledTeamIds[team.workspaceType] === team.id,
      fromMarketplace: team.marketplaceSource !== undefined
    };
  }

  function teamNotFound() {
    return new ExternalControlError(
      "external.not_found",
      "找不到这个智能体团队。请用 list_agent_teams 重新确认团队 ID。"
    );
  }

  const revisionCache = new WeakMap();

  function agentTeamRevision(team) {
    const serialized = JSON.stringify(team.settings);
    const cached = revisionCache.get(team.settings);
    if (cached?.serialized === serialized) return cached.revision;
    const revision = createHash("sha256")
      .update(serialized)
      .digest("hex")
      .slice(0, 32);
    revisionCache.set(team.settings, { serialized, revision });
    return revision;
  }

  function teamMembers(team) {
    return team.settings.teams.flatMap(({ parentAgentId, subagents }) =>
      subagents.map((member) => ({ parentAgentId, member }))
    );
  }

  function selectTeams(snapshot, input = {}) {
    const type = input.workType ?? input.type;
    if (input.teamId) {
      const team = snapshot.teams.find(({ id }) => id === input.teamId);
      if (!team) throw teamNotFound();
      if (type && team.workspaceType !== type) {
        throw new ExternalControlError(
          "external.invalid_input",
          `团队「${team.name}」的类型是 ${team.workspaceType}，与请求的 ${type} 不一致。请确认 teamId 或 type。`
        );
      }
      return [team];
    }
    return snapshot.teams.filter(
      (team) =>
        (!type || team.workspaceType === type) &&
        snapshot.enabledTeamIds[team.workspaceType] === team.id
    );
  }

  function describePreset(preset, { defaultMode } = {}) {
    return {
      presetId: preset.id,
      name: preset.name,
      version: preset.version,
      description: preset.description,
      personaName: preset.persona.name,
      modes: preset.modes.map((mode) => ({
        id: mode.id,
        name: mode.name,
        requiredInputs: [...mode.requiredInputs],
        instruction: mode.instruction,
        selection: { ...mode.selection }
      })),
      groups: preset.groups.map((group) => ({
        id: group.id,
        name: group.name,
        variants: group.variants.map(({ id, name }) => ({ id, name }))
      })),
      rosterSummary: describeDwPresetForRoster(preset, { defaultMode })
    };
  }

  function memberSummary(member) {
    return {
      id: member.id,
      name: member.name,
      enabled: member.enabled,
      agentMode: member.agentMode ?? "standard",
      modelMode: member.modelMode ?? "inherit",
      ...(member.modelId !== undefined ? { modelId: member.modelId } : {}),
      description: member.description
    };
  }

  function utf8Preview(text, maxBytes) {
    if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
    let preview = "";
    let bytes = 0;
    for (const character of text) {
      const length = Buffer.byteLength(character, "utf8");
      if (bytes + length > maxBytes - 3) break;
      preview += character;
      bytes += length;
    }
    return `${preview}…`;
  }

  function presetRosterSummary(binding) {
    return utf8Preview(
      describeDwPresetForRoster(binding.preset, {
        defaultMode: binding.defaultMode
      }),
      180
    );
  }

  function listAgentTeams(snapshot, input = {}) {
    const { enabledTeamIds, teams } = snapshot;
    const selected = input.teamId
      ? teams.find(({ id }) => id === input.teamId)
      : undefined;
    if (input.teamId && !selected) throw teamNotFound();
    return {
      teams: teams
        .filter((team) => !input.type || team.workspaceType === input.type)
        .map((team) => teamSummary(team, enabledTeamIds)),
      ...(selected
        ? {
            team: {
              ...teamSummary(selected, enabledTeamIds),
              ...(input.includePrompts === false
                ? {
                    parallelSubagents:
                      selected.settings.parallelSubagents ?? false,
                    subagents: teamMembers(selected).map(
                      ({ parentAgentId, member }) => ({
                        parentAgentId,
                        ...memberSummary(member),
                        description: utf8Preview(member.description, 120),
                        hasDwPreset: member.dwPreset !== undefined,
                        ...(member.dwPreset
                          ? {
                              dwPresetSummary: presetRosterSummary(
                                member.dwPreset
                              )
                            }
                          : {})
                      })
                    )
                  }
                : { settings: selected.settings }),
              revision: agentTeamRevision(selected)
            }
          }
        : {})
    };
  }

  function getAgentTeamMember(snapshot, input) {
    if (!input?.subagentId?.trim()) {
      throw new ExternalControlError(
        "external.invalid_input",
        "请提供 subagentId，填写成员的准确 ID 或中文名称。可先用 list_agent_teams 查看成员目录。"
      );
    }
    const candidates = selectTeams(snapshot, input).flatMap((team) =>
      teamMembers(team).map((entry) => ({ team, ...entry }))
    );
    const matches = candidates.filter(
      ({ member }) =>
        member.id === input.subagentId || member.name === input.subagentId
    );
    const names = (entries) =>
      entries
        .map(
          ({ team, parentAgentId, member }) =>
            `${team.name} / ${parentAgentId} / ${member.name} (${member.id})`
        )
        .join("；");
    if (matches.length === 0) {
      throw new ExternalControlError(
        "external.not_found",
        `找不到成员「${input.subagentId}」。${
          candidates.length > 0
            ? `可选成员：${names(candidates)}。请填写准确 ID 或中文名称。`
            : "当前范围没有成员。请用 list_agent_teams 确认已启用的团队，或指定 teamId 查看未启用团队。"
        }`
      );
    }
    if (matches.length > 1) {
      throw new ExternalControlError(
        "external.invalid_input",
        `成员「${input.subagentId}」匹配到多处：${names(matches)}。请指定 teamId、type 或唯一成员 ID。`
      );
    }
    const { team, parentAgentId, member } = matches[0];
    let dwPreset;
    if (member.dwPreset) {
      dwPreset = {
        preset: describePreset(member.dwPreset.preset, {
          defaultMode: member.dwPreset.defaultMode
        }),
        defaultMode: member.dwPreset.defaultMode,
        variantOverrides: { ...member.dwPreset.variantOverrides }
      };
    }
    return {
      team: {
        ...teamSummary(team, snapshot.enabledTeamIds),
        revision: agentTeamRevision(team),
        parallelSubagents: team.settings.parallelSubagents ?? false
      },
      parentAgentId,
      member: {
        ...memberSummary(member),
        systemPrompt: input.sections?.length
          ? selectSections(member.systemPrompt, input.sections)
          : member.systemPrompt,
        ...(dwPreset ? { dwPreset } : {})
      }
    };
  }

  function selectSections(prompt, sections) {
    const headings = [...prompt.matchAll(/^(#{1,6})\s+(.+?)\s*#*\s*$/gmu)];
    const selected = [];
    for (const title of [...new Set(sections)]) {
      const matches = headings.filter((match) => match[2] === title);
      if (matches.length !== 1)
        throw new ExternalControlError(
          "external.invalid_input",
          `标题「${title}」${matches.length ? "不唯一" : "不存在"}。可选：${headings.map((m) => m[2]).join("、")}`
        );
      const start = matches[0];
      const end =
        headings.find(
          (match) =>
            match.index > start.index && match[1].length <= start[1].length
        )?.index ?? prompt.length;
      selected.push({
        start: start.index,
        text: prompt.slice(start.index, end).trimEnd()
      });
    }
    return selected
      .sort((a, b) => a.start - b.start)
      .map(({ text }) => text)
      .join("\n\n");
  }

  return {
    listAgentTeams,
    getAgentTeamMember,
    describePreset,
    agentTeamRevision,
    selectTeams,
    teamMembers
  };
}

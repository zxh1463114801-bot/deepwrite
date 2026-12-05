import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { pathToFileURL, URL } from "node:url";
import { createReadSchemas } from "./read-contracts.mjs";
import { createTeamReadTools } from "./team-read-tools.mjs";

const nativeTree =
  process.env.DEEPWRITE_NATIVE_APPLICATION_TREE ??
  process.env.DEEPWRITE_NATIVE_TREE;
const nativeRoot = nativeTree
  ? pathToFileURL(`${resolve(nativeTree)}/`)
  : new URL(
      "../../../exports/deepwrite-dw-mcp-20261203/application-tree/",
      import.meta.url
    );
const { On: describeDwPresetForRoster } = await import(
  new URL("out/main/chunks/src-CMVoedQd.js", nativeRoot)
);
const nativeContracts = await import(
  new URL("out/main/chunks/external-control-CwGofQ1g.js", nativeRoot)
);
const { Wn: AgentTeamProfileSchema } = nativeContracts;
const z = {
  object: nativeContracts.lp,
  string: nativeContracts.mp,
  number: nativeContracts.cp,
  boolean: nativeContracts.ep,
  array: nativeContracts.$f,
  record: nativeContracts.fp,
  union: nativeContracts.gp,
  unknown: nativeContracts._p,
  enum: nativeContracts.Zf
};
const schemas = createReadSchemas(z, {
  WorkTypeSchema: z.enum(["short", "script", "long", "academic", "mystery"])
});

class ExternalControlError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const tools = createTeamReadTools({
  ExternalControlError,
  describeDwPresetForRoster
});

function preset() {
  return {
    format: "deepwrite.dw-preset",
    schemaVersion: 1,
    id: "writing-preset",
    name: "写作预设",
    version: 3,
    description: "用于章节写作",
    persona: {
      name: "执笔者",
      prompt: "PRIVATE_PERSONA_PROMPT",
      dialogue: [{ speaker: "persona", text: "PRIVATE_DIALOGUE" }]
    },
    groups: [
      {
        id: "tone",
        name: "笔调",
        variants: [
          { id: "calm", name: "沉稳", content: "PRIVATE_VARIANT_CALM" },
          { id: "brisk", name: "明快", content: "PRIVATE_VARIANT_BRISK" }
        ]
      }
    ],
    modes: [
      {
        id: "draft",
        name: "初稿",
        requiredInputs: ["rules", "characters"],
        instruction: "按世界包写作",
        selection: { tone: "calm" }
      },
      {
        id: "polish",
        name: "润色",
        requiredInputs: [],
        instruction: "依据已有文本润色",
        selection: { tone: null }
      }
    ],
    samples: [
      {
        name: "PRIVATE_SAMPLE",
        rules: "",
        characters: "",
        entries: "",
        state: "",
        previous: "",
        task: "PRIVATE_SAMPLE_TASK"
      }
    ]
  };
}

function member(overrides = {}) {
  return {
    id: "writer",
    name: "章节写手",
    enabled: true,
    agentMode: "standard",
    modelMode: "inherit",
    description: "负责章节写作",
    systemPrompt: "MEMBER_SYSTEM_PROMPT",
    ...overrides
  };
}

function presetMember(overrides = {}) {
  return member({
    agentMode: "pure-bare",
    dwPreset: {
      preset: preset(),
      hash: "0".repeat(64),
      defaultMode: "polish",
      variantOverrides: { tone: "brisk" }
    },
    ...overrides
  });
}

function team(overrides = {}) {
  return {
    id: "long-team",
    name: "长篇团队",
    workspaceType: "long",
    settings: {
      workspaceType: "long",
      parallelSubagents: true,
      teams: [{ parentAgentId: "long", subagents: [presetMember()] }]
    },
    ...overrides
  };
}

function snapshot(teams = [team()], enabledTeamIds = { long: "long-team" }) {
  return { teams, enabledTeamIds };
}

test("member section reads preserve headings and reject missing or ambiguous titles", () => {
  const selected = team({
    settings: {
      teams: [
        {
          parentAgentId: "long",
          subagents: [
            member({
              systemPrompt: "# A\nfirst\n## Child\ndetail\n# B\nsecond"
            })
          ]
        }
      ]
    }
  });
  const result = tools.getAgentTeamMember(snapshot([selected]), {
    subagentId: "writer",
    sections: ["A"]
  });
  assert.equal(result.member.systemPrompt, "# A\nfirst\n## Child\ndetail");
  assert.throws(
    () =>
      tools.getAgentTeamMember(snapshot([selected]), {
        subagentId: "writer",
        sections: ["absent"]
      }),
    /不存在/
  );
  selected.settings.teams[0].subagents[0].systemPrompt += "\n# A\nambiguous";
  assert.throws(
    () =>
      tools.getAgentTeamMember(snapshot([selected]), {
        subagentId: "writer",
        sections: ["A"]
      }),
    /不唯一/
  );
});

function assertNoPresetContent(value) {
  const serialized = JSON.stringify(value);
  for (const secret of [
    "PRIVATE_PERSONA_PROMPT",
    "PRIVATE_DIALOGUE",
    "PRIVATE_VARIANT_CALM",
    "PRIVATE_VARIANT_BRISK",
    "PRIVATE_SAMPLE",
    "PRIVATE_SAMPLE_TASK"
  ]) {
    assert.equal(serialized.includes(secret), false, secret);
  }
}

test("native 1.9.5 schema accepts the settings layout and supplies defaults", () => {
  const source = team();
  delete source.settings.parallelSubagents;
  const ordinary = member();
  delete ordinary.agentMode;
  delete ordinary.modelMode;
  source.settings.teams[0].subagents.push(ordinary);
  ordinary.id = "ordinary";
  ordinary.name = "普通成员";
  const parsed = AgentTeamProfileSchema.parse(source);
  assert.equal(parsed.settings.parallelSubagents, false);
  assert.equal(parsed.settings.teams[0].subagents[1].agentMode, "standard");
  assert.equal(parsed.settings.teams[0].subagents[1].modelMode, "inherit");
  assert.equal(tools.teamMembers(parsed).length, 2);
});

test("default list response preserves the original full settings and revision", () => {
  const state = snapshot();
  const revision = createHash("sha256")
    .update(JSON.stringify(state.teams[0].settings))
    .digest("hex")
    .slice(0, 32);
  const summary = {
    id: "long-team",
    name: "长篇团队",
    type: "long",
    enabled: true,
    fromMarketplace: false
  };
  const actual = tools.listAgentTeams(state, { teamId: "long-team" });
  assert.deepEqual(actual, {
    teams: [summary],
    team: { ...summary, settings: state.teams[0].settings, revision }
  });
  assert.equal(actual.team.settings, state.teams[0].settings);
  assert.deepEqual(
    tools.listAgentTeams(state, { teamId: "long-team", includePrompts: true }),
    actual
  );
  assert.equal(actual.team.revision, revision);
});

test("roster flattens every parent and preserves disabled members and defaults", () => {
  const source = team();
  source.settings.parallelSubagents = false;
  source.settings.teams.push({
    parentAgentId: "second-parent",
    subagents: [
      member({
        id: "reviewer",
        name: "审校",
        enabled: false,
        agentMode: undefined,
        modelMode: undefined,
        modelId: "custom-model"
      })
    ]
  });
  const state = snapshot([source]);
  const full = tools.listAgentTeams(state, { teamId: source.id });
  const { team: roster } = tools.listAgentTeams(state, {
    teamId: source.id,
    includePrompts: false
  });
  assert.equal(roster.revision, full.team.revision);
  assert.equal(roster.parallelSubagents, false);
  assert.equal("settings" in roster, false);
  assert.equal(roster.subagents[0].hasDwPreset, true);
  const summary = roster.subagents[0].dwPresetSummary;
  assert.ok(Buffer.byteLength(summary, "utf8") <= 180);
  assert.ok(
    describeDwPresetForRoster(preset(), { defaultMode: "polish" }).startsWith(
      summary.replace(/…$/u, "")
    )
  );
  assert.deepEqual(roster.subagents[1], {
    parentAgentId: "second-parent",
    id: "reviewer",
    name: "审校",
    enabled: false,
    agentMode: "standard",
    modelMode: "inherit",
    modelId: "custom-model",
    description: "负责章节写作",
    hasDwPreset: false
  });
  assert.equal(JSON.stringify(roster).includes("MEMBER_SYSTEM_PROMPT"), false);
  assertNoPresetContent(roster);
});

test("twenty members with large prompts return a roster smaller than 15KB", (t) => {
  const source = team();
  source.settings.teams[0].subagents = Array.from(
    { length: 20 },
    (_, index) => {
      const definition = presetMember({
        id: `writer-${index}`,
        name: `写手${index}`,
        systemPrompt: "PROMPT".repeat(3000)
      });
      definition.dwPreset.preset.persona.prompt = "PERSONA".repeat(2800);
      definition.dwPreset.preset.groups[0].variants[0].content =
        "VARIANT".repeat(2500);
      definition.dwPreset.preset.groups.push(
        ...Array.from({ length: 11 }, (_, groupIndex) => ({
          id: `group-${groupIndex}`,
          name: `长名称部件组${groupIndex}`,
          variants: Array.from({ length: 12 }, (_, variantIndex) => ({
            id: `variant-${variantIndex}`,
            name: `长名称替换版本${variantIndex}`,
            content: "PRIVATE_EXTRA_VARIANT"
          }))
        }))
      );
      return definition;
    }
  );
  AgentTeamProfileSchema.parse(source);
  const state = snapshot([source]);
  const full = tools.listAgentTeams(state, { teamId: source.id });
  const roster = tools.listAgentTeams(state, {
    teamId: source.id,
    includePrompts: false
  });
  const fullBytes = Buffer.byteLength(JSON.stringify(full));
  const rosterBytes = Buffer.byteLength(JSON.stringify(roster));
  assert.ok(fullBytes > 500_000);
  assert.ok(rosterBytes < 15 * 1024);
  t.diagnostic(
    `Full response ${fullBytes} bytes; roster ${rosterBytes} bytes.`
  );
  assert.equal(roster.team.subagents.length, 20);
  assert.equal(roster.team.revision, full.team.revision);
  assert.ok(Buffer.byteLength(roster.team.subagents[0].dwPresetSummary) <= 180);
  assert.match(roster.team.subagents[0].dwPresetSummary, /…$/u);
});

test("long descriptions keep twenty-member rosters compact and full reads intact", () => {
  for (const description of [
    "设".repeat(200),
    "设".repeat(1000),
    "😀角色".repeat(200)
  ]) {
    const source = team();
    source.settings.teams[0].subagents = Array.from(
      { length: 20 },
      (_, index) =>
        presetMember({
          id: `writer-${index}`,
          name: `写手${index}`,
          description,
          systemPrompt: "PROMPT".repeat(3000)
        })
    );
    AgentTeamProfileSchema.parse(source);
    const state = snapshot([source]);
    const full = tools.listAgentTeams(state, { teamId: source.id });
    const roster = tools.listAgentTeams(state, {
      teamId: source.id,
      includePrompts: false
    });
    const bytes = Buffer.byteLength(JSON.stringify(roster));
    assert.ok(bytes < 15_000, `Twenty-member roster is ${bytes} bytes`);
    const preview = roster.team.subagents[0].description;
    assert.ok(Buffer.byteLength(preview) <= 120);
    assert.match(preview, /…$/u);
    assert.ok(description.startsWith(preview.slice(0, -1)));
    assert.equal(preview.includes("\uFFFD"), false);
    assert.equal(
      full.team.settings.teams[0].subagents[0].description,
      description
    );
    assert.equal(
      tools.getAgentTeamMember(state, {
        teamId: source.id,
        subagentId: "writer-0"
      }).member.description,
      description
    );
    assert.equal(roster.team.revision, full.team.revision);
  }
});

test("preset description contains exact metadata and the native roster summary", () => {
  const source = preset();
  const description = tools.describePreset(source, { defaultMode: "润色" });
  assert.deepEqual(description, {
    presetId: source.id,
    name: source.name,
    version: source.version,
    description: source.description,
    personaName: source.persona.name,
    modes: source.modes,
    groups: [
      {
        id: "tone",
        name: "笔调",
        variants: [
          { id: "calm", name: "沉稳" },
          { id: "brisk", name: "明快" }
        ]
      }
    ],
    rosterSummary: describeDwPresetForRoster(source, { defaultMode: "润色" })
  });
  assertNoPresetContent(description);
  assert.match(description.rosterSummary, /润色（默认；无必填）/u);
  assert.match(tools.describePreset(source).rosterSummary, /初稿（默认；必填/u);
  description.modes[0].selection.tone = null;
  description.modes[0].requiredInputs.pop();
  assert.equal(source.modes[0].selection.tone, "calm");
  assert.deepEqual(source.modes[0].requiredInputs, ["rules", "characters"]);
});

test("member lookup permits an explicit disabled team and returns one prompt", () => {
  const source = team({ marketplaceSource: { teamId: "market-team" } });
  source.settings.parallelSubagents = false;
  source.settings.teams[0].subagents[0].enabled = false;
  source.settings.teams[0].subagents.push(
    member({
      id: "other",
      name: "其他成员",
      systemPrompt: "OTHER_MEMBER_SECRET"
    })
  );
  const actual = tools.getAgentTeamMember(snapshot([source], {}), {
    teamId: source.id,
    subagentId: "writer"
  });
  assert.deepEqual(actual.team, {
    id: source.id,
    name: source.name,
    type: "long",
    enabled: false,
    fromMarketplace: true,
    revision: tools.agentTeamRevision(source),
    parallelSubagents: false
  });
  assert.equal(actual.parentAgentId, "long");
  assert.equal(actual.member.enabled, false);
  assert.equal(actual.member.systemPrompt, "MEMBER_SYSTEM_PROMPT");
  assert.equal(actual.member.dwPreset.preset.presetId, "writing-preset");
  assert.equal("id" in actual.member.dwPreset.preset, false);
  assert.deepEqual(actual.member.dwPreset.variantOverrides, { tone: "brisk" });
  assert.equal(actual.member.dwPreset.defaultMode, "polish");
  assert.equal("hash" in actual.member.dwPreset, false);
  assert.equal(JSON.stringify(actual).includes("OTHER_MEMBER_SECRET"), false);
  assertNoPresetContent(actual);
});

test("lookup searches enabled teams across types and accepts exact Chinese names", () => {
  const inactive = team({ id: "inactive", name: "未启用团队" });
  const academic = team({
    id: "academic-team",
    name: "学术团队",
    workspaceType: "academic"
  });
  academic.settings.teams[0].subagents = [
    member({ id: "researcher", name: "研究员" })
  ];
  const state = snapshot([inactive, team(), academic], {
    long: "long-team",
    academic: "academic-team"
  });
  assert.equal(
    tools.getAgentTeamMember(state, { subagentId: "研究员" }).team.id,
    "academic-team"
  );
  assert.equal(
    tools.getAgentTeamMember(state, { type: "long", subagentId: "章节写手" })
      .team.id,
    "long-team"
  );
  assert.equal(
    "dwPreset" in
      tools.getAgentTeamMember(state, { subagentId: "研究员" }).member,
    false
  );
  assert.deepEqual(
    tools.selectTeams(state, { workType: "academic" }).map(({ id }) => id),
    ["academic-team"]
  );
});

test("ambiguous member IDs or names fail with candidate teams and names", () => {
  const academic = team({
    id: "academic-team",
    name: "学术团队",
    workspaceType: "academic"
  });
  const state = snapshot([team(), academic], {
    long: "long-team",
    academic: "academic-team"
  });
  assert.throws(
    () => tools.getAgentTeamMember(state, { subagentId: "writer" }),
    (error) =>
      error.code === "external.invalid_input" &&
      error.message.includes("长篇团队") &&
      error.message.includes("学术团队") &&
      error.message.includes("章节写手") &&
      error.message.includes("teamId")
  );
  assert.equal(
    tools.getAgentTeamMember(state, { type: "academic", subagentId: "writer" })
      .team.id,
    "academic-team"
  );
});

test("lookup refuses duplicate names within a team instead of choosing the first", () => {
  const source = team();
  source.settings.teams.push({
    parentAgentId: "other-parent",
    subagents: [member({ id: "second-writer" })]
  });
  assert.throws(
    () =>
      tools.getAgentTeamMember(snapshot([source]), {
        teamId: source.id,
        subagentId: "章节写手"
      }),
    (error) =>
      error.code === "external.invalid_input" &&
      error.message.includes("other-parent") &&
      error.message.includes("second-writer")
  );
});

test("missing members and teams return actionable errors without any prompt", () => {
  const state = snapshot();
  assert.throws(
    () => tools.getAgentTeamMember(state, { subagentId: "写手" }),
    (error) =>
      error.code === "external.not_found" &&
      error.message.includes("章节写手 (writer)") &&
      !error.message.includes("MEMBER_SYSTEM_PROMPT")
  );
  assert.throws(
    () =>
      tools.getAgentTeamMember(snapshot([team()], {}), {
        subagentId: "writer"
      }),
    (error) =>
      error.code === "external.not_found" && error.message.includes("已启用")
  );
  for (const invoke of [
    () => tools.listAgentTeams(state, { teamId: "missing" }),
    () => tools.selectTeams(state, { teamId: "missing" }),
    () =>
      tools.getAgentTeamMember(state, {
        teamId: "missing",
        subagentId: "writer"
      })
  ]) {
    assert.throws(
      invoke,
      (error) =>
        error.code === "external.not_found" &&
        error.message.includes("list_agent_teams")
    );
  }
  assert.throws(
    () => tools.getAgentTeamMember(state, { subagentId: " " }),
    (error) => error.code === "external.invalid_input"
  );
});

test("team selection defaults to enabled teams while lists preserve all teams", () => {
  const disabled = team({ id: "disabled", name: "停用团队" });
  const state = snapshot([team(), disabled]);
  assert.deepEqual(
    tools.selectTeams(state).map(({ id }) => id),
    ["long-team"]
  );
  assert.deepEqual(
    tools.selectTeams(state, { teamId: "disabled" }).map(({ id }) => id),
    ["disabled"]
  );
  assert.equal(tools.listAgentTeams(state).teams.length, 2);
  assert.deepEqual(tools.listAgentTeams(state, { type: "academic" }), {
    teams: []
  });
  assert.equal(
    tools.listAgentTeams(state, { includePrompts: false }).team,
    undefined
  );
  assert.throws(
    () => tools.selectTeams(state, { teamId: "long-team", type: "academic" }),
    (error) => error.code === "external.invalid_input"
  );
});

test("content revisions change with any settings change but not team metadata", () => {
  const source = team();
  const revision = tools.agentTeamRevision(source);
  source.name = "重命名";
  assert.equal(tools.agentTeamRevision(source), revision);
  source.settings.teams[0].subagents[0].systemPrompt += " changed";
  assert.notEqual(tools.agentTeamRevision(source), revision);
});

test("team responses parse through the runtime read contracts with native Zod", () => {
  const state = snapshot();
  for (const includePrompts of [undefined, true, false]) {
    const result = tools.listAgentTeams(state, {
      teamId: "long-team",
      includePrompts
    });
    assert.deepEqual(
      schemas.ExternalListAgentTeamsResultSchema.parse(result),
      result
    );
  }
  const result = tools.getAgentTeamMember(state, { subagentId: "writer" });
  assert.deepEqual(
    schemas.ExternalGetAgentTeamMemberResultSchema.parse(result),
    result
  );
});

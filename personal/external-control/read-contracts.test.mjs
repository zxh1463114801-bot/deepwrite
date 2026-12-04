import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";
import { createReadSchemas } from "./read-contracts.mjs";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const nativeTree =
  process.env.DEEPWRITE_NATIVE_APPLICATION_TREE ??
  resolve(repository, "../exports/deepwrite-dw-mcp-20261203/application-tree");
const chunksDirectory = join(nativeTree, "out/main/chunks");
const chunkName = readdirSync(chunksDirectory).find((entry) =>
  /^external-control-[\w-]+\.js$/u.test(entry)
);
assert.ok(
  chunkName,
  "Native external-control chunk must exist for runtime verification"
);
const native = await import(
  pathToFileURL(join(chunksDirectory, chunkName)).href
);
const z = {
  object: native.lp,
  string: native.mp,
  number: native.cp,
  boolean: native.ep,
  array: native.$f,
  record: native.fp,
  union: native.gp,
  unknown: native._p,
  literal: native.ap,
  enum: native.Zf,
  null: native.Qf
};
const schemas = createReadSchemas(z, {
  WorkTypeSchema: z.enum(["short", "script", "long", "academic", "mystery"])
});
const {
  ExternalListDwPresetsInputSchema,
  ExternalListDwPresetsResultSchema,
  ExternalCompileDwPresetInputSchema,
  ExternalCompileDwPresetResultSchema,
  ExternalListAgentTeamsInputSchema,
  ExternalListAgentTeamsResultSchema,
  ExternalGetAgentTeamMemberInputSchema,
  ExternalGetAgentTeamMemberResultSchema
} = schemas;

function presetSummary() {
  const preset = native.yo.parse({
    ...native.bo({
      id: "starlight",
      name: "示例",
      description: "世界共创",
      personaName: "执笔者"
    }),
    modes: [
      {
        id: "write",
        name: "写作",
        requiredInputs: ["rules", "characters"],
        instruction: "推进故事",
        selection: { style: "concise", optional: null }
      }
    ],
    groups: [
      {
        id: "style",
        name: "文风",
        variants: [{ id: "concise", name: "简洁", content: "用简洁的语言写作" }]
      },
      { id: "optional", name: "可选", variants: [] }
    ]
  });
  return {
    presetId: preset.id,
    name: preset.name,
    version: preset.version,
    description: preset.description,
    personaName: preset.persona.name,
    modes: preset.modes,
    groups: preset.groups.map(({ id, name, variants }) => ({
      id,
      name,
      variants: variants.map(({ id, name }) => ({ id, name }))
    })),
    rosterSummary: "［DW 预设·无工具］"
  };
}

function teamSummary() {
  return {
    id: "team",
    name: "创作组",
    type: "long",
    enabled: true,
    fromMarketplace: false
  };
}

function memberFields() {
  return {
    id: "starlight-writer",
    name: "示例写手",
    enabled: true,
    agentMode: "pure-bare",
    modelMode: "inherit",
    description: "负责写作"
  };
}

function compiledResult() {
  return {
    selection: {
      modeId: "write",
      modeName: "写作",
      groups: [
        {
          groupId: "style",
          groupName: "文风",
          variantId: "concise",
          variantName: "简洁",
          source: "mode"
        },
        {
          groupId: "optional",
          groupName: "可选",
          variantId: null,
          variantName: null,
          source: "none"
        }
      ]
    },
    system: "系统指令",
    messages: [
      {
        role: "user",
        content: "〈世界〉原文〈/世界〉\n\n〈需求〉续写〈/需求〉"
      }
    ],
    webPrompt: "系统指令\n\n〈世界〉原文〈/世界〉\n\n〈需求〉续写〈/需求〉",
    stats: {
      fixedCharacters: 4,
      worldCharacters: 2,
      segments: [
        { kind: "persona", title: "执笔者", characters: 4 },
        {
          kind: "variant",
          title: "文风",
          groupId: "style",
          variantId: "concise",
          characters: 2
        }
      ],
      notes: []
    },
    targetDocument: {
      documentId: "file_chapter_1:body",
      title: "第一章",
      revision: "v1:42:abcdef",
      totalCharacters: 42
    }
  };
}

test("all read inputs remain strict and accept omitted optional controls", () => {
  assert.deepEqual(ExternalListDwPresetsInputSchema.parse({}), {});
  assert.deepEqual(ExternalListAgentTeamsInputSchema.parse({}), {});
  assert.deepEqual(ExternalCompileDwPresetInputSchema.parse({ task: "续写" }), {
    task: "续写"
  });
  assert.deepEqual(
    ExternalGetAgentTeamMemberInputSchema.parse({ subagentId: "示例写手" }),
    {
      subagentId: "示例写手"
    }
  );
  for (const [schema, input] of [
    [ExternalListDwPresetsInputSchema, {}],
    [ExternalListAgentTeamsInputSchema, {}],
    [ExternalCompileDwPresetInputSchema, { task: "续写" }],
    [ExternalGetAgentTeamMemberInputSchema, { subagentId: "writer" }]
  ]) {
    assert.equal(
      schema.safeParse({ ...input, unexpected: true }).success,
      false
    );
  }
});

test("preset source filters accept native work types and reject invalid values", () => {
  for (const source of ["all", "library", "team"]) {
    for (const workType of ["short", "script", "long", "academic", "mystery"]) {
      assert.equal(
        ExternalListDwPresetsInputSchema.safeParse({
          source,
          workType,
          teamId: "team"
        }).success,
        true
      );
    }
  }
  for (const input of [
    { source: "marketplace" },
    { workType: "novel" },
    { teamId: " " }
  ]) {
    assert.equal(
      ExternalListDwPresetsInputSchema.safeParse(input).success,
      false
    );
  }
});

test("compile accepts both variant override forms and preserves task and world text", () => {
  const task = "  保留两端空白\n原样缩进  ";
  const world = {
    rules: ["原文  ", "@ref:file_rules:body"],
    characters: "@ref:人物卡#tail=120",
    entries: ["@ref:关联素材", "补充"],
    state: "状态",
    previous: "@ref:file_chapter_1:body#tail=2500"
  };
  for (const variants of [
    { style: "简洁", optional: null },
    [
      { group: "文风", variant: "concise" },
      { group: "optional", variant: null }
    ]
  ]) {
    const parsed = ExternalCompileDwPresetInputSchema.parse({
      task,
      world,
      variants,
      presetId: "starlight",
      teamId: "team",
      subagentId: "示例写手",
      mode: "写作",
      workId: "book",
      targetDocumentId: "file_chapter_1:body"
    });
    assert.equal(parsed.task, task);
    assert.deepEqual(parsed.world, world);
    assert.deepEqual(parsed.variants, variants);
  }
});

test("compile accepts both dialogue modes and supported locales", () => {
  for (const dialogueMode of ["system", "messages"]) {
    for (const locale of ["zh-CN", "en-US"]) {
      assert.equal(
        ExternalCompileDwPresetInputSchema.safeParse({
          task: "继续",
          dialogueMode,
          locale
        }).success,
        true
      );
    }
  }
});

test("compile rejects missing task and invalid nested fields", () => {
  for (const input of [
    {},
    { task: "" },
    { task: 12 },
    { task: "继续", dialogueMode: "chat" },
    { task: "继续", locale: "zh" },
    { task: "继续", world: { unsupported: "text" } },
    { task: "继续", world: { rules: ["ok", 4] } },
    { task: "继续", variants: { style: false } },
    {
      task: "继续",
      variants: [{ group: "style", variant: "concise", content: "leak" }]
    },
    { task: "继续", variants: [{ group: "style", variant: 1 }] }
  ])
    assert.equal(
      ExternalCompileDwPresetInputSchema.safeParse(input).success,
      false,
      JSON.stringify(input)
    );
});

test("preset directories accept disabled experimental state and both preset sources", () => {
  const result = {
    experimentalEnabled: false,
    presets: [
      { ...presetSummary(), source: "library" },
      {
        ...presetSummary(),
        source: "team_member",
        teamMember: {
          teamId: "team",
          teamName: "创作组",
          enabled: true,
          subagentId: "writer",
          subagentName: "示例写手",
          defaultMode: "write",
          variantOverrides: { style: null }
        }
      }
    ]
  };
  assert.deepEqual(ExternalListDwPresetsResultSchema.parse(result), result);
});

test("preset directory schema rejects full variant contents and unknown metadata", () => {
  const preset = { ...presetSummary(), source: "library" };
  const result = { experimentalEnabled: true, presets: [preset] };
  preset.groups[0].variants[0].content = "large private preset body";
  assert.equal(
    ExternalListDwPresetsResultSchema.safeParse(result).success,
    false
  );
  delete preset.groups[0].variants[0].content;
  preset.persona = { prompt: "also too large" };
  assert.equal(
    ExternalListDwPresetsResultSchema.safeParse(result).success,
    false
  );
});

test("preset metadata preserves the native positive integer version", () => {
  const preset = { ...presetSummary(), source: "library" };
  assert.equal(typeof preset.version, "number");
  for (const version of ["1.0", 0, -1, 1.5]) {
    assert.equal(
      ExternalListDwPresetsResultSchema.safeParse({
        experimentalEnabled: false,
        presets: [{ ...preset, version }]
      }).success,
      false
    );
  }
});

test("compile result matches the native selection, messages, segments and target revision", () => {
  const result = compiledResult();
  assert.deepEqual(ExternalCompileDwPresetResultSchema.parse(result), result);
  delete result.targetDocument;
  result.messages.unshift({ role: "assistant", content: "示范回答" });
  assert.deepEqual(ExternalCompileDwPresetResultSchema.parse(result), result);
});

test("compile result rejects stale schema shapes, missing revision and invalid counts", () => {
  const badSelection = compiledResult();
  badSelection.selection.mode = "write";
  assert.equal(
    ExternalCompileDwPresetResultSchema.safeParse(badSelection).success,
    false
  );
  const noRevision = compiledResult();
  delete noRevision.targetDocument.revision;
  assert.equal(
    ExternalCompileDwPresetResultSchema.safeParse(noRevision).success,
    false
  );
  const badCount = compiledResult();
  badCount.stats.worldCharacters = -1;
  assert.equal(
    ExternalCompileDwPresetResultSchema.safeParse(badCount).success,
    false
  );
  const invalidMessage = compiledResult();
  invalidMessage.messages[0].tool_calls = [];
  assert.equal(
    ExternalCompileDwPresetResultSchema.safeParse(invalidMessage).success,
    false
  );
});

test("list teams accepts full legacy settings and compact roster variants", () => {
  const teams = [teamSummary()];
  const full = {
    teams,
    team: { ...teamSummary(), revision: "v1:1:aa", settings: { teams: [] } }
  };
  assert.deepEqual(ExternalListAgentTeamsResultSchema.parse(full), full);
  assert.deepEqual(ExternalListAgentTeamsResultSchema.parse({ teams }), {
    teams
  });
  const roster = {
    teams,
    team: {
      ...teamSummary(),
      revision: "v1:1:aa",
      parallelSubagents: true,
      subagents: [
        {
          parentAgentId: "writer",
          ...memberFields(),
          hasDwPreset: true,
          dwPresetSummary: "搭配菜单"
        }
      ]
    }
  };
  assert.deepEqual(ExternalListAgentTeamsResultSchema.parse(roster), roster);
  assert.deepEqual(
    ExternalListAgentTeamsInputSchema.parse({
      teamId: "team",
      includePrompts: false
    }),
    {
      teamId: "team",
      includePrompts: false
    }
  );
  roster.team.subagents[0].systemPrompt = "must not leak into the roster";
  assert.equal(
    ExternalListAgentTeamsResultSchema.safeParse(roster).success,
    false
  );
});

test("compact roster forbids settings and full preset copies", () => {
  const team = {
    ...teamSummary(),
    revision: "v1:1:aa",
    parallelSubagents: false,
    subagents: [
      { parentAgentId: "writer", ...memberFields(), hasDwPreset: true }
    ]
  };
  assert.equal(
    ExternalListAgentTeamsResultSchema.safeParse({
      teams: [],
      team: { ...team, settings: {} }
    }).success,
    false
  );
  team.subagents[0].dwPreset = { preset: presetSummary() };
  assert.equal(
    ExternalListAgentTeamsResultSchema.safeParse({ teams: [], team }).success,
    false
  );
});

test("member input supports exact ids, Chinese names and enabled-team type selection", () => {
  for (const subagentId of ["starlight-writer", "示例写手"]) {
    assert.equal(
      ExternalGetAgentTeamMemberInputSchema.safeParse({
        subagentId,
        type: "long"
      }).success,
      true
    );
    assert.equal(
      ExternalGetAgentTeamMemberInputSchema.safeParse({
        subagentId,
        teamId: "team"
      }).success,
      true
    );
  }
  for (const input of [
    {},
    { subagentId: " " },
    { subagentId: "writer", type: "invalid" }
  ]) {
    assert.equal(
      ExternalGetAgentTeamMemberInputSchema.safeParse(input).success,
      false
    );
  }
});

test("member result returns its prompt and preset metadata but rejects variant body copies", () => {
  const result = {
    team: { ...teamSummary(), revision: "v1:1:aa", parallelSubagents: true },
    parentAgentId: "writer",
    member: {
      ...memberFields(),
      systemPrompt: "只写当前任务",
      dwPreset: {
        preset: presetSummary(),
        defaultMode: "write",
        variantOverrides: { style: null }
      }
    }
  };
  assert.deepEqual(
    ExternalGetAgentTeamMemberResultSchema.parse(result),
    result
  );
  result.member.dwPreset.preset.groups[0].variants[0].content = "must not leak";
  assert.equal(
    ExternalGetAgentTeamMemberResultSchema.safeParse(result).success,
    false
  );
});

test("native tool allowlist exposes strict inputs with read-only annotations", () => {
  const expected = [
    "list_dw_presets",
    "compile_dw_preset",
    "get_agent_team_member",
    "list_agent_teams"
  ];
  for (const name of expected) {
    const tool = native.i(name);
    assert.ok(tool, `Missing native tool ${name}`);
    assert.deepEqual(tool.annotations, {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    });
    const inputSchema = native.r(tool);
    assert.equal(inputSchema.type, "object", name);
    assert.equal(inputSchema.additionalProperties, false, name);
  }
  assert.ok(native.r(native.i("list_agent_teams")).properties.includePrompts);
  assert.ok(native.r(native.i("compile_dw_preset")).required.includes("task"));
});

test("unchanged native MCP bridge lists and forwards each new tool through the shared allowlist", async () => {
  const source = readFileSync(
    join(nativeTree, "out/main/extras/external-control/bridge-entry.js"),
    "utf8"
  );
  const start = source.indexOf(
    "server.setRequestHandler(ListToolsRequestSchema,"
  );
  const end = source.indexOf("var shuttingDown", start);
  assert.ok(
    start >= 0 && end > start,
    "Native bridge handler registration must be identifiable"
  );
  const handlers = new Map();
  const calls = [];
  runInNewContext(source.slice(start, end), {
    server: {
      setRequestHandler: (name, handler) => handlers.set(name, handler)
    },
    ListToolsRequestSchema: "tools/list",
    CallToolRequestSchema: "tools/call",
    EXTERNAL_CONTROL_TOOLS: native.t,
    externalControlToolInputJsonSchema: native.r,
    connection: {
      async call(name, args) {
        calls.push({ name, args });
        return { name, accepted: true };
      }
    },
    JSON
  });
  const listed = handlers.get("tools/list")().tools;
  for (const name of [
    "list_dw_presets",
    "compile_dw_preset",
    "get_agent_team_member"
  ]) {
    const exposed = listed.find((tool) => tool.name === name);
    assert.ok(exposed, `Bridge tools/list omitted ${name}`);
    assert.equal(exposed.annotations.readOnlyHint, true);
    const args =
      name === "compile_dw_preset"
        ? { task: "续写" }
        : name === "get_agent_team_member"
          ? { teamId: "team", subagentId: "示例写手" }
          : { teamId: "team" };
    const reply = await handlers.get("tools/call")({
      params: { name, arguments: args }
    });
    assert.deepEqual(JSON.parse(reply.content[0].text), {
      name,
      accepted: true
    });
    assert.deepEqual(calls.at(-1), { name, args });
  }
});

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { createReadSchemas } from "./read-contracts.mjs";
import { createTeamReadTools } from "./team-read-tools.mjs";
import { createPresetReadTools } from "./preset-read-tools.mjs";
import { staticHash } from "./gem-context.mjs";
import {
  contracts,
  compiler,
  workspaceSymbols,
  z,
  ExternalControlError,
  nativeRegion,
  nativeTree,
  loadNativeCore
} from "./native-test-support.mjs";

const schemas = createReadSchemas(z, {
  WorkTypeSchema: z.enum(["short", "script", "long", "academic", "mystery"])
});
const teamReads = createTeamReadTools({
  ExternalControlError,
  describeDwPresetForRoster: compiler.describeDwPresetForRoster
});
const nativeReads = nativeRegion(
  "//#region src/extras/external-control/core-client.ts",
  "//#region src/extras/external-control/library-read-tools.ts",
  {
    ...contracts,
    ...compiler,
    ...workspaceSymbols,
    ExternalControlError,
    randomUUID
  },
  [
    "readCore",
    "getWork",
    "readDocument$1",
    "readCatalogIndex",
    "pageText",
    "isLongWorkId",
    "isMysteryWorkId",
    "parseMysteryDocumentTargetKey"
  ]
);
const nativeLibraries = nativeRegion(
  "//#region src/extras/external-control/library-read-tools.ts",
  "//#region src/extras/external-control/mutation-client.ts",
  { ...contracts, ...compiler, ...nativeReads, ExternalControlError },
  ["getLibrary", "readEntry"]
);

function preset(id = "library-preset") {
  return contracts.DwPresetSchema.parse({
    ...contracts.createBlankDwPreset({ id, name: "原生预设" }),
    persona: {
      name: "执笔者",
      prompt: "PERSONA_PROMPT",
      dialogue: [
        { speaker: "user", text: "示范请求" },
        { speaker: "persona", text: "示范回复" }
      ]
    },
    groups: [
      {
        id: "style",
        name: "文风",
        variants: [
          { id: "calm", name: "沉稳", content: "CALM_CONTENT" },
          { id: "brisk", name: "明快", content: "BRISK_CONTENT" }
        ]
      }
    ],
    modes: [
      {
        id: "write",
        name: "写作",
        instruction: "写出成稿",
        requiredInputs: ["rules"],
        selection: { style: "calm" }
      },
      {
        id: "review",
        name: "盘点",
        instruction: "盘点设定",
        requiredInputs: [],
        selection: { style: "calm" }
      }
    ]
  });
}

function member(id = "starlight-writer", embedded = preset("embedded-preset")) {
  return {
    id,
    name: "星光执笔",
    enabled: true,
    agentMode: "pure-bare",
    modelMode: "inherit",
    description: "章节写作",
    systemPrompt: "MEMBER_PROMPT",
    dwPreset: {
      preset: embedded,
      hash: "a".repeat(64),
      defaultMode: "review",
      variantOverrides: { style: "brisk" }
    }
  };
}

function fixture(options = {}) {
  const available = options.presets ?? [preset()];
  const team = {
    id: "team-long",
    name: "长篇团队",
    workspaceType: "long",
    settings: {
      parallelSubagents: true,
      teams: [
        { parentAgentId: "planner", subagents: options.members ?? [member()] }
      ]
    }
  };
  const short = {
    ...JSON.parse(JSON.stringify(team)),
    id: "team-short",
    name: "短篇团队",
    workspaceType: "short"
  };
  const snapshot = { teams: [team, short], enabledTeamIds: { long: team.id } };
  const documents = [
    {
      id: "file_chapter_fixture:body",
      title: "第一章正文",
      content: "完整文档开头\n" + "甲".repeat(50_001) + "结尾😀乙"
    },
    { id: "file_rules", title: "世界规则", content: "世界规则原文" }
  ];
  const libraries = [
    {
      id: "material-a",
      title: "关联资料",
      entries: [{ id: "entry-a", title: "人物条目", content: "人物条目原文" }]
    },
    {
      id: "unlinked",
      title: "未关联资料",
      entries: [{ id: "hidden", title: "私人条目", content: "不应读取" }]
    }
  ];
  const calls = [];
  const core = async (command) => {
    calls.push(command);
    const operation = command.payload.operation;
    assert.equal(command.type, "dwPreset.core");
    assert.ok(command.payload.directory.endsWith("presets"));
    if (operation.type === "list") {
      return {
        status: "accepted",
        payload: {
          presets: available.map((value) => ({
            id: value.id,
            name: value.name,
            description: value.description,
            version: value.version,
            personaName: value.persona.name,
            groupCount: value.groups.length,
            variantCount: value.groups.reduce(
              (n, group) => n + group.variants.length,
              0
            ),
            modeCount: value.modes.length,
            updatedAt: "2026-12-03T00:00:00.000Z"
          })),
          invalid: []
        }
      };
    }
    const found = available.find(({ id }) => id === operation.id);
    return found
      ? { status: "accepted", payload: found }
      : { status: "rejected", error: { code: "dwPreset.not_found" } };
  };
  function paged(value, input, kind) {
    calls.push({ kind, input });
    if (!value)
      throw new ExternalControlError(
        "external.not_found",
        "missing fixture document"
      );
    const text = Array.from(value.content);
    const offset = input.offset ?? 0;
    const end = offset + (input.maxCharacters ?? 12_000);
    return {
      title: value.title,
      content: text.slice(offset, end).join(""),
      offset,
      nextOffset: end < text.length ? end : null,
      revision: "fixture-revision",
      totalCharacters: text.length
    };
  }
  const reads = {
    getWork: async () => {
      calls.push({ kind: "work" });
      return { documents, linkedMaterialLibraryIds: ["material-a"] };
    },
    getLibrary: async (_, { libraryId }) => {
      calls.push({ kind: "library", libraryId });
      return libraries.find(({ id }) => id === libraryId);
    },
    readDocument: async (_, input) =>
      paged(
        documents.find(({ id }) => id === input.documentId),
        input,
        "document"
      ),
    readEntry: async (_, input) =>
      paged(
        libraries
          .find(({ id }) => id === input.libraryId)
          ?.entries.find(({ id }) => id === input.entryId),
        input,
        "entry"
      )
  };
  const state = {
    core,
    workspaceDirectory: async () => "D:/synthetic-workspace",
    agentTeams: async () => snapshot,
    generalSettings: () => ({ experimentalDwPreset: false }),
    activeRunCount: () => 3
  };
  const tools = createPresetReadTools({
    ...contracts,
    ...compiler,
    ...schemas,
    ...reads,
    ExternalControlError,
    readCore: nativeReads.readCore,
    DW_PRESET_WORLD_INPUTS: contracts.DW_PRESET_WORLD_INPUTS,
    teamReads
  });
  return { tools, state, available, snapshot, documents, libraries, calls };
}

const task = {
  presetId: "library-preset",
  task: "续写这一章",
  world: { rules: "不改变已有事实" }
};

test("Gem export shares native static hash, excludes world data, and tracks version changes", async () => {
  const f = fixture();
  const exported = await f.tools.exportMemberGem(f.state, {
    teamId: "team-long",
    memberId: "starlight-writer",
    instructionLimit: 1
  });
  const compiled = await f.tools.compileDwPreset(f.state, {
    teamId: "team-long",
    subagentId: "starlight-writer",
    task: "PRIVATE_TASK",
    world: { rules: "PRIVATE_WORLD" }
  });
  assert.equal(
    exported.staticHash,
    staticHash(
      compiled.system + "\n\n【当前子智能体：星光执笔 / starlight-writer】"
    )
  );
  assert.equal(exported.knowledge.length, 1);
  assert.ok(exported.knowledge[0].content.includes("BRISK_CONTENT"));
  assert.equal(JSON.stringify(exported).includes("PRIVATE_WORLD"), false);
  assert.equal(JSON.stringify(exported).includes("PRIVATE_TASK"), false);
  assert.equal(
    exported.versionHash,
    (await f.tools.listDwPresets(f.state)).versionHash
  );
  f.snapshot.teams[0].settings.teams[0].subagents[0].dwPreset.preset.persona.prompt +=
    "NEW_RULE";
  const next = await f.tools.exportMemberGem(f.state, {
    teamId: "team-long",
    memberId: "starlight-writer"
  });
  assert.notEqual(next.versionHash, exported.versionHash);
  assert.notEqual(next.staticHash, exported.staticHash);
});

test("controller export compiles enabled team members without model settings", async () => {
  const f = fixture();
  f.snapshot.teams[0].settings.teams[0].subagents[0].modelId = "PRIVATE_MODEL";
  const exported = await f.tools.exportGemBundle(f.state, {
    teamId: "team-long",
    route: "controller",
    instructionLimit: 1
  });
  assert.match(exported.instructions, /prepare_chapter_context/);
  assert.match(exported.knowledge[0].content, /星光执笔/);
  assert.equal(JSON.stringify(exported).includes("PRIVATE_MODEL"), false);
});

test("list reads workspace presets and team copies with experimental switch off", async () => {
  const f = fixture();
  const result = await f.tools.listDwPresets(f.state, {});
  assert.equal(result.experimentalEnabled, false);
  assert.deepEqual(
    result.presets.map(({ source }) => source),
    ["library", "team_member"]
  );
  assert.equal(result.presets[0].version, 1);
  assert.equal(result.presets[1].teamMember.defaultMode, "review");
  assert.ok(!JSON.stringify(result).includes("CALM_CONTENT"));
  assert.ok(!JSON.stringify(result).includes("PERSONA_PROMPT"));
  assert.deepEqual(
    (
      await f.tools.listDwPresets(f.state, {
        source: "team",
        workType: "short"
      })
    ).presets,
    []
  );
  assert.equal(
    (
      await f.tools.listDwPresets(f.state, {
        source: "team",
        teamId: "team-short"
      })
    ).presets.length,
    1
  );
  assert.equal(
    (await f.tools.listDwPresets(f.state, { source: "library" })).presets
      .length,
    1
  );
});

test("no selected workspace still exposes enabled team presets", async () => {
  const f = fixture();
  f.state.workspaceDirectory = async () => undefined;
  assert.equal((await f.tools.listDwPresets(f.state, {})).presets.length, 1);
  assert.equal(f.calls.length, 0);
  const result = await f.tools.compileDwPreset(f.state, { task: "盘点" });
  assert.equal(result.selection.modeId, "review");
});

test("native compiler supplies boundaries, stats and one-shot web prompt in default system mode", async () => {
  const f = fixture();
  const result = await f.tools.compileDwPreset(f.state, task);
  assert.equal(result.messages.length, 1);
  assert.ok(result.system.includes("示范回复"));
  assert.ok(result.system.includes("<交付>"));
  assert.equal(
    result.webPrompt,
    result.system + "\n\n" + result.messages.at(-1).content
  );
  assert.equal(
    result.stats.worldCharacters,
    task.task.length + task.world.rules.length
  );
  assert.ok(result.stats.notes.length > 0);
});

test("messages mode preserves leading dialogue and webPrompt contains the systemized demonstration", async () => {
  const f = fixture();
  const result = await f.tools.compileDwPreset(f.state, {
    ...task,
    dialogueMode: "messages",
    locale: "en-US"
  });
  assert.deepEqual(
    result.messages.map(({ role }) => role),
    ["user", "assistant", "user"]
  );
  assert.ok(!result.system.includes("示范回复"));
  assert.ok(result.webPrompt.includes("Example dialogue"));
  assert.ok(result.webPrompt.includes("示范回复"));
  assert.ok(result.webPrompt.includes("〈需求〉续写这一章〈/需求〉"));
});

test("member lookup by id/name, library fallback, defaults and call override priority", async () => {
  const f = fixture();
  for (const selector of [
    {},
    { presetId: "embedded-preset" },
    { subagentId: "starlight-writer" },
    { subagentId: "星光执笔" }
  ]) {
    const result = await f.tools.compileDwPreset(f.state, {
      ...selector,
      task: "盘点"
    });
    assert.equal(result.selection.modeId, "review");
    assert.equal(result.selection.groups[0].source, "member");
    assert.equal(result.selection.groups[0].variantId, "brisk");
  }
  for (const variants of [
    { 文风: "沉稳" },
    [{ group: "文风", variant: "沉稳" }]
  ]) {
    const result = await f.tools.compileDwPreset(f.state, {
      subagentId: "星光执笔",
      task: "盘点",
      variants
    });
    assert.equal(result.selection.groups[0].source, "call");
    assert.equal(result.selection.groups[0].variantId, "calm");
  }
  const disabled = await f.tools.compileDwPreset(f.state, {
    subagentId: "星光执笔",
    task: "盘点",
    variants: { style: null }
  });
  assert.equal(disabled.selection.groups[0].variantId, null);
  assert.ok(!disabled.system.includes("BRISK_CONTENT"));
});

test("preset id prefers the library over differing embedded contents", async () => {
  const f = fixture({ members: [member("writer", preset())] });
  f.snapshot.teams[0].settings.teams[0].subagents[0].dwPreset.preset.persona.prompt =
    "EMBEDDED_COPY";
  const result = await f.tools.compileDwPreset(f.state, task);
  assert.ok(result.system.includes("PERSONA_PROMPT"));
  assert.ok(!result.system.includes("EMBEDDED_COPY"));
});

test("auto selection rejects zero/multiple enabled members and ambiguous exact names", async () => {
  const f = fixture({ members: [member("one"), member("two")] });
  await assert.rejects(
    f.tools.compileDwPreset(f.state, { task: "盘点" }),
    (error) =>
      error.code === "external.invalid_input" &&
      error.message.includes("one") &&
      error.message.includes("two")
  );
  await assert.rejects(
    f.tools.compileDwPreset(f.state, { task: "盘点", subagentId: "星光执笔" }),
    { code: "external.invalid_input" }
  );
  for (const item of f.snapshot.teams[0].settings.teams[0].subagents)
    item.enabled = false;
  await assert.rejects(f.tools.compileDwPreset(f.state, { task: "盘点" }), {
    code: "external.invalid_input"
  });
});

test("world mixes verbatim text, full document IDs, exact titles and linked materials in order", async () => {
  const f = fixture();
  const result = await f.tools.compileDwPreset(f.state, {
    ...task,
    workId: "book",
    world: {
      rules: ["前置规则", "@ref:世界规则"],
      previous: ["@ref:file_chapter_fixture:body#tail=4", "后置文本"],
      characters: "@ref:人物条目"
    },
    targetDocumentId: "file_chapter_fixture:body"
  });
  const world = result.messages.at(-1).content;
  assert.ok(world.includes("前置规则\n\n世界规则原文"));
  assert.ok(world.includes("结尾😀乙\n\n后置文本"));
  assert.ok(world.includes("人物条目原文"));
  assert.deepEqual(result.targetDocument, {
    documentId: "file_chapter_fixture:body",
    title: "第一章正文",
    revision: "fixture-revision",
    totalCharacters: Array.from(f.documents[0].content).length
  });
  assert.equal(f.calls.filter(({ kind }) => kind === "work").length, 1);
  assert.equal(
    f.calls.filter(
      ({ kind, input }) =>
        kind === "document" && input.documentId === "file_chapter_fixture:body"
    ).length,
    2
  );
  assert.ok(!f.calls.some(({ libraryId }) => libraryId === "unlinked"));
});

test("full reference reads beyond the external page limit and caches duplicate references", async () => {
  const f = fixture();
  const result = await f.tools.compileDwPreset(f.state, {
    ...task,
    workId: "book",
    world: {
      rules: "@ref:file_chapter_fixture:body",
      previous: "@ref:file_rules"
    }
  });
  assert.ok(result.messages.at(-1).content.includes(f.documents[0].content));
  assert.equal(
    f.calls.filter(
      ({ kind, input }) =>
        kind === "document" && input.documentId === f.documents[0].id
    ).length,
    2
  );
  f.calls.length = 0;
  await f.tools.compileDwPreset(f.state, {
    ...task,
    workId: "book",
    world: { rules: ["@ref:file_rules", "@ref:file_rules"] }
  });
  assert.equal(f.calls.filter(({ kind }) => kind === "document").length, 1);
});

test("missing or ambiguous references report bounded candidate names and exclude unlinked libraries", async () => {
  const f = fixture();
  await assert.rejects(
    f.tools.compileDwPreset(f.state, {
      ...task,
      workId: "book",
      world: { rules: "@ref:私人条目" }
    }),
    (error) =>
      error.code === "external.not_found" &&
      error.message.includes("世界规则") &&
      error.message.includes("人物条目") &&
      !error.message.includes("不应读取")
  );
  f.libraries[0].entries[0].title = "世界规则";
  await assert.rejects(
    f.tools.compileDwPreset(f.state, {
      ...task,
      workId: "book",
      world: { rules: "@ref:世界规则" }
    }),
    (error) =>
      error.code === "external.invalid_input" &&
      error.message.includes("entry-a") &&
      error.message.includes("file_rules")
  );
  const direct = await f.tools.compileDwPreset(f.state, {
    ...task,
    workId: "book",
    world: { rules: "@ref:file_rules" }
  });
  assert.ok(direct.messages.at(-1).content.includes("世界规则原文"));
});

test("references and target metadata require workId, and tail syntax/range is validated", async () => {
  const f = fixture();
  for (const input of [
    { world: { rules: "@ref:file_rules" } },
    { targetDocumentId: "file_rules" }
  ]) {
    await assert.rejects(
      f.tools.compileDwPreset(f.state, { ...task, ...input }),
      { code: "external.invalid_input" }
    );
  }
  for (const suffix of [
    "#tail=0",
    "#tail=100001",
    "#tail=-2",
    "#tail=1.5",
    "#tail=abc",
    "#tail=",
    ""
  ]) {
    if (!suffix) continue;
    await assert.rejects(
      f.tools.compileDwPreset(f.state, {
        ...task,
        workId: "book",
        world: { rules: `@ref:file_rules${suffix}` }
      }),
      { code: "external.invalid_input" }
    );
  }
  await assert.rejects(
    f.tools.compileDwPreset(f.state, {
      ...task,
      workId: "book",
      world: { rules: "@ref:" }
    }),
    { code: "external.invalid_input" }
  );
});

test("native missing inputs, unknown modes/groups/variants and world limit map to invalid_input", async () => {
  const f = fixture();
  for (const input of [
    { world: {} },
    { mode: "不存在" },
    { variants: { missing: "calm" } },
    { variants: { style: "missing" } },
    { world: { rules: "甲".repeat(80_001) } },
    { task: "   " }
  ]) {
    await assert.rejects(
      f.tools.compileDwPreset(f.state, { ...task, ...input }),
      { code: "external.invalid_input" }
    );
  }
  const large = preset();
  large.persona.prompt = "甲".repeat(20_000);
  large.groups = Array.from({ length: 3 }, (_, index) => ({
    id: `g${index}`,
    name: `组${index}`,
    variants: [{ id: "v", name: "版本", content: "乙".repeat(20_000) }]
  }));
  large.modes[0].selection = { g0: "v", g1: "v", g2: "v" };
  large.modes[1].selection = {};
  const fixed = fixture({ presets: [contracts.DwPresetSchema.parse(large)] });
  await assert.rejects(
    fixed.tools.compileDwPreset(fixed.state, task),
    (error) =>
      error.code === "external.invalid_input" &&
      error.message.includes("60,000")
  );
});

test("corrupt preset validation is reported as external.invalid_input", async () => {
  const f = fixture();
  f.available[0].schemaVersion = 2;
  await assert.rejects(f.tools.compileDwPreset(f.state, task), {
    code: "external.invalid_input"
  });
});

test("new native routes dispatch concurrently while the mutation queue is occupied", async () => {
  const f = fixture();
  let queued = 0;
  const routes = nativeRegion(
    "//#region src/extras/external-control/tool-routes.ts",
    "//#region src/extras/external-control/window-requests.ts",
    {
      ...contracts,
      ...compiler,
      ...schemas,
      ExternalControlError,
      findExternalControlTool: contracts.findExternalControlTool,
      externalPresetReads: f.tools,
      externalTeamReads: teamReads,
      listAgentTeams: (snapshot, input) =>
        schemas.ExternalListAgentTeamsResultSchema.parse(
          teamReads.listAgentTeams(snapshot, input)
        ),
      queueExternalOperation: () => {
        queued++;
        return new Promise(() => {});
      }
    },
    ["callExternalControlTool"]
  );
  const replies = await Promise.all([
    routes.callExternalControlTool(f.state, "list_dw_presets", {}, {}),
    routes.callExternalControlTool(f.state, "compile_dw_preset", task, {}),
    routes.callExternalControlTool(
      f.state,
      "get_agent_team_member",
      { subagentId: "星光执笔" },
      {}
    ),
    routes.callExternalControlTool(
      f.state,
      "list_agent_teams",
      { teamId: "team-long", includePrompts: false },
      {}
    )
  ]);
  assert.equal(replies.length, 4);
  assert.equal(queued, 0);
  assert.equal(replies[2].member.id, "starlight-writer");
  assert.equal(replies[3].team.subagents.length, 1);
  assert.ok(!Object.hasOwn(replies[3].team, "settings"));
});

test("real Core dwPreset store, document read and write_document consume compile revision", async () => {
  const api = await loadNativeCore();
  const profile = await mkdtemp(join(nativeTree, "../native-core-"));
  const workspace = join(profile, "workspace");
  await mkdir(workspace);
  const store = new api.DwPresetStore({
    directory: join(workspace, "presets")
  });
  await store.importPreset(preset());
  const long = new api.LongWorkspaceService({ userDataPath: profile });
  const opened = await long.create(workspace, {
    title: "合成预设验收作品",
    genre: "test"
  });
  const workId = opened.book.id;
  const documentId = opened.book.workspaceIndex.bookLine.id;
  await long.writeDocument({
    bookId: workId,
    fileId: documentId,
    content: "真实 Core 世界原文 😀"
  });
  const core = api.withDwPresetCommands((command) =>
    api.handleLongCoreCommand(long, command)
  );
  const state = {
    core,
    command: core,
    workspaceDirectory: async () => workspace,
    agentTeams: async () => ({ teams: [], enabledTeamIds: {} }),
    generalSettings: () => ({ experimentalDwPreset: false }),
    activeRunCount: () => 4,
    windowRequest: async () => ({ dirty: false, dirtyFileIds: [] }),
    broadcastChange() {}
  };
  const tools = createPresetReadTools({
    ...contracts,
    ...compiler,
    ...schemas,
    ...nativeReads,
    ...nativeLibraries,
    readDocument: nativeReads.readDocument$1,
    ExternalControlError,
    teamReads
  });
  const result = await tools.compileDwPreset(state, {
    ...task,
    workId,
    world: { rules: `@ref:${documentId}` },
    targetDocumentId: documentId
  });
  assert.ok(result.messages.at(-1).content.includes("真实 Core 世界原文 😀"));
  const mutation = nativeRegion(
    "//#region src/extras/external-control/mutation-client.ts",
    "//#region src/extras/external-control/library-write-tools.ts",
    { ...contracts, ...compiler, ExternalControlError, randomUUID },
    ["runCommand"]
  );
  const write = nativeRegion(
    "//#region src/extras/external-control/work-write-tools.ts",
    "async function createWork(",
    {
      ...contracts,
      ...compiler,
      ...nativeReads,
      ...mutation,
      ExternalControlError
    },
    ["writeDocument"]
  );
  const written = await write.writeDocument(state, {
    workId,
    documentId,
    content: "基于编译返回的 revision 写入成功",
    baseRevision: result.targetDocument.revision
  });
  assert.equal(written.id, documentId);
  assert.notEqual(written.revision, result.targetDocument.revision);
  assert.equal(
    (await long.readDocument({ bookId: workId, fileId: documentId })).content,
    "基于编译返回的 revision 写入成功"
  );
});

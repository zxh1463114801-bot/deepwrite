import { join } from "node:path";
import { gemBundle, versionHash } from "./gem-context.mjs";

const PAGE_CHARACTERS = 50_000;
const LIBRARY_READ_CONCURRENCY = 8;

async function mapLimit(items, limit, task) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next++;
      results[index] = await task(items[index]);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker)
  );
  return results;
}

function tailCharacters(text, count) {
  let start = text.length;
  let taken = 0;
  while (start > 0 && taken < count) {
    start -= 1;
    const unit = text.charCodeAt(start);
    if (unit >= 0xdc00 && unit <= 0xdfff && start > 0) {
      const previous = text.charCodeAt(start - 1);
      if (previous >= 0xd800 && previous <= 0xdbff) start -= 1;
    }
    taken += 1;
  }
  return text.slice(start);
}

export function createPresetReadTools(dependencies) {
  const {
    ExternalControlError,
    DwPresetSchema,
    DwPresetListResultSchema,
    DW_PRESET_WORLD_INPUTS,
    resolveDwPresetSelection,
    compileDwPreset: compileNative,
    ExternalListDwPresetsResultSchema,
    ExternalCompileDwPresetResultSchema,
    readCore,
    getWork,
    getLibrary,
    readDocument,
    readEntry,
    teamReads
  } = dependencies;
  const invalid = (message) =>
    new ExternalControlError("external.invalid_input", message);
  const notFound = (message) =>
    new ExternalControlError("external.not_found", message);
  const presetSchema = {
    parse(value) {
      const parsed = DwPresetSchema.safeParse(value);
      if (!parsed.success)
        throw invalid(parsed.error.issues[0]?.message ?? "DW 预设格式无效。");
      return parsed.data;
    }
  };

  async function presetDirectory(state) {
    const directory = await state.workspaceDirectory();
    return directory ? join(directory, "presets") : undefined;
  }

  function readPreset(core, directory, id) {
    return readCore(
      core,
      "dwPreset.core",
      { directory, operation: { type: "get", id } },
      presetSchema,
      `预设库中没有「${id}」。请用 list_dw_presets 确认预设 ID。`
    );
  }

  async function libraryPresets(state) {
    const directory = await presetDirectory(state);
    if (!directory) return [];
    const result = await readCore(
      state.core,
      "dwPreset.core",
      { directory, operation: { type: "list" } },
      DwPresetListResultSchema
    );
    return mapLimit(result.presets, LIBRARY_READ_CONCURRENCY, ({ id }) =>
      readPreset(state.core, directory, id)
    );
  }

  function presetMembers(snapshot, input) {
    return teamReads.selectTeams(snapshot, input).flatMap((team) =>
      teamReads
        .teamMembers(team)
        .filter(({ member }) => member.dwPreset)
        .map(({ parentAgentId, member }) => ({ team, parentAgentId, member }))
    );
  }

  async function listDwPresets(state, input = {}) {
    const source = input.source ?? "all";
    const [library, snapshot] = await Promise.all([
      source === "team" ? [] : libraryPresets(state),
      source === "library" ? undefined : state.agentTeams()
    ]);
    return ExternalListDwPresetsResultSchema.parse({
      versionHash: versionHash({
        library,
        teams:
          snapshot?.teams.map((team) => ({
            id: team.id,
            settings: team.settings
          })) ?? []
      }),
      experimentalEnabled:
        state.generalSettings().experimentalDwPreset === true,
      presets: [
        ...library.map((preset) => ({
          source: "library",
          ...teamReads.describePreset(preset)
        })),
        ...(snapshot
          ? presetMembers(snapshot, input).map(({ team, member }) => ({
              source: "team_member",
              ...teamReads.describePreset(member.dwPreset.preset, {
                defaultMode: member.dwPreset.defaultMode
              }),
              teamMember: {
                teamId: team.id,
                teamName: team.name,
                enabled: member.enabled,
                subagentId: member.id,
                subagentName: member.name,
                defaultMode: member.dwPreset.defaultMode,
                variantOverrides: member.dwPreset.variantOverrides
              }
            }))
          : [])
      ]
    });
  }

  const memberChoices = (members) =>
    members
      .map(({ team, member }) => `${team.name}/${member.name}（${member.id}）`)
      .join("、") || "无可用 DW 预设成员";

  async function locatePreset(state, input) {
    let library;
    if (input.presetId) {
      const directory = await presetDirectory(state);
      if (directory) {
        try {
          library = await readPreset(state.core, directory, input.presetId);
        } catch (error) {
          if (error.code !== "external.not_found") throw error;
        }
      }
      if (library && !input.subagentId) return { preset: library };
    }
    const members = presetMembers(await state.agentTeams(), input);
    let matches;
    if (input.subagentId) {
      matches = members.filter(
        ({ member }) =>
          member.id === input.subagentId || member.name === input.subagentId
      );
    } else if (input.presetId) {
      matches = members.filter(
        ({ member }) => member.dwPreset.preset.id === input.presetId
      );
    } else {
      matches = members.filter(({ member }) => member.enabled);
    }
    if (matches.length !== 1) {
      const requested = input.subagentId ?? input.presetId;
      const message = requested
        ? `DW 预设「${requested}」${matches.length ? "命中多个成员" : "不存在"}。`
        : "请指定 presetId 或 subagentId；目标团队必须恰好有一个启用的 DW 预设成员才能自动选择。";
      throw requested && matches.length === 0
        ? notFound(`${message}可选：${memberChoices(members)}。`)
        : invalid(
            `${message}可选：${memberChoices(matches.length ? matches : members)}。`
          );
    }
    const member = matches[0].member.dwPreset;
    if (input.presetId && member.preset.id !== input.presetId) {
      throw invalid(
        `成员「${input.subagentId}」使用预设「${member.preset.id}」，与 presetId「${input.presetId}」不一致。`
      );
    }
    return {
      preset: library ?? presetSchema.parse(member.preset),
      memberDefaultMode: member.defaultMode,
      memberOverrides: member.variantOverrides
    };
  }

  function reference(text) {
    if (!text.startsWith("@ref:")) return undefined;
    let name = text.slice(5);
    let tail;
    const marker = name.indexOf("#tail=");
    if (marker >= 0) {
      const count = name.slice(marker + 6);
      if (
        !/^\d+$/u.test(count) ||
        Number(count) < 1 ||
        Number(count) > 100_000
      ) {
        throw invalid("@ref: 的 #tail=N 必须是 1 到 100000 的整数。");
      }
      tail = Number(count);
      name = name.slice(0, marker);
    }
    if (!name.trim())
      throw invalid("@ref: 后必须提供文档 ID、文档标题或关联素材条目名。");
    return { name, tail };
  }

  function createWorldReader(state, workId) {
    let workPromise;
    let librariesPromise;
    const documents = new Map();
    const entries = new Map();
    const work = () => (workPromise ??= getWork(state.core, { workId }));
    const libraries = () =>
      (librariesPromise ??= work().then((detail) =>
        Promise.all(
          detail.linkedMaterialLibraryIds.map((libraryId) =>
            getLibrary(state.core, { libraryId })
          )
        )
      ));

    async function whole(read, identity) {
      let first;
      let offset = 0;
      const parts = [];
      while (true) {
        const page = await read(offset);
        first ??= page;
        if (
          page.revision !== first.revision ||
          page.totalCharacters !== first.totalCharacters
        ) {
          throw new ExternalControlError(
            "external.stale_revision",
            `读取世界包时「${identity}」已发生变化，请重新编译。`
          );
        }
        parts.push(page.content);
        if (page.nextOffset === null)
          return { ...first, content: parts.join(""), nextOffset: null };
        if (page.nextOffset <= offset) {
          throw new ExternalControlError(
            "external.not_ready",
            `文档「${identity}」分页未前进，请稍后重试。`
          );
        }
        offset = page.nextOffset;
      }
    }

    function document(documentId) {
      if (!documents.has(documentId)) {
        documents.set(
          documentId,
          whole(
            (offset) =>
              readDocument(state.core, {
                workId,
                documentId,
                offset,
                maxCharacters: PAGE_CHARACTERS
              }),
            documentId
          )
        );
      }
      return documents.get(documentId);
    }

    function entry(libraryId, entryId) {
      const key = JSON.stringify([libraryId, entryId]);
      if (!entries.has(key)) {
        entries.set(
          key,
          whole(
            (offset) =>
              readEntry(state.core, {
                libraryId,
                entryId,
                offset,
                maxCharacters: PAGE_CHARACTERS
              }),
            entryId
          )
        );
      }
      return entries.get(key);
    }

    async function resolve(ref) {
      const detail = await work();
      const direct = detail.documents.find(({ id }) => id === ref.name);
      let page;
      if (direct) page = await document(direct.id);
      else {
        const linked = await libraries();
        const candidates = [
          ...detail.documents.map((item) => ({ ...item, kind: "document" })),
          ...linked.flatMap((library) =>
            library.entries.map((item) => ({
              ...item,
              kind: "entry",
              libraryId: library.id,
              libraryTitle: library.title
            }))
          )
        ];
        const matches = candidates.filter(({ title }) => title === ref.name);
        const describe = (item) =>
          `${item.libraryTitle ? `${item.libraryTitle}/` : ""}${item.title}（${item.id}）`;
        if (matches.length === 0) {
          throw notFound(
            `找不到引用「${ref.name}」。可选名称：${candidates.slice(0, 20).map(describe).join("、") || "无"}。`
          );
        }
        if (matches.length > 1) {
          throw invalid(
            `引用「${ref.name}」存在同名歧义：${matches.map(describe).join("、")}。请使用文档 ID 或区分素材名称。`
          );
        }
        const match = matches[0];
        page =
          match.kind === "document"
            ? await document(match.id)
            : await entry(match.libraryId, match.id);
      }
      return ref.tail === undefined
        ? page.content
        : tailCharacters(page.content, ref.tail);
    }

    async function target(documentId) {
      const page = documents.has(documentId)
        ? await documents.get(documentId)
        : await readDocument(state.core, {
            workId,
            documentId,
            maxCharacters: 1
          });
      if (!page.revision) {
        throw new ExternalControlError(
          "external.not_ready",
          "目标文档没有可用修订号，请稍后重新读取。"
        );
      }
      return {
        documentId,
        title: page.title,
        revision: page.revision,
        totalCharacters: page.totalCharacters
      };
    }

    return { resolve, target };
  }

  async function compileDwPreset(state, input) {
    const fields = DW_PRESET_WORLD_INPUTS.map((key) => [
      key,
      input.world?.[key]
    ])
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [
        key,
        (Array.isArray(value) ? value : [value]).map((text) => ({
          text,
          ref: reference(text)
        }))
      ]);
    if (
      !input.workId &&
      (input.targetDocumentId ||
        fields.some(([, parts]) => parts.some(({ ref }) => ref)))
    ) {
      throw invalid(
        "world 使用 @ref: 或传入 targetDocumentId 时必须提供 workId。"
      );
    }
    const located = await locatePreset(state, input);
    const selection = resolveDwPresetSelection(located.preset, {
      mode: input.mode,
      memberDefaultMode: located.memberDefaultMode,
      memberOverrides: located.memberOverrides,
      callVariants: Array.isArray(input.variants)
        ? Object.fromEntries(
            input.variants.map(({ group, variant }) => [group, variant])
          )
        : input.variants
    });
    if (!selection.ok) throw invalid(selection.error.message);
    const reader = createWorldReader(state, input.workId);
    const world = Object.fromEntries(
      await Promise.all(
        fields.map(async ([key, parts]) => [
          key,
          (
            await Promise.all(
              parts.map(({ text, ref }) => (ref ? reader.resolve(ref) : text))
            )
          ).join("\n\n")
        ])
      )
    );
    const options = {
      locale: input.locale ?? "zh-CN",
      dialogueMode: input.dialogueMode ?? "system"
    };
    const compiled = compileNative(
      located.preset,
      selection.value,
      { ...world, task: input.task },
      options
    );
    if (!compiled.ok) throw invalid(compiled.error.message);
    const web =
      options.dialogueMode === "system"
        ? compiled
        : compileNative(
            located.preset,
            selection.value,
            { ...world, task: input.task },
            { ...options, dialogueMode: "system" }
          );
    if (!web.ok) throw invalid(web.error.message);
    const {
      system,
      messages,
      fixedCharacters,
      worldCharacters,
      segments,
      notes
    } = compiled.value;
    return ExternalCompileDwPresetResultSchema.parse({
      selection: selection.value,
      system,
      messages,
      webPrompt: `${web.value.system}\n\n${web.value.messages.at(-1).content}`,
      stats: { fixedCharacters, worldCharacters, segments, notes },
      ...(input.targetDocumentId
        ? { targetDocument: await reader.target(input.targetDocumentId) }
        : {})
    });
  }

  async function exportMemberGem(state, input) {
    const subagentId = input.memberId ?? input.subagentId;
    const snapshot = await state.agentTeams();
    const result = teamReads.getAgentTeamMember(snapshot, {
      ...input,
      subagentId
    });
    const team = snapshot.teams.find(({ id }) => id === result.team.id);
    const member = teamReads
      .teamMembers(team)
      .find(({ member }) => member.id === result.member.id).member;
    let system = member.systemPrompt;
    if (member.dwPreset) {
      const compiled = await compileDwPreset(state, {
        teamId: team.id,
        subagentId: member.id,
        mode: input.mode,
        task: "静态指令导出",
        world: Object.fromEntries(
          DW_PRESET_WORLD_INPUTS.map((key) => [
            key,
            "静态导出占位，不属于知识内容"
          ])
        ),
        dialogueMode: "system"
      });
      system = compiled.system;
    }
    const catalog = await listDwPresets(state);
    return gemBundle({
      system,
      member,
      team,
      version: catalog.versionHash,
      instructionLimit: input.instructionLimit
    });
  }
  async function exportGemBundle(state, input) {
    if ((input.route ?? "relay") === "relay")
      return exportMemberGem(state, input);
    const snapshot = await state.agentTeams();
    const teams = teamReads.selectTeams(snapshot, input);
    if (teams.length !== 1) throw invalid("导出主控Gem需要指定唯一teamId。");
    const team = teams[0];
    const members = teamReads
      .teamMembers(team)
      .filter(({ member }) => member.enabled);
    const systems = [];
    for (const { member } of members) {
      const exported = await exportMemberGem(state, {
        teamId: team.id,
        memberId: member.id,
        mode: input.mode,
        instructionLimit: 1
      });
      systems.push(
        `## ${member.name}\n职责：${member.description}\n${exported.knowledge.map((file) => file.content).join("\n")}`
      );
    }
    return gemBundle({
      route: "controller",
      team,
      system: systems.join("\n\n"),
      version: (await listDwPresets(state)).versionHash,
      instructionLimit: input.instructionLimit
    });
  }
  return { listDwPresets, compileDwPreset, exportMemberGem, exportGemBundle };
}

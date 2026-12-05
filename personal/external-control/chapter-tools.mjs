import { createHash, randomUUID } from "node:crypto";

export function createChapterTools({
  readLongIndex,
  readDocument,
  runCommand,
  assertLongEditorSaved,
  LongApplyOperationsResultSchema,
  ExternalControlError,
  compileDwPreset
}) {
  const invalid = (message) =>
    new ExternalControlError("external.invalid_input", message);
  function locate(index, chapterNo) {
    const ordered = [...index.plot.chapterCards].sort(
      (a, b) => a.narrativeOrder - b.narrativeOrder
    );
    const card =
      typeof chapterNo === "string"
        ? ordered.find((item) => item.id === chapterNo)
        : ordered[chapterNo - 1];
    const entry = index.chapters.find(
      (item) => item.chapterCardId === card?.id
    );
    if (!entry)
      throw invalid("找不到章节，请提供从1开始的章节序号或准确章卡ID。");
    const previous = index.chapters.find(
      (item) => item.chapterCardId === ordered[ordered.indexOf(card) - 1]?.id
    );
    return { card, entry, previous };
  }
  async function full(core, workId, documentId) {
    let offset = 0,
      revision,
      content = "";
    for (;;) {
      const page = await readDocument(core, {
        workId,
        documentId,
        offset,
        maxCharacters: 50000
      });
      revision ??= page.revision;
      if (page.revision !== revision)
        throw new ExternalControlError(
          "external.stale_revision",
          "分页读取期间文档变化，请重新读取。"
        );
      content += page.content;
      if (content.length > 10000000) throw invalid("章节文档超过1000万字符。");
      if (page.nextOffset === null || page.nextOffset === undefined)
        return { ...page, content, revision };
      if (page.nextOffset <= offset) throw invalid("文档分页没有前进。");
      offset = page.nextOffset;
    }
  }
  async function prepareChapterContext(state, input) {
    const { workId } = input;
    const opts = input.opts ?? {};
    const index = await readLongIndex(state.core, workId);
    const { card, entry, previous } = locate(index, input.chapterNo);
    let remaining = opts.maxCharacters ?? 60000;
    const documents = [],
      omitted = [];
    async function add(role, reference, tail) {
      if (
        !reference?.id ||
        documents.some((doc) => doc.documentId === reference.id)
      )
        return;
      if (remaining <= 0) {
        omitted.push({ role, documentId: reference.id, reason: "budget" });
        return;
      }
      const page = tail
        ? await full(state.core, workId, reference.id)
        : await readDocument(state.core, {
            workId,
            documentId: reference.id,
            maxCharacters: Math.min(remaining, 50000)
          });
      const value = tail
        ? [...page.content].slice(-tail).join("")
        : page.content;
      const content = value.slice(0, remaining);
      const truncated =
        content.length < value.length ||
        (!tail && page.nextOffset !== null && page.nextOffset !== undefined);
      documents.push({
        role,
        documentId: reference.id,
        title: page.title,
        revision: page.revision,
        content,
        truncated,
        totalCharacters: page.totalCharacters
      });
      remaining -= content.length;
      if (truncated)
        omitted.push({ role, documentId: reference.id, reason: "truncated" });
    }
    await add("chapterCard", entry.card);
    await add("body", entry.body);
    await add("handoff", entry.handoff);
    await add("characterState", entry.characterState);
    await add("foreshadowing", entry.foreshadowingChanges);
    if (previous) {
      await add("previousHandoff", previous.handoff);
      await add("previousCharacterState", previous.characterState);
      await add("previousTail", previous.body, opts.previousTailChars ?? 2000);
    }
    const cardText =
      JSON.stringify(card) +
      documents.find((doc) => doc.role === "chapterCard")?.content;
    const characters = index.characters.filter(
      (character) =>
        opts.characterIds?.includes(character.id) ||
        [character.name, ...(character.aliases ?? [])].some(
          (name) => name && cardText.includes(name)
        )
    );
    for (const character of characters) {
      const files = index.characterFiles.find(
        (item) => item.characterId === character.id
      );
      await add(`character:${character.id}:profile`, files?.coreProfile);
      await add(
        `character:${character.id}:relationships`,
        files?.relationships
      );
    }
    const rules = new Set(opts.ruleFileIds ?? []);
    for (const category of index.worldbuilding ?? []) {
      if (cardText.includes(category.title)) {
        if (category.overview?.id) rules.add(category.overview.id);
        if (category.file?.id) rules.add(category.file.id);
      }
      for (const item of category.items ?? [])
        if (item.title && cardText.includes(item.title) && item.file?.id)
          rules.add(item.file.id);
    }
    for (const id of rules) await add("rule", { id });
    const result = {
      workId,
      chapterNo: input.chapterNo,
      chapterCardId: card.id,
      title: card.title,
      documents,
      baseRevisions: Object.fromEntries(
        documents.map((doc) => [doc.documentId, doc.revision])
      ),
      omitted,
      usedCharacters: (opts.maxCharacters ?? 60000) - remaining,
      inferredCharacterIds: characters.map(({ id }) => id)
    };
    if (opts.presetMode) {
      result.preset = await compileDwPreset(state, {
        workId,
        teamId: opts.teamId,
        subagentId: opts.memberId,
        mode: opts.presetMode,
        task: `完成章节：${card.title}`,
        world: {
          rules: documents
            .filter((doc) => doc.role === "rule")
            .map((doc) => doc.content)
            .join("\n"),
          characters: documents
            .filter((doc) => doc.role.startsWith("character:"))
            .map((doc) => doc.content)
            .join("\n"),
          state: documents
            .filter((doc) => /Handoff|State/.test(doc.role))
            .map((doc) => doc.content)
            .join("\n"),
          previous:
            documents.find((doc) => doc.role === "previousTail")?.content ?? "",
          entries:
            documents.find((doc) => doc.role === "chapterCard")?.content ?? ""
        }
      });
      const budget = opts.maxCharacters ?? 60000;
      if (result.preset.webPrompt.length > budget)
        throw invalid(
          "编译后的预设超出总字数预算，请提高maxCharacters或减少引用材料。"
        );
      let room = budget - result.preset.webPrompt.length;
      for (const document of documents) {
        if (document.content.length > room) {
          document.content = document.content.slice(0, room);
          document.truncated = true;
          omitted.push({
            role: document.role,
            documentId: document.documentId,
            reason: "preset_budget"
          });
        }
        room -= document.content.length;
      }
      result.usedCharacters = budget - room;
    }
    return result;
  }
  function cleanBody(body) {
    let content = body.trim();
    while (content) {
      const previous = content;
      const fence = /^```(?:markdown|md|text)?\r?\n([\s\S]*)\r?\n```$/u.exec(
        content
      );
      if (fence && !/^\s*```/mu.test(fence[1])) content = fence[1].trim();
      if (content.startsWith("<推演>")) {
        const closing = content.indexOf("</推演>");
        if (closing < 0 || content.slice(4, closing).includes("<推演>"))
          throw invalid("正文带有未闭合或嵌套的推演标签。");
        content = content.slice(closing + "</推演>".length).trim();
      }
      if (content.startsWith("<交付>") && content.endsWith("</交付>"))
        content = content.slice(4, -5).trim();
      if (content === previous) break;
    }
    if (!content) throw invalid("正文不能为空。");
    return content;
  }
  async function commitChapter(state, input) {
    const index = await readLongIndex(state.core, input.workId);
    const { entry } = locate(index, input.chapterNo);
    const fields = {
      body: entry.body,
      handoff: entry.handoff,
      characterState: entry.characterState,
      foreshadowing: entry.foreshadowingChanges
    };
    const writes = Object.entries(input.documents)
      .filter(([, value]) => value !== undefined)
      .map(([role, content]) => {
        const id = fields[role]?.id;
        if (!id || !input.baseRevisions[id])
          throw invalid(
            `缺少 ${role} 的baseRevisions；请重新prepare_chapter_context。`
          );
        return {
          role,
          id,
          content: role === "body" ? cleanBody(content) : content
        };
      });
    await assertLongEditorSaved(
      state,
      input.workId,
      writes.map(({ id }) => id)
    );
    const pages = await Promise.all(
      writes.map(({ id }) => full(state.core, input.workId, id))
    );
    const revisions = () =>
      Object.fromEntries(writes.map(({ id }, i) => [id, pages[i].revision]));
    if (
      writes.some(({ id }, i) => pages[i].revision !== input.baseRevisions[id])
    )
      return { applied: false, conflict: true, baseRevisions: revisions() };
    const updatedAt = new Date().toISOString();
    const batch = {
      updatedAt,
      operations: [],
      documentWrites: writes.map(({ id, content }, i) => ({
        proposalId: `proposal_${randomUUID()}`,
        fileId: id,
        mode: "replace",
        content,
        updatedAt,
        reason: "外部智能体原子章节写入",
        expectedUpdatedAt: input.baseRevisions[id],
        expectedSha256: createHash("sha256")
          .update(pages[i].content)
          .digest("hex")
      }))
    };
    try {
      await runCommand(
        state,
        "long.applyOperations",
        {
          bookId: input.workId,
          batch,
          versionOrigin: {
            sessionId: `external-chapter:${input.workId}`,
            runId: randomUUID(),
            summary: "章节正文与状态原子写入"
          }
        },
        LongApplyOperationsResultSchema
      );
    } catch (error) {
      if (error.code !== "external.stale_revision") throw error;
      const latest = await Promise.all(
        writes.map(({ id }) =>
          readDocument(state.core, {
            workId: input.workId,
            documentId: id,
            maxCharacters: 1
          })
        )
      );
      return {
        applied: false,
        conflict: true,
        baseRevisions: Object.fromEntries(
          writes.map(({ id }, i) => [id, latest[i].revision])
        )
      };
    }
    state.broadcastChange({ domain: "work", resourceId: input.workId });
    const latest = await Promise.all(
      writes.map(({ id }) =>
        readDocument(state.core, {
          workId: input.workId,
          documentId: id,
          maxCharacters: 1
        })
      )
    );
    return {
      applied: true,
      workId: input.workId,
      writtenDocumentIds: writes.map(({ id }) => id),
      baseRevisions: Object.fromEntries(
        writes.map(({ id }, i) => [id, latest[i].revision])
      )
    };
  }
  return { prepareChapterContext, commitChapter };
}

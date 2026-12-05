import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createChapterTools } from "./chapter-tools.mjs";
import {
  contracts,
  compiler,
  workspaceSymbols,
  nativeRegion,
  loadNativeCore,
  ExternalControlError
} from "./native-test-support.mjs";

test("real Core chapter batch commits all outputs, preserves revisions, rejects stale data and races", async (t) => {
  const api = await loadNativeCore();
  const profile = await mkdtemp(join(tmpdir(), "dw-chapter-"));
  t.after(() => rm(profile, { recursive: true, force: true }));
  await mkdir(join(profile, "workspace"));
  const long = new api.LongWorkspaceService({ userDataPath: profile });
  const opened = await long.create(join(profile, "workspace"), {
    title: "章节原子写入合成测试",
    genre: "test"
  });
  const workId = opened.book.id;
  const entry = opened.book.workspaceIndex.chapters[0];
  assert.ok(entry, "new native book has a default chapter");
  let race = false;
  const core = async (command) => {
    if (race && command.type === "long.applyOperations") {
      race = false;
      await long.writeDocument({
        bookId: workId,
        fileId: entry.handoff.id,
        content: "RACED_HANDOFF"
      });
    }
    try {
      return await api.handleLongCoreCommand(long, command);
    } catch (error) {
      if (error.name !== "LongDocumentConflictError") throw error;
      return {
        status: "rejected",
        error: { code: "long.document_conflict", message: error.message }
      };
    }
  };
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
    ["readCore", "readDocument$1"]
  );
  const mutations = nativeRegion(
    "//#region src/extras/external-control/mutation-client.ts",
    "//#region src/extras/external-control/library-write-tools.ts",
    { ...contracts, ...compiler, ExternalControlError, randomUUID },
    ["runCommand"]
  );
  const tools = createChapterTools({
    readLongIndex: async () =>
      (await long.open({ bookId: workId })).book.workspaceIndex,
    readDocument: nativeReads.readDocument$1,
    runCommand: mutations.runCommand,
    assertLongEditorSaved: async () => {},
    LongApplyOperationsResultSchema: compiler.LongApplyOperationsResultSchema,
    ExternalControlError
  });
  const state = { core, command: core, broadcastChange() {} };
  const first = await tools.prepareChapterContext(state, {
    workId,
    chapterNo: 1
  });
  const written = await tools.commitChapter(state, {
    workId,
    chapterNo: 1,
    documents: {
      body: "<推演>不写入</推演><交付>正文😀</交付>",
      handoff: "交接",
      characterState: "状态",
      foreshadowing: "伏笔"
    },
    baseRevisions: first.baseRevisions
  });
  assert.equal(written.applied, true);
  assert.equal(
    (await long.readDocument({ bookId: workId, fileId: entry.body.id }))
      .content,
    "正文😀"
  );
  const conflict = await tools.commitChapter(state, {
    workId,
    chapterNo: 1,
    documents: { body: "不应写入", handoff: "不应写入" },
    baseRevisions: first.baseRevisions
  });
  assert.equal(conflict.conflict, true);
  assert.equal(
    (await long.readDocument({ bookId: workId, fileId: entry.handoff.id }))
      .content,
    "交接"
  );
  const current = await tools.prepareChapterContext(state, {
    workId,
    chapterNo: 1
  });
  race = true;
  const raced = await tools.commitChapter(state, {
    workId,
    chapterNo: 1,
    documents: { body: "批次正文不能先写", handoff: "旧交接" },
    baseRevisions: current.baseRevisions
  });
  assert.equal(raced.conflict, true);
  assert.equal(
    (await long.readDocument({ bookId: workId, fileId: entry.body.id }))
      .content,
    "正文😀"
  );
  assert.equal(
    (await long.readDocument({ bookId: workId, fileId: entry.handoff.id }))
      .content,
    "RACED_HANDOFF"
  );
  const budget = await tools.prepareChapterContext(state, {
    workId,
    chapterNo: 1,
    opts: { maxCharacters: 5 }
  });
  assert.ok(budget.usedCharacters <= 5);
  assert.ok(budget.omitted.length > 0);
});

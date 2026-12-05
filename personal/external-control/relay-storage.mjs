import { createHash, randomUUID } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

export const tokenHash = (token) =>
  createHash("sha256")
    .update(token ?? "")
    .digest("hex");

export function estimateTokens(value) {
  const chinese = [...value.matchAll(/\p{Script=Han}/gu)].length;
  return chinese + Math.ceil((value.length - chinese) / 4);
}

export class RelayStorage {
  constructor(directory) {
    this.directory = directory ? resolve(directory) : null;
    if (this.directory) mkdirSync(this.directory, { recursive: true });
  }
  path(...parts) {
    const file = resolve(this.directory, ...parts);
    if (!file.startsWith(this.directory + sep))
      throw new Error("Relay storage path escapes its directory");
    return file;
  }
  taskPath(kind, taskId, suffix = "") {
    if (!/^relay_[a-zA-Z0-9-]+$/.test(taskId))
      throw new Error("Invalid relay storage task id");
    return this.path(kind, taskId + suffix);
  }
  atomic(file, content) {
    mkdirSync(dirname(file), { recursive: true });
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temporary, content, {
        flag: "wx",
        mode: 0o600,
        flush: true
      });
      renameSync(temporary, file);
    } finally {
      if (existsSync(temporary)) rmSync(temporary);
    }
  }
  record(task) {
    // Prompts, previews, responses and plain claim tokens never enter the journal.
    const keys = [
      "taskId",
      "status",
      "createdAt",
      "createdMs",
      "claimedAt",
      "completedAt",
      "subagentId",
      "subagentName",
      "requiredFormat",
      "hasTools",
      "promptChars",
      "claimTokenHash",
      "leaseExpiresAt",
      "reason",
      "restartNoticePending",
      "savedAs"
    ];
    return Object.fromEntries(
      keys
        .filter((key) => task[key] !== undefined)
        .map((key) => [key, task[key]])
    );
  }
  append(task) {
    if (!this.directory) return;
    appendFileSync(
      this.path("journal.jsonl"),
      JSON.stringify(this.record(task)) + "\n",
      { mode: 0o600, flush: true }
    );
  }
  recover() {
    if (!this.directory || !existsSync(this.path("journal.jsonl"))) return [];
    const tasks = new Map();
    const source = readFileSync(this.path("journal.jsonl"), "utf8");
    const lines = source.split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].trim()) continue;
      let task;
      try {
        task = JSON.parse(lines[i]);
      } catch (error) {
        if (i === lines.length - 1) {
          this.atomic(
            this.path("journal.jsonl"),
            source.slice(0, source.lastIndexOf("\n") + 1)
          );
          break;
        }
        throw new Error(`Relay journal record ${i + 1} is corrupt`, {
          cause: error
        });
      }
      if (
        !/^relay_[a-zA-Z0-9-]+$/.test(task.taskId) ||
        ![
          "pending",
          "claimed",
          "completed",
          "cancelled",
          "interrupted"
        ].includes(task.status)
      )
        throw new Error(`Invalid relay journal record ${i + 1}`);
      tasks.set(task.taskId, task);
    }
    return [...tasks.values()];
  }
  compact(tasks) {
    if (this.directory)
      this.atomic(
        this.path("journal.jsonl"),
        tasks.map((task) => JSON.stringify(this.record(task))).join("\n") + "\n"
      );
  }
  saveParts(task, parts, expectedChars) {
    if (!this.directory) return;
    this.atomic(
      join(this.taskPath("parts", task.taskId), "submission.json"),
      JSON.stringify({ parts, expectedChars })
    );
  }
  loadParts(task) {
    if (!this.directory) return { parts: [], expectedChars: undefined };
    const file = join(this.taskPath("parts", task.taskId), "submission.json");
    return existsSync(file)
      ? JSON.parse(readFileSync(file, "utf8"))
      : { parts: [], expectedChars: undefined };
  }
  orphan(task, content) {
    if (!this.directory) return null;
    const file = this.taskPath("orphans", task.taskId, ".md");
    this.atomic(
      file,
      `# 迟到的子智能体结果\n\n任务：${task.taskId}\n成员：${task.subagentName ?? task.subagentId ?? "未知"}\n状态：${task.status}\n\n${content}`
    );
    return file;
  }
  removeTask(task) {
    if (!this.directory) return;
    // taskPath validates both the identifier and the resolved absolute boundary.
    rmSync(this.taskPath("parts", task.taskId), {
      force: true,
      recursive: true
    });
    rmSync(this.taskPath("orphans", task.taskId, ".md"), { force: true });
  }
}

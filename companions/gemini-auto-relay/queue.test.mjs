import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createQueue } from "./queue.mjs";
test("lease persistence, ownership, cancellation and durable attempted deduplication", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dw-auto-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let at = 1000;
  const options = {
    runtimeDir: dir,
    targetUrl: "https://gemini.google.com/app/test",
    now: () => at
  };
  let q = createQueue(options);
  const tasks = [
    { taskId: "one", status: "pending" },
    { taskId: "two", status: "pending" }
  ];
  q.update(tasks);
  const job = q.next("owner");
  const input = { ...job, owner: "owner" };
  assert.equal(q.next("other"), null);
  assert.equal(q.begin({ ...input, owner: "other" }), false);
  q = createQueue(options);
  q.update(tasks);
  assert.equal(q.next("other"), null);
  assert.equal(q.begin(input), true);
  assert.equal(q.release(input), false);
  q.update([{ taskId: "one", status: "claimed" }, tasks[1]]);
  assert.equal(q.sent(input), true);
  q = createQueue(options);
  q.update(tasks);
  assert.equal(q.next("other").taskId, "two");
  at += 30001;
  q.update([{ taskId: "two", status: "cancelled" }]);
  assert.equal(q.begin(input), false);
  q.update(tasks);
  const two = q.next("owner");
  assert.equal(two.taskId, "two");
  assert.equal(q.begin({ ...two, owner: "owner" }), true);
  q = createQueue(options);
  at += 30001;
  q.update(tasks);
  assert.equal(q.next("owner"), null);
  const disk = fs.readFileSync(path.join(dir, "jobs.json"), "utf8");
  assert.ok(!disk.includes(job.reservationToken));
  assert.ok(!disk.includes("webPrompt"));
});
test("unbegun release and expired lease may reserve again; changed status refuses begin", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dw-auto-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let at = 0;
  const q = createQueue({ runtimeDir: dir, targetUrl: "test", now: () => at });
  const pending = [{ taskId: "a", status: "pending" }];
  q.update(pending);
  let job = q.next("x");
  assert.equal(q.release({ ...job, owner: "x" }), true);
  job = q.next("x");
  at = 30001;
  assert.ok(q.next("y"));
  q.update([{ taskId: "a", status: "claimed" }]);
  assert.equal(q.begin({ ...job, owner: "x" }), false);
  q.update(pending);
  job = q.next("x");
  q.update([{ taskId: "a", status: "cancelled" }]);
  assert.equal(q.begin({ ...job, owner: "x" }), false);
});

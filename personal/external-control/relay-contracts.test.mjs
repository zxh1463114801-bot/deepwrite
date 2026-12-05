import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { createRelaySchemas } from "./relay-contracts.mjs";
import { patchRelayContracts, patchRelayMain } from "./apply-relay.mjs";
import { z, nativeTree } from "./native-test-support.mjs";

const schemas = createRelaySchemas(z);

test("relay inputs are strict and enforce contract boundaries", () => {
  const list = schemas.ExternalListSubagentRelayTasksInputSchema;
  assert.equal(list.parse({}).status, undefined);
  assert.equal(list.safeParse({ extra: true }).success, false);
  assert.equal(list.safeParse({ limit: 201 }).success, false);

  const claim = schemas.ExternalClaimSubagentRelayTaskInputSchema;
  assert.equal(claim.safeParse({ taskId: "  task-1  " }).success, true);
  assert.equal(claim.safeParse({ taskId: "x".repeat(121) }).success, false);
  assert.equal(claim.safeParse({ ignored: true }).success, false);

  const submit = schemas.ExternalSubmitSubagentRelayTaskInputSchema;
  assert.equal(submit.safeParse({ taskId: "t", content: "ok" }).success, true);
  assert.equal(submit.safeParse({ taskId: "t", extra: 1 }).success, false);
  assert.equal(
    submit.safeParse({ taskId: "t", toolCalls: [{ name: "f", arguments: {} }] })
      .success,
    true
  );
  assert.equal(
    submit.safeParse({
      taskId: "t",
      toolCalls: [{ name: "f", arguments: {}, extra: 1 }]
    }).success,
    false
  );
  assert.equal(submit.safeParse({ taskId: "t", partIndex: 20 }).success, false);
  assert.equal(
    submit.safeParse({ taskId: "t", contentChars: 400_001 }).success,
    false
  );
});

test("compiled contract patch adds three tools, strict schemas, and is idempotent", () => {
  const chunk = readFileSync(
    resolve(nativeTree, "out/main/chunks/external-control-CwGofQ1g.js"),
    "utf8"
  );
  const patched = patchRelayContracts(chunk);
  assert.equal(patched.includes("list_subagent_relay_tasks"), true);
  assert.equal(patched.includes("claim_subagent_relay_task"), true);
  assert.equal(patched.includes("submit_subagent_relay_task"), true);
  assert.equal(
    (
      patched.match(/name: "(?:list|claim|submit)_subagent_relay_tasks?"/gu) ??
      []
    ).length,
    3
  );
  assert.equal(patchRelayContracts(patched), patched);
});

test("compiled Main patch hooks dispatch, concurrent claim/submit, notifier, and shutdown", () => {
  const main = readFileSync(resolve(nativeTree, "out/main/index.js"), "utf8");
  const patched = patchRelayMain(main);
  assert.match(patched, /new SubagentRelayBroker/u);
  assert.match(patched, /subagentRelayBroker\.claim\(input\(\)\)/u);
  assert.match(patched, /subagentRelayBroker\.submit\(input\(\)\)/u);
  assert.match(
    patched,
    /"claim_subagent_relay_task", "submit_subagent_relay_task"/u
  );
  assert.match(patched, /notifySubagentRelayPending/u);
  assert.match(patched, /await subagentRelayBroker\.stop\(\)/u);
  assert.equal(patchRelayMain(patched), patched);
});

test("relay pending notices use the existing presenter in an active window and respect the notification preference", () => {
  const main = patchRelayMain(
    readFileSync(resolve(nativeTree, "out/main/index.js"), "utf8")
  );
  const start = main.indexOf("function createTaskNotifier(options) {");
  const end = main.indexOf("//#endregion", start);
  assert.ok(start >= 0 && end > start);
  const createTaskNotifier = new Function(
    `${main.slice(start, end)}\nreturn createTaskNotifier;`
  )();
  const notices = [];
  let enabled = true;
  const activate = () => undefined;
  const notifier = createTaskNotifier({
    present: (notice, action) => notices.push({ notice, action }),
    isEnabled: () => enabled,
    getWindow: () => ({ isVisible: () => true, isFocused: () => true }),
    onActivate: activate
  });
  notifier.notifySubagentRelayPending({
    message: "有 2 个子智能体任务等待接单。"
  });
  assert.deepEqual(notices, [
    {
      notice: {
        title: "子智能体任务等待接单",
        body: "有 2 个子智能体任务等待接单。"
      },
      action: activate
    }
  ]);
  enabled = false;
  notifier.notifySubagentRelayPending({
    message: "有 3 个子智能体任务等待接单。"
  });
  assert.equal(notices.length, 1);
});

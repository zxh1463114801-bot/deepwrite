import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  appendFileSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SubagentRelayBroker } from "./subagent-relay.mjs";
import { estimateTokens } from "./relay-storage.mjs";
import { patchRelayRuntime } from "./apply-relay.mjs";
import { nativeTree } from "./native-test-support.mjs";

function setup(t, env = {}) {
  const directory = mkdtempSync(join(tmpdir(), "dw-reliability-"));
  let now = Date.now();
  const notices = [];
  const options = {
    storageDirectory: directory,
    now: () => now,
    env,
    notify: (notice) => notices.push(notice)
  };
  const broker = new SubagentRelayBroker(options);
  t.after(async () => {
    await broker.stop();
    rmSync(directory, { recursive: true, force: true });
  });
  function task() {
    const res = { writeHead() {}, write() {}, end() {}, destroy() {} };
    const value = broker.createTask(
      {
        stream: false,
        messages: [
          {
            role: "system",
            content: "【当前子智能体：写手 / writer】 <推演> <交付>"
          },
          { role: "user", content: "PRIVATE-TASK-PREVIEW" }
        ]
      },
      res
    );
    broker.tasks.set(value.taskId, value);
    broker.storage.append(value);
    return value;
  }
  return {
    broker,
    task,
    directory,
    options,
    notices,
    advance: (ms) => {
      now += ms;
    }
  };
}

test("leases renew, expire, revoke stale tokens and retain received parts", (t) => {
  const f = setup(t, { DEEPWRITE_SUBAGENT_RELAY_LEASE_MS: "1000" });
  const task = f.task();
  const first = f.broker.claim().task;
  assert.equal(
    f.broker.submit({
      taskId: task.taskId,
      claimToken: first.claimToken,
      partIndex: 0,
      final: false,
      content: "<推演>秘密</推演>"
    }).accepted,
    true
  );
  f.advance(900);
  assert.equal(f.broker.renewLease(first).renewed, true);
  f.advance(900);
  assert.equal(f.broker.list().counts.claimed, 1);
  f.advance(101);
  assert.equal(f.broker.list().counts.pending, 1);
  assert.equal(f.broker.submit({ ...first, content: "wrong" }).accepted, false);
  const second = f.broker.claim().task;
  assert.notEqual(first.claimToken, second.claimToken);
  assert.deepEqual(second.receivedParts, [0]);
  assert.equal(
    f.broker.submissionStatus(second).receivedChars,
    "<推演>秘密</推演>".length
  );
  assert.throws(() => f.broker.renewLease(first), /claimToken/);
  assert.equal(
    f.notices.some((x) => x.message.includes("租约已过期")),
    true
  );
});

test("identical repeated parts are idempotent; conflicting parts do not corrupt durable data", (t) => {
  const f = setup(t);
  f.task();
  const claim = f.broker.claim().task;
  const part = {
    ...claim,
    partIndex: 0,
    final: false,
    content: "<推演>秘密</推演>"
  };
  assert.equal(f.broker.submit(part).accepted, true);
  assert.equal(f.broker.submit(part).duplicate, true);
  assert.equal(
    f.broker.submit({ ...part, content: "different" }).accepted,
    false
  );
  assert.deepEqual(f.broker.storage.loadParts(claim).parts, [part.content]);
  assert.equal(
    f.broker.submit({ ...claim, partIndex: 1, content: "<交付>成品</交付>" })
      .accepted,
    true
  );
});

test("restart journals metadata only and saves authenticated orphan output", (t) => {
  const f = setup(t);
  f.task();
  const claim = f.broker.claim().task;
  f.broker.submit({
    ...claim,
    partIndex: 0,
    final: false,
    content: "<推演>秘密</推演>"
  });
  const restarted = new SubagentRelayBroker(f.options);
  assert.equal(restarted.list({ status: "interrupted" }).tasks.length, 1);
  assert.equal(restarted.claim().found, false);
  assert.deepEqual(restarted.submissionStatus(claim).receivedParts, [0]);
  assert.equal(
    restarted.submit({
      ...claim,
      claimToken: "invalid",
      content: "should-not-save"
    }).accepted,
    false
  );
  const result = restarted.submit({
    ...claim,
    partIndex: 1,
    content: "<交付>迟到成品</交付>"
  });
  assert.equal(result.accepted, false);
  assert.match(
    readFileSync(result.savedAs, "utf8"),
    /秘密.*?<\/推演><交付>迟到成品/s
  );
  const journal = readFileSync(join(f.directory, "journal.jsonl"), "utf8");
  for (const secret of ["PRIVATE-TASK-PREVIEW", "秘密", claim.claimToken])
    assert.equal(journal.includes(secret), false);
  assert.equal(
    f.notices.some((x) => x.message.includes("因重启中断")),
    true
  );
});

test("precise tag diagnostics, optional closing repair and expiry retention", (t) => {
  const f = setup(t, { DEEPWRITE_SUBAGENT_RELAY_REPAIR_CLOSING_TAG: "1" });
  f.task();
  const claim = f.broker.claim().task;
  assert.match(
    f.broker.submit({ ...claim, content: "<推演>x</推演><交付>x<交付>" })
      .message,
    /出现了 2 次/
  );
  const content = "<推演>x</推演><交付>成品";
  assert.equal(
    f.broker.submit({ ...claim, content, contentChars: content.length })
      .repairedClosingTag,
    true
  );
  f.advance(86400001);
  assert.equal(f.broker.list({ status: "all" }).tasks.length, 0);
});

test("member identity patch uses actual runtime identity and is idempotent", () => {
  const source = readFileSync(
    join(nativeTree, "out/main/chunks/src-LuL8I9Sf.js"),
    "utf8"
  );
  const patched = patchRelayRuntime(source);
  assert.match(
    patched,
    /当前子智能体：\$\{base.name\} \/ \$\{base.subagentId\}/
  );
  assert.equal(patchRelayRuntime(patched), patched);
});

test("Chinese token estimation does not divide Han text by four", () => {
  assert.equal(estimateTokens("中文测试"), 4);
  assert.equal(estimateTokens("abcd"), 1);
  assert.equal(estimateTokens("中文abcd"), 3);
});

test("partial journal tails recover while corrupt complete records disable only the relay", async (t) => {
  const f = setup(t);
  f.task();
  appendFileSync(join(f.directory, "journal.jsonl"), '{"interrupted_tail":');
  const recovered = new SubagentRelayBroker(f.options);
  assert.equal(recovered.list({ status: "all" }).counts.interrupted, 1);
  assert.ok(
    readFileSync(join(f.directory, "journal.jsonl"), "utf8").endsWith("\n")
  );
  writeFileSync(
    join(f.directory, "journal.jsonl"),
    "invalid-complete-record\n"
  );
  const broken = new SubagentRelayBroker({
    ...f.options,
    env: { DEEPWRITE_SUBAGENT_RELAY: "1" }
  });
  assert.equal((await broken.start()).listening, false);
  assert.match(broken.list().relay.error, /持久化存储不可用/);
  assert.equal(
    readFileSync(join(f.directory, "journal.jsonl"), "utf8"),
    "invalid-complete-record\n"
  );
});

test("static hash acknowledgement omits only matching system instructions", (t) => {
  const f = setup(t);
  const task = f.task();
  const first = f.broker.claim().task;
  assert.equal(first.staticStale, true);
  const matching = f.broker.claim({
    ...first,
    staticHash: task.staticHash
  }).task;
  assert.equal(matching.staticStale, false);
  assert.equal(matching.webPrompt.includes("【系统角色与规则】"), false);
  assert.equal(matching.webPrompt.includes("PRIVATE-TASK-PREVIEW"), true);
});

test("tool history is incremental only after exact prior reply and explicit conversation acknowledgement", (t) => {
  const f = setup(t);
  const previous = f.task();
  const messages = globalThis.structuredClone(previous.messages);
  const claim = f.broker.claim().task;
  f.broker.submit({ ...claim, content: "<推演>判断</推演><交付>结果</交付>" });
  const body = {
    messages: [
      ...messages,
      { role: "assistant", content: "<推演>判断</推演><交付>结果</交付>" },
      { role: "user", content: "下一步" }
    ]
  };
  const next = f.broker.createTask(body, { destroy() {} });
  f.broker.tasks.set(next.taskId, next);
  const full = f.broker.claim().task;
  assert.equal(full.continuesTaskId, previous.taskId);
  assert.match(full.webPrompt, /PRIVATE-TASK-PREVIEW/);
  const delta = f.broker.claim({
    ...full,
    continuesTaskId: previous.taskId
  }).task;
  assert.equal(delta.webPrompt.includes("PRIVATE-TASK-PREVIEW"), false);
  assert.match(delta.webPrompt, /下一步/);
  assert.equal(
    f.broker.createTask(
      {
        messages: [
          ...messages,
          { role: "assistant", content: "different" },
          { role: "user", content: "下一步" }
        ]
      },
      {}
    ).continuesTaskId,
    undefined
  );
});

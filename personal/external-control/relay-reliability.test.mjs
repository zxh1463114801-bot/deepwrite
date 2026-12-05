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

test("the saved last part can finalize without duplicating content and still validates the whole response", (t) => {
  const f = setup(t);
  const task = f.task();
  let delivered;
  f.broker.deliver = (_task, content) => {
    delivered = content;
  };
  const claim = f.broker.claim().task;
  const first = {
    ...claim,
    partIndex: 0,
    final: false,
    content: "<推演>判断</推演>"
  };
  const last = {
    ...claim,
    partIndex: 1,
    final: false,
    content: "<交付>正文😀</交付>"
  };
  const content = first.content + last.content;
  assert.equal(f.broker.submit(first).accepted, true);
  assert.equal(f.broker.submit(last).accepted, true);
  assert.equal(f.broker.submit({ ...first, final: true }).accepted, false);
  assert.equal(
    f.broker.submit({
      ...last,
      final: true,
      contentChars: content.length + 1
    }).accepted,
    false
  );
  assert.equal(task.status, "claimed");
  assert.deepEqual(f.broker.storage.loadParts(claim).parts, [
    first.content,
    last.content
  ]);
  const result = f.broker.submit({
    ...last,
    final: true,
    contentChars: content.length
  });
  assert.equal(result.accepted, true);
  assert.equal(result.status, "completed");
  assert.equal(result.deliveredChars, content.length);
  assert.equal(delivered, content);
  assert.equal(f.broker.submit({ ...last, final: true }).accepted, false);
});

test("a saved incomplete final part cannot bypass tag validation", (t) => {
  const f = setup(t);
  const task = f.task();
  const claim = f.broker.claim().task;
  const part = {
    ...claim,
    partIndex: 0,
    final: false,
    content: "<推演>判断</推演><交付>未闭合"
  };
  assert.equal(f.broker.submit(part).accepted, true);
  const result = f.broker.submit({ ...part, final: true });
  assert.equal(result.accepted, false);
  assert.match(result.message, /缺少 <\/交付>/);
  assert.equal(task.status, "claimed");
});

test("accepted parts and identical retries renew leases without changing the request deadline", (t) => {
  const f = setup(t, { DEEPWRITE_SUBAGENT_RELAY_LEASE_MS: "1000" });
  const task = f.task();
  const deadline = { synthetic: "original request deadline" };
  task.deadline = deadline;
  const claim = f.broker.claim().task;
  const part = {
    ...claim,
    partIndex: 0,
    final: false,
    content: "<推演>判断</推演>"
  };
  f.advance(900);
  assert.equal(f.broker.submit(part).accepted, true);
  const leaseAfterPart = Date.parse(task.leaseExpiresAt);
  assert.equal(leaseAfterPart, Date.parse(claim.leaseExpiresAt) + 900);
  f.advance(900);
  assert.equal(f.broker.submit(part).duplicate, true);
  assert.equal(Date.parse(task.leaseExpiresAt), leaseAfterPart + 900);
  const leaseAfterRetry = task.leaseExpiresAt;
  f.advance(500);
  for (const invalid of [
    { ...part, content: "conflict" },
    { ...part, claimToken: "invalid" },
    { ...part, partIndex: 2 },
    { ...part, final: true }
  ])
    assert.equal(f.broker.submit(invalid).accepted, false);
  assert.equal(task.leaseExpiresAt, leaseAfterRetry);
  assert.equal(task.deadline, deadline);
  f.advance(501);
  assert.equal(f.broker.list().counts.pending, 1);
});

test("graceful shutdown persists restart interruption, preserves orphan recovery and notifies only once", async (t) => {
  const f = setup(t);
  const task = f.task();
  const claim = f.broker.claim().task;
  f.broker.submit({
    ...claim,
    partIndex: 0,
    final: false,
    content: "<推演>判断</推演>"
  });
  const cancelled = f.task();
  f.broker.terminal(cancelled, "cancelled");
  await f.broker.stop();
  assert.equal(task.status, "interrupted");
  assert.equal(task.reason, "restart");
  assert.equal(cancelled.status, "cancelled");
  const beforeNotices = f.notices.length;
  const restarted = new SubagentRelayBroker(f.options);
  assert.equal(restarted.list().counts.interrupted, 1);
  assert.deepEqual(restarted.submissionStatus(claim).receivedParts, [0]);
  assert.equal(
    f.notices
      .slice(beforeNotices)
      .filter((x) => x.message.includes("因重启中断")).length,
    1
  );
  const result = restarted.submit({
    ...claim,
    partIndex: 1,
    content: "<交付>迟到正文</交付>"
  });
  assert.equal(result.accepted, false);
  assert.match(readFileSync(result.savedAs, "utf8"), /判断.*迟到正文/s);
  const afterNotices = f.notices.length;
  new SubagentRelayBroker(f.options);
  assert.equal(f.notices.length, afterNotices);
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
    continuesTaskId: previous.taskId,
    staticHash: next.staticHash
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

test("continuation with missing or stale static acknowledgement falls back to full rules and history", (t) => {
  const f = setup(t);
  const previous = f.task();
  const messages = globalThis.structuredClone(previous.messages);
  const claim = f.broker.claim().task;
  const content = "<推演>判断</推演><交付>结果</交付>";
  f.broker.submit({ ...claim, content });
  const next = f.broker.createTask(
    {
      messages: [
        ...messages,
        { role: "assistant", content },
        { role: "user", content: "下一步" }
      ]
    },
    { destroy() {} }
  );
  f.broker.tasks.set(next.taskId, next);
  const nextClaim = f.broker.claim().task;
  for (const hash of [undefined, "stale-static-hash"]) {
    const fallback = f.broker.claim({
      ...nextClaim,
      continuesTaskId: previous.taskId,
      staticHash: hash
    }).task;
    assert.equal(fallback.staticStale, true);
    assert.match(fallback.webPrompt, /【系统角色与规则】/);
    assert.match(fallback.webPrompt, /当前子智能体：写手/);
    assert.match(fallback.webPrompt, /PRIVATE-TASK-PREVIEW/);
    assert.match(fallback.webPrompt, /下一步/);
  }
});

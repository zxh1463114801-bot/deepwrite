import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import { Buffer } from "node:buffer";
import { performance } from "node:perf_hooks";
import { setTimeout } from "node:timers";
import { SubagentRelayBroker } from "./subagent-relay.mjs";

const { AbortController, fetch } = globalThis;

async function setup(extraEnv = {}, heartbeatMs = 20) {
  const broker = new SubagentRelayBroker({
    env: {
      DEEPWRITE_SUBAGENT_RELAY: "1",
      DEEPWRITE_SUBAGENT_RELAY_PORT: "0",
      ...extraEnv
    },
    heartbeatMs
  });
  await broker.start();
  const base = `http://127.0.0.1:${broker.port}`;
  const headers = {
    Authorization: "Bearer dw-local-relay",
    Host: `127.0.0.1:${broker.port}`
  };
  return { broker, base, headers, close: () => broker.stop() };
}
async function waitFor(predicate) {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("timed out waiting for relay state");
}
const messages = (task = "write") => [
  {
    role: "system",
    content: "[当前子智能体：星光执笔 / agent-7]\n请输出 <推演> 和 <交付>"
  },
  { role: "user", content: task }
];
const completion = (headers, body, signal) =>
  fetch(
    `http://127.0.0.1:${headers.Host.split(":").at(-1)}/v1/chat/completions`,
    {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal
    }
  );

test("disabled by default and models aliases return the configured model", async (t) => {
  const off = new SubagentRelayBroker({ env: {} });
  assert.equal((await off.start()).listening, false);
  const ctx = await setup();
  t.after(ctx.close);
  for (const path of ["/models", "/v1/models"]) {
    const r = await fetch(ctx.base + path, { headers: ctx.headers });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).data[0].id, "gemini-web-relay");
  }
});

test("connection probes return immediately without entering the queue", async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  for (const [stream, field, instruction] of [
    [true, "max_tokens", "You are a connection test. Reply with OK only."],
    [
      false,
      "max_completion_tokens",
      "You are a connection test. Reply with OK only."
    ],
    [true, "max_completion_tokens", "A changed connection-test instruction."],
    [false, "max_tokens", "A changed connection-test instruction."]
  ]) {
    const started = performance.now();
    const r = await completion(ctx.headers, {
      model: "gemini-web-relay",
      stream,
      [field]: 8,
      messages: [
        {
          role: "developer",
          content: instruction
        },
        { role: "user", content: [{ type: "text", text: "OK" }] }
      ]
    });
    const result = stream ? await r.text() : JSON.stringify(await r.json());
    const elapsed = performance.now() - started;
    assert.ok(elapsed < 50, `Probe ${stream}/${field} took ${elapsed}ms`);
    assert.match(result, /OK/);
  }
  assert.equal(ctx.broker.counts().pending, 0);
});

test("stream request queues, FIFO claim returns prompt, and preserves unicode and tags", async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  const responseP = completion(ctx.headers, {
    model: "gemini-web-relay",
    stream: true,
    messages: messages("写长篇 🌟")
  });
  const response = await responseP;
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(ctx.broker.list().counts.pending, 1);
  const claimed = ctx.broker.claim();
  assert.equal(claimed.found, true);
  assert.match(claimed.task.webPrompt, /写长篇 🌟/);
  const content = `<推演>甲${"星光😀".repeat(800)}</推演>\n<交付>最终正文。</交付>`;
  assert.equal(
    ctx.broker.submit({
      taskId: claimed.task.taskId,
      claimToken: claimed.task.claimToken,
      content
    }).accepted,
    true
  );
  const raw = await response.text();
  assert.match(raw, /: keep-alive\n\n/u);
  const pieces = [...raw.matchAll(/^data: (.+)$/gm)]
    .map((x) => x[1])
    .filter((x) => x !== "[DONE]")
    .map((x) => JSON.parse(x));
  const reconstructed = pieces
    .flatMap((x) =>
      x.choices[0].delta.content ? [x.choices[0].delta.content] : []
    )
    .join("");
  assert.equal(reconstructed, content);
  for (const piece of pieces) {
    const delta = piece.choices[0].delta.content ?? "";
    assert.equal(/[\uD800-\uDBFF]$/u.test(delta), false);
    assert.equal(/^[\uDC00-\uDFFF]/u.test(delta), false);
  }
});

test("claim leasing, reclaim, tag/length/segment retries are atomic", async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  const pending = completion(ctx.headers, {
    stream: false,
    messages: messages()
  });
  await waitFor(() => ctx.broker.list().tasks.length > 0);
  const taskId = ctx.broker.list().tasks[0].taskId,
    first = ctx.broker.claim();
  assert.equal(ctx.broker.claim().found, false);
  assert.equal(
    ctx.broker.claim({ taskId, claimToken: first.task.claimToken }).found,
    true
  );
  const forced = ctx.broker.claim({ taskId, reclaimClaimed: true });
  assert.equal(
    ctx.broker.submit({
      taskId,
      claimToken: first.task.claimToken,
      content: "bad"
    }).accepted,
    false
  );
  const base = { taskId, claimToken: forced.task.claimToken };
  assert.equal(
    ctx.broker.submit({ ...base, content: "no tags" }).accepted,
    false
  );
  assert.equal(
    ctx.broker.submit({
      ...base,
      content: "<推演>x</推演><交付>y</交付>",
      contentChars: 999
    }).accepted,
    false
  );
  assert.equal(
    ctx.broker.submit({
      ...base,
      partIndex: 1,
      final: false,
      content: "orphan"
    }).accepted,
    false
  );
  assert.equal(
    ctx.broker.submit({
      ...base,
      partIndex: 0,
      final: false,
      content: "<推演>x</推演>"
    }).accepted,
    true
  );
  assert.equal(
    ctx.broker.submit({
      ...base,
      partIndex: 1,
      final: false,
      content: "<交付>y</交付>"
    }).accepted,
    true
  );
  assert.equal(
    ctx.broker.submit({ ...base, partIndex: 2, content: "z", contentChars: 31 })
      .accepted,
    false
  );
  assert.equal(
    ctx.broker.submit({ ...base, partIndex: 2, content: "z", contentChars: 29 })
      .accepted,
    false
  );
  const result = ctx.broker.submit({
    ...base,
    partIndex: 2,
    content: "z",
    contentChars: "<推演>x</推演><交付>y</交付>z".length
  });
  assert.equal(result.accepted, true);
  await pending;
});

test("host, origin, and bearer protections reject requests without CORS", async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  for (const headers of [
    {},
    { ...ctx.headers, Origin: "http://evil.test" },
    { ...ctx.headers, Authorization: "Bearer bad" },
    { ...ctx.headers, Host: "evil.test" }
  ]) {
    const r = await new Promise((resolve, reject) => {
      const req = http.get(ctx.base + "/models", { headers }, resolve);
      req.on("error", reject);
    });
    r.resume();
    assert.ok(r.statusCode >= 400);
    assert.equal(r.headers["access-control-allow-origin"], undefined);
  }
});

test("tool calls stream, nonstream output works, abort cancels, summaries cap at 50", async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  const toolWait = completion(ctx.headers, {
    stream: true,
    tools: [{ type: "function", function: { name: "lookup", parameters: {} } }],
    messages: [{ role: "user", content: "Use lookup" }]
  });
  await waitFor(() => ctx.broker.counts().pending === 1);
  const toolTask = ctx.broker.claim().task;
  ctx.broker.submit({
    taskId: toolTask.taskId,
    claimToken: toolTask.claimToken,
    toolCalls: [{ name: "lookup", arguments: { q: "hi" } }]
  });
  assert.match(await (await toolWait).text(), /tool_calls/);
  const controller = new AbortController(),
    aborted = completion(
      ctx.headers,
      { stream: false, messages: messages() },
      controller.signal
    ).catch(() => {});
  await waitFor(() => ctx.broker.counts().pending === 1);
  const item = ctx.broker.list().tasks.find((x) => x.status === "pending");
  controller.abort();
  await aborted;
  await waitFor(() => ctx.broker.counts().cancelled === 1);
  assert.equal(
    ctx.broker
      .list({ status: "cancelled" })
      .tasks.some((x) => x.taskId === item.taskId),
    true
  );
  assert.equal(
    ctx.broker.submit({ taskId: item.taskId, content: "late" }).accepted,
    false
  );
});

test("errors, limits, notices, retention, and restart clean resources", async (t) => {
  const notices = [];
  let now = Date.now();
  const broker = new SubagentRelayBroker({
    env: {
      DEEPWRITE_SUBAGENT_RELAY: "1",
      DEEPWRITE_SUBAGENT_RELAY_PORT: "0",
      DEEPWRITE_SUBAGENT_RELAY_PENDING_WARN_MS: "15"
    },
    notify: (x) => notices.push(x),
    now: () => now,
    heartbeatMs: 5
  });
  await broker.start();
  t.after(() => broker.stop());
  let headers = {
    Authorization: "Bearer dw-local-relay",
    Host: `127.0.0.1:${broker.port}`
  };
  for (const stream of [false, true]) {
    const pending = completion(headers, {
      stream,
      messages: [{ role: "user", content: "synthetic" }]
    });
    await waitFor(() => broker.counts().pending === 1);
    const task = broker.list().tasks[0];
    now += 2000;
    assert.equal(broker.list().oldestPendingAgeSec, 2);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(
      broker.submit({ taskId: task.taskId, error: "synthetic error" }).accepted,
      true
    );
    const response = await pending;
    assert.equal(response.status, stream ? 200 : 500);
    assert.match(await response.text(), /subagent_relay_failed/);
  }
  assert.ok(notices.some((x) => x.warning));
  assert.ok(notices.some((x) => !x.warning && x.pending === 1));
  const oversized = await new Promise((resolve, reject) => {
    const req = http.request(
      `http://127.0.0.1:${broker.port}/chat/completions`,
      {
        method: "POST",
        headers: { ...headers, "Content-Length": 16 * 1024 * 1024 + 1 }
      },
      resolve
    );
    req.on("error", reject);
    req.end();
  });
  assert.equal(oversized.statusCode, 413);
  oversized.resume();
  for (let i = 0; i < 205; i++) {
    const fake = broker.createTask(
      { messages: [{ role: "user", content: "secret-body" }] },
      {}
    );
    broker.tasks.set(fake.taskId, fake);
    broker.terminal(fake, "completed");
  }
  assert.equal(broker.counts().completed, 200);
  assert.ok(
    [...broker.tasks.values()].every(
      (x) => !x.messages && !x.webPrompt && !x.res
    )
  );
  await broker.stop();
  assert.equal(broker.list().relay.listening, false);
  await broker.start();
  assert.equal(broker.list().relay.listening, true);
});

test("port conflicts degrade without throwing", async (t) => {
  const first = await setup();
  t.after(first.close);
  const second = new SubagentRelayBroker({
    env: {
      DEEPWRITE_SUBAGENT_RELAY: "1",
      DEEPWRITE_SUBAGENT_RELAY_PORT: String(first.broker.port)
    }
  });
  t.after(() => second.stop());
  const relay = await second.start();
  assert.equal(relay.listening, false);
  assert.match(relay.error, /EADDRINUSE/);
});

test("shutdown destroys every pending response and clears task resources", async () => {
  const ctx = await setup();
  const requests = [false, true].map(async (stream) => {
    try {
      const response = await completion(ctx.headers, {
        stream,
        messages: messages()
      });
      await response.text();
      return false;
    } catch {
      return true;
    }
  });
  await waitFor(() => ctx.broker.counts().pending === 2);
  const tasks = [...ctx.broker.tasks.values()];
  const responses = tasks.map((task) => task.res);
  await ctx.close();
  assert.deepEqual(await Promise.all(requests), [true, true]);
  assert.ok(responses.every((res) => res.destroyed));
  assert.ok(
    tasks.every(
      (task) =>
        task.status === "interrupted" &&
        task.reason === "restart" &&
        !task.res &&
        !task.cleanup &&
        !task.heartbeat &&
        !task.deadline &&
        !task.warning
    )
  );
  assert.equal(ctx.broker.sockets.size, 0);
});

test("retention uses terminal order instead of request creation order", () => {
  const broker = new SubagentRelayBroker({ env: {} });
  const first = broker.createTask({ messages: [] }, {});
  broker.tasks.set(first.taskId, first);
  const completed = [];
  for (let i = 0; i < 200; i++) {
    const task = broker.createTask({ messages: [] }, {});
    broker.tasks.set(task.taskId, task);
    broker.terminal(task, "completed");
    completed.push(task.taskId);
  }
  broker.terminal(first, "cancelled");
  assert.equal(broker.tasks.size, 200);
  assert.equal(broker.tasks.has(completed[0]), false);
  assert.equal(broker.tasks.has(first.taskId), true);
  const completedAt = first.completedAt;
  broker.terminal(first, "completed");
  assert.equal(first.status, "cancelled");
  assert.equal(first.completedAt, completedAt);
});

test("chunked oversized body returns a readable OpenAI 413 response", async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  const result = await new Promise((resolve, reject) => {
    const req = http.request(
      ctx.base + "/chat/completions",
      { method: "POST", headers: ctx.headers },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () =>
          resolve({ status: res.statusCode, body: JSON.parse(body) })
        );
        res.on("error", reject);
      }
    );
    req.on("error", reject);
    for (let i = 0; i < 17; i++) req.write(Buffer.alloc(1024 * 1024, "x"));
    req.end();
  });
  assert.equal(result.status, 413);
  assert.equal(result.body.error.type, "invalid_request_error");
  assert.equal(ctx.broker.tasks.size, 0);
});

test("FIFO, token-only resume, and complete structured prompt history", async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  const body = {
    stream: false,
    messages: [
      {
        role: "developer",
        content: [
          { type: "text", text: "[Current subagent: Writer / writer-1]" }
        ]
      },
      { role: "user", content: "Always use <推演> and <交付>" },
      {
        role: "assistant",
        content: "Example",
        tool_calls: [
          { id: "example-call", function: { name: "lookup", arguments: "{}" } }
        ]
      },
      { role: "tool", content: "Lookup example" },
      {
        role: "user",
        content: [{ type: "text", text: "【本份侧重】角色\nFinal task" }]
      }
    ],
    tools: [{ type: "function", function: { name: "lookup", parameters: {} } }]
  };
  const first = completion(ctx.headers, body);
  await waitFor(() => ctx.broker.counts().pending === 1);
  const firstId = ctx.broker.list().tasks[0].taskId;
  const second = completion(ctx.headers, {
    stream: false,
    messages: [{ role: "user", content: "second" }]
  });
  await waitFor(() => ctx.broker.counts().pending === 2);
  const one = ctx.broker.claim({ includeMessages: true }).task;
  assert.equal(one.taskId, firstId);
  assert.equal(one.subagentId, "writer-1");
  assert.equal(one.drawVariant, "角色");
  assert.equal(one.requiredFormat, "dw_preset_tags");
  assert.deepEqual(one.messages, body.messages);
  assert.deepEqual(one.tools, body.tools);
  for (const expected of [
    "【系统角色与规则】",
    "【上下文与历史消息】",
    "example-call",
    "Lookup example",
    "【本轮子智能体任务】",
    "【可用工具定义】",
    "【回传指令】"
  ])
    assert.ok(one.webPrompt.includes(expected));
  one.messages[0].content = "changed";
  assert.notEqual(ctx.broker.tasks.get(firstId).messages[0].content, "changed");
  const two = ctx.broker.claim().task;
  assert.notEqual(two.taskId, firstId);
  assert.equal(
    ctx.broker.claim({ claimToken: one.claimToken }).task.taskId,
    firstId
  );
  assert.equal(ctx.broker.claim({ claimToken: "wrong" }).found, false);
  ctx.broker.submit({
    taskId: firstId,
    claimToken: one.claimToken,
    content: "```xml\n<推演>x</推演>\n<交付>text</交付>\n```"
  });
  ctx.broker.submit({
    taskId: two.taskId,
    claimToken: two.claimToken,
    content: "second result"
  });
  assert.equal(
    (await (await first).json()).choices[0].message.content,
    "<推演>x</推演>\n<交付>text</交付>"
  );
  assert.equal(
    (await (await second).json()).choices[0].message.content,
    "second result"
  );
});

test("stream abort and timeout clear heartbeat, deadline, and response references", async (t) => {
  const ctx = await setup({ DEEPWRITE_SUBAGENT_RELAY_TIMEOUT_MS: "150" }, 5);
  t.after(ctx.close);
  const controller = new AbortController();
  const response = await completion(
    ctx.headers,
    { messages: messages() },
    controller.signal
  );
  const aborted = [...ctx.broker.tasks.values()][0];
  controller.abort();
  await response.text().catch(() => {});
  await waitFor(() => aborted.status === "cancelled");
  assert.ok(
    !aborted.res && !aborted.heartbeat && !aborted.deadline && !aborted.cleanup
  );
  const timeoutResponse = await completion(ctx.headers, {
    messages: messages()
  });
  const timedOut = [...ctx.broker.tasks.values()].find(
    (task) => task.status === "pending"
  );
  assert.match(await timeoutResponse.text(), /subagent_relay_failed/);
  assert.equal(timedOut.status, "cancelled");
  assert.ok(!timedOut.res && !timedOut.heartbeat && !timedOut.deadline);
});

test("nonstream tool output validates available tools and completion is idempotent", async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  const pending = completion(ctx.headers, {
    stream: false,
    tools: [{ type: "function", function: { name: "lookup", parameters: {} } }],
    messages: [{ role: "user", content: "lookup" }]
  });
  await waitFor(() => ctx.broker.counts().pending === 1);
  const taskId = ctx.broker.list().tasks[0].taskId;
  assert.throws(
    () =>
      ctx.broker.submit({
        taskId,
        toolCalls: [{ name: "unknown", arguments: {} }]
      }),
    { code: "external.invalid_input" }
  );
  assert.equal(
    ctx.broker.submit({
      taskId,
      toolCalls: [{ id: "call-1", name: "lookup", arguments: { q: "星光" } }]
    }).accepted,
    true
  );
  const result = await (await pending).json();
  assert.equal(result.choices[0].finish_reason, "tool_calls");
  assert.equal(result.choices[0].message.content, null);
  assert.deepEqual(result.choices[0].message.tool_calls, [
    {
      id: "call-1",
      type: "function",
      function: { name: "lookup", arguments: '{"q":"星光"}' }
    }
  ]);
  assert.equal(
    result.usage.total_tokens,
    result.usage.prompt_tokens + result.usage.completion_tokens
  );
  assert.equal(
    ctx.broker.submit({ taskId, content: "duplicate" }).accepted,
    false
  );
  assert.equal(ctx.broker.claim({ taskId }).found, false);
});

test("custom authentication and health aliases never reveal task contents", async (t) => {
  const ctx = await setup({ DEEPWRITE_SUBAGENT_RELAY_KEY: "synthetic-key" });
  t.after(ctx.close);
  assert.equal(
    (await fetch(ctx.base + "/v1/models", { headers: ctx.headers })).status,
    401
  );
  const auth = { ...ctx.headers, Authorization: "Bearer synthetic-key" };
  assert.equal(
    (await fetch(ctx.base + "/models", { headers: auth })).status,
    200
  );
  for (const path of ["/health", "/v1/health"]) {
    const result = await fetch(ctx.base + path);
    assert.deepEqual(await result.json(), { ok: true, pending: 0, claimed: 0 });
  }
  assert.match(ctx.broker.relay().nonStreamingWarning, /headersTimeout/);
});

test("invalid models and malformed tool definitions are rejected before registration", async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  for (const input of [
    { model: 7 },
    { model: " " },
    { tools: [null] },
    { tools: [{ type: "function", function: {} }] }
  ]) {
    const response = await completion(ctx.headers, {
      messages: [{ role: "user", content: "synthetic" }],
      ...input
    });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.type, "invalid_request_error");
  }
  assert.equal(ctx.broker.tasks.size, 0);
});

test("unprefixed completion preserves multiple independent Markdown fences", async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  const pending = fetch(ctx.base + "/chat/completions", {
    method: "POST",
    headers: ctx.headers,
    body: JSON.stringify({
      stream: false,
      messages: [{ role: "user", content: "synthetic" }]
    })
  });
  await waitFor(() => ctx.broker.counts().pending === 1);
  const task = ctx.broker.claim().task;
  const content =
    "```text\n第一块\n```\n保留此处正文\n```xml\n<推演>合成</推演><交付>第二块</交付>\n```";
  assert.equal(
    ctx.broker.submit({
      taskId: task.taskId,
      claimToken: task.claimToken,
      content
    }).accepted,
    true
  );
  assert.equal(
    (await (await pending).json()).choices[0].message.content,
    content
  );
});

test("segment and aggregate size limits reject overflow without ending HTTP, then deliver 400000 characters", async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  const pending = completion(ctx.headers, {
    stream: false,
    messages: [{ role: "user", content: "synthetic long reply" }]
  });
  await waitFor(() => ctx.broker.counts().pending === 1);
  const claimed = ctx.broker.claim().task;
  const base = { taskId: claimed.taskId, claimToken: claimed.claimToken };
  assert.throws(
    () => ctx.broker.submit({ ...base, content: "x".repeat(60001) }),
    { code: "external.invalid_input" }
  );
  assert.throws(() => ctx.broker.submit(base), {
    code: "external.invalid_input"
  });
  const segments = [
    ...Array(5).fill("x".repeat(60000)),
    "y".repeat(50000),
    "z".repeat(49999)
  ];
  for (const [partIndex, content] of segments.entries()) {
    assert.equal(
      ctx.broker.submit({ ...base, partIndex, content, final: false }).accepted,
      true
    );
  }
  assert.throws(
    () => ctx.broker.submit({ ...base, partIndex: 7, content: "xx" }),
    { code: "external.invalid_input" }
  );
  assert.equal(ctx.broker.tasks.get(base.taskId).res.writableEnded, false);
  assert.equal(
    ctx.broker.submit({
      ...base,
      partIndex: 7,
      content: "x",
      contentChars: 400000
    }).accepted,
    true
  );
  const content = (await (await pending).json()).choices[0].message.content;
  assert.equal(content, segments.join("") + "x");
  assert.equal(content.length, 400000);
});

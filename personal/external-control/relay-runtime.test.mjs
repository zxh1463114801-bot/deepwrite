import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { SubagentRelayBroker } from "./subagent-relay.mjs";
import { compiler, nativeSymbols, nativeTree } from "./native-test-support.mjs";

const { stream } = await import(
  pathToFileURL(
    join(nativeTree, "out/main/chunks/openai-completions-D6jRkhM0.js")
  ).href
);
const { normalizeContext } = await nativeSymbols(
  "out/main/chunks/models-C4uqJHWZ.js"
);

async function fixture(t) {
  const broker = new SubagentRelayBroker({
    env: { DEEPWRITE_SUBAGENT_RELAY: "1", DEEPWRITE_SUBAGENT_RELAY_PORT: "0" },
    heartbeatMs: 10
  });
  t.after(() => broker.stop());
  const relay = await broker.start();
  assert.equal(relay.listening, true);
  const model = {
    id: "gemini-web-relay",
    name: "Synthetic local relay",
    api: "openai-completions",
    provider: "openai",
    baseUrl: relay.baseUrl,
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128000,
    maxTokens: 4096
  };
  return {
    broker,
    run(context, maxTokens = 4096) {
      return stream(model, normalizeContext(context), {
        apiKey: "dw-local-relay",
        maxTokens,
        maxRetries: 0,
        timeoutMs: 5000
      }).result();
    }
  };
}

async function claim(broker, result) {
  let earlyResult;
  void result.then((value) => {
    earlyResult = value;
  });
  const deadline = Date.now() + 3000;
  while (!broker.counts().pending && Date.now() < deadline) {
    assert.equal(earlyResult, undefined, JSON.stringify(earlyResult));
    await delay(5);
  }
  const claimed = broker.claim({ includeMessages: true });
  assert.equal(claimed.found, true);
  return claimed.task;
}

test(
  "real 1.9.5 pi-ai consumes probe OK and native DW parser receives every tag and Unicode character",
  { timeout: 10000 },
  async (t) => {
    const { broker, run } = await fixture(t);
    const probe = await run(
      {
        systemPrompt: "You are a connection test. Reply with OK only.",
        messages: [{ role: "user", content: "OK", timestamp: 1 }]
      },
      8
    );
    assert.equal(probe.stopReason, "stop", JSON.stringify(probe));
    assert.equal(probe.content.map((part) => part.text ?? "").join(""), "OK");
    assert.equal(broker.counts().pending, 0);
    const result = run({
      systemPrompt:
        "【当前子智能体：示例写手 / synthetic-writer】\n完整输出 <推演> 与 <交付>。",
      messages: [
        {
          role: "user",
          content: "【本份侧重】因果一致性\n撰写合成正文",
          timestamp: 2
        }
      ]
    });
    const task = await claim(broker, result);
    assert.equal(task.subagentId, "synthetic-writer");
    assert.equal(task.requiredFormat, "dw_preset_tags");
    await delay(30);
    const content = `<推演>合成推演🧪</推演>\n<交付>${"长篇正文😀".repeat(4000)}</交付>`;
    assert.equal(
      broker.submit({
        taskId: task.taskId,
        claimToken: task.claimToken,
        content,
        contentChars: content.length
      }).accepted,
      true
    );
    const reply = await result;
    assert.equal(reply.stopReason, "stop", JSON.stringify(reply));
    const received = reply.content.map((part) => part.text ?? "").join("");
    assert.equal(received, content);
    const parsed = compiler.parseDwPresetOutput(received);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.value.delivery, "长篇正文😀".repeat(4000));
    assert.ok(reply.usage.totalTokens > 0);
  }
);

test(
  "real 1.9.5 pi-ai receives relay tool calls and reports explicit SSE failure",
  { timeout: 10000 },
  async (t) => {
    const { broker, run } = await fixture(t);
    const result = run({
      systemPrompt: "读取合成文档",
      messages: [{ role: "user", content: "先读取", timestamp: 1 }],
      tools: [
        {
          name: "read",
          description: "Read a synthetic document",
          parameters: {
            type: "object",
            properties: { id: { type: "string" } },
            required: ["id"],
            additionalProperties: false
          }
        }
      ]
    });
    const task = await claim(broker, result);
    assert.equal(task.hasTools, true);
    broker.submit({
      taskId: task.taskId,
      claimToken: task.claimToken,
      toolCalls: [
        {
          id: "call_synthetic",
          name: "read",
          arguments: { id: "fixture-document" }
        }
      ]
    });
    const reply = await result;
    assert.equal(reply.stopReason, "toolUse", JSON.stringify(reply));
    assert.deepEqual(
      reply.content.find((part) => part.type === "toolCall"),
      {
        type: "toolCall",
        id: "call_synthetic",
        name: "read",
        arguments: { id: "fixture-document" }
      }
    );
    const failed = run({
      systemPrompt: "合成失败",
      messages: [{ role: "user", content: "报告失败", timestamp: 2 }]
    });
    const failedTask = await claim(broker, failed);
    broker.submit({
      taskId: failedTask.taskId,
      claimToken: failedTask.claimToken,
      error: "synthetic relay failure"
    });
    const error = await failed;
    assert.equal(error.stopReason, "error");
    assert.ok(
      error.errorMessage.includes("synthetic relay failure"),
      error.errorMessage
    );
  }
);

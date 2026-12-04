import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import http from "node:http";
import { createService } from "./server.mjs";
async function setup(t, custom = {}) {
  // Windows may allocate ephemeral ports prohibited by globalThis.fetch's browser rules.
  let port;
  do {
    const socket = net.createServer();
    await new Promise((r) => socket.listen(0, "127.0.0.1", r));
    port = socket.address().port;
    await new Promise((r) => socket.close(r));
  } while (port < 10000 || port === 10080);
  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "dw-server-"));
  const config = {
    port,
    token: "a".repeat(64),
    extensionId: "b".repeat(32),
    targetUrl: "https://gemini.google.com/app/abc123",
    pollMs: 5000
  };
  let tasks = [
      {
        taskId: "task1",
        status: "pending",
        createdAt: 1000,
        taskPreview: "PRIVATE_BOOK"
      }
    ],
    fail = false,
    calls = [],
    listening = true;
  const clientFactory = () => ({
    async callTool(name, args) {
      calls.push(name);
      if (name === "list_subagent_relay_tasks")
        assert.deepEqual(args, { status: "active", limit: 50 });
      if (fail) throw Object.assign(Error("SECRET_ERROR"), { code: fail });
      return name === "get_app_status"
        ? {}
        : { relay: { listening, baseUrl: "SECRET_URL" }, tasks };
    },
    async close() {}
  });
  const service = createService({
    config,
    runtimeDir,
    clientFactory,
    ...custom
  });
  await service.start();
  t.after(async () => {
    await service.close();
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  });
  async function request(route, body, headers = {}) {
    const r = await globalThis.fetch(`http://127.0.0.1:${port}${route}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        "X-DW-Auto-Key": config.token,
        Connection: "close",
        ...headers
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    return { status: r.status, body: await r.json() };
  }
  return {
    request,
    service,
    config,
    calls,
    runtimeDir,
    clientFactory,
    setTasks(value) {
      tasks = value;
    },
    setFail(value) {
      fail = value;
    },
    setListening(value) {
      listening = value;
    }
  };
}
const owner = "11111111-1111-4111-8111-111111111111";
test("HTTP auth, origin, secret filtering, concurrent next and cancellation fresh check", async (t) => {
  const x = await setup(t);
  assert.equal(
    (await x.request("/status", undefined, { "X-DW-Auto-Key": "wrong" }))
      .status,
    403
  );
  assert.equal(
    (await x.request("/status", undefined, { Origin: "https://evil.example" }))
      .status,
    403
  );
  const invalidHostStatus = await new Promise((resolve, reject) => {
    http
      .get(
        {
          hostname: "127.0.0.1",
          port: x.config.port,
          path: "/status",
          headers: { Host: "evil.example", "X-DW-Auto-Key": x.config.token }
        },
        (r) => {
          r.resume();
          resolve(r.statusCode);
        }
      )
      .on("error", reject);
  });
  assert.equal(invalidHostStatus, 403);
  const status = await x.request("/status", undefined, {
    Origin: `chrome-extension://${x.config.extensionId}`
  });
  assert.equal(status.body.lastBrowserAt, null);
  const browserStatus = await x.request("/status", undefined, {
    "X-DW-Auto-Client": "extension"
  });
  assert.equal(typeof browserStatus.body.lastBrowserAt, "number");
  assert.equal(status.status, 200);
  assert.ok(!JSON.stringify(status.body).includes("SECRET"));
  assert.ok(!JSON.stringify(status.body).includes("PRIVATE_BOOK"));
  const results = await Promise.all([
    x.request("/next", { owner }),
    x.request("/next", { owner: "22222222-2222-4222-8222-222222222222" })
  ]);
  assert.equal(results.filter((r) => r.body.job).length, 1);
  const i = results.findIndex((r) => r.body.job);
  const job = results[i].body.job;
  assert.ok(!job.prompt.includes("PRIVATE_BOOK"));
  assert.equal(job.taskId, "task1");
  assert.ok(job.prompt.startsWith("[DW-AUTO:" + job.taskId + "]"));
  assert.ok(
    job.prompt.includes(
      'claim_subagent_relay_task({taskId:"' + job.taskId + '"})'
    )
  );
  assert.ok(
    job.prompt.includes("task.webPrompt") &&
      job.prompt.includes(
        "submit_subagent_relay_task({taskId,claimToken,content,final:true})"
      )
  );
  const jobOwner = i === 0 ? owner : "22222222-2222-4222-8222-222222222222";
  x.setTasks([{ taskId: "task1", status: "cancelled", createdAt: 1000 }]);
  assert.equal(
    (await x.request("/begin", { ...job, owner: jobOwner })).status,
    409
  );
  assert.ok(
    x.calls.every((name) =>
      ["get_app_status", "list_subagent_relay_tasks"].includes(name)
    )
  );
});
test("attempt before delivery, sent, restart dedup and bounded body", async (t) => {
  const x = await setup(t);
  const job = (await x.request("/next", { owner })).body.job;
  const input = { ...job, owner };
  assert.equal((await x.request("/begin", input)).status, 200);
  assert.equal((await x.request("/begin", input)).status, 409);
  assert.equal((await x.request("/sent", input)).status, 200);
  assert.equal((await x.request("/next", { owner })).body.job, null);
  assert.equal(
    (await x.request("/next", { owner, padding: "x".repeat(17000) })).status,
    413
  );
  assert.deepEqual(
    (await x.request("/status")).body.records.map((r) => r.state),
    ["sent"]
  );
  await x.service.close();
  const restarted = createService({
    config: x.config,
    runtimeDir: x.runtimeDir,
    clientFactory: x.clientFactory
  });
  await restarted.start();
  try {
    assert.equal((await x.request("/next", { owner })).body.job, null);
  } finally {
    await restarted.close();
  }
});
test("empty snapshot reports explicit zero; disabled and malformed snapshot cannot dispatch", async (t) => {
  const x = await setup(t);
  x.setTasks([]);
  await x.service.refresh();
  assert.equal((await x.request("/status")).body.counts.pending, 0);
  assert.equal((await x.request("/next", { owner })).body.job, null);
  x.setTasks([{ taskId: "task1", status: "pending", createdAt: 1000 }]);
  x.setListening(false);
  assert.equal(
    (await x.request("/next", { owner })).body.errorCode,
    "relay_not_listening"
  );
  assert.equal((await x.request("/status")).body.counts.pending, 0);
  x.setListening(true);
  for (const task of [
    { id: "task1", status: "pending", createdAt: 1000 },
    { taskId: "task1", status: "unknown", createdAt: 1000 },
    { taskId: "task1", status: "pending", createdAt: null }
  ]) {
    x.setTasks([task]);
    assert.equal((await x.request("/next", { owner })).status, 503);
    assert.equal((await x.request("/status")).body.counts.pending, 0);
  }
});
test("configuration accepts exact account route and rejects arbitrary target URLs", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dw-config-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const config = {
    port: 18961,
    token: "a".repeat(64),
    extensionId: "b".repeat(32),
    targetUrl: "https://gemini.google.com/u/2/app/abcdef?pageId=none"
  };
  assert.ok(createService({ config, runtimeDir: dir }));
  for (const targetUrl of [
    "https://evil.example/app/abc",
    "https://gemini.google.com/app/not-hex",
    "https://gemini.google.com/u/no/app/abc",
    "https://gemini.google.com/app/abc?redirect=https://evil.example",
    "https://gemini.google.com/app/abc#fragment"
  ])
    assert.throws(() =>
      createService({ config: { ...config, targetUrl }, runtimeDir: dir })
    );
});
test("authorization errors never leak messages or retry native calls", async (t) => {
  const x = await setup(t);
  x.setFail("external.approval_pending");
  const response = await x.request("/next", { owner });
  assert.equal(response.status, 503);
  assert.equal(response.body.errorCode, "approval_pending");
  const count = x.calls.length;
  await x.service.refresh();
  assert.equal(x.calls.length, count);
  assert.ok(
    !JSON.stringify((await x.request("/status")).body).includes("SECRET")
  );
});
test("read transport errors rebuild client on next refresh; unauthorized blocks retry", async (t) => {
  const x = await setup(t);
  x.setFail("sync.timeout");
  assert.equal(
    (await x.request("/next", { owner })).body.errorCode,
    "native_unavailable"
  );
  x.setFail(false);
  assert.ok((await x.request("/next", { owner })).body.job);
  x.setFail("external.unauthorized");
  assert.equal(
    (await x.request("/next", { owner })).body.errorCode,
    "unauthorized"
  );
  const count = x.calls.length;
  await x.service.refresh();
  assert.equal(x.calls.length, count);
});

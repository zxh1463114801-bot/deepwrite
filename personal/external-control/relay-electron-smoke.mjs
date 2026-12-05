import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cp, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { clearTimeout, setTimeout } from "node:timers";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { assertElectronLaunchAllowed } from "../../tools/electron-launch-environment.mjs";
import { prepareSmokeWorkspace } from "../../apps/desktop/scripts/smoke-workspace.mjs";
import { nativeTree } from "./native-test-support.mjs";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const { AbortController, fetch } = globalThis;
const bridgeEntry = join(
  nativeTree,
  "out/main/extras/external-control/bridge-entry.js"
);

function bridgeClient(
  environment,
  entry = bridgeEntry,
  clientName = "relay-electron-smoke"
) {
  const child = spawn(process.execPath, [entry], {
    env: environment,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true
  });
  const pending = new Map();
  let sequence = 0;
  let buffer = "";
  const failPending = (error) => {
    for (const call of pending.values()) {
      clearTimeout(call.timer);
      call.reject(error);
    }
    pending.clear();
  };
  const exited = new Promise((done) =>
    child.once("close", () => {
      failPending(new Error("MCP bridge closed"));
      done();
    })
  );
  child.on("error", failPending);
  child.stdin.on("error", failPending);
  child.stderr.resume();
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (data) => {
    buffer += data;
    let end;
    while ((end = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      if (!line.trim()) continue;
      const response = JSON.parse(line);
      const call = pending.get(response.id);
      if (!call) continue;
      pending.delete(response.id);
      clearTimeout(call.timer);
      if (response.error)
        call.reject(new Error(JSON.stringify(response.error)));
      else call.resolve(response.result);
    }
  });
  const request = (method, params) =>
    new Promise((resolveRequest, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timeout ${method}`));
      }, 20_000);
      pending.set(id, { resolve: resolveRequest, reject, timer });
      child.stdin.write(
        JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"
      );
    });
  return {
    async start() {
      await request("initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: clientName, version: "1" }
      });
      child.stdin.write(
        JSON.stringify({
          jsonrpc: "2.0",
          method: "notifications/initialized"
        }) + "\n"
      );
    },
    request,
    async call(name, args = {}) {
      const result = await request("tools/call", { name, arguments: args });
      assert.ok(!result.isError, `${name}: ${JSON.stringify(result)}`);
      return JSON.parse(result.content[0].text);
    },
    async close() {
      child.stdin.end();
      const timer = setTimeout(() => child.kill(), 1500);
      try {
        await exited;
      } finally {
        clearTimeout(timer);
      }
    }
  };
}

function insertHarness(source) {
  const marker =
    "\n//#endregion\n//#region src/extras/external-control/core-client.ts";
  assert.ok(
    source.includes("function queueExternalOperation(owner, operation)"),
    "1.9.5 queue implementation must be present"
  );
  const at = source.indexOf(marker);
  assert.ok(at > 0, "1.9.5 external-control queue boundary must be present");
  return (
    source.slice(0, at + "\n//#endregion".length) +
    `
globalThis.__relaySmoke = {
  held: false, released: false, entered: false, active: false,
  cleanupRequested: false, release: null, queuePromise: null,
  cleanup: async () => {
    const test = globalThis.__relaySmoke;
    test.cleanupRequested = true;
    test.restoreDialog?.();
    test.release?.();
    try { await test.queuePromise; }
    finally { activeRuns.delete("__relay_smoke_synthetic_run__"); test.active = false; }
  },
  holdQueue: () => queueExternalOperation(externalControl, () => new Promise(resolve => {
    const test = globalThis.__relaySmoke;
    test.entered = true;
    test.release = () => { test.released = true; resolve(); };
    if (test.cleanupRequested) test.release();
  })),
  addActiveRun: () => {
    activeRuns.set("__relay_smoke_synthetic_run__", { runtime: { provider: "synthetic" } });
    globalThis.__relaySmoke.active = true;
  }
};
` +
    source.slice(at + "\n//#endregion".length)
  );
}

export async function runRelayElectronSmoke() {
  assertElectronLaunchAllowed();
  const require = createRequire(join(repository, "package.json"));
  const { _electron: electron } = require("playwright-core");
  const electronBinary =
    process.env.DEEPWRITE_SMOKE_ELECTRON ??
    join(
      repository,
      "node_modules/.pnpm/electron@42.5.0/node_modules/electron/dist/electron.exe"
    );
  const application =
    process.env.DEEPWRITE_RELAY_SMOKE_APPLICATION ?? nativeTree;
  const directory = await mkdtemp(join(nativeTree, "../relay-electron-smoke-"));
  const profile = join(directory, "profile");
  const control = join(directory, "control");
  const appCopy = join(directory, "application");
  await cp(application, appCopy, {
    recursive: true,
    filter: (source) =>
      !source.includes("\\userData") && !source.includes("/userData")
  });
  const mainFile = join(appCopy, "out/main/index.js");
  await writeFile(mainFile, insertHarness(await readFile(mainFile, "utf8")));
  await prepareSmokeWorkspace(profile);
  const settingsPath = join(profile, "config/general-settings.json");
  const settings = JSON.parse(await readFile(settingsPath, "utf8"));
  await writeFile(
    settingsPath,
    JSON.stringify({ ...settings, externalControlEnabled: true })
  );
  await writeFile(
    join(profile, "config/external-control.json"),
    JSON.stringify({
      version: 1,
      clients: [
        { name: "relay-electron-smoke", approvedAt: new Date().toISOString() }
      ]
    })
  );
  const environment = {
    ...process.env,
    DEEPWRITE_DEV_USER_DATA: profile,
    DEEPWRITE_CONTROL_DIR: control,
    DEEPWRITE_SUBAGENT_RELAY: "1",
    DEEPWRITE_SUBAGENT_RELAY_PORT: "0"
  };
  delete environment.ELECTRON_RUN_AS_NODE;
  let app;
  let client;
  let unauthorized;
  let log = "";
  const httpRequests = [];
  const httpAbort = new AbortController();
  const httpTimeout = setTimeout(() => httpAbort.abort(), 45_000);
  const report = { ok: false, directory, application, profile, checks: [] };
  try {
    app = await electron.launch({
      executablePath: electronBinary,
      args: [appCopy, `--user-data-dir=${profile}`, "--disable-audio-output"],
      env: environment,
      timeout: 60_000
    });
    app.process().stdout?.on("data", (data) => {
      log += data;
    });
    app.process().stderr?.on("data", (data) => {
      log += data;
    });
    await app.firstWindow();
    for (let i = 0; i < 150; i++) {
      try {
        await readFile(join(control, "control.json"));
        break;
      } catch (error) {
        if (error.code !== "ENOENT" || i === 149) throw error;
        await delay(200);
      }
    }
    client = bridgeClient(environment);
    await client.start();
    const list = await client.request("tools/list", {});
    assert.equal(list.tools.length, 39, "native bridge exposes 39 tools");
    report.checks.push("real 1.9.5 Main and MCP bridge expose 39 native tools");
    const info = await client.call("list_subagent_relay_tasks", {});
    assert.equal(info.relay.listening, true, JSON.stringify(info.relay));
    assert.ok(info.relay.port > 0);
    const baseUrl = info.relay.baseUrl;
    const secret = environment.DEEPWRITE_SUBAGENT_RELAY_KEY ?? "dw-local-relay";
    const responsePromise = fetch(
      `${baseUrl.replace(/\/$/u, "")}/chat/completions`,
      {
        signal: httpAbort.signal,
        method: "POST",
        headers: {
          authorization: `Bearer ${secret}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({
          model: "gemini-web-relay",
          stream: true,
          messages: [
            {
              role: "system",
              content:
                "合成测试子智能体，输出 <推演>...</推演> 与 <交付>...</交付>。"
            },
            { role: "user", content: "【本份侧重】因果校验；生成合成结果" }
          ]
        })
      }
    );
    httpRequests.push(responsePromise.then((response) => response.text()));
    void httpRequests[0].catch(() => {});
    const pendingDeadline = Date.now() + 8_000;
    let pending;
    while (Date.now() < pendingDeadline) {
      pending = await client.call("list_subagent_relay_tasks", {
        status: "pending"
      });
      if (pending.tasks.length) break;
      await delay(50);
    }
    assert.equal(pending.tasks.length, 1, "HTTP completion request registered");
    const taskId = pending.tasks[0].taskId;
    await app.evaluate(() => {
      const test = globalThis.__relaySmoke;
      test.addActiveRun();
      test.held = true;
      test.queuePromise = test.holdQueue();
      void test.queuePromise.catch(() => {});
    });
    await app.evaluate(async () => {
      const deadline = Date.now() + 3_000;
      while (!globalThis.__relaySmoke.entered && Date.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 10));
      if (!globalThis.__relaySmoke.entered)
        throw new Error("queue operation was not held");
    });
    await app.evaluate(({ dialog }) => {
      const original = dialog.showMessageBox;
      globalThis.__relaySmoke.restoreDialog = () => {
        dialog.showMessageBox = original;
      };
      dialog.showMessageBox = async () => ({
        response: 1,
        checkboxChecked: false
      });
    });
    const denied = bridgeClient(
      environment,
      bridgeEntry,
      "relay-electron-smoke-unapproved"
    );
    unauthorized = denied;
    await denied.start();
    const deniedCall = await denied.request("tools/call", {
      name: "claim_subagent_relay_task",
      arguments: { taskId }
    });
    assert.equal(
      deniedCall.isError,
      true,
      "unapproved MCP client cannot claim relay work"
    );
    assert.ok(
      deniedCall.content[0].text.includes("external.unauthorized"),
      deniedCall.content[0].text
    );
    const deniedSubmit = await denied.request("tools/call", {
      name: "submit_subagent_relay_task",
      arguments: { taskId, content: "<推演>未授权</推演><交付>未授权</交付>" }
    });
    assert.equal(
      deniedSubmit.isError,
      true,
      "unapproved MCP client cannot submit relay work"
    );
    assert.ok(
      deniedSubmit.content[0].text.includes("external.unauthorized"),
      deniedSubmit.content[0].text
    );
    report.checks.push(
      "unapproved external-control client on same control endpoint denied claim and submit authorization"
    );
    const started = Date.now();
    const claim = await client.call("claim_subagent_relay_task", {
      taskId,
      includeMessages: true
    });
    assert.equal(claim.found, true);
    assert.equal(claim.task.taskId, taskId);
    assert.equal(claim.task.status, "claimed");
    assert.ok(claim.task.webPrompt.includes("因果校验"));
    const renewed = await client.call("renew_subagent_relay_lease", {
      taskId,
      claimToken: claim.task.claimToken
    });
    assert.equal(renewed.renewed, true);
    const firstPart = "<推演>合成推演🧪</推演>\n<交付>";
    const lastPart = "合成中止前交付。</交付>";
    const contentChars = firstPart.length + lastPart.length;
    const partial = await client.call("submit_subagent_relay_task", {
      taskId,
      claimToken: claim.task.claimToken,
      content: firstPart,
      contentChars,
      partIndex: 0,
      final: false
    });
    assert.equal(partial.accepted, true);
    const active = await client.call("list_subagent_relay_tasks", {
      status: "claimed"
    });
    assert.ok(
      Date.parse(active.tasks[0].leaseExpiresAt) >
        Date.parse(renewed.leaseExpiresAt),
      "accepted partial submission refreshes the claim lease"
    );
    const progress = await client.call("get_subagent_relay_submission", {
      taskId,
      claimToken: claim.task.claimToken
    });
    assert.deepEqual(progress.receivedParts, [0]);
    assert.equal(progress.receivedChars, firstPart.length);
    assert.equal(progress.nextPartIndex, 1);
    const lastSubmission = {
      taskId,
      claimToken: claim.task.claimToken,
      content: lastPart,
      contentChars,
      partIndex: 1,
      final: false
    };
    const savedLast = await client.call(
      "submit_subagent_relay_task",
      lastSubmission
    );
    assert.equal(savedLast.accepted, true);
    const submitted = await client.call("submit_subagent_relay_task", {
      ...lastSubmission,
      final: true
    });
    assert.equal(submitted.accepted, true, JSON.stringify(submitted));
    const httpResponse = await responsePromise;
    assert.equal(httpResponse.status, 200);
    const stream = await httpRequests[0];
    const chunks = stream
      .split("\n")
      .filter((line) => line.startsWith("data: {"))
      .map((line) => JSON.parse(line.slice(6)));
    const content = chunks
      .map((chunk) => chunk.choices?.[0]?.delta?.content ?? "")
      .join("");
    assert.equal(
      content,
      "<推演>合成推演🧪</推演>\n<交付>合成中止前交付。</交付>"
    );
    assert.ok(stream.includes("data: [DONE]"), stream);
    assert.ok(
      Date.now() - started < 5_000,
      "claim/submit and HTTP wakeup complete promptly while queue lock is held"
    );
    const harness = await app.evaluate(() => ({
      held: globalThis.__relaySmoke.held,
      released: globalThis.__relaySmoke.released,
      entered: globalThis.__relaySmoke.entered,
      active: globalThis.__relaySmoke.active
    }));
    assert.equal(
      harness.released,
      false,
      "queue operation remained deliberately blocked through relay completion"
    );
    assert.equal(
      harness.active,
      true,
      "synthetic active run remained present through relay completion"
    );
    await app.evaluate(async () => {
      await globalThis.__relaySmoke.cleanup();
    });
    report.elapsedMs = Date.now() - started;
    report.checks.push(
      "claim, explicit and partial lease renewal, persisted parts, progress lookup and saved-last-part finalization over real MCP while synthetic run active and queue operation held; SSE woke promptly without duplicated text"
    );
    report.ok = true;
    return report;
  } catch (error) {
    report.error = error.stack;
    throw error;
  } finally {
    clearTimeout(httpTimeout);
    httpAbort.abort();
    await Promise.allSettled(httpRequests);
    try {
      if (app)
        await app.evaluate(async () => {
          await globalThis.__relaySmoke?.cleanup();
        });
    } finally {
      await unauthorized?.close();
      await client?.close();
      await app?.close();
    }
    await writeFile(join(directory, "electron.log"), log);
    await writeFile(
      join(directory, "result.json"),
      JSON.stringify(report, null, 2) + "\n"
    );
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.stdout.write(JSON.stringify(await runRelayElectronSmoke()) + "\n");
}

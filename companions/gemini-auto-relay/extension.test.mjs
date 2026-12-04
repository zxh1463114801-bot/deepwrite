import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import path from "node:path";
const root = path.join(import.meta.dirname, "extension");

test("extension sends only through its existing bound tab without foreground APIs", async () => {
  const source = fs
    .readFileSync(path.join(root, "worker.js"), "utf8")
    .replace(/^import config from ["']\.\/private-config\.js["'];\r?\n/mu, "");
  const calls = [];
  const state = { enabled: true, owner: "test-owner" };
  let listener;
  let pendingResolve;
  const finished = new Promise((resolve) => {
    pendingResolve = resolve;
  });
  const job = {
    taskId: "fixture-task",
    reservationToken: "synthetic-lease",
    targetUrl: "https://gemini.google.com/app/abcdef123",
    prompt: "synthetic prompt"
  };
  const chrome = {
    storage: {
      local: {
        get: async (defaults) => ({ ...defaults, ...state }),
        set: async (data) => {
          Object.assign(state, data);
          if (data.lastStatus === "sent") pendingResolve();
        }
      }
    },
    tabs: {
      query: async () => [{ id: 7, url: job.targetUrl }],
      sendMessage: async (id, message) => {
        calls.push({ id, type: message.type });
        if (message.type === "inspect") return { ready: true };
        if (message.type === "dispatch") return { sent: true };
      },
      create: async (options) => {
        calls.push(options);
      }
    },
    scripting: {
      executeScript: async () => {
        throw new Error("unexpected injection");
      }
    },
    runtime: {
      id: "synthetic-extension",
      onMessage: {
        addListener: (value) => {
          listener = value;
        }
      },
      onInstalled: { addListener() {} },
      onStartup: { addListener() {} },
      getPlatformInfo: async () => ({})
    },
    alarms: { onAlarm: { addListener() {} }, create() {} }
  };
  const context = {
    chrome,
    config: { port: 18961, token: "synthetic-key", targetUrl: job.targetUrl },
    fetch: async (url, init) => {
      assert.equal(init.headers["X-DW-Auto-Key"], "synthetic-key");
      if (url.endsWith("/status"))
        return { ok: true, json: async () => ({ counts: { pending: 1 } }) };
      if (url.endsWith("/next"))
        return { ok: true, json: async () => ({ job }) };
      throw new Error("Unexpected route");
    },
    URL: globalThis.URL,
    AbortSignal: globalThis.AbortSignal,
    crypto: { randomUUID: () => "test-owner" },
    setInterval: () => 1,
    clearInterval() {}
  };
  vm.runInNewContext(source, context, { filename: "worker.js" });
  await finished;
  assert.deepEqual(calls, [
    { id: 7, type: "inspect" },
    { id: 7, type: "dispatch" }
  ]);
  let result;
  listener(
    {
      type: "job-update",
      operation: "sent",
      taskId: job.taskId,
      reservationToken: job.reservationToken
    },
    { id: "untrusted-extension", tab: { id: 7 }, url: job.targetUrl },
    (value) => {
      result = value;
    }
  );
  assert.equal(result, undefined);
  listener(
    {
      type: "job-update",
      operation: "sent",
      taskId: job.taskId,
      reservationToken: job.reservationToken
    },
    { id: "synthetic-extension", tab: { id: 99 }, url: job.targetUrl },
    (value) => {
      result = value;
    }
  );
  assert.equal(result.errorCode, "dispatch_mismatch");
});
test("browser code never activates a tab, OS window, clipboard or user focus", () => {
  const sources = ["worker.js", "content.js", "composer.js"]
    .map((name) => fs.readFileSync(path.join(root, name), "utf8"))
    .join("\n");
  assert.doesNotMatch(
    sources,
    /\.focus\s*\(|windows\.update|tabs\.update|active:\s*true|execCommand|clipboard|dispatchEvent\(new KeyboardEvent/
  );
  assert.match(sources, /active:\s*false/);
  assert.doesNotMatch(
    sources,
    /globalThis.fetch\(['"]https:\/\/gemini\.google\.com/
  );
});

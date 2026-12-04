import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile
} from "node:fs/promises";
import { createRequire } from "node:module";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import process from "node:process";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { clearTimeout, setTimeout } from "node:timers";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { gunzipSync } from "node:zlib";
import { contracts, nativeRegion, nativeTree } from "./native-test-support.mjs";

const controlPaths = await import(
  pathToFileURL(join(nativeTree, "out/main/chunks/control-paths-BnRsG7Cj.js"))
);
const { createExternalControlServer } = nativeRegion(
  "//#region src/extras/external-control/control-server.ts",
  "//#endregion",
  {
    createHash,
    timingSafeEqual,
    connect,
    createServer,
    chmod,
    rm,
    process,
    setTimeout,
    clearTimeout,
    encodeLine: controlPaths.i,
    createLineReader: controlPaths.r,
    ExternalControlError: controlPaths.d,
    ExternalControlHelloEnvelopeSchema:
      contracts.ExternalControlHelloEnvelopeSchema,
    ExternalControlCallEnvelopeSchema:
      contracts.ExternalControlCallEnvelopeSchema,
    ExternalControlPingEnvelopeSchema:
      contracts.ExternalControlPingEnvelopeSchema,
    EXTERNAL_CONTROL_MESSAGE_MAX_BYTES:
      contracts.EXTERNAL_CONTROL_MESSAGE_MAX_BYTES,
    EXTERNAL_CONTROL_HELLO_MAX_BYTES: contracts.EXTERNAL_CONTROL_HELLO_MAX_BYTES
  },
  ["createExternalControlServer"]
);

const bridgeEntry = join(
  nativeTree,
  "out/main/extras/external-control/bridge-entry.js"
);
const payloadFile = fileURLToPath(
  new URL("../customizations.json.gz", import.meta.url)
);
const clientInfo = { name: "DW 隔离协议验证🧪", version: "test-1.9.5" };
const readOnly = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false
};
const relayCases = [
  {
    name: "list_subagent_relay_tasks",
    args: { status: "active", limit: 5 },
    result: { relay: { listening: false }, counts: { pending: 0 }, tasks: [] }
  },
  {
    name: "claim_subagent_relay_task",
    args: { taskId: "fixture-relay", includeMessages: true },
    result: {
      found: true,
      task: {
        taskId: "fixture-relay",
        claimToken: "fixture-token",
        webPrompt: "完整提示词🧪"
      }
    }
  },
  {
    name: "submit_subagent_relay_task",
    args: {
      taskId: "fixture-relay",
      claimToken: "fixture-token",
      content: "<推演>合成推演</推演>\n<交付>完整正文🧪</交付>"
    },
    result: { taskId: "fixture-relay", accepted: true, status: "completed" }
  }
];
const cases = [
  {
    name: "list_dw_presets",
    args: { source: "team", teamId: "fixture-team", workType: "long" },
    result: {
      experimentalEnabled: false,
      presets: [{ presetId: "fixture-preset", name: "合成预设🧭" }]
    }
  },
  {
    name: "compile_dw_preset",
    args: {
      teamId: "fixture-team",
      subagentId: "章节写手😀",
      workId: "fixture-work",
      task: "保留中文、换行\n以及 emoji🧪",
      world: { rules: "规则🧭", characters: ["甲", "乙😀"] },
      variants: [{ group: "笔调", variant: "沉稳" }],
      dialogueMode: "messages",
      targetDocumentId: "正文一",
      locale: "zh-CN"
    },
    result: {
      system: "合成系统🧭",
      messages: [{ role: "user", content: "合成示例😀" }],
      webPrompt: "<推演>合成推演</推演>\n<交付>合成正文🧪</交付>",
      fixture: "does-not-call-a-model"
    }
  },
  {
    name: "get_agent_team_member",
    args: { teamId: "fixture-team", type: "long", subagentId: "章节写手😀" },
    result: {
      team: { id: "fixture-team", name: "合成团队" },
      parentAgentId: "long",
      member: {
        id: "fixture-writer",
        name: "章节写手😀",
        systemPrompt: "合成指令🧪"
      }
    }
  },
  {
    name: "list_agent_teams",
    args: { teamId: "fixture-team", includePrompts: false },
    result: {
      teams: [],
      team: { id: "fixture-team", name: "合成轻量目录🧭", subagents: [] }
    }
  },
  ...relayCases
];

function startMcp(entry, env, cwd) {
  const child = spawn(process.execPath, [entry], {
    env,
    cwd,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"]
  });
  const pending = new Map();
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  let nextId = 0;
  let failure;
  let stderr = "";
  function fail(error) {
    failure = error;
    for (const item of pending.values()) {
      clearTimeout(item.timer);
      item.reject(error);
    }
    pending.clear();
  }
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    stderr = `${stderr}${chunk}`.slice(-8192);
  });
  child.on("error", fail);
  child.stdin.on("error", fail);
  const exited = new Promise((done) => {
    child.once("close", (code, signal) => {
      fail(new Error(`MCP child exited (${code ?? signal}): ${stderr}`));
      done();
    });
  });
  lines.on("line", (line) => {
    let response;
    try {
      response = JSON.parse(line);
    } catch {
      fail(new Error(`Non-JSON MCP stdout: ${line}`));
      return;
    }
    const item = pending.get(response.id);
    if (!item) return;
    pending.delete(response.id);
    clearTimeout(item.timer);
    if (response.error) item.reject(new Error(JSON.stringify(response.error)));
    else item.resolve(response.result);
  });
  function send(message) {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  }
  return {
    request(method, params) {
      if (failure) return Promise.reject(failure);
      const id = `fixture_${++nextId}`;
      return new Promise((resolveRequest, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`MCP ${method} timed out: ${stderr}`));
        }, 10_000);
        pending.set(id, { resolve: resolveRequest, reject, timer });
        send({ id, method, params });
      });
    },
    notify: (method) => send({ method }),
    stderr: () => stderr,
    async close() {
      child.stdin.end();
      const timer = setTimeout(() => child.kill(), 3000);
      try {
        await exited;
      } finally {
        clearTimeout(timer);
        lines.close();
      }
    }
  };
}

async function decodeProxy(directory) {
  const payload = JSON.parse(
    gunzipSync(await readFile(payloadFile)).toString("utf8")
  );
  await mkdir(directory);
  for (const name of ["mcp.cjs", "mcp-client.cjs"]) {
    const entry = payload.files.find(
      (file) => file.path === `extensions/plugins/dual-chat/${name}`
    );
    assert.ok(entry, `Missing original dual-chat ${name}`);
    const data = Buffer.from(entry.data, "base64");
    assert.equal(createHash("sha256").update(data).digest("hex"), entry.sha256);
    await writeFile(join(directory, name), data, { flag: "wx" });
  }
  return join(directory, "mcp.cjs");
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "deepwrite-bridge-process-"));
  const controlDirectory = join(root, "isolated-control");
  const paths = controlPaths.n({
    homeDirectory: root,
    packaged: false,
    developmentDirectory: controlDirectory
  });
  assert.equal(paths.directory, resolve(controlDirectory));
  if (process.platform === "win32") {
    assert.ok(paths.endpoint.startsWith("\\\\.\\pipe\\deepwrite-control-"));
    assert.ok(paths.endpoint.endsWith("-test"));
  }
  const token = randomBytes(32).toString("hex");
  const calls = [];
  const authorizations = [];
  const clients = [];
  const server = createExternalControlServer({
    endpoint: paths.endpoint,
    token,
    authorize: async (client) => authorizations.push(client),
    handleCall: async (tool, args, client) => {
      calls.push({ tool, args, client });
      const entry = cases.find(({ name }) => name === tool);
      assert.ok(entry, `Unexpected control call: ${tool}`);
      assert.deepEqual(args, entry.args);
      return entry.result;
    }
  });
  t.after(async () => {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
    const withinTemp = relative(resolve(tmpdir()), resolve(root));
    assert.ok(withinTemp.startsWith("deepwrite-bridge-process-"));
    assert.equal(isAbsolute(withinTemp), false);
    assert.equal(withinTemp.split(/[\\/]/u).includes(".."), false);
    await rm(root, { recursive: true, force: true });
  });
  await server.start();
  await controlPaths.l(paths.stateFile, {
    status: "ready",
    appVersion: "1.9.5",
    protocolVersion: 1,
    pid: process.pid,
    endpoint: paths.endpoint,
    token,
    startedAt: new Date().toISOString()
  });
  const env = {
    ...process.env,
    DEEPWRITE_CONTROL_DIR: controlDirectory,
    DEEPWRITE_DUAL_CONTROL_DIRECTORY: join(root, "unused-plugin-control"),
    DEEPWRITE_DUAL_NATIVE_BRIDGE: bridgeEntry,
    DEEPWRITE_EXTERNAL_CONTROL_USER_DATA: join(root, "unused-app-data")
  };
  delete env.ELECTRON_RUN_AS_NODE;
  return {
    root,
    calls,
    authorizations,
    start(entry) {
      const client = startMcp(entry, env, root);
      clients.push(client);
      return client;
    }
  };
}

async function exercise(client, toolCount, state) {
  const initialized = await client.request("initialize", {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo
  });
  assert.equal(initialized.serverInfo.name, "deepwrite");
  assert.equal(initialized.serverInfo.version, "1.9.5");
  client.notify("notifications/initialized");
  const { tools } = await client.request("tools/list", {});
  assert.equal(tools.length, toolCount);
  assert.equal(new Set(tools.map(({ name }) => name)).size, toolCount);
  for (const { name } of cases.slice(0, 3)) {
    const tool = tools.find((entry) => entry.name === name);
    assert.ok(tool, `Missing MCP tool ${name}`);
    assert.deepEqual(tool.annotations, readOnly);
    assert.equal(tool.inputSchema.type, "object");
  }
  const roster = tools.find(({ name }) => name === "list_agent_teams");
  assert.equal(roster.inputSchema.properties.includePrompts.type, "boolean");
  assert.equal(
    roster.inputSchema.required?.includes("includePrompts") ?? false,
    false
  );
  assert.deepEqual(roster.annotations, readOnly);
  for (const { name } of relayCases) {
    const tool = tools.find((entry) => entry.name === name);
    assert.ok(tool, `Missing MCP relay tool ${name}`);
    assert.deepEqual(tool.annotations, {
      ...readOnly,
      readOnlyHint: name === "list_subagent_relay_tasks"
    });
    assert.equal(tool.inputSchema.type, "object");
  }
  if (toolCount === 35) {
    assert.ok(tools.some(({ name }) => name === "list_conversations"));
    assert.ok(tools.some(({ name }) => name === "read_conversation"));
  }
  for (const entry of cases) {
    const result = await client.request("tools/call", {
      name: entry.name,
      arguments: entry.args
    });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    assert.deepEqual(JSON.parse(result.content[0].text), entry.result);
  }
  assert.deepEqual(
    state.calls.map(({ tool, args }) => ({ name: tool, args })),
    cases.map(({ name, args }) => ({ name, args }))
  );
  assert.deepEqual(state.authorizations, [clientInfo]);
  for (const call of state.calls) assert.deepEqual(call.client, clientInfo);
  assert.equal(client.stderr(), "");
}

test(
  "native bridge process exposes 33 tools and forwards new read calls over an isolated pipe",
  { timeout: 20_000 },
  async (t) => {
    const state = await fixture(t);
    await exercise(state.start(bridgeEntry), 33, state);
  }
);

test(
  "original dual-chat proxy exposes 35 tools and forwards all new calls to the native bridge",
  { timeout: 20_000 },
  async (t) => {
    const state = await fixture(t);
    const proxy = await decodeProxy(join(state.root, "original-dual-chat"));
    await exercise(state.start(proxy), 35, state);
  }
);

test("original dual-chat routing leaves preset and relay tools on the native path", async (t) => {
  const state = await fixture(t);
  const proxy = await decodeProxy(join(state.root, "original-dual-chat"));
  const { shouldRoute } = createRequire(import.meta.url)(proxy);
  for (const { name, args } of [...cases.slice(0, 3), ...relayCases]) {
    assert.equal(shouldRoute(name, args), false);
    assert.equal(
      shouldRoute(name, {
        ...args,
        conversation: "secondary",
        newConversation: true,
        sessionId: "fixture-session",
        runId: "dual2_fixture"
      }),
      false
    );
  }
  assert.equal(
    shouldRoute("read_conversation", { conversation: "secondary" }),
    true
  );
  assert.equal(shouldRoute("run_agent", { conversation: "secondary" }), true);
  assert.deepEqual(state.calls, []);
});

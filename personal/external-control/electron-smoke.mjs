import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { clearTimeout, setTimeout } from "node:timers";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { setTimeout as delay } from "node:timers/promises";
import { assertElectronLaunchAllowed } from "../../tools/electron-launch-environment.mjs";
import { prepareSmokeWorkspace } from "../../apps/desktop/scripts/smoke-workspace.mjs";
import {
  contracts,
  loadNativeCore,
  nativeTree
} from "./native-test-support.mjs";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function bridgeClient(
  environment,
  entry = join(nativeTree, "out/main/extras/external-control/bridge-entry.js")
) {
  const child = spawn(process.execPath, [entry], {
    env: environment,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true
  });
  const pending = new Map();
  let sequence = 0;
  let buffer = "";
  let stderr = "";
  const fail = (error) => {
    for (const call of pending.values()) {
      clearTimeout(call.timer);
      call.reject(error);
    }
    pending.clear();
  };
  child.once("error", fail);
  child.once("exit", (code) =>
    fail(new Error(`Bridge exited ${code}: ${stderr}`))
  );
  child.stderr.on("data", (data) => {
    stderr += data;
  });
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
        reject(new Error(`Timeout ${method}: ${stderr}`));
      }, 45_000);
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
        clientInfo: { name: "dw-preset-electron-smoke", version: "1" }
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
      if (child.exitCode !== null) return;
      await Promise.race([
        new Promise((done) => child.once("exit", done)),
        delay(2_000).then(() => child.kill())
      ]);
    }
  };
}

export async function runElectronSmoke() {
  assertElectronLaunchAllowed();
  const require = createRequire(join(repository, "package.json"));
  const { _electron: electron } = require("playwright-core");
  const electronBinary =
    process.env.DEEPWRITE_SMOKE_ELECTRON ??
    join(
      repository,
      "node_modules/.pnpm/electron@42.5.0/node_modules/electron/dist/electron.exe"
    );
  const application = process.env.DEEPWRITE_SMOKE_APPLICATION ?? nativeTree;
  const directory = await mkdtemp(join(nativeTree, "../electron-smoke-"));
  const profile = join(directory, "profile");
  const control = join(directory, "control");
  await prepareSmokeWorkspace(profile);
  const settingsPath = join(profile, "config/general-settings.json");
  const settings = JSON.parse(await readFile(settingsPath, "utf8"));
  await writeFile(
    settingsPath,
    JSON.stringify({
      ...settings,
      externalControlEnabled: true,
      experimentalDwPreset: false
    })
  );
  await writeFile(
    join(profile, "config/external-control.json"),
    JSON.stringify({
      version: 1,
      clients: [
        {
          name: "dw-preset-electron-smoke",
          approvedAt: new Date().toISOString()
        }
      ]
    })
  );
  const preset = contracts.DwPresetSchema.parse({
    ...contracts.createBlankDwPreset({
      id: "smoke-preset",
      name: "原生烟测预设"
    }),
    persona: {
      name: "执笔者",
      prompt: "遵循世界事实。",
      dialogue: [
        { speaker: "user", text: "何为准则？" },
        { speaker: "persona", text: "让事实保持一致。" }
      ]
    },
    groups: [
      {
        id: "style",
        name: "文风",
        variants: [
          { id: "calm", name: "沉稳", content: "保持沉稳。" },
          { id: "brisk", name: "明快", content: "保持明快。" }
        ]
      }
    ],
    modes: [
      {
        id: "write",
        name: "写作",
        instruction: "完成需求。",
        requiredInputs: ["rules"],
        selection: { style: "calm" }
      }
    ]
  });
  const workspace = join(profile, "workspace");
  await mkdir(join(workspace, "presets"));
  await writeFile(
    join(workspace, "presets/smoke-preset.json"),
    JSON.stringify(preset)
  );
  const native = await loadNativeCore();
  const long = new native.LongWorkspaceService({ userDataPath: profile });
  const catalog = new native.FolderCatalogStore({ userDataPath: profile });
  const library = await catalog.createLibrary({
    domain: "material",
    name: "关联人物库",
    materialKind: "character",
    libraryType: "long"
  });
  const libraryId = library.resource.id;
  await catalog.createLibraryEntry({
    domain: "material",
    libraryId,
    title: "关联人物设定",
    content: "人物原文：沈舟，守约。",
    force: true
  });
  const opened = await long.create(workspace, {
    title: "DW MCP 隔离验收",
    genre: "合成测试"
  });
  const workId = opened.book.id;
  const documentId = opened.book.workspaceIndex.bookLine.id;
  await long.writeDocument({
    bookId: workId,
    fileId: documentId,
    content: "世界原文：因果不逆转。\n结尾😀乙"
  });
  await long.updateBindings({
    bookId: workId,
    linkedMaterialIdsByKind: { character: [libraryId] },
    linkedSkillIdsByKind: {}
  });
  const environment = {
    ...process.env,
    DEEPWRITE_DEV_USER_DATA: profile,
    DEEPWRITE_CONTROL_DIR: control
  };
  delete environment.ELECTRON_RUN_AS_NODE;
  delete environment.DEEPWRITE_SMOKE;
  const report = {
    directory,
    nativeTree,
    application,
    profile,
    checks: [],
    rendererErrors: []
  };
  let app;
  let client;
  let proxy;
  let log = "";
  try {
    app = await electron.launch({
      executablePath: electronBinary,
      args: [
        application,
        `--user-data-dir=${profile}`,
        "--disable-audio-output"
      ],
      env: environment,
      timeout: 60_000
    });
    app.process().stdout?.on("data", (data) => {
      log += data;
    });
    app.process().stderr?.on("data", (data) => {
      log += data;
    });
    const page = await app.firstWindow();
    page.on("pageerror", (error) => report.rendererErrors.push(error.message));
    await app.evaluate(({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows()) window.hide();
    });
    for (let attempt = 0; ; attempt++) {
      try {
        await readFile(join(control, "control.json"));
        break;
      } catch (error) {
        if (attempt > 150 || error.code !== "ENOENT") throw error;
        await delay(200);
      }
    }
    client = bridgeClient(environment);
    await client.start();
    const status = await client.call("get_app_status");
    assert.equal(status.appVersion, "1.9.5");
    const tools = await client.request("tools/list", {});
    assert.equal(tools.tools.length, 33);
    report.checks.push(
      "unmodified native MCP bridge to real Electron Main and Core; 33 tools"
    );
    const libraryList = await client.call("list_dw_presets", {
      source: "library"
    });
    assert.equal(libraryList.experimentalEnabled, false);
    assert.ok(
      libraryList.presets.some(({ presetId }) => presetId === preset.id)
    );
    const work = await client.call("get_work", { workId });
    const title = work.documents.find(({ id }) => id === documentId).title;
    const compiled = await client.call("compile_dw_preset", {
      presetId: preset.id,
      workId,
      task: "根据世界写出交付",
      world: {
        rules: `@ref:${title}`,
        characters: "@ref:关联人物设定",
        previous: `@ref:${documentId}#tail=4`
      },
      targetDocumentId: documentId
    });
    assert.ok(compiled.webPrompt.includes("人物原文：沈舟，守约。"));
    assert.ok(compiled.webPrompt.includes("结尾😀乙"));
    assert.ok(compiled.system.includes("让事实保持一致。"));
    assert.equal(
      compiled.targetDocument.totalCharacters,
      Array.from("世界原文：因果不逆转。\n结尾😀乙").length
    );
    report.checks.push(
      "experimental false; library catalog; full title/id references; linked material; Unicode tail; target revision"
    );
    await client.call("write_document", {
      workId,
      documentId,
      baseRevision: compiled.targetDocument.revision,
      content: "使用编译返回修订号写入。"
    });
    assert.equal(
      (await client.call("read_document", { workId, documentId })).content,
      "使用编译返回修订号写入。"
    );
    report.checks.push(
      "compile revision accepted by real write_document and reread"
    );
    const created = await client.call("manage_agent_team", {
      action: "create",
      type: "long",
      name: "DW 二十人验收团队"
    });
    const full = await client.call("list_agent_teams", { teamId: created.id });
    for (const group of full.team.settings.teams) group.subagents = [];
    const embedded = {
      ...JSON.parse(JSON.stringify(preset)),
      id: "team-only-preset"
    };
    full.team.settings.teams[0].subagents = Array.from(
      { length: 20 },
      (_, index) => ({
        id: `writer-${index}`,
        name: index === 0 ? "星光执笔" : `执笔者${index}`,
        enabled: index === 0,
        agentMode: "pure-bare",
        modelMode: "inherit",
        description: "合成成员描述".repeat(160),
        systemPrompt: "合成专家设定".repeat(1000),
        dwPreset: {
          preset: embedded,
          hash: createHash("sha256")
            .update(JSON.stringify(embedded))
            .digest("hex"),
          defaultMode: "write",
          variantOverrides: { style: "brisk" }
        }
      })
    );
    await client.call("save_agent_team", {
      teamId: created.id,
      settings: full.team.settings,
      baseRevision: full.team.revision
    });
    await client.call("manage_agent_team", {
      action: "enable",
      teamId: created.id
    });
    const [current, roster, byId, byName, teamList, teamCompile, autoCompile] =
      await Promise.all([
        client.call("list_agent_teams", { teamId: created.id }),
        client.call("list_agent_teams", {
          teamId: created.id,
          includePrompts: false
        }),
        client.call("get_agent_team_member", {
          teamId: created.id,
          subagentId: "writer-0"
        }),
        client.call("get_agent_team_member", {
          type: "long",
          subagentId: "星光执笔"
        }),
        client.call("list_dw_presets", { source: "team", workType: "long" }),
        client.call("compile_dw_preset", {
          presetId: embedded.id,
          subagentId: "星光执笔",
          task: "盘点",
          world: { rules: "直接世界规则" },
          dialogueMode: "messages"
        }),
        client.call("compile_dw_preset", {
          task: "盘点",
          world: { rules: "直接世界规则" },
          dialogueMode: "messages"
        })
      ]);
    assert.equal(current.team.revision, roster.team.revision);
    assert.equal(roster.team.subagents.length, 20);
    assert.ok(Buffer.byteLength(roster.team.subagents[0].description) <= 120);
    assert.ok(!Object.hasOwn(roster.team, "settings"));
    const rosterBytes = Buffer.byteLength(JSON.stringify(roster));
    assert.ok(rosterBytes < 15_000, `roster ${rosterBytes} bytes`);
    assert.deepEqual(byId, byName);
    assert.equal(byId.member.description, "合成成员描述".repeat(160));
    assert.equal(teamList.presets.length, 20);
    assert.equal(teamCompile.selection.groups[0].source, "member");
    assert.equal(teamCompile.selection.groups[0].variantId, "brisk");
    assert.equal(teamCompile.messages.length, 3);
    assert.deepEqual(teamCompile, autoCompile);
    assert.ok(teamCompile.webPrompt.includes("让事实保持一致。"));
    const proxyDirectory = join(directory, "dual-chat");
    await mkdir(proxyDirectory);
    const payload = JSON.parse(
      gunzipSync(
        await readFile(join(repository, "personal/customizations.json.gz"))
      ).toString("utf8")
    );
    for (const name of ["mcp.cjs", "mcp-client.cjs"]) {
      const entry = payload.files.find(
        (file) => file.path === `extensions/plugins/dual-chat/${name}`
      );
      assert.ok(entry, `Missing dual-chat ${name}`);
      const content = Buffer.from(entry.data, "base64");
      assert.equal(
        createHash("sha256").update(content).digest("hex"),
        entry.sha256
      );
      await writeFile(join(proxyDirectory, name), content);
    }
    proxy = bridgeClient(
      {
        ...environment,
        DEEPWRITE_DUAL_NATIVE_BRIDGE: join(
          nativeTree,
          "out/main/extras/external-control/bridge-entry.js"
        )
      },
      join(proxyDirectory, "mcp.cjs")
    );
    await proxy.start();
    assert.equal((await proxy.request("tools/list", {})).tools.length, 35);
    const [proxyList, proxyMember, proxyRoster, proxyCompiled] =
      await Promise.all([
        proxy.call("list_dw_presets", { source: "team", workType: "long" }),
        proxy.call("get_agent_team_member", {
          teamId: created.id,
          subagentId: "星光执笔"
        }),
        proxy.call("list_agent_teams", {
          teamId: created.id,
          includePrompts: false
        }),
        proxy.call("compile_dw_preset", {
          task: "盘点",
          world: { rules: "直接世界规则" },
          dialogueMode: "messages"
        })
      ]);
    assert.deepEqual(proxyList, teamList);
    assert.deepEqual(proxyMember, byName);
    assert.deepEqual(proxyRoster, roster);
    assert.deepEqual(proxyCompiled, autoCompile);
    report.checks.push(
      "original dual-chat proxy to real Main/Core: 35 tools and all four read calls"
    );
    report.rosterBytes = rosterBytes;
    report.fullTeamBytes = Buffer.byteLength(JSON.stringify(current));
    report.checks.push(
      "20 member roster <15KB; default full team compatible; exact id/Chinese name; enabled-team fallback; member variant defaults; messages mode"
    );
    assert.deepEqual(report.rendererErrors, []);
    report.ok = true;
    return report;
  } catch (error) {
    report.ok = false;
    report.error = error.stack;
    throw error;
  } finally {
    await proxy?.close();
    await client?.close();
    await app?.close();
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
  const result = await runElectronSmoke();
  process.stdout.write(JSON.stringify(result) + "\n");
}

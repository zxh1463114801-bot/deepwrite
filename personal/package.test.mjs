import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import process from "node:process";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { clearTimeout, setTimeout } from "node:timers";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const packager = join(repository, "tools/personal-package.mjs");
const manifest = JSON.parse(
  await readFile(join(repository, "personal/manifest.json"), "utf8")
);
const payload = JSON.parse(
  gunzipSync(
    await readFile(join(repository, "personal/customizations.json.gz"))
  )
);
const retired = new Set(["dual-chat", "writing-timer"]);

test("retired plugins are absent from distributable materials and defaults", () => {
  for (const id of [...manifest.enabledPlugins, ...manifest.availablePlugins])
    assert.equal(retired.has(id), false, `Retired plugin still listed: ${id}`);
  for (const entry of payload.files)
    assert.ok(
      !/^extensions\/plugins\/(?:dual-chat|writing-timer)\//u.test(entry.path),
      `Retired plugin is still shipped: ${entry.path}`
    );
});

function packageCommand(args) {
  return spawnSync(process.execPath, [packager, ...args], {
    cwd: repository,
    encoding: "utf8",
    windowsHide: true
  });
}

async function launcherTools(launcher, controlDirectory, t) {
  const child = spawn(
    process.env.ComSpec || "cmd.exe",
    ["/d", "/s", "/c", `""${launcher}""`],
    {
      env: { ...process.env, DEEPWRITE_CONTROL_DIR: controlDirectory },
      windowsHide: true,
      windowsVerbatimArguments: true,
      stdio: ["pipe", "pipe", "pipe"]
    }
  );
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => (stderr += chunk));
  let exited = false;
  const exit = new Promise((done) =>
    child.once("close", () => {
      exited = true;
      done();
    })
  );
  async function close() {
    child.stdin.end();
    if (!exited) {
      const timer = setTimeout(() => {
        if (!exited)
          spawnSync("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], {
            windowsHide: true,
            stdio: "ignore"
          });
      }, 3000);
      await exit;
      clearTimeout(timer);
    }
    lines.close();
  }
  t.after(close);
  const results = await new Promise((done, reject) => {
    const responses = new Map();
    const timer = setTimeout(
      () => reject(new Error(`MCP launcher timed out: ${stderr}`)),
      15000
    );
    function fail(error) {
      clearTimeout(timer);
      reject(error);
    }
    child.once("error", fail);
    child.stdin.once("error", fail);
    child.once("close", (code) => {
      if (responses.size < 2)
        fail(new Error(`MCP launcher exited ${code}: ${stderr}`));
    });
    lines.on("line", (line) => {
      try {
        const value = JSON.parse(line);
        assert.equal(value.error, undefined, line);
        responses.set(value.id, value.result);
        if (responses.size === 2) {
          clearTimeout(timer);
          done(responses);
        }
      } catch (error) {
        fail(error);
      }
    });
    for (const request of [
      {
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "package-regression", version: "1" }
        }
      },
      { id: 2, method: "tools/list", params: {} }
    ])
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...request }) + "\n");
  });
  assert.equal(stderr, "");
  assert.equal(results.get(1).serverInfo.name, "deepwrite");
  await close();
  return results.get(2).tools;
}

test(
  "packaged MCP.cmd works without removed plugins and package verification rejects tampering",
  { timeout: 45000 },
  async (t) => {
    const runtime = process.env.DEEPWRITE_PACKAGE_RUNTIME;
    assert.ok(
      runtime,
      "Set DEEPWRITE_PACKAGE_RUNTIME to a reviewed Windows runtime"
    );
    const root = await mkdtemp(join(tmpdir(), "deepwrite-package-regression-"));
    t.after(async () => {
      const withinTemp = relative(resolve(tmpdir()), resolve(root));
      assert.ok(withinTemp.startsWith("deepwrite-package-regression-"));
      assert.equal(isAbsolute(withinTemp), false);
      assert.equal(withinTemp.split(/[\\/]/u).includes(".."), false);
      await rm(root, { recursive: true, force: true });
    });
    const packaged = join(root, "Package With Spaces");
    const built = packageCommand([
      "--runtime",
      runtime,
      "--app-asar",
      join(runtime, "resources/app.asar"),
      "--out",
      packaged
    ]);
    assert.equal(built.status, 0, built.stderr);
    assert.equal(JSON.parse(built.stdout).ok, true);
    const tools = await launcherTools(
      join(packaged, "MCP.cmd"),
      join(root, "isolated-control-" + randomBytes(8).toString("hex")),
      t
    );
    assert.equal(tools.length, 39);
    const names = new Set(tools.map((tool) => tool.name));
    for (const name of [
      "list_dw_presets",
      "compile_dw_preset",
      "get_agent_team_member",
      "claim_subagent_relay_task",
      "submit_subagent_relay_task",
      "renew_subagent_relay_lease",
      "get_subagent_relay_submission",
      "export_member_gem",
      "export_gem_bundle",
      "prepare_chapter_context",
      "commit_chapter",
      "run_agent"
    ])
      assert.ok(names.has(name), name);
    for (const name of ["list_conversations", "read_conversation"])
      assert.equal(names.has(name), false, name);
    const unknown = join(packaged, "unreviewed-plugin.js");
    await writeFile(unknown, "throw new Error('unreviewed fixture');\n");
    assert.notEqual(packageCommand(["--verify", packaged]).status, 0);
    await rm(unknown);
    const launcher = join(packaged, "MCP.cmd");
    const original = await readFile(launcher);
    await writeFile(launcher, "@exit /b 0\r\n");
    assert.notEqual(packageCommand(["--verify", packaged]).status, 0);
    await writeFile(launcher, original);
    assert.equal(packageCommand(["--verify", packaged]).status, 0);
  }
);

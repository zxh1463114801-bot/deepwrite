"use strict";
// This preload affects only the companion's read-only MCP child. The normal
// MCP.cmd bridge and the running DeepWrite application keep their own behavior.
const childProcess = globalThis.process.getBuiltinModule("node:child_process");
const { syncBuiltinESMExports } =
  globalThis.process.getBuiltinModule("node:module");
function refuseLaunch() {
  throw Object.assign(new Error("Passive MCP cannot launch applications"), {
    code: "DW_PASSIVE_NO_LAUNCH"
  });
}
for (const method of [
  "spawn",
  "spawnSync",
  "exec",
  "execSync",
  "execFile",
  "execFileSync",
  "fork"
]) {
  childProcess[method] = refuseLaunch;
}
syncBuiltinESMExports();

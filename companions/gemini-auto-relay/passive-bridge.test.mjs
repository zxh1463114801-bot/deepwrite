import process from "node:process";
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { spawnSync } from "node:child_process";
const preload = path.join(import.meta.dirname, "passive-bridge.cjs");
const script = `
  const assert = require('node:assert/strict');
  (async () => {
    const cjs = require('node:child_process');
    const esm = await import('node:child_process');
    for (const api of [cjs, esm]) for (const key of ['spawn','spawnSync','exec','execSync','execFile','execFileSync','fork']) {
      assert.throws(() => api[key](process.execPath, ['-e', 'process.exit(91)']),
        error => error.code === 'DW_PASSIVE_NO_LAUNCH');
    }
    process.stdout.write('passive-no-launch-ok');
  })().catch(() => { process.exitCode = 1; });
`;
test("passive bridge blocks CJS and ESM process launch APIs in its own child", () => {
  const result = spawnSync(
    process.execPath,
    ["--require", preload, "-e", script],
    {
      windowsHide: true,
      encoding: "utf8",
      timeout: 10000
    }
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "passive-no-launch-ok");
  // The parent's normal runtime remains able to create children.
  const normal = spawnSync(
    process.execPath,
    ["-e", 'process.stdout.write("parent-ok")'],
    {
      windowsHide: true,
      encoding: "utf8",
      timeout: 10000
    }
  );
  assert.equal(normal.stdout, "parent-ok");
});

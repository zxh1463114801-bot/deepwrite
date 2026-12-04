import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { applyReadTools } from "./apply.mjs";
import {
  nativeTree,
  contracts as nativeContracts
} from "./native-test-support.mjs";

test("integrated patch loads 33 native tools and preserves both skills on repeat application", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "dw-relay-apply-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const tree = join(root, "application");
  const chunk = "out/main/chunks/external-control-CwGofQ1g.js";
  const main = "out/main/index.js";
  const renderer = "out/renderer/assets/SKILL-DZnM-HA_.js";
  await mkdir(tree);
  await writeFile(join(tree, "package.json"), '{"type":"module"}');
  for (const name of [chunk, main, renderer]) {
    await mkdir(dirname(join(tree, name)), { recursive: true });
    await writeFile(join(tree, name), await readFile(join(nativeTree, name)));
  }
  const names = applyReadTools(tree, join(root, "before"));
  const contracts = await import(pathToFileURL(join(tree, chunk)).href);
  assert.equal(contracts.t.length, 33);
  for (const [name, readOnly] of [
    ["list_subagent_relay_tasks", true],
    ["claim_subagent_relay_task", false],
    ["submit_subagent_relay_task", false]
  ]) {
    const tool = contracts.i(name);
    assert.equal(tool.annotations.readOnlyHint, readOnly);
    assert.equal(tool.annotations.idempotentHint, true);
    assert.equal(contracts.r(tool).additionalProperties, false);
  }
  assert.deepEqual(
    contracts.t
      .filter((tool) => !tool.name.includes("subagent_relay"))
      .map((tool) => tool.name),
    nativeContracts.EXTERNAL_CONTROL_TOOLS.filter(
      (tool) => !tool.name.includes("subagent_relay")
    ).map((tool) => tool.name)
  );
  const snapshots = new Map();
  for (const name of names) {
    snapshots.set(
      name,
      createHash("sha256")
        .update(await readFile(join(tree, name)))
        .digest("hex")
    );
  }
  applyReadTools(tree, join(root, "before"));
  for (const [name, hash] of snapshots) {
    assert.equal(
      createHash("sha256")
        .update(await readFile(join(tree, name)))
        .digest("hex"),
      hash,
      name
    );
  }
  for (const [name, expression] of [
    [main, /var SKILL_default = ("(?:[^"\\]|\\.)*");/u],
    [renderer, /^var e=("(?:[^"\\]|\\.)*");/u]
  ]) {
    const source = await readFile(join(tree, name), "utf8");
    const skill = JSON.parse(expression.exec(source)[1]);
    assert.equal(skill.split("## Subagent External Relay").length, 2);
    assert.equal(skill.split("## DW presets and team members").length, 2);
    assert.ok(skill.includes("<推演>...</推演>"));
  }
});

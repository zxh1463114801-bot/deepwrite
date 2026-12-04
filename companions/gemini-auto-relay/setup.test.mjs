import process from "node:process";
import { createClient as createNativeClient } from "./native-client.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setup } from "./setup.mjs";
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "relay portable space "));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = path.join(root, "DeepWrite install");
  fs.mkdirSync(path.join(app, "resources"), { recursive: true });
  fs.writeFileSync(path.join(app, "DeepWrite.exe"), "synthetic executable");
  fs.writeFileSync(path.join(app, "resources/app.asar"), "synthetic archive");
  return { root, app };
}
test("setup supports spaces and preserves generated identity and token", (t) => {
  const { root, app } = fixture(t);
  const args = [
    "--deepwrite-dir",
    app,
    "--target-url",
    "https://gemini.google.com/u/1/app/abcdef123"
  ];
  setup(args, root);
  const first = JSON.parse(
    fs.readFileSync(path.join(root, "runtime/config.private.json"))
  );
  setup(args, root);
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(root, "runtime/config.private.json"))),
    first
  );
  assert.equal(first.executable, path.join(app, "DeepWrite.exe"));
  assert.equal(first.nodePath, process.execPath);
  assert.match(first.token, /^[a-f0-9]{64}$/);
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(root, "extension/manifest.json"))).key,
    first.manifestKey
  );
});
test("bad URLs, relative paths, missing files and unknown options fail before writes", (t) => {
  const { root, app } = fixture(t);
  for (const args of [
    [
      "--deepwrite-dir",
      app,
      "--target-url",
      "https://gemini.google.com/app/abc?other=yes"
    ],
    [
      "--deepwrite-dir",
      "relative",
      "--target-url",
      "https://gemini.google.com/app/abc"
    ],
    [
      "--deepwrite-dir",
      app,
      "--target-url",
      "https://gemini.google.com/app/abc",
      "--node-path",
      "relative"
    ],
    [
      "--deepwrite-dir",
      path.join(root, "missing"),
      "--target-url",
      "https://gemini.google.com/app/abc"
    ],
    ["--unknown", "value"]
  ])
    assert.throws(() => setup(args, root));
  assert.equal(fs.existsSync(path.join(root, "runtime")), false);
});
test("native client requires an explicit launcher", () => {
  assert.throws(() => createNativeClient(), /launch is required/);
});

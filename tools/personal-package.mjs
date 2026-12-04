import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { gunzipSync } from "node:zlib";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const personal = join(repository, "personal");
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const json = (file) => JSON.parse(readFileSync(file, "utf8"));
const manifest = json(join(personal, "manifest.json"));

function safePath(root, name) {
  if (
    !name ||
    name.includes("\\") ||
    name.includes(":") ||
    name.split("/").some((part) => !part || part === "." || part === "..") ||
    isAbsolute(name)
  ) {
    throw new Error(`Invalid package path: ${name}`);
  }
  return join(root, ...name.split("/"));
}

function readPayload() {
  const compressed = readFileSync(join(personal, "customizations.json.gz"));
  if (hash(compressed) !== manifest.payloadSha256) {
    throw new Error("Customization payload hash mismatch");
  }
  const payload = JSON.parse(
    gunzipSync(compressed, { maxOutputLength: 32 * 1024 * 1024 }).toString(
      "utf8"
    )
  );
  const paths = new Set();
  for (const entry of payload.files) {
    safePath(personal, entry.path);
    if (paths.has(entry.path)) throw new Error(`Duplicate path: ${entry.path}`);
    paths.add(entry.path);
    if (hash(Buffer.from(entry.data, "base64")) !== entry.sha256) {
      throw new Error(`Payload file hash mismatch: ${entry.path}`);
    }
  }
  return payload.files;
}

function createDirectory(root) {
  if (existsSync(root)) throw new Error(`Output already exists: ${root}`);
  mkdirSync(dirname(root), { recursive: true });
  mkdirSync(root);
}

function write(root, name, data) {
  const file = safePath(root, name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, data, { flag: "wx" });
}

function copyChecked(source, destination, expected) {
  if (!lstatSync(source).isFile() || lstatSync(source).isSymbolicLink()) {
    throw new Error(`Expected a regular input file: ${source}`);
  }
  if (hash(readFileSync(source)) !== expected) {
    throw new Error(`Input file hash mismatch: ${source}`);
  }
  mkdirSync(dirname(destination), { recursive: true });
  copyFileSync(source, destination);
}

function listFiles(root) {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .map((entry) => {
      if (entry.isSymbolicLink()) throw new Error("Package contains a symlink");
      return entry.isFile()
        ? relative(root, join(entry.parentPath, entry.name)).replaceAll(
            "\\",
            "/"
          )
        : null;
    })
    .filter(Boolean)
    .sort();
}

function extensionEntries(payload) {
  return payload.filter((entry) => entry.path.startsWith("extensions/"));
}

function packageAssets() {
  const assets = new Map([
    [
      "Start-DeepWrite.cmd",
      [
        "@echo off",
        "setlocal",
        'if not defined DEEPWRITE_SUBAGENT_RELAY set "DEEPWRITE_SUBAGENT_RELAY=1"',
        'set "ELECTRON_RUN_AS_NODE="',
        'set "DEEPWRITE_PLUGIN_HOST_ROOT=%~dp0personal\\plugin-host"',
        'set "DEEPWRITE_PLUGIN_ROOT=%~dp0personal\\plugins"',
        'start "" "%~dp0DeepWrite.exe" %*',
        ""
      ].join("\r\n")
    ],
    [
      "MCP.cmd",
      [
        "@echo off",
        "setlocal",
        'set "ELECTRON_RUN_AS_NODE=1"',
        'set "DEEPWRITE_DUAL_NATIVE_BRIDGE=%~dp0resources\\app.asar\\out\\main\\extras\\external-control\\bridge-entry.js"',
        '"%~dp0DeepWrite.exe" "%~dp0personal\\plugins\\dual-chat\\mcp.cjs" %*',
        ""
      ].join("\r\n")
    ],
    [
      "personal/plugins/.state.json",
      JSON.stringify(
        { version: 1, enabled: manifest.enabledPlugins },
        null,
        2
      ) + "\n"
    ],
    ["personal-manifest.json", JSON.stringify(manifest, null, 2) + "\n"]
  ]);
  for (const [target, source] of [
    ["README-personal.md", "PERSONAL.md"],
    ["LICENSE", "LICENSE"],
    ["NOTICE", "NOTICE"],
    ["LICENSES/Apache-2.0.txt", "LICENSES/Apache-2.0.txt"]
  ]) {
    assets.set(
      target,
      readFileSync(join(repository, source), "utf8").replaceAll("\r\n", "\n")
    );
  }
  return assets;
}

function verifyPackage(root, payload) {
  const expected = new Map(
    manifest.runtimeFiles.map((entry) => [entry.path, entry.sha256])
  );
  expected.set("resources/app.asar", manifest.appAsarSha256);
  for (const entry of extensionEntries(payload)) {
    expected.set(
      "personal/" + entry.path.slice("extensions/".length),
      entry.sha256
    );
  }
  for (const [name, data] of packageAssets()) {
    expected.set(name, hash(data));
  }
  const actual = listFiles(root);
  if (JSON.stringify(actual) !== JSON.stringify([...expected.keys()].sort())) {
    throw new Error("Package file list differs from the reviewed allowlist");
  }
  for (const [name, expectedHash] of expected) {
    if (hash(readFileSync(safePath(root, name))) !== expectedHash) {
      throw new Error(`Package file hash mismatch: ${name}`);
    }
  }
  const state = json(join(root, "personal/plugins/.state.json"));
  if (
    state.version !== 1 ||
    JSON.stringify(state.enabled) !== JSON.stringify(manifest.enabledPlugins)
  ) {
    throw new Error("Default plugin state differs from the reviewed defaults");
  }
  console.log(
    JSON.stringify({
      ok: true,
      files: actual.length,
      appAsarSha256: manifest.appAsarSha256,
      enabledPlugins: state.enabled
    })
  );
}

async function rebuildArchive(base, output, payload, asarModule) {
  if (hash(readFileSync(base)) !== manifest.baseAsarSha256) {
    throw new Error(
      `Expected the unmodified upstream Windows ${manifest.upstreamVersion} app.asar`
    );
  }
  const require = createRequire(import.meta.url);
  let asar;
  if (asarModule) {
    asar = require(resolve(asarModule));
  } else {
    const desktopRequire = createRequire(
      join(repository, "apps/desktop/package.json")
    );
    const builderRequire = createRequire(
      desktopRequire.resolve("electron-builder")
    );
    asar = builderRequire("@electron/asar");
  }
  const tree = join(output, "application-tree");
  asar.extractAll(base, tree);
  for (const entry of payload.filter((item) =>
    item.path.startsWith("app-overlay/")
  )) {
    const name = entry.path.slice("app-overlay/".length);
    const file = safePath(tree, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, Buffer.from(entry.data, "base64"));
  }
  const files = listFiles(tree);
  if (
    JSON.stringify(files) !==
    JSON.stringify(manifest.applicationFiles.map((entry) => entry.path).sort())
  ) {
    throw new Error("Rebuilt application file list differs");
  }
  for (const entry of manifest.applicationFiles) {
    if (hash(readFileSync(safePath(tree, entry.path))) !== entry.sha256) {
      throw new Error(`Rebuilt application mismatch: ${entry.path}`);
    }
  }
  const archive = join(output, "app.asar");
  await asar.createPackage(tree, archive);
  console.log(
    JSON.stringify({
      ok: true,
      rebuiltFiles: files.length,
      archive,
      sha256: hash(readFileSync(archive)),
      canonicalArchive: hash(readFileSync(archive)) === manifest.appAsarSha256
    })
  );
}

const { values } = parseArgs({
  options: {
    runtime: { type: "string" },
    "app-asar": { type: "string" },
    "base-asar": { type: "string" },
    "asar-module": { type: "string" },
    out: { type: "string" },
    materials: { type: "string" },
    verify: { type: "string" }
  }
});
const payload = readPayload();

if (values.verify) {
  verifyPackage(resolve(values.verify), payload);
} else if (values.materials) {
  const output = resolve(values.materials);
  createDirectory(output);
  for (const entry of payload) {
    write(output, entry.path, Buffer.from(entry.data, "base64"));
  }
  console.log(JSON.stringify({ ok: true, materialFiles: payload.length }));
} else if (values["base-asar"] && values.out) {
  const output = resolve(values.out);
  createDirectory(output);
  await rebuildArchive(
    resolve(values["base-asar"]),
    output,
    payload,
    values["asar-module"]
  );
} else if (values.runtime && values["app-asar"] && values.out) {
  const runtime = resolve(values.runtime);
  const output = resolve(values.out);
  const appArchive = resolve(values["app-asar"]);
  for (const entry of manifest.runtimeFiles) {
    const file = safePath(runtime, entry.path);
    if (
      !lstatSync(file).isFile() ||
      lstatSync(file).isSymbolicLink() ||
      hash(readFileSync(file)) !== entry.sha256
    ) {
      throw new Error(`Runtime input mismatch: ${entry.path}`);
    }
  }
  if (hash(readFileSync(appArchive)) !== manifest.appAsarSha256) {
    throw new Error(
      "The application archive is not the verified personal build"
    );
  }
  createDirectory(output);
  for (const entry of manifest.runtimeFiles) {
    copyChecked(
      safePath(runtime, entry.path),
      safePath(output, entry.path),
      entry.sha256
    );
  }
  copyChecked(
    appArchive,
    join(output, "resources/app.asar"),
    manifest.appAsarSha256
  );
  for (const entry of extensionEntries(payload)) {
    write(
      output,
      "personal/" + entry.path.slice("extensions/".length),
      Buffer.from(entry.data, "base64")
    );
  }
  for (const [name, data] of packageAssets()) write(output, name, data);
  verifyPackage(output, payload);
} else {
  throw new Error(
    "Use --runtime DIR --app-asar FILE --out NEW_DIR, " +
      "--base-asar FILE --out NEW_DIR, --materials NEW_DIR, or --verify DIR"
  );
}

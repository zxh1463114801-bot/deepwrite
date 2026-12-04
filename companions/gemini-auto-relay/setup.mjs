import process from "node:process";
import { Buffer } from "node:buffer";
import console from "node:console";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
const root = import.meta.dirname;
function setup(args, directory = root) {
  const options = {};
  for (let i = 0; i < args.length; i += 2) {
    if (
      !["--deepwrite-dir", "--target-url", "--node-path"].includes(args[i]) ||
      !args[i + 1] ||
      options[args[i]]
    )
      throw Error("Invalid setup arguments");
    options[args[i]] = args[i + 1];
  }
  const deepwriteDir = options["--deepwrite-dir"];
  const targetUrl = options["--target-url"];
  if (!deepwriteDir || !path.isAbsolute(deepwriteDir))
    throw Error("--deepwrite-dir must be absolute");
  if (
    !/^https:\/\/gemini\.google\.com\/(?:u\/\d+\/)?app\/[a-f0-9]+(?:\?pageId=none)?$/.test(
      targetUrl || ""
    )
  )
    throw Error("--target-url must identify a dedicated Gemini conversation");
  const executable = path.join(deepwriteDir, "DeepWrite.exe");
  const bridge = path.join(
    deepwriteDir,
    "resources",
    "app.asar",
    "out",
    "main",
    "extras",
    "external-control",
    "bridge-entry.js"
  );
  const nodePath = options["--node-path"] || process.execPath;
  for (const file of [executable, nodePath])
    if (!path.isAbsolute(file) || !fs.statSync(file).isFile())
      throw Error("Executable path must identify an existing file");
  // app.asar is an archive, so its internal bridge path cannot be stat-ed by Node.
  if (!fs.statSync(path.join(deepwriteDir, "resources", "app.asar")).isFile())
    throw Error("DeepWrite app.asar is missing");
  const runtime = path.join(directory, "runtime");
  const extension = path.join(directory, "extension");
  const configPath = path.join(runtime, "config.private.json");
  let config = fs.existsSync(configPath)
    ? JSON.parse(fs.readFileSync(configPath, "utf8"))
    : null;
  if (!config) {
    const { publicKey } = crypto.generateKeyPairSync("rsa", {
      modulusLength: 2048
    });
    const manifestKey = publicKey
      .export({ type: "spki", format: "der" })
      .toString("base64");
    const extensionId = [
      ...crypto
        .createHash("sha256")
        .update(Buffer.from(manifestKey, "base64"))
        .digest()
        .subarray(0, 16)
    ]
      .flatMap((byte) => [byte >> 4, byte & 15])
      .map((n) => String.fromCharCode(97 + n))
      .join("");
    config = {
      port: 18961,
      token: crypto.randomBytes(32).toString("hex"),
      manifestKey,
      extensionId,
      pollMs: 5000
    };
  }
  Object.assign(config, {
    deepwriteDir,
    executable,
    bridge,
    nodePath,
    targetUrl
  });
  fs.mkdirSync(runtime, { recursive: true });
  fs.mkdirSync(extension, { recursive: true });
  const temporaryConfigPath = configPath + ".tmp";
  fs.writeFileSync(
    temporaryConfigPath,
    JSON.stringify(config, null, 2) + "\n",
    { mode: 0o600 }
  );
  fs.renameSync(temporaryConfigPath, configPath);
  fs.writeFileSync(
    path.join(extension, "manifest.json"),
    JSON.stringify(
      {
        manifest_version: 3,
        name: "DeepWrite Gemini Auto Relay",
        version: "1.0.0",
        minimum_chrome_version: "120",
        key: config.manifestKey,
        permissions: ["storage", "alarms", "scripting"],
        host_permissions: [
          "https://gemini.google.com/*",
          `http://127.0.0.1:${config.port}/*`
        ],
        background: { service_worker: "worker.js", type: "module" },
        action: { default_popup: "popup.html" }
      },
      null,
      2
    ) + "\n"
  );
  fs.writeFileSync(
    path.join(extension, "private-config.js"),
    "export default " +
      JSON.stringify({ port: config.port, token: config.token, targetUrl }) +
      ";\n",
    { mode: 0o600 }
  );
  return {
    ok: true,
    extensionId: config.extensionId,
    extensionDirectory: extension,
    existingSecretsPreserved: true
  };
}
if (import.meta.main) {
  try {
    console.log(JSON.stringify(setup(process.argv.slice(2))));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
export { setup };

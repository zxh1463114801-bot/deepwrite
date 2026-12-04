import process from "node:process";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { createClient as createNativeClient } from "./native-client.mjs";
function createClient() {
  const config = JSON.parse(
    fs.readFileSync(
      path.join(import.meta.dirname, "runtime/config.private.json"),
      "utf8"
    )
  );
  return createNativeClient({
    launch: () =>
      spawn(
        config.executable,
        [
          "--require",
          path.join(import.meta.dirname, "passive-bridge.cjs"),
          config.bridge
        ],
        {
          env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
          windowsHide: true,
          stdio: ["pipe", "pipe", "pipe"]
        }
      )
  });
}
export { createClient };

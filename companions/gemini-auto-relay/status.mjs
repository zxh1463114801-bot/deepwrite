import process from "node:process";
import console from "node:console";
import fs from "node:fs";
import path from "node:path";
const config = JSON.parse(
  fs.readFileSync(
    path.join(import.meta.dirname, "runtime/config.private.json"),
    "utf8"
  )
);
globalThis
  .fetch("http://127.0.0.1:" + config.port + "/status", {
    headers: { "X-DW-Auto-Key": config.token },
    signal: globalThis.AbortSignal.timeout(5000)
  })
  .then(async (response) => {
    const result = await response.json();
    console.log(JSON.stringify(result, null, 2));
    if (!response.ok) process.exitCode = 1;
  })
  .catch(() => {
    console.log(
      JSON.stringify({ ok: false, errorCode: "local_service_unavailable" })
    );
    process.exitCode = 1;
  });

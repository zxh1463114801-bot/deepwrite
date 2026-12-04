import process from "node:process";
import { setTimeout, clearTimeout } from "node:timers";
import fs from "node:fs";
import path from "node:path";
import { createService } from "./server.mjs";
const runtimeDir = path.join(import.meta.dirname, "runtime");
const config = JSON.parse(
  fs.readFileSync(path.join(runtimeDir, "config.private.json"), "utf8")
);
const pidPath = path.join(runtimeDir, "service.pid");
const logPath = path.join(runtimeDir, "service.log");
const log = (event) =>
  fs.appendFileSync(
    logPath,
    JSON.stringify({ at: new Date().toISOString(), event }) + "\n"
  );
const service = createService({ config, runtimeDir });
let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  const timeout = setTimeout(() => process.exit(1), 10000).unref();
  await service.close();
  if (
    fs.existsSync(pidPath) &&
    fs.readFileSync(pidPath, "utf8").trim() === String(process.pid)
  )
    fs.unlinkSync(pidPath);
  log("stopped");
  clearTimeout(timeout);
}
process.on("SIGINT", () => {
  void close();
});
process.on("SIGTERM", () => {
  void close();
});
process.on("uncaughtException", () => {
  log("uncaught_error");
  process.exitCode = 1;
  void close();
});
process.on("unhandledRejection", () => {
  log("unhandled_error");
  process.exitCode = 1;
  void close();
});
service
  .start()
  .then(() => {
    fs.writeFileSync(pidPath, String(process.pid), { mode: 0o600 });
    log("started");
  })
  .catch((error) => {
    log(error.code === "EADDRINUSE" ? "port_in_use" : "startup_failed");
    process.exitCode = 1;
    void service.close();
  });

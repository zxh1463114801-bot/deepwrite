import { Buffer } from "node:buffer";
import { setTimeout, clearTimeout } from "node:timers";
import { StringDecoder } from "node:string_decoder";

function createClient({ launch, timeoutMs = 45000 } = {}) {
  if (typeof launch !== "function") throw new TypeError("launch is required");
  let child,
    decoder,
    buffer = "",
    nextId = 0,
    initialized,
    closed = false;
  const pending = new Map();
  function fail(error) {
    closed = true;
    for (const item of pending.values()) {
      clearTimeout(item.timer);
      item.reject(error);
    }
    pending.clear();
    child?.kill();
  }
  function start() {
    if (child) return;
    if (closed) throw new Error("Native client is closed");
    child = launch();
    decoder = new StringDecoder("utf8");
    child.stderr.resume();
    child.on("error", () =>
      fail(new Error("DeepWrite bridge could not start"))
    );
    child.on("close", () => fail(new Error("DeepWrite bridge closed")));
    child.stdin.on("error", () =>
      fail(new Error("DeepWrite bridge input closed"))
    );
    child.stdout.on("data", (chunk) => {
      buffer += decoder.write(chunk);
      if (Buffer.byteLength(buffer) > 20 * 1024 * 1024)
        return fail(new Error("Native response exceeds size limit"));
      let index;
      while ((index = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        if (!line.trim()) continue;
        let reply;
        try {
          reply = JSON.parse(line);
        } catch {
          return fail(new Error("Invalid native JSON response"));
        }
        const item = pending.get(reply.id);
        if (!item) continue;
        pending.delete(reply.id);
        clearTimeout(item.timer);
        if (reply.error)
          item.reject(
            Object.assign(
              new Error(reply.error.message || "Native RPC failed"),
              { code: reply.error.code }
            )
          );
        else item.resolve(reply.result);
      }
    });
  }
  function request(method, params) {
    if (closed) return Promise.reject(new Error("Native client is closed"));
    start();
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () =>
          fail(
            Object.assign(
              new Error("Native request timed out; no automatic retry"),
              { code: "sync.timeout" }
            )
          ),
        timeoutMs
      );
      pending.set(id, { resolve, reject, timer });
      child.stdin.write(
        JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"
      );
    });
  }
  async function connect() {
    initialized ||= (async () => {
      await request("initialize", {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "deepwrite-gemini-auto-relay", version: "1.0.0" }
      });
      child.stdin.write(
        JSON.stringify({
          jsonrpc: "2.0",
          method: "notifications/initialized"
        }) + "\n"
      );
    })();
    return initialized;
  }
  async function callTool(name, args = {}) {
    await connect();
    const reply = await request("tools/call", { name, arguments: args });
    const texts = (reply?.content || [])
      .filter((item) => item.type === "text")
      .map((item) => item.text);
    const text = texts.join("\n");
    if (reply?.isError) {
      const code =
        text.match(/\bexternal\.[a-z_]+\b/)?.[0] || "sync.tool_error";
      throw Object.assign(new Error(text || "DeepWrite tool failed"), { code });
    }
    if (reply?.structuredContent !== undefined) return reply.structuredContent;
    if (texts.length !== 1)
      throw new Error("Expected one structured native response");
    try {
      return JSON.parse(texts[0]);
    } catch {
      throw new Error("Native tool response is not JSON");
    }
  }
  async function close() {
    if (!child || closed) return;
    closed = true;
    for (const item of pending.values()) {
      clearTimeout(item.timer);
      item.reject(new Error("Native client closed"));
    }
    pending.clear();
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        child.kill();
        resolve();
      }, 2000);
      child.once("close", () => {
        clearTimeout(timer);
        resolve();
      });
      child.stdin.end();
    });
  }
  return {
    connect,
    callTool,
    async listTools() {
      await connect();
      return request("tools/list", {});
    },
    close
  };
}
export { createClient };

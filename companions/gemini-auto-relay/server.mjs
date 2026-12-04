import { Buffer } from "node:buffer";
import { setInterval, clearInterval } from "node:timers";
import { createClient as createPassiveClient } from "./passive-client.mjs";
import http from "node:http";
import crypto from "node:crypto";
import { createQueue } from "./queue.mjs";

function createService({
  config,
  runtimeDir,
  clientFactory = createPassiveClient,
  now = Date.now
}) {
  if (
    !Number.isInteger(config.port) ||
    config.port < 1 ||
    config.port > 65535 ||
    !/^[a-f0-9]{64}$/.test(config.token) ||
    !/^[a-p]{32}$/.test(config.extensionId) ||
    !/^https:\/\/gemini\.google\.com\/(?:u\/\d+\/)?app\/[a-f0-9]+(?:\?pageId=none)?$/.test(
      config.targetUrl
    )
  )
    throw Error("Invalid local relay configuration");
  const queue = createQueue({ runtimeDir, targetUrl: config.targetUrl, now });
  const emptyCounts = () => ({
    pending: 0,
    claimed: 0,
    completed: 0,
    cancelled: 0,
    failed: 0
  });
  let client,
    inflight,
    timer,
    lastBrowserAt = null,
    errorCode = "not_refreshed",
    relay = null,
    counts = emptyCounts(),
    blocked = false;
  function safeError(e) {
    const code = typeof e?.code === "string" ? e.code : "";
    if (/unauthorized|approval_pending|disabled/.test(code))
      return code.includes("approval_pending")
        ? "approval_pending"
        : code.includes("disabled")
          ? "disabled"
          : "unauthorized";
    return "native_unavailable";
  }
  async function refresh() {
    if (blocked) return false;
    if (inflight) return inflight;
    inflight = (async () => {
      try {
        client ||= clientFactory();
        await client.callTool("get_app_status", {});
        const data = await client.callTool("list_subagent_relay_tasks", {
          status: "active",
          limit: 50
        });
        const raw = data?.tasks;
        if (!Array.isArray(raw)) throw Error("Unexpected task response");
        const tasks = raw.map((t) => {
          if (
            !t ||
            typeof t.taskId !== "string" ||
            !/^[A-Za-z0-9_-]{1,200}$/.test(t.taskId) ||
            ![
              "pending",
              "claimed",
              "completed",
              "cancelled",
              "failed"
            ].includes(t.status) ||
            !(
              (typeof t.createdAt === "number" &&
                Number.isFinite(t.createdAt) &&
                t.createdAt >= 0) ||
              (typeof t.createdAt === "string" &&
                Number.isFinite(Date.parse(t.createdAt)))
            )
          )
            throw Error("Invalid task snapshot");
          return { taskId: t.taskId, status: t.status, createdAt: t.createdAt };
        });
        const timestamp = (value) =>
          typeof value === "number" ? value : Date.parse(value) || 0;
        tasks.sort((a, b) => timestamp(a.createdAt) - timestamp(b.createdAt));
        relay = { listening: data.relay?.listening === true };
        if (
          Number.isInteger(data.relay?.port) &&
          data.relay.port > 0 &&
          data.relay.port <= 65535
        )
          relay.port = data.relay.port;
        if (data.relay?.modelId === "gemini-web-relay")
          relay.modelId = data.relay.modelId;
        if (!relay.listening) {
          queue.update([]);
          counts = emptyCounts();
          errorCode = "relay_not_listening";
          return false;
        }
        queue.update(tasks);
        counts = tasks.reduce((result, t) => {
          result[t.status]++;
          return result;
        }, emptyCounts());
        errorCode = null;
        return true;
      } catch (e) {
        errorCode = safeError(e);
        queue.update([]);
        counts = emptyCounts();
        relay = null;
        blocked = ["unauthorized", "approval_pending", "disabled"].includes(
          errorCode
        );
        const old = client;
        client = null;
        try {
          await old?.close();
        } catch {
          // Closing a failed read transport must not replace the safe status.
        }
        return false;
      }
    })().finally(() => {
      inflight = null;
    });
    return inflight;
  }
  function json(res, status, body) {
    res.writeHead(status, {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    });
    res.end(JSON.stringify(body));
  }
  function authenticated(req) {
    const allowed = [`127.0.0.1:${config.port}`, `localhost:${config.port}`];
    if (
      !allowed.includes(req.headers.host) ||
      (req.headers.origin &&
        req.headers.origin !== `chrome-extension://${config.extensionId}`)
    )
      return false;
    const supplied = Buffer.from(String(req.headers["x-dw-auto-key"] || ""));
    const key = Buffer.from(config.token);
    return (
      supplied.length === key.length && crypto.timingSafeEqual(supplied, key)
    );
  }
  async function body(req) {
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 16384) throw Object.assign(Error(), { status: 413 });
      chunks.push(chunk);
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      throw Object.assign(Error(), { status: 400 });
    }
  }
  const server = http.createServer(async (req, res) => {
    try {
      if (!authenticated(req))
        return json(res, 403, { ok: false, errorCode: "forbidden" });
      if (req.headers["x-dw-auto-client"] === "extension")
        lastBrowserAt = now();
      if (req.method === "GET" && req.url === "/status")
        return json(res, 200, {
          ok: errorCode === null,
          relay,
          counts,
          errorCode,
          records: queue.records(),
          lastBrowserAt
        });
      if (
        req.method !== "POST" ||
        !["/next", "/begin", "/sent", "/release"].includes(req.url)
      )
        return json(res, 404, { ok: false, errorCode: "not_found" });
      const input = await body(req);
      if (
        !input ||
        typeof input.owner !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          input.owner
        )
      )
        return json(res, 400, { ok: false, errorCode: "invalid_request" });
      if (req.url === "/next") {
        if (!(await refresh())) return json(res, 503, { ok: false, errorCode });
        return json(res, 200, { job: queue.next(input.owner) });
      }
      if (
        !["taskId", "reservationToken"].every(
          (k) => typeof input[k] === "string" && input[k].length <= 200
        )
      )
        return json(res, 400, { ok: false, errorCode: "invalid_request" });
      if (req.url === "/begin" && !(await refresh()))
        return json(res, 503, { ok: false, errorCode });
      const ok = queue[req.url.slice(1)](input);
      return json(
        res,
        ok ? 200 : 409,
        ok ? { ok: true } : { ok: false, errorCode: "reservation_invalid" }
      );
    } catch (e) {
      json(res, e.status || 500, {
        ok: false,
        errorCode:
          e.status === 413
            ? "body_too_large"
            : e.status === 400
              ? "invalid_json"
              : "local_state_error"
      });
    }
  });
  server.requestTimeout = 10000;
  server.headersTimeout = 5000;
  server.timeout = 60000;
  async function start() {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(config.port, "127.0.0.1", resolve);
    });
    timer = setInterval(
      () => {
        void refresh();
      },
      Math.max(5000, config.pollMs || 5000)
    );
    timer.unref();
    await refresh();
    return server.address();
  }
  async function close() {
    clearInterval(timer);
    if (server.listening) await new Promise((resolve) => server.close(resolve));
    await inflight;
    await client?.close();
  }
  return { server, refresh, close, start };
}
export { createService };

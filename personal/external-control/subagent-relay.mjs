import http from "node:http";
import { Buffer } from "node:buffer";
import { randomUUID, timingSafeEqual } from "node:crypto";
import process from "node:process";
import { clearTimeout, setInterval, setTimeout } from "node:timers";
import { RelayStorage, estimateTokens, tokenHash } from "./relay-storage.mjs";
import { staticHash } from "./gem-context.mjs";

const MODEL = "gemini-web-relay";
const MAX_BODY = 16 * 1024 * 1024;
const WARNING =
  "非流式请求挂起时无法发送心跳，可能被客户端 headersTimeout 提前中断；请使用 stream:true。";
const text = (content) =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content
          .filter((x) => x?.type === "text" && typeof x.text === "string")
          .map((x) => x.text)
          .join("\n")
      : "";
const positive = (value, fallback) =>
  Number.isFinite(Number(value)) && Number(value) > 0
    ? Number(value)
    : fallback;
const safeEqual = (a, b) => {
  const x = Buffer.from(a ?? ""),
    y = Buffer.from(b ?? "");
  return x.length === y.length && timingSafeEqual(x, y);
};
const stripFence = (value) => {
  const trimmed = value.trim();
  const match = /^```[^\r\n]*\r?\n([\s\S]*?)\r?\n```$/.exec(trimmed);
  return match &&
    !/^\s*```/mu.test(match[1]) &&
    match[1].includes("<交付>") &&
    match[1].includes("</交付>")
    ? match[1]
    : value;
};

export class SubagentRelayBroker {
  constructor({
    ExternalControlError,
    env = process.env,
    notify = () => {},
    now = Date.now,
    heartbeatMs = 5000,
    storageDirectory
  } = {}) {
    this.Error =
      ExternalControlError ??
      class extends Error {
        constructor(code, message) {
          super(message);
          this.code = code;
        }
      };
    this.env = env;
    this.notify = notify;
    this.now = now;
    this.heartbeatMs = heartbeatMs;
    this.tasks = new Map();
    this.continuations = new Map();
    this.server = null;
    this.port = null;
    this.error = null;
    this.sockets = new Set();
    let interrupted = 0;
    try {
      this.storage = new RelayStorage(storageDirectory);
      for (const record of this.storage.recover()) {
        const task = { taskPreview: "", ...record };
        if (["pending", "claimed"].includes(task.status)) {
          task.status = "interrupted";
          task.completedAt = new Date(this.now()).toISOString();
          task.reason = "restart";
          this.storage.append(task);
          interrupted++;
        } else if (task.status === "interrupted" && task.restartNoticePending) {
          delete task.restartNoticePending;
          this.storage.append(task);
          interrupted++;
        }
        this.tasks.set(task.taskId, task);
      }
      this.prune();
    } catch (error) {
      this.storage ??= new RelayStorage();
      this.storageFailed = true;
      this.error = `子智能体持久化存储不可用：${error.message}`;
      this.notice(this.error);
    }
    if (interrupted) this.notice(`${interrupted} 个子智能体任务因重启中断。`);
  }
  invalid(message) {
    throw new this.Error("external.invalid_input", message);
  }
  relay() {
    return {
      listening: Boolean(this.server?.listening),
      port: this.port,
      baseUrl: this.port === null ? null : `http://127.0.0.1:${this.port}/v1`,
      modelId: MODEL,
      nonStreamingWarning: WARNING,
      ...(this.error ? { error: this.error } : {}),
      ...(!this.server?.listening && !this.error
        ? {
            message:
              "子智能体桥默认关闭；设置 DEEPWRITE_SUBAGENT_RELAY=1 启用。"
          }
        : {})
    };
  }
  counts() {
    const result = {
      pending: 0,
      claimed: 0,
      completed: 0,
      cancelled: 0,
      interrupted: 0
    };
    for (const task of this.tasks.values()) result[task.status]++;
    return result;
  }
  age() {
    const pending = [...this.tasks.values()].filter(
      (t) => t.status === "pending"
    );
    return pending.length
      ? Math.max(
          0,
          Math.floor(
            (this.now() - Math.min(...pending.map((t) => t.createdMs))) / 1000
          )
        )
      : 0;
  }
  summary(t) {
    return {
      taskId: t.taskId,
      status: t.status,
      createdAt: t.createdAt,
      ...(t.claimedAt ? { claimedAt: t.claimedAt } : {}),
      ...(t.completedAt ? { completedAt: t.completedAt } : {}),
      ...(t.leaseExpiresAt ? { leaseExpiresAt: t.leaseExpiresAt } : {}),
      ...(t.reason ? { reason: t.reason } : {}),
      ...(t.savedAs ? { savedAs: t.savedAs } : {}),
      subagentId: t.subagentId,
      subagentName: t.subagentName,
      drawVariant: t.drawVariant,
      requiredFormat: t.requiredFormat,
      hasTools: t.hasTools,
      promptChars: t.promptChars,
      taskPreview: t.taskPreview,
      ...(t.staticHash ? { staticHash: t.staticHash } : {}),
      ...(t.continuesTaskId ? { continuesTaskId: t.continuesTaskId } : {})
    };
  }
  list(input = {}) {
    if (!this.storageFailed) {
      this.prune();
      this.expireLeases();
    }
    const status = input.status ?? "active",
      limit = input.limit ?? 50;
    if (
      ![
        "active",
        "pending",
        "claimed",
        "completed",
        "cancelled",
        "interrupted",
        "all"
      ].includes(status) ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 200
    )
      this.invalid("无效的状态或数量。");
    return {
      relay: this.relay(),
      counts: this.counts(),
      oldestPendingAgeSec: this.age(),
      members: this.memberStats(),
      tasks: [...this.tasks.values()]
        .filter(
          (t) =>
            status === "all" ||
            (status === "active" &&
              ["pending", "claimed"].includes(t.status)) ||
            t.status === status
        )
        .slice(0, limit)
        .map((t) => this.summary(t))
    };
  }
  notice(message) {
    try {
      this.notify({
        pending: this.counts().pending,
        oldestPendingAgeSec: this.age(),
        warning: true,
        message
      });
    } catch {
      /* Notification availability must not affect task delivery. */
    }
  }
  memberStats() {
    const members = new Map();
    for (const task of this.tasks.values()) {
      const key = task.subagentId ?? task.subagentName;
      if (!members.has(key))
        members.set(key, {
          subagentId: task.subagentId,
          subagentName: task.subagentName,
          pending: 0,
          claimed: 0,
          oldestPendingAgeSec: 0
        });
      const row = members.get(key);
      if (task.status === "pending") {
        row.pending++;
        row.oldestPendingAgeSec = Math.max(
          row.oldestPendingAgeSec,
          Math.floor((this.now() - task.createdMs) / 1000)
        );
      } else if (task.status === "claimed") row.claimed++;
    }
    return [...members.values()];
  }
  prune() {
    const terminal = [...this.tasks.values()].filter(
      (t) => !["pending", "claimed"].includes(t.status)
    );
    const removed = terminal.filter(
      (t, i) =>
        i < terminal.length - 200 ||
        this.now() - Date.parse(t.completedAt) > 86400000
    );
    for (const task of removed) {
      this.storage.removeTask(task);
      this.tasks.delete(task.taskId);
    }
    if (removed.length) this.storage.compact([...this.tasks.values()]);
  }
  expireLeases() {
    for (const task of this.tasks.values())
      if (
        task.status === "claimed" &&
        this.now() >= Date.parse(task.leaseExpiresAt)
      ) {
        const record = {
          ...task,
          status: "pending",
          claimTokenHash: undefined,
          leaseExpiresAt: undefined
        };
        this.storage.append(record);
        task.status = "pending";
        task.hadClaim = true;
        delete task.claimToken;
        delete task.claimTokenHash;
        delete task.leaseExpiresAt;
        clearTimeout(task.leaseTimer);
        this.notice(
          `子智能体「${task.subagentName}」领单租约已过期，任务已退回待接单。`
        );
      }
  }
  scheduleLease(task) {
    clearTimeout(task.leaseTimer);
    task.leaseTimer = setTimeout(
      () => {
        try {
          this.expireLeases();
        } catch (error) {
          this.error = `领单租约更新失败：${error.message}`;
          this.notice(this.error);
        }
      },
      Math.max(1, Date.parse(task.leaseExpiresAt) - this.now())
    );
    task.leaseTimer.unref?.();
  }
  renewLease(input) {
    this.expireLeases();
    const task = this.tasks.get(input?.taskId);
    if (
      !task ||
      task.status !== "claimed" ||
      !safeEqual(task.claimToken, input.claimToken)
    )
      this.invalid("无法续约：任务未领单、租约已过期或 claimToken 不匹配。");
    const leaseExpiresAt = new Date(
      this.now() + positive(this.env.DEEPWRITE_SUBAGENT_RELAY_LEASE_MS, 900000)
    ).toISOString();
    this.storage.append({ ...task, leaseExpiresAt });
    task.leaseExpiresAt = leaseExpiresAt;
    this.scheduleLease(task);
    return { taskId: task.taskId, renewed: true, leaseExpiresAt };
  }
  submissionStatus(input) {
    this.expireLeases();
    const task = this.tasks.get(input?.taskId);
    if (
      !task ||
      !task.claimTokenHash ||
      !safeEqual(task.claimTokenHash, tokenHash(input.claimToken))
    )
      this.invalid("无法读取分片：claimToken 不匹配或已失效。");
    const stored = task.parts ? task : this.storage.loadParts(task);
    return {
      taskId: task.taskId,
      status: task.status,
      receivedParts: stored.parts.map((_, i) => i),
      receivedChars: stored.parts.join("").length,
      nextPartIndex: stored.parts.length,
      ...(stored.expectedChars !== undefined
        ? { contentChars: stored.expectedChars }
        : {})
    };
  }
  announce(warning = false) {
    const pending = this.counts().pending;
    try {
      this.notify({
        pending,
        oldestPendingAgeSec: this.age(),
        warning,
        message: `有 ${pending} 个子智能体任务等待接单${warning ? "，等待时间已超过提醒阈值" : ""}。`
      });
    } catch {
      return;
    }
  }
  async start() {
    if (this.storageFailed) return this.relay();
    if (this.server || this.env.DEEPWRITE_SUBAGENT_RELAY !== "1")
      return this.relay();
    this.error = null;
    const port = Number(this.env.DEEPWRITE_SUBAGENT_RELAY_PORT ?? 18960);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      this.error = "无效的桥接端口。";
      return this.relay();
    }
    const server = http.createServer((req, res) => {
      this.handle(req, res).catch(() => {
        if (!res.headersSent)
          this.json(res, 500, {
            error: {
              message: "桥接请求失败。",
              type: "relay_error",
              code: "subagent_relay_failed"
            }
          });
        else res.end();
      });
    });
    this.server = server;
    server.on("connection", (socket) => {
      this.sockets.add(socket);
      socket.on("close", () => this.sockets.delete(socket));
    });
    server.on("error", (error) => {
      this.error = `本地子智能体桥无法监听：${error.code ?? "server_error"}`;
    });
    await new Promise((resolve) => {
      server.once("error", resolve);
      server.listen(port, "127.0.0.1", resolve);
    });
    if (server.listening) this.port = server.address().port;
    else {
      this.server = null;
      this.port = null;
    }
    return this.relay();
  }
  async stop() {
    for (const task of [...this.tasks.values()])
      if (["pending", "claimed"].includes(task.status)) {
        const res = task.res;
        this.terminal(task, "interrupted", "restart");
        res?.destroy();
      }
    const server = this.server;
    this.server = null;
    this.port = null;
    if (server)
      await new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections?.();
        for (const socket of this.sockets) socket.destroy();
      });
    this.sockets.clear();
  }
  json(res, status, data) {
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8"
    });
    res.end(JSON.stringify(data));
  }
  async handle(req, res) {
    const fail = (status, message) =>
      this.json(res, status, {
        error: {
          message,
          type: "invalid_request_error",
          code: "relay_request_rejected"
        }
      });
    if (
      req.headers.origin !== undefined ||
      ![`127.0.0.1:${this.port}`, `localhost:${this.port}`].includes(
        req.headers.host
      )
    )
      return fail(403, "仅允许本机无 Origin 请求。");
    const path = req.url?.split("?")[0];
    if (req.method === "GET" && ["/health", "/v1/health"].includes(path)) {
      const { pending, claimed } = this.counts();
      return this.json(res, 200, { ok: true, pending, claimed });
    }
    if (
      !safeEqual(
        req.headers.authorization,
        `Bearer ${this.env.DEEPWRITE_SUBAGENT_RELAY_KEY ?? "dw-local-relay"}`
      )
    )
      return fail(401, "无效的桥接密钥。");
    if (req.method === "GET" && ["/models", "/v1/models"].includes(path))
      return this.json(res, 200, {
        object: "list",
        data: [
          {
            id: MODEL,
            object: "model",
            created: 0,
            owned_by: "deepwrite-local-relay"
          }
        ]
      });
    if (
      req.method !== "POST" ||
      !["/chat/completions", "/v1/chat/completions"].includes(path)
    )
      return fail(404, "未知接口。");
    if (Number(req.headers["content-length"]) > MAX_BODY) {
      req.resume();
      return fail(413, "请求体超过 16 MiB。");
    }
    let size = 0;
    const chunks = [];
    const received = await new Promise((resolve) => {
      const cleanup = () => {
        req.off("data", data);
        req.off("end", end);
        req.off("aborted", aborted);
        req.off("error", aborted);
      };
      const aborted = () => {
        cleanup();
        resolve(false);
      };
      const end = () => {
        cleanup();
        resolve(true);
      };
      const data = (chunk) => {
        size += chunk.length;
        if (size > MAX_BODY) {
          cleanup();
          chunks.length = 0;
          fail(413, "请求体超过 16 MiB。");
          req.resume();
          resolve(false);
        } else chunks.push(chunk);
      };
      req.on("data", data);
      req.once("end", end);
      req.once("aborted", aborted);
      req.once("error", aborted);
    });
    if (!received || res.destroyed) return;
    let body;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      return fail(400, "请求体不是有效 JSON。");
    }
    if (
      !body ||
      !Array.isArray(body.messages) ||
      body.messages.some((m) => !m || typeof m.role !== "string") ||
      (body.model !== undefined &&
        (typeof body.model !== "string" || !body.model.trim())) ||
      (body.tools !== undefined &&
        (!Array.isArray(body.tools) ||
          body.tools.some(
            (tool) =>
              !tool ||
              tool.type !== "function" ||
              typeof tool.function?.name !== "string" ||
              !tool.function.name.trim()
          )))
    )
      return fail(400, "model/messages/tools 格式错误。");
    const users = body.messages.filter((m) => m.role === "user"),
      last = users.at(-1),
      cap = body.max_completion_tokens ?? body.max_tokens;
    const task = this.createTask(body, res);
    req.socket.setTimeout(0);
    res.setTimeout(0);
    if (task.stream) {
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
        Connection: "keep-alive"
      });
      res.flushHeaders();
    }
    if (
      typeof cap === "number" &&
      cap > 0 &&
      cap <= 16 &&
      text(last?.content).trim() === "OK"
    ) {
      this.deliver(task, "OK", []);
      return;
    }
    this.storage.append(task);
    this.tasks.set(task.taskId, task);
    const cancel = () => {
      if (["pending", "claimed"].includes(task.status)) {
        this.terminal(task, "cancelled");
        res.destroy();
      }
    };
    res.on("close", cancel);
    res.on("error", cancel);
    req.on("aborted", cancel);
    task.cleanup = () => {
      res.off("close", cancel);
      res.off("error", cancel);
      req.off("aborted", cancel);
    };
    task.heartbeat = task.stream
      ? setInterval(() => {
          if (!res.destroyed) res.write(": keep-alive\n\n");
        }, this.heartbeatMs)
      : null;
    task.deadline = setTimeout(
      () => {
        task.reason = "timeout";
        this.deliverError(task, "子智能体桥等待超时。");
        this.terminal(task, "cancelled");
      },
      positive(
        this.env[`DEEPWRITE_SUBAGENT_RELAY_TIMEOUT_MS_${task.subagentId}`],
        positive(this.env.DEEPWRITE_SUBAGENT_RELAY_TIMEOUT_MS, 3600000)
      )
    );
    task.warning = setTimeout(
      () => {
        if (task.status === "pending") this.announce(true);
      },
      positive(this.env.DEEPWRITE_SUBAGENT_RELAY_PENDING_WARN_MS, 600000)
    );
    for (const timer of [task.heartbeat, task.deadline, task.warning])
      timer?.unref?.();
    this.announce();
  }
  createTask(body, res) {
    const systems = body.messages
      .filter((m) => ["system", "developer"].includes(m.role))
      .map((m) => text(m.content))
      .join("\n\n");
    const lastIndex = body.messages.findLastIndex((m) => m.role === "user"),
      last = text(body.messages[lastIndex]?.content);
    const marker =
      /[[【](?:当前子智能体|Current subagent)\s*[:：]\s*([^\]\n】]+?)\s*\/\s*([^\]\n】]+)[\]】]/i.exec(
        systems
      );
    const all = body.messages
        .filter((m) => ["system", "developer", "user"].includes(m.role))
        .map((m) => text(m.content))
        .join("\n"),
      tools = body.tools ?? [],
      taskId = `relay_${randomUUID()}`;
    const requiredFormat =
      all.includes("<推演>") && all.includes("<交付>")
        ? "dw_preset_tags"
        : tools.length
          ? "tool_or_text"
          : "plain_summary";
    const history = body.messages
      .filter(
        (m, i) => i !== lastIndex && !["system", "developer"].includes(m.role)
      )
      .map(
        (m) =>
          `[${m.role}]\n${text(m.content)}${m.tool_calls ? `\n${JSON.stringify(m.tool_calls)}` : ""}`
      )
      .join("\n\n");
    const webPrompt = `【系统角色与规则】\n${systems}\n\n${history ? `【上下文与历史消息】\n${history}\n\n` : ""}【本轮子智能体任务】\n${last}${tools.length ? `\n\n【可用工具定义】\n${JSON.stringify(tools)}` : ""}\n\n【回传指令】\n生成完整结果后调用 submit_subagent_relay_task，taskId 为 ${taskId}，并使用领单返回的 claimToken。${requiredFormat === "dw_preset_tags" ? "content 必须原样保留 <推演>...</推演> 与 <交付>...</交付> 标签，严禁剥离标签或只交摘要。" : "提交完整 content 或可用工具调用。"}`;
    const continuationMatches = [...this.continuations.values()].filter(
      (previous) =>
        previous.staticHash === staticHash(systems) &&
        previous.messages.length < body.messages.length &&
        previous.messages.every(
          (message, i) =>
            JSON.stringify(message) ===
            JSON.stringify(this.canonicalMessage(body.messages[i]))
        )
    );
    const previous =
      continuationMatches.length === 1 ? continuationMatches[0] : null;
    return {
      taskId,
      staticHash: staticHash(systems),
      systemPrefix: `【系统角色与规则】\n${systems}\n\n`,
      ...(previous
        ? {
            continuesTaskId: previous.taskId,
            continuationPrompt: `【同一会话的新增消息】\n${body.messages
              .slice(previous.messages.length)
              .map((message) => JSON.stringify(message))
              .join(
                "\n"
              )}\n\n${webPrompt.slice(webPrompt.indexOf("【回传指令】"))}`
          }
        : {}),
      status: "pending",
      createdMs: this.now(),
      createdAt: new Date(this.now()).toISOString(),
      subagentName:
        marker?.[1]?.trim() ??
        systems
          .split(/\r?\n/)
          .find((s) => /^\s*#{1,3}\s+/.test(s))
          ?.replace(/^\s*#+\s*/, "")
          .slice(0, 100) ??
        body.model ??
        MODEL,
      subagentId: marker?.[2]?.trim(),
      drawVariant: /【本份侧重】\s*([^\r\n]+)/.exec(last)?.[1],
      requiredFormat,
      hasTools: tools.length > 0,
      promptChars: webPrompt.length,
      taskPreview: last.slice(0, 200),
      webPrompt,
      messages: body.messages,
      tools,
      stream: body.stream !== false,
      model: body.model ?? MODEL,
      res,
      parts: [],
      expectedChars: undefined
    };
  }
  claim(input = {}) {
    this.expireLeases();
    let task = input.taskId
      ? this.tasks.get(input.taskId)
      : input.claimToken
        ? undefined
        : [...this.tasks.values()].find((t) => t.status === "pending");
    if (input.taskId && !task)
      throw new this.Error("external.not_found", "找不到该子智能体任务。");
    if (!task && input.claimToken)
      task = [...this.tasks.values()].find(
        (t) =>
          t.status === "claimed" && safeEqual(t.claimToken, input.claimToken)
      );
    if (!task)
      return {
        found: false,
        relay: this.relay(),
        counts: this.counts(),
        message: "当前没有待接单的子智能体任务。"
      };
    if (!["pending", "claimed"].includes(task.status))
      return { found: false, status: task.status, message: "该任务已结束。" };
    if (
      task.status === "claimed" &&
      !input.reclaimClaimed &&
      !safeEqual(task.claimToken, input.claimToken)
    )
      return {
        found: false,
        status: "claimed",
        message: "该任务正在由其他会话处理。"
      };
    const next = {
      ...task,
      status: "claimed",
      leaseExpiresAt: new Date(
        this.now() +
          positive(this.env.DEEPWRITE_SUBAGENT_RELAY_LEASE_MS, 900000)
      ).toISOString()
    };
    if (task.status === "pending" || input.reclaimClaimed) {
      next.claimToken = randomUUID();
      next.claimTokenHash = tokenHash(next.claimToken);
      next.hadClaim = true;
      next.claimedAt = new Date(this.now()).toISOString();
    }
    this.storage.append(next);
    Object.assign(task, next);
    this.scheduleLease(task);
    clearTimeout(task.warning);
    const staticStale = input.staticHash !== task.staticHash;
    let prompt = task.webPrompt;
    if (
      !staticStale &&
      task.continuesTaskId &&
      input.continuesTaskId === task.continuesTaskId
    )
      prompt = task.continuationPrompt;
    if (!staticStale) prompt = prompt.replace(task.systemPrefix, "");
    return {
      found: true,
      relay: this.relay(),
      task: {
        ...this.summary(task),
        claimToken: task.claimToken,
        webPrompt: prompt,
        staticStale,
        ...(staticStale
          ? {
              staticMessage:
                "Gem静态指令未匹配，已返回全量内容；请重新导出Gem。"
            }
          : {}),
        recommendedPartChars: 15000,
        receivedParts: task.parts.map((_, i) => i),
        receivedChars: task.parts.join("").length,
        nextPartIndex: task.parts.length,
        ...(input.includeMessages
          ? {
              messages: globalThis.structuredClone(task.messages),
              tools: globalThis.structuredClone(task.tools)
            }
          : {})
      }
    };
  }
  submit(input) {
    this.expireLeases();
    if (!input || typeof input.taskId !== "string")
      this.invalid("缺少 taskId。");
    const task = this.tasks.get(input.taskId);
    if (!task)
      throw new this.Error("external.not_found", "找不到该子智能体任务。");
    const reject = (message) => ({
      taskId: task.taskId,
      status: task.status,
      accepted: false,
      message
    });
    if (task.status === "completed") return reject("该任务此前已完成提交。");
    const late = ["cancelled", "interrupted"].includes(task.status);
    if (
      (late || task.hadClaim || task.status === "claimed") &&
      (!task.claimTokenHash ||
        !safeEqual(task.claimTokenHash, tokenHash(input.claimToken)))
    )
      return reject("claimToken 不匹配，任务正在由其他会话处理。");
    if (
      input.content !== undefined &&
      (typeof input.content !== "string" || input.content.length > 60000)
    )
      this.invalid("content 每段不得超过 60000 字符。");
    if (
      input.error !== undefined &&
      (typeof input.error !== "string" ||
        !input.error.trim() ||
        input.error.length > 4000)
    )
      this.invalid("error 格式错误。");
    if (input.final !== undefined && typeof input.final !== "boolean")
      this.invalid("final 必须为布尔值。");
    if (
      input.contentChars !== undefined &&
      (!Number.isInteger(input.contentChars) ||
        input.contentChars < 0 ||
        input.contentChars > 400000)
    )
      this.invalid("contentChars 格式错误。");
    const calls = input.toolCalls ?? [];
    if (
      !Array.isArray(calls) ||
      calls.length > 32 ||
      calls.some(
        (c) =>
          !c ||
          typeof c.name !== "string" ||
          !c.name.trim() ||
          c.name.length > 200 ||
          (c.id !== undefined &&
            (typeof c.id !== "string" || !c.id.trim() || c.id.length > 120)) ||
          !(
            typeof c.arguments === "string" ||
            (c.arguments &&
              typeof c.arguments === "object" &&
              !Array.isArray(c.arguments))
          )
      )
    )
      this.invalid("toolCalls 格式错误。");
    if (late && calls.length)
      return reject("已结束任务不能执行工具调用，只能保存迟到的正文。");
    if (calls.length && !task.hasTools) this.invalid("该任务未提供可用工具。");
    if (
      calls.some((c) => !task.tools.some((t) => t?.function?.name === c.name))
    )
      this.invalid("未知的工具名称。");
    if (!input.content?.trim() && !calls.length && !input.error)
      this.invalid("必须提供非空 content、toolCalls 或 error。");
    if (input.error) {
      if (late) return reject("任务已结束，无需再次报告执行错误。");
      this.deliverError(task, input.error);
      this.terminal(task, "completed");
      return {
        taskId: task.taskId,
        status: "completed",
        accepted: true,
        deliveredChars: 0,
        toolCallCount: 0
      };
    }
    if (late && !task.parts) Object.assign(task, this.storage.loadParts(task));
    const segmented =
      input.partIndex !== undefined ||
      input.final === false ||
      task.parts.length > 0;
    const expected = input.contentChars ?? task.expectedChars;
    if (
      task.expectedChars !== undefined &&
      input.contentChars !== undefined &&
      input.contentChars !== task.expectedChars
    )
      return reject(`contentChars 与已保存的 ${task.expectedChars} 不一致。`);
    if (input.final === false && calls.length)
      this.invalid("工具调用只能在最终分段提交。");
    const duplicate =
      segmented &&
      Number.isInteger(input.partIndex) &&
      input.partIndex >= 0 &&
      input.partIndex < task.parts.length;
    if (duplicate) {
      if (task.parts[input.partIndex] !== input.content)
        return reject(
          `分段 ${input.partIndex} 与已保存内容冲突，请先查询 get_subagent_relay_submission。`
        );
      if (input.final === false) {
        if (!late && task.status === "claimed") this.renewLease(input);
        return {
          taskId: task.taskId,
          status: task.status,
          accepted: !late,
          duplicate: true,
          final: false,
          nextPartIndex: task.parts.length,
          receivedChars: task.parts.join("").length
        };
      }
      if (input.partIndex !== task.parts.length - 1)
        return reject("只能用最后一个已保存分片确认完成。");
    }
    if (
      segmented &&
      !duplicate &&
      (!Number.isInteger(input.partIndex) ||
        input.partIndex < 0 ||
        input.partIndex > 19 ||
        input.partIndex !== task.parts.length)
    )
      return reject(`分段乱序或缺段；下一段必须是 ${task.parts.length}。`);
    const raw =
      (segmented ? task.parts.join("") : "") +
      (duplicate ? "" : (input.content ?? ""));
    if (raw.length > 400000) this.invalid("累计正文不得超过 400000 字符。");
    if (late && input.final !== false) {
      const savedAs = this.storage.orphan(task, raw);
      if (!savedAs)
        return reject("任务已结束，未配置持久化目录，无法保存迟到正文。");
      task.savedAs = savedAs;
      this.storage.append(task);
      this.notice(
        `子智能体「${task.subagentName}」的迟到正文已保存至 ${savedAs}`
      );
      return {
        ...reject(
          "任务已结束，原始正文已保存供手动采用，未执行标签校验或工具调用。"
        ),
        savedAs,
        receivedChars: raw.length
      };
    }
    if (input.final === false) {
      this.storage.saveParts(
        task,
        [...task.parts, input.content ?? ""],
        expected
      );
      task.parts.push(input.content ?? "");
      task.expectedChars = expected;
      if (!late && task.status === "claimed") this.renewLease(input);
      const savedAs = late ? this.storage.orphan(task, raw) : null;
      if (savedAs) {
        task.savedAs = savedAs;
        this.storage.append(task);
      }
      return {
        taskId: task.taskId,
        status: task.status,
        accepted: !late,
        ...(savedAs ? { savedAs } : {}),
        final: false,
        nextPartIndex: task.parts.length,
        receivedChars: raw.length
      };
    }
    if (expected !== undefined && raw.length !== expected)
      return reject(
        `contentChars 不一致：期望 ${expected}，实际 ${raw.length}。`
      );
    let content = stripFence(raw);
    let repaired = false;
    if (task.requiredFormat === "dw_preset_tags") {
      if (
        this.env.DEEPWRITE_SUBAGENT_RELAY_REPAIR_CLOSING_TAG === "1" &&
        expected === raw.length &&
        /<推演>[\s\S]*?<\/推演>/.test(content) &&
        (content.match(/<交付>/g) ?? []).length === 1 &&
        !content.includes("</交付>")
      ) {
        content += "</交付>";
        repaired = true;
      }
      for (const tag of ["<推演>", "</推演>", "<交付>", "</交付>"]) {
        const count = content.split(tag).length - 1;
        if (count !== 1)
          return reject(
            `${count ? `${tag} 出现了 ${count} 次` : `缺少 ${tag}`}；正文末尾：${content.slice(-50)}`
          );
      }
      if (!/<推演>[\s\S]*?<\/推演>[\s\S]*?<交付>[\s\S]*?<\/交付>/.test(content))
        return reject("<推演> 与 <交付> 标签顺序错误或交叉嵌套。");
    }
    this.deliver(task, content, calls);
    this.terminal(task, "completed");
    return {
      taskId: task.taskId,
      status: "completed",
      accepted: true,
      deliveredChars: content.length,
      toolCallCount: calls.length,
      ...(repaired ? { repairedClosingTag: true } : {})
    };
  }
  terminal(task, status, reason) {
    if (!["pending", "claimed"].includes(task.status)) return;
    task.status = status;
    if (reason) task.reason = reason;
    if (status === "interrupted") task.restartNoticePending = true;
    task.completedAt = new Date(this.now()).toISOString();
    try {
      this.storage.append(task);
    } catch (error) {
      this.error = `任务结束日志写入失败：${error.message}`;
      this.notice(this.error);
    }
    for (const timer of [
      task.heartbeat,
      task.deadline,
      task.warning,
      task.leaseTimer
    ])
      clearTimeout(timer);
    task.cleanup?.();
    for (const key of [
      "messages",
      "tools",
      "webPrompt",
      "parts",
      "expectedChars",
      "systemPrefix",
      "continuationPrompt",
      "claimToken",
      "res",
      "heartbeat",
      "deadline",
      "warning",
      "leaseTimer",
      "cleanup"
    ])
      delete task[key];
    this.tasks.delete(task.taskId);
    this.tasks.set(task.taskId, task);
    this.prune();
  }
  deliverError(task, message) {
    const error = {
      error: { message, type: "relay_error", code: "subagent_relay_failed" }
    };
    if (task.res.headersSent)
      task.res.end(`data: ${JSON.stringify(error)}\n\n`);
    else this.json(task.res, 500, error);
  }
  deliver(task, content, calls) {
    const res = task.res,
      id = `chatcmpl-${task.taskId}`,
      created = Math.floor(this.now() / 1000);
    const toolCalls = calls.map((c) => ({
      id: c.id ?? `call_${randomUUID()}`,
      type: "function",
      function: {
        name: c.name,
        arguments:
          typeof c.arguments === "string"
            ? c.arguments
            : JSON.stringify(c.arguments)
      }
    }));
    if (this.tasks.has(task.taskId)) {
      this.continuations.set(task.taskId, {
        taskId: task.taskId,
        staticHash: task.staticHash,
        messages: [
          ...task.messages.map((message) => this.canonicalMessage(message)),
          this.canonicalMessage({
            role: "assistant",
            content: content || null,
            ...(calls.length ? { tool_calls: toolCalls } : {})
          })
        ]
      });
      while (this.continuations.size > 50)
        this.continuations.delete(this.continuations.keys().next().value);
    }
    const usage = {
      prompt_tokens: estimateTokens(task.webPrompt ?? ""),
      completion_tokens: estimateTokens(content + JSON.stringify(toolCalls))
    };
    usage.total_tokens = usage.prompt_tokens + usage.completion_tokens;
    const finish = calls.length ? "tool_calls" : "stop";
    if (!task.stream)
      return this.json(res, 200, {
        id,
        object: "chat.completion",
        created,
        model: task.model,
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: content || null,
              ...(calls.length ? { tool_calls: toolCalls } : {})
            },
            finish_reason: finish
          }
        ],
        usage
      });
    const send = (delta, reason = null, extra = {}) =>
      res.write(
        `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model: task.model, choices: [{ index: 0, delta, finish_reason: reason }], ...extra })}\n\n`
      );
    send({ role: "assistant", content: "" });
    for (let i = 0; i < content.length;) {
      let end = Math.min(i + 1024, content.length);
      if (end < content.length && /[\uD800-\uDBFF]/.test(content[end - 1]))
        end--;
      send({ content: content.slice(i, end) });
      i = end;
    }
    if (calls.length)
      send({ tool_calls: toolCalls.map((c, index) => ({ index, ...c })) });
    send({}, finish, { usage });
    res.end("data: [DONE]\n\n");
  }
  canonicalMessage(message) {
    return {
      role: message.role,
      content: text(message.content),
      ...(message.tool_calls ? { tool_calls: message.tool_calls } : {}),
      ...(message.tool_call_id ? { tool_call_id: message.tool_call_id } : {})
    };
  }
}

export const createSubagentRelayBroker = (options) =>
  new SubagentRelayBroker(options);

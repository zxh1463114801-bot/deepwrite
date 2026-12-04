import http from "node:http";
import { Buffer } from "node:buffer";
import { randomUUID, timingSafeEqual } from "node:crypto";
import process from "node:process";
import { clearTimeout, setInterval, setTimeout } from "node:timers";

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
    heartbeatMs = 5000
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
    this.server = null;
    this.port = null;
    this.error = null;
    this.sockets = new Set();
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
    const result = { pending: 0, claimed: 0, completed: 0, cancelled: 0 };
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
      subagentId: t.subagentId,
      subagentName: t.subagentName,
      drawVariant: t.drawVariant,
      requiredFormat: t.requiredFormat,
      hasTools: t.hasTools,
      promptChars: t.promptChars,
      taskPreview: t.taskPreview
    };
  }
  list(input = {}) {
    const status = input.status ?? "active",
      limit = input.limit ?? 50;
    if (
      ![
        "active",
        "pending",
        "claimed",
        "completed",
        "cancelled",
        "all"
      ].includes(status) ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 50
    )
      this.invalid("无效的状态或数量。");
    return {
      relay: this.relay(),
      counts: this.counts(),
      oldestPendingAgeSec: this.age(),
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
        this.terminal(task, "cancelled");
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
        this.deliverError(task, "子智能体桥等待超时。");
        this.terminal(task, "cancelled");
      },
      positive(this.env.DEEPWRITE_SUBAGENT_RELAY_TIMEOUT_MS, 3600000)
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
    return {
      taskId,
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
    let task = input.taskId
      ? this.tasks.get(input.taskId)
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
    if (task.status === "pending" || input.reclaimClaimed) {
      task.claimToken = randomUUID();
      task.claimedAt = new Date(this.now()).toISOString();
    }
    task.status = "claimed";
    clearTimeout(task.warning);
    return {
      found: true,
      relay: this.relay(),
      task: {
        ...this.summary(task),
        claimToken: task.claimToken,
        webPrompt: task.webPrompt,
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
    if (task.status === "cancelled")
      return reject("该任务已在 DeepWrite 端中止，本次提交已忽略。");
    if (task.status === "completed") return reject("该任务此前已完成提交。");
    if (
      task.status === "claimed" &&
      !safeEqual(task.claimToken, input.claimToken)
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
    if (calls.length && !task.hasTools) this.invalid("该任务未提供可用工具。");
    if (
      calls.some((c) => !task.tools.some((t) => t?.function?.name === c.name))
    )
      this.invalid("未知的工具名称。");
    if (!input.content?.trim() && !calls.length && !input.error)
      this.invalid("必须提供非空 content、toolCalls 或 error。");
    if (input.error) {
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
    const segmented =
      input.partIndex !== undefined ||
      input.final === false ||
      task.parts.length > 0;
    if (
      segmented &&
      (!Number.isInteger(input.partIndex) ||
        input.partIndex < 0 ||
        input.partIndex > 19 ||
        input.partIndex !== task.parts.length)
    )
      return reject(`分段乱序或缺段；下一段必须是 ${task.parts.length}。`);
    if (input.final === false && calls.length)
      this.invalid("工具调用只能在最终分段提交。");
    const raw = (segmented ? task.parts.join("") : "") + (input.content ?? "");
    if (raw.length > 400000) this.invalid("累计正文不得超过 400000 字符。");
    const expected = input.contentChars ?? task.expectedChars;
    if (input.final === false) {
      task.parts.push(input.content ?? "");
      task.expectedChars = expected;
      return {
        taskId: task.taskId,
        status: task.status,
        accepted: true,
        final: false,
        nextPartIndex: task.parts.length,
        receivedChars: raw.length
      };
    }
    if (expected !== undefined && raw.length !== expected)
      return reject(
        `contentChars 不一致：期望 ${expected}，实际 ${raw.length}。`
      );
    const content = stripFence(raw);
    if (
      task.requiredFormat === "dw_preset_tags" &&
      (!/<推演>[\s\S]*?<\/推演>/.test(content) ||
        !/<交付>[\s\S]*?<\/交付>/.test(content))
    )
      return reject(
        "正文缺少成对的 <推演>...</推演> 或 <交付>...</交付> 标签。"
      );
    this.deliver(task, content, calls);
    this.terminal(task, "completed");
    return {
      taskId: task.taskId,
      status: "completed",
      accepted: true,
      deliveredChars: content.length,
      toolCallCount: calls.length
    };
  }
  terminal(task, status) {
    if (!["pending", "claimed"].includes(task.status)) return;
    task.status = status;
    task.completedAt = new Date(this.now()).toISOString();
    for (const timer of [task.heartbeat, task.deadline, task.warning])
      clearTimeout(timer);
    task.cleanup?.();
    for (const key of [
      "messages",
      "tools",
      "webPrompt",
      "parts",
      "expectedChars",
      "claimToken",
      "res",
      "heartbeat",
      "deadline",
      "warning",
      "cleanup"
    ])
      delete task[key];
    this.tasks.delete(task.taskId);
    this.tasks.set(task.taskId, task);
    const terminal = [...this.tasks.values()].filter((t) =>
      ["completed", "cancelled"].includes(t.status)
    );
    for (const old of terminal.slice(0, Math.max(0, terminal.length - 50)))
      this.tasks.delete(old.taskId);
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
    const usage = {
      prompt_tokens: Math.ceil(task.promptChars / 4),
      completion_tokens: Math.ceil(
        (content.length + JSON.stringify(toolCalls).length) / 4
      )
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
}

export const createSubagentRelayBroker = (options) =>
  new SubagentRelayBroker(options);

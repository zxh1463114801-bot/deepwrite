import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

function createQueue({ runtimeDir, targetUrl, now = Date.now }) {
  fs.mkdirSync(runtimeDir, { recursive: true });
  const file = path.join(runtimeDir, "jobs.json");
  let records = [],
    reservation = null;
  const hash = (value) =>
    crypto.createHash("sha256").update(String(value)).digest("hex");
  try {
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!Array.isArray(saved.records)) throw Error("Invalid job state");
    records = saved.records.map((r) => {
      if (
        typeof r.taskId !== "string" ||
        !["attempted", "sent"].includes(r.state) ||
        !Number.isFinite(r.at)
      )
        throw Error("Invalid job state");
      return { taskId: r.taskId, state: r.state, at: r.at };
    });
    if (saved.reservation) {
      const r = saved.reservation;
      if (
        typeof r.taskId !== "string" ||
        !/^[a-f0-9]{64}$/.test(r.ownerHash) ||
        !/^[a-f0-9]{64}$/.test(r.tokenHash) ||
        !Number.isFinite(r.expiresAt)
      )
        throw Error("Invalid reservation");
      reservation = r;
    }
  } catch (e) {
    if (e.code !== "ENOENT") throw Error("Job state cannot be read safely");
  }
  let pending = [];
  function save() {
    const tmp = file + "." + crypto.randomBytes(8).toString("hex") + ".tmp";
    fs.writeFileSync(
      tmp,
      JSON.stringify({ version: 1, records, reservation }),
      { mode: 0o600 }
    );
    fs.renameSync(tmp, file);
  }
  function expire() {
    if (reservation && reservation.expiresAt <= now()) reservation = null;
  }
  function update(tasks) {
    pending = tasks.filter((t) => t.status === "pending");
    // Never prune a known active task. Preserve terminal tombstones up to the
    // hard ceiling; fail closed instead of forgetting a send and duplicating it.
    expire();
    if (
      reservation &&
      !records.some((r) => r.taskId === reservation.taskId) &&
      !pending.some((t) => t.taskId === reservation.taskId)
    ) {
      reservation = null;
      save();
    }
  }
  function next(owner) {
    expire();
    if (reservation || records.length >= 10000) return null;
    const task = pending.find(
      (t) => !records.some((r) => r.taskId === t.taskId)
    );
    if (!task) return null;
    const reservationToken = crypto.randomBytes(24).toString("hex");
    reservation = {
      ownerHash: hash(owner),
      taskId: task.taskId,
      tokenHash: hash(reservationToken),
      expiresAt: now() + 30000
    };
    try {
      save();
    } catch (e) {
      reservation = null;
      throw e;
    }
    return {
      taskId: task.taskId,
      reservationToken,
      targetUrl,
      prompt: `[DW-AUTO:${task.taskId}]\n通过已有 DeepWrite Funnel 调用 claim_subagent_relay_task({taskId:"${task.taskId}"})。found=false 则停止。读取返回的 task.webPrompt 并严格按其生成，保留必需标签及返回的 claimToken；调用 submit_subagent_relay_task({taskId,claimToken,content,final:true}) 提交。不抢占或领取其他任务，不调用作品修改工具。`
    };
  }
  function match(input) {
    expire();
    return (
      reservation &&
      input.taskId === reservation.taskId &&
      hash(input.owner) === reservation.ownerHash &&
      hash(input.reservationToken) === reservation.tokenHash
    );
  }
  function begin(input) {
    if (
      !match(input) ||
      !pending.some((t) => t.taskId === input.taskId) ||
      records.some((r) => r.taskId === input.taskId)
    )
      return false;
    const entry = { taskId: input.taskId, state: "attempted", at: now() };
    records.push(entry);
    const oldExpiry = reservation.expiresAt;
    // A crashed browser must not block unrelated future tasks indefinitely.
    reservation.expiresAt = now() + 30000;
    try {
      save();
    } catch (e) {
      records.pop();
      reservation.expiresAt = oldExpiry;
      throw e;
    }
    return true;
  }
  function sent(input) {
    if (!match(input)) return false;
    const entry = records.find((r) => r.taskId === input.taskId);
    if (!entry || entry.state !== "attempted") return false;
    const oldAt = entry.at;
    entry.state = "sent";
    entry.at = now();
    const oldReservation = reservation;
    reservation = null;
    try {
      save();
    } catch (e) {
      entry.state = "attempted";
      entry.at = oldAt;
      reservation = oldReservation;
      throw e;
    }
    return true;
  }
  function release(input) {
    if (!match(input) || records.some((r) => r.taskId === input.taskId))
      return false;
    const previous = reservation;
    reservation = null;
    try {
      save();
    } catch (e) {
      reservation = previous;
      throw e;
    }
    return true;
  }
  return {
    update,
    next,
    begin,
    sent,
    release,
    records: () => records.map((r) => ({ ...r }))
  };
}
export { createQueue };

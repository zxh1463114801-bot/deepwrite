import config from "./private-config.js";

let ticking;
let dispatch;
let keepAlive;
const storage = globalThis.chrome.storage.local;
async function api(path, data) {
  const response = await globalThis.fetch(
    "http://127.0.0.1:" + config.port + path,
    {
      method: data === undefined ? "GET" : "POST",
      headers: {
        "X-DW-Auto-Key": config.token,
        "X-DW-Auto-Client": "extension",
        "Content-Type": "application/json"
      },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
      credentials: "omit",
      cache: "no-store",
      signal: globalThis.AbortSignal.timeout(45000)
    }
  );
  const result = await response.json();
  if (!response.ok)
    throw Object.assign(new Error(result.errorCode || "local_service_error"), {
      code: result.errorCode
    });
  return result;
}
function sameTarget(value) {
  try {
    const a = new globalThis.URL(value),
      b = new globalThis.URL(config.targetUrl);
    return (
      a.origin === b.origin &&
      a.pathname.replace(/\/$/, "") === b.pathname.replace(/\/$/, "")
    );
  } catch {
    return false;
  }
}
async function pageMessage(tabId, message) {
  try {
    return await globalThis.chrome.tabs.sendMessage(tabId, message);
  } catch {
    await globalThis.chrome.scripting.executeScript({
      target: { tabId },
      files: ["composer.js", "content.js"]
    });
    return globalThis.chrome.tabs.sendMessage(tabId, message);
  }
}
async function runTick() {
  const settings = await storage.get({ enabled: true, owner: "" });
  if (!settings.enabled || dispatch) return;
  if (!settings.owner) {
    settings.owner = globalThis.crypto.randomUUID();
    await storage.set({ owner: settings.owner });
  }
  const status = await api("/status");
  if (!status.counts?.pending) {
    await storage.set({
      lastStatus: status.errorCode || "waiting",
      lastCheck: Date.now()
    });
    return;
  }
  const tabs = (
    await globalThis.chrome.tabs.query({ url: "https://gemini.google.com/*" })
  ).filter((tab) => sameTarget(tab.url));
  let tab = tabs.sort((a, b) => a.id - b.id)[0];
  if (!tab) {
    await globalThis.chrome.tabs.create({
      url: config.targetUrl,
      active: false
    });
    await storage.set({
      lastStatus: "opening_background_tab",
      lastCheck: Date.now()
    });
    return;
  }
  const page = await pageMessage(tab.id, {
    type: "inspect",
    targetUrl: config.targetUrl
  });
  if (!page?.ready) {
    await storage.set({
      lastStatus: page?.reason || "page_unavailable",
      lastCheck: Date.now()
    });
    return;
  }
  const { job } = await api("/next", { owner: settings.owner });
  if (!job) return;
  if (!sameTarget(job.targetUrl)) throw new Error("target_mismatch");
  dispatch = { tabId: tab.id, owner: settings.owner, ...job };
  keepAlive = globalThis.setInterval(() => {
    void globalThis.chrome.runtime.getPlatformInfo();
  }, 15000);
  try {
    const result = await pageMessage(tab.id, { type: "dispatch", job });
    await storage.set({
      lastStatus: result?.sent ? "sent" : result?.reason || "uncertain",
      lastTaskId: job.taskId,
      lastCheck: Date.now()
    });
  } finally {
    globalThis.clearInterval(keepAlive);
    keepAlive = undefined;
    dispatch = undefined;
  }
}
function tick() {
  if (!ticking)
    ticking = runTick()
      .catch(async (error) => {
        await storage.set({
          lastStatus: error.code || "connection_unavailable",
          lastCheck: Date.now()
        });
      })
      .finally(() => {
        ticking = undefined;
      });
  return ticking;
}
globalThis.chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== globalThis.chrome.runtime.id) return;
  if (message.type === "job-update") {
    if (
      !dispatch ||
      sender.tab?.id !== dispatch.tabId ||
      !sameTarget(sender.url) ||
      message.taskId !== dispatch.taskId ||
      message.reservationToken !== dispatch.reservationToken ||
      !["begin", "sent", "release"].includes(message.operation)
    ) {
      respond({ ok: false, errorCode: "dispatch_mismatch" });
      return;
    }
    api("/" + message.operation, {
      owner: dispatch.owner,
      taskId: dispatch.taskId,
      reservationToken: dispatch.reservationToken
    }).then(respond, (error) =>
      respond({ ok: false, errorCode: error.code || "update_failed" })
    );
    return true;
  }
  if (message.type === "tick" && !sender.tab) {
    tick().then(() => respond({ ok: true }));
    return true;
  }
});
globalThis.chrome.runtime.onInstalled.addListener(() => {
  void tick();
});
globalThis.chrome.runtime.onStartup.addListener(() => {
  void tick();
});
globalThis.chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "relay-poll") void tick();
});
globalThis.chrome.alarms.create("relay-poll", { periodInMinutes: 0.5 });
globalThis.setInterval(() => {
  void tick();
}, 5000);
void tick();

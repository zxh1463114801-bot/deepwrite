import { URL } from "node:url";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { gunzipSync } from "node:zlib";

const payload = JSON.parse(
  gunzipSync(readFileSync(new URL("./customizations.json.gz", import.meta.url)))
);
function loadPlugin(name, window) {
  const file = payload.files.find(
    (row) => row.path === `extensions/plugins/${name}/index.js`
  );
  assert.ok(file, `Missing ${name}`);
  const module = { exports: {} };
  runInNewContext(Buffer.from(file.data, "base64").toString(), {
    module,
    window
  });
  return module.exports;
}
const date = "2020-01-01T00:00:00.000Z";
function session(sessionId = "old") {
  return {
    sessionId,
    revision: 1,
    generation: 1,
    sequence: 1,
    messageCount: 2,
    deleted: false,
    metadata: { createdAt: date, updatedAt: date }
  };
}
function controller() {
  const value = {
    history: { value: [] },
    messages: { value: [] },
    isBusy: { value: false },
    sessionId: { value: "active" },
    restores: []
  };
  value.restorePersistenceHistory = async (data) => {
    value.restores.push(data);
    value.history.value = data.items;
  };
  return value;
}
function runtime(controllers = new Map(), forbidSecondary = false) {
  const store = { controllers };
  const window = {
    document: {
      querySelector: () => ({
        __vue_app__: {
          config: {
            globalProperties: {
              $pinia: { _s: new Map([["conversation", store]]) }
            }
          }
        }
      })
    },
    crypto: { randomUUID: () => "synthetic-batch" }
  };
  if (forbidSecondary)
    Object.defineProperty(window, "__deepwriteDualChat", {
      get() {
        throw new Error("Removed secondary iframe accessed");
      }
    });
  return { window, store };
}
function recovery(options = {}) {
  const current = options.controller ?? controller();
  const { window } = runtime(
    new Map([["book", current]]),
    options.forbidSecondary
  );
  let listCalls = 0;
  window.deepwrite = {
    conversationPersistence: {
      history: {
        list: async () => {
          listCalls++;
          return options.list
            ? options.list()
            : { sessions: [session()], nextSessionId: null };
        }
      }
    }
  };
  const commands = [];
  let dispose;
  let shown = 0;
  const body = { textContent: "" };
  loadPlugin("history-list-recovery", window).activate({
    appVersion: "1.9.5",
    createPanel: () => ({ body, show: () => shown++ }),
    setInterval: () => {},
    registerCommand: (command) => commands.push(command),
    onDispose: (callback) => {
      dispose = callback;
    }
  });
  return {
    current,
    body,
    run: () => commands[0].run(),
    dispose: () => dispose(),
    calls: () => listCalls,
    shown: () => shown
  };
}

test("recovery restores the main window without accessing the removed iframe", async () => {
  const fixture = recovery({ forbidSecondary: true });
  await fixture.run();
  assert.equal(fixture.current.restores.length, 1);
  assert.equal(fixture.current.history.value[0].sessionId, "old");
});

for (const state of ["history", "messages", "isBusy"]) {
  test(`recovery preserves an occupied controller: ${state}`, async () => {
    const current = controller();
    current[state].value =
      state === "isBusy" ? true : [{ sessionId: "existing" }];
    const fixture = recovery({ controller: current });
    await fixture.run();
    assert.equal(fixture.calls(), 0);
    assert.equal(current.restores.length, 0);
  });
}

for (const fails of [false, true]) {
  test(`recovery disposal prevents pending ${fails ? "failed" : "successful"} reads from changing UI`, async () => {
    let resolve;
    let reject;
    const pending = new Promise((yes, no) => {
      resolve = yes;
      reject = no;
    });
    const fixture = recovery({ list: () => pending });
    const running = fixture.run();
    fixture.dispose();
    if (fails) reject(new Error("synthetic read failure"));
    else resolve({ sessions: [session()], nextSessionId: null });
    await running;
    assert.equal(fixture.current.restores.length, 0);
    assert.equal(fixture.body.textContent, "");
    assert.equal(fixture.shown(), 0);
  });
}

function retention({
  key = "conversation-history:book",
  current = controller(),
  forbidSecondary = false,
  listed = session(),
  activeSessionId = "active"
} = {}) {
  const { window, store } = runtime(
    new Map([["book", current]]),
    forbidSecondary
  );
  const calls = { commits: [], purges: [], deletes: [], flushes: [] };
  let stored = listed;
  store.flushPersistence = async (key) => calls.flushes.push(key);
  current.deleteConversation = async (id) => {
    calls.deletes.push(id);
    stored = { ...stored, revision: stored.revision + 1, deleted: true };
    return true;
  };
  const history = {
    list: async () => ({
      sessions: [listed],
      nextSessionId: null,
      activeSessionId
    }),
    session: async () => stored,
    metadataDetail: async () => {
      throw new Error("Unexpected metadata read");
    },
    commit: async (request) => {
      calls.commits.push(request);
      stored = { ...stored, revision: stored.revision + 1, deleted: true };
      return { batchId: request.batchId, revision: stored.revision };
    },
    purge: async (request) => {
      calls.purges.push(request);
      return { deleted: true };
    }
  };
  const sweepHistory = loadPlugin("history-retention", window).sweepHistory;
  return {
    calls,
    current,
    run: (preview = false) =>
      sweepHistory({
        persistence: { listHistoryKeys: async () => [key], history },
        cutoff: Date.parse("2021-01-01T00:00:00Z"),
        preview,
        isCancelled: () => false,
        runtime: window
      })
  };
}

test("retention handles legacy dual2 history as independent storage without iframe access", async () => {
  const fixture = retention({
    key: "conversation-history:dual2:book",
    forbidSecondary: true
  });
  const result = await fixture.run();
  assert.equal(result.failed, 0);
  assert.equal(result.deleted, 1);
  assert.equal(fixture.calls.deletes.length, 0);
  assert.equal(fixture.calls.flushes.length, 0);
  assert.equal(fixture.calls.commits.length, 1);
  assert.equal(fixture.calls.commits[0].key, "conversation-history:dual2:book");
  assert.equal(fixture.calls.purges[0].key, "conversation-history:dual2:book");
});

for (const state of ["selected", "busy", "hydrating", "current", "recent"]) {
  test(`retention protects main controller ${state} sessions`, async () => {
    const current = controller();
    current.history.value = [
      { sessionId: "old", updatedAt: date, current: false }
    ];
    if (state === "selected") current.sessionId.value = "old";
    if (state === "busy") current.isBusy.value = true;
    if (state === "hydrating") current.history.value = [];
    if (state === "current") current.history.value[0].current = true;
    if (state === "recent")
      current.history.value[0].updatedAt = "2022-01-01T00:00:00Z";
    const fixture = retention({ current });
    const result = await fixture.run();
    assert.equal(result.skipped, 1);
    assert.equal(result.deleted, 0);
    assert.equal(fixture.calls.purges.length, 0);
    assert.equal(fixture.calls.deletes.length, 0);
  });
}

test("retention removes an expired main history via its controller", async () => {
  const current = controller();
  current.history.value = [{ sessionId: "old", updatedAt: date }];
  const fixture = retention({ current });
  const result = await fixture.run();
  assert.equal(result.deleted, 1);
  assert.deepEqual(fixture.calls.deletes, ["old"]);
  assert.deepEqual(fixture.calls.flushes, ["conversation-history:book"]);
  assert.equal(fixture.calls.commits.length, 0);
  assert.equal(fixture.calls.purges[0].expectedRevision, 2);
});

test("retention preview and active storage selections never write", async () => {
  for (const active of [false, true]) {
    const fixture = retention({
      key: "conversation-history:orphan",
      activeSessionId: active ? "old" : "active"
    });
    const result = await fixture.run(!active);
    assert.equal(result.deleted, 0);
    assert.equal(fixture.calls.commits.length, 0);
    assert.equal(fixture.calls.purges.length, 0);
    assert.equal(active ? result.skipped : result.matched, 1);
  }
});

for (const state of ["history", "messages", "isBusy"]) {
  test(`recovery rechecks ${state} after the history read`, async () => {
    let resolve;
    const pending = new Promise((yes) => {
      resolve = yes;
    });
    const fixture = recovery({ list: () => pending });
    const running = fixture.run();
    fixture.current[state].value =
      state === "isBusy" ? true : [{ sessionId: "new" }];
    resolve({ sessions: [session()], nextSessionId: null });
    await running;
    assert.equal(fixture.current.restores.length, 0);
  });
}

test("retention skips invalid timestamps and empty drafts", async () => {
  for (const listed of [
    { ...session(), metadata: { updatedAt: "2020-02-30T00:00:00Z" } },
    { ...session(), messageCount: 0 }
  ]) {
    const fixture = retention({ key: "conversation-history:orphan", listed });
    const result = await fixture.run();
    assert.equal(result.deleted, 0);
    assert.equal(result.failed, 0);
    assert.equal(fixture.calls.commits.length, 0);
    assert.equal(fixture.calls.purges.length, 0);
  }
});

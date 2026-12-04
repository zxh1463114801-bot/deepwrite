import test from "node:test";
import assert from "node:assert/strict";
import "./extension/composer.js";
const { inspect, sameConversation, send } = globalThis.DWRelayComposer;

const targetUrl = "https://gemini.google.com/app/abcdef123";
const job = {
  targetUrl,
  taskId: "task-fixture-1",
  prompt: "[DW-AUTO:task-fixture-1] synthetic dispatch"
};
function fixture() {
  const events = [];
  const editor = {
    textContent: "",
    getClientRects: () => [{}],
    closest: () => null,
    querySelector: () => null,
    replaceChildren(node) {
      events.push("edit");
      this.textContent = node.textContent;
    },
    dispatchEvent(event) {
      events.push(event.type);
    }
  };
  const button = {
    disabled: false,
    getClientRects: () => [{}],
    closest: () => null,
    getAttribute: (key) => (key === "aria-label" ? "Send message" : null),
    click() {
      events.push("click");
      doc.userQueries.push({ textContent: job.prompt });
      editor.textContent = "";
    }
  };
  const doc = {
    location: { href: targetUrl },
    userQueries: [],
    buttons: [],
    dialogs: [],
    sendButtons: [button],
    editors: [editor],
    createElement: () => ({ textContent: "" }),
    defaultView: {
      InputEvent: class {
        constructor(type) {
          this.type = type;
        }
      }
    },
    querySelectorAll(selector) {
      if (selector === "button") return this.buttons;
      if (selector.includes('role="dialog"')) return this.dialogs;
      if (selector.startsWith("rich-textarea")) return this.editors;
      if (selector.startsWith("button.send-button")) return this.sendButtons;
      if (selector === "user-query .query-text") return this.userQueries;
      throw new Error("Unexpected selector " + selector);
    }
  };
  const deps = {
    begin: async () => {
      events.push("begin");
    },
    sent: async () => {
      events.push("sent");
    },
    release: async () => {
      events.push("release");
    },
    delay: async () => {}
  };
  return { doc, editor, button, events, deps };
}
test("account and conversation routes remain exact, query parameters may differ", () => {
  assert.equal(sameConversation(targetUrl + "?pageId=none", targetUrl), true);
  assert.equal(
    sameConversation("https://gemini.google.com/u/1/app/abcdef123", targetUrl),
    false
  );
  assert.equal(
    sameConversation("https://other.example/app/abcdef123", targetUrl),
    false
  );
  assert.equal(
    sameConversation("https://gemini.google.com/app", targetUrl),
    false
  );
});
test("a user draft is preserved without persisting a send intent or clicking", async () => {
  const f = fixture();
  f.editor.textContent = "my unsent chapter notes";
  const result = await send(f.doc, job, f.deps);
  assert.equal(result.reason, "existing_draft");
  assert.equal(f.editor.textContent, "my unsent chapter notes");
  assert.deepEqual(f.events, ["release"]);
});
test("a generating response blocks dispatch", async () => {
  const f = fixture();
  f.doc.buttons = [{ ...f.button, getAttribute: () => "Stop response" }];
  assert.equal(inspect(f.doc, targetUrl).reason, "generating");
  assert.equal((await send(f.doc, job, f.deps)).sent, false);
  assert.deepEqual(f.events, ["release"]);
});
test("open dialog or ambiguous composers block dispatch", () => {
  const f = fixture();
  f.doc.dialogs = [f.button];
  assert.equal(inspect(f.doc, targetUrl).reason, "dialog_open");
  f.doc.dialogs = [];
  f.doc.editors.push({ ...f.editor });
  assert.equal(inspect(f.doc, targetUrl).reason, "composer_unavailable");
});
test("send intent is durable before a single DOM click and confirmed in the user turn", async () => {
  const f = fixture();
  const result = await send(f.doc, job, f.deps);
  assert.equal(result.sent, true);
  assert.deepEqual(f.events, ["begin", "edit", "input", "click", "sent"]);
});
test("route changes while begin is in flight do not fill or click", async () => {
  const f = fixture();
  f.deps.begin = async () => {
    f.events.push("begin");
    f.doc.location.href = "https://gemini.google.com/app/123456";
  };
  const result = await send(f.doc, job, f.deps);
  assert.equal(result.uncertain, true);
  assert.deepEqual(f.events, ["begin"]);
});
test("a previously visible dispatch is acknowledged without another click", async () => {
  const f = fixture();
  f.doc.userQueries.push({ textContent: job.prompt });
  const result = await send(f.doc, job, f.deps);
  assert.equal(result.reason, "already_visible");
  assert.deepEqual(f.events, ["begin", "sent"]);
});
test("a concurrent user edit stops before clicking and is preserved", async () => {
  const f = fixture();
  f.doc.sendButtons = [];
  f.deps.delay = async () => {
    f.editor.textContent = "new user draft";
  };
  const result = await send(f.doc, job, f.deps);
  assert.equal(result.reason, "composer_changed");
  assert.equal(f.editor.textContent, "new user draft");
  assert.equal(f.events.includes("click"), false);
});
test("a disabled or stop button is never used as send", async () => {
  const f = fixture();
  f.doc.sendButtons = [
    { ...f.button, disabled: true },
    { ...f.button, getAttribute: () => "Stop response" }
  ];
  assert.equal(
    (await send(f.doc, job, f.deps)).reason,
    "send_button_unavailable"
  );
  assert.equal(f.events.includes("click"), false);
  assert.equal(f.events.includes("release"), false);
});
test("an unconfirmed click remains uncertain and does not send or release twice", async () => {
  const f = fixture();
  f.button.click = () => {
    f.events.push("click");
  };
  const result = await send(f.doc, job, f.deps);
  assert.equal(result.reason, "send_unconfirmed");
  assert.deepEqual(f.events, ["begin", "edit", "input", "click"]);
});
test("failed intent persistence prevents touching the webpage", async () => {
  const f = fixture();
  f.deps.begin = async () => {
    throw new Error("disk failure");
  };
  await assert.rejects(send(f.doc, job, f.deps), /disk failure/);
  assert.deepEqual(f.events, []);
});

test("Gemini aria-only send button works without legacy class or data-test-id", async () => {
  const f = fixture();
  const originalQuery = f.doc.querySelectorAll.bind(f.doc);
  f.doc.querySelectorAll = (selector) => {
    if (selector.startsWith("button.send-button"))
      return selector.includes('button[aria-label="Send message"]')
        ? [f.button]
        : [];
    return originalQuery(selector);
  };
  const result = await send(f.doc, job, f.deps);
  assert.equal(result.sent, true);
  assert.deepEqual(f.events, ["begin", "edit", "input", "click", "sent"]);
});

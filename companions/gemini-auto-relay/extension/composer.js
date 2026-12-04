(function (root) {
  "use strict";
  function sameConversation(current, target) {
    try {
      const a = new globalThis.URL(current),
        b = new globalThis.URL(target);
      return (
        a.origin === "https://gemini.google.com" &&
        a.origin === b.origin &&
        /^\/(?:u\/\d+\/)?app\/[a-f0-9]+\/?$/.test(a.pathname) &&
        a.pathname.replace(/\/$/, "") === b.pathname.replace(/\/$/, "")
      );
    } catch {
      return false;
    }
  }
  function visible(element) {
    return (
      !!element &&
      element.getClientRects().length > 0 &&
      !element.closest('[hidden],[aria-hidden="true"]')
    );
  }
  function inspect(doc, target) {
    if (!sameConversation(doc.location.href, target))
      return { ready: false, reason: "wrong_conversation" };
    if (
      [...doc.querySelectorAll("button")].some(
        (button) =>
          visible(button) &&
          /^(stop|stop response|stop generating|停止|停止回答|停止生成)/i.test(
            button.getAttribute("aria-label") || ""
          )
      )
    ) {
      return { ready: false, reason: "generating" };
    }
    if (
      [...doc.querySelectorAll('[role="dialog"],[role="alertdialog"]')].some(
        visible
      )
    ) {
      return { ready: false, reason: "dialog_open" };
    }
    const editors = [
      ...doc.querySelectorAll(
        'rich-textarea .ql-editor[contenteditable="true"][role="textbox"]'
      )
    ].filter(visible);
    if (editors.length !== 1)
      return { ready: false, reason: "composer_unavailable" };
    const editor = editors[0];
    if (
      (editor.textContent || "").replace(/[\u200b\u00a0]/g, "").trim() ||
      editor.querySelector('img,[contenteditable="false"]')
    ) {
      return { ready: false, reason: "existing_draft" };
    }
    return { ready: true, editor };
  }
  function promptVisible(doc, taskId) {
    return [...doc.querySelectorAll("user-query .query-text")].some((query) =>
      (query.textContent || "").includes("[DW-AUTO:" + taskId + "]")
    );
  }
  async function send(
    doc,
    job,
    {
      begin,
      sent,
      release,
      delay = (ms) =>
        new Promise((resolve) => globalThis.setTimeout(resolve, ms))
    }
  ) {
    const state = inspect(doc, job.targetUrl);
    if (!state.ready) {
      await release();
      return { sent: false, reason: state.reason };
    }
    if (promptVisible(doc, job.taskId)) {
      await begin();
      await sent();
      return { sent: true, reason: "already_visible" };
    }
    await begin();
    // Persist the send intent before touching the composer. An ambiguous failure must not send twice.
    const verify = inspect(doc, job.targetUrl);
    if (!verify.ready)
      return { sent: false, reason: "changed_after_begin", uncertain: true };
    const editor = verify.editor;
    const paragraph = doc.createElement("p");
    paragraph.textContent = job.prompt;
    editor.replaceChildren(paragraph);
    const InputEventType = doc.defaultView.InputEvent;
    editor.dispatchEvent(
      new InputEventType("input", {
        bubbles: true,
        inputType: "insertText",
        data: job.prompt
      })
    );
    let button;
    for (let attempt = 0; attempt < 30; attempt++) {
      if (
        !sameConversation(doc.location.href, job.targetUrl) ||
        (editor.textContent || "").trim() !== job.prompt.trim()
      ) {
        return { sent: false, reason: "composer_changed", uncertain: true };
      }
      button = [
        ...doc.querySelectorAll(
          'button.send-button,button[data-test-id="send-button"],button[aria-label="Send message"],button[aria-label="发送消息"],button[aria-label="发送"]'
        )
      ].find(
        (item) =>
          visible(item) &&
          !item.disabled &&
          item.getAttribute("aria-disabled") !== "true" &&
          !/stop|停止/i.test(item.getAttribute("aria-label") || "")
      );
      if (button) break;
      await delay(100);
    }
    if (!button)
      return {
        sent: false,
        reason: "send_button_unavailable",
        uncertain: true
      };
    button.click();
    for (let attempt = 0; attempt < 50; attempt++) {
      if (promptVisible(doc, job.taskId)) {
        await sent();
        return { sent: true, reason: "submitted" };
      }
      await delay(100);
    }
    return { sent: false, reason: "send_unconfirmed", uncertain: true };
  }
  const api = { sameConversation, inspect, send };
  root.DWRelayComposer = api;
})(typeof globalThis === "object" ? globalThis : this);

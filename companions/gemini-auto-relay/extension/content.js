(() => {
  "use strict";
  if (globalThis.dwRelayContentReady) return;
  globalThis.dwRelayContentReady = true;
  let busy = false;
  globalThis.chrome.runtime.onMessage.addListener(
    (message, sender, respond) => {
      if (sender.id !== globalThis.chrome.runtime.id) return;
      if (message.type === "inspect") {
        const result = globalThis.DWRelayComposer.inspect(
          globalThis.document,
          message.targetUrl
        );
        respond({ ready: result.ready, reason: result.reason });
        return;
      }
      if (message.type !== "dispatch" || busy) return;
      busy = true;
      const job = message.job;
      const update = async (operation) => {
        const result = await globalThis.chrome.runtime.sendMessage({
          type: "job-update",
          operation,
          taskId: job.taskId,
          reservationToken: job.reservationToken
        });
        if (!result?.ok)
          throw new Error(result?.errorCode || "job_update_failed");
      };
      globalThis.DWRelayComposer.send(globalThis.document, job, {
        begin: () => update("begin"),
        sent: () => update("sent"),
        release: () => update("release")
      })
        .then(respond, () =>
          respond({ sent: false, uncertain: true, reason: "dispatch_failed" })
        )
        .finally(() => {
          busy = false;
        });
      return true;
    }
  );
})();

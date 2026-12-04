const labels = {
  waiting: "等待 DW 派单",
  sent: "接单指令已发送",
  existing_draft: "等待输入框草稿清空",
  generating: "等待 Gemini 完成本轮",
  composer_unavailable: "等待网页就绪",
  connection_unavailable: "等待本机接力服务",
  opening_background_tab: "正在后台打开接单对话",
  uncertain: "发送状态待核对，已停止重复发送",
  send_unconfirmed: "发送结果待核对，已停止重复发送",
  changed_after_begin: "页面已变化，待核对",
  send_button_unavailable: "未找到发送按钮，请检查接单对话",
  wrong_conversation: "等待专用接单对话",
  dialog_open: "等待网页弹窗处理"
};
async function update() {
  const state = await globalThis.chrome.storage.local.get({
    enabled: true,
    lastStatus: "waiting",
    lastTaskId: ""
  });
  globalThis.document.getElementById("state").textContent = state.enabled
    ? "自动接单已开启"
    : "自动接单已暂停";
  globalThis.document.getElementById("last").textContent =
    labels[state.lastStatus] || state.lastStatus;
  globalThis.document.getElementById("toggle").textContent = state.enabled
    ? "暂停"
    : "继续";
}
globalThis.document.getElementById("toggle").onclick = async () => {
  const state = await globalThis.chrome.storage.local.get({ enabled: true });
  await globalThis.chrome.storage.local.set({ enabled: !state.enabled });
  await globalThis.chrome.runtime.sendMessage({ type: "tick" });
  await update();
};
void update();

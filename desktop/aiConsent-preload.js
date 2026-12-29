// 確認の窓（aiConsent.html）専用の preload。出せるのは「表示する内容を受け取る」と「決定を返す」だけ。
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("graphyAiConsent", {
  onShow: (cb) => {
    ipcRenderer.on("ai-consent:show", (_e, payload) => cb(payload));
    ipcRenderer.send("ai-consent:ready");
  },
  decide: (approve) => ipcRenderer.send("ai-consent:decide", approve === true),
});

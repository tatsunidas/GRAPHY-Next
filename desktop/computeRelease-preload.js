// GPU の解放の確認（computeRelease.html）専用の preload。出せるのは「表示する内容を受け取る」と「決定を返す」だけ。
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("graphyRelease", {
  onShow: (cb) => {
    ipcRenderer.on("compute-release:show", (_e, view) => cb(view));
    ipcRenderer.send("compute-release:ready");
  },
  decide: (release) => ipcRenderer.send("compute-release:decide", release === true),
});

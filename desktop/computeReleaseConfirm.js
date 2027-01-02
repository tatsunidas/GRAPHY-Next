// 実行中のジョブがある GPU の解放の確認の窓（main が描く。表の無いネイティブの確認では、どのジョブかを出せない）。
// 決定を受け付けるのはこの窓の webContents からだけ。閉じる・Esc は「やめる」。

const { BrowserWindow, ipcMain } = require("electron");
const path = require("node:path");

const STRINGS = {
  ja: {
    title: "GPU を解放しますか？",
    lead: "計算機{names}で、実行中のジョブが {n} 件あります。",
    consequence: "解放すると、このジョブは失敗します。",
    consequenceMany: "解放すると、これらのジョブは失敗します。",
    unknownLead: "計算機{names}で実行中のジョブがあるか、確かめられませんでした。",
    unknownConsequence: "実行中のジョブがある場合、解放すると失敗します。",
    name: "「{name}」",
    colJob: "ジョブ",
    colState: "状態",
    colStarted: "始めた時刻",
    running: "実行中",
    keep: "やめる",
    release: "解放する",
  },
  en: {
    title: "Release the GPU?",
    lead: "Running jobs on {names}: {n}.",
    consequence: "Releasing the GPU will make this job fail.",
    consequenceMany: "Releasing the GPU will make these jobs fail.",
    unknownLead: "Could not check whether jobs are running on {names}.",
    unknownConsequence: "Any running job will fail if you release the GPU.",
    name: " \"{name}\"",
    colJob: "Job",
    colState: "State",
    colStarted: "Started",
    running: "Running",
    keep: "Cancel",
    release: "Release",
  },
};

const fill = (s, vars) => s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ""));

/** 窓に出す内容。jobs が null のときは、計算機の名前は labels から取る。 */
function buildView({ jobs, labels }, locale) {
  const s = STRINGS[locale] || STRINGS.ja;
  const used = jobs ? [...new Set(jobs.map((j) => j.endpointLabel || j.endpointId))] : labels;
  const names = used.map((name) => fill(s.name, { name })).join(locale === "en" ? "," : "");
  const time = (v) => {
    const d = v == null ? null : new Date(typeof v === "number" && v < 1e11 ? v * 1000 : v);
    return d && !Number.isNaN(d.getTime())
      ? `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`
      : "—";
  };
  return {
    title: s.title,
    lead: fill(jobs ? s.lead : s.unknownLead, { names, n: jobs ? jobs.length : 0 }),
    consequence: jobs ? (jobs.length > 1 ? s.consequenceMany : s.consequence) : s.unknownConsequence,
    columns: jobs ? [s.colJob, s.colState, s.colStarted] : [],
    rows: (jobs || []).map((j) => [
      [j.pluginName || j.pluginId || j.id, j.itemKey].filter(Boolean).join(" / "),
      s.running,
      time(j.startedAt),
    ]),
    keep: s.keep,
    release: s.release,
  };
}

let open = null; // { id, finish, view }

ipcMain.on("compute-release:ready", (e) => {
  if (open && e.sender.id === open.id) e.sender.send("compute-release:show", open.view);
});
ipcMain.on("compute-release:decide", (e, release) => {
  if (open && e.sender.id === open.id) open.finish(release === true);
});

/** @returns Promise<boolean> 解放してよいなら true。確認の窓が開いている間の次の要求は false。 */
function ask(parent, info, locale) {
  if (open) return Promise.resolve(false);
  return new Promise((resolve) => {
    const view = buildView(info, locale);
    const usable = parent && !parent.isDestroyed() ? parent : undefined;
    const win = new BrowserWindow({
      parent: usable,
      modal: !!usable,
      width: 640,
      height: 340,
      useContentSize: true,
      title: view.title,
      show: false,
      autoHideMenuBar: true,
      minimizable: false,
      maximizable: false,
      webPreferences: {
        preload: path.join(__dirname, "computeRelease-preload.js"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
      },
    });
    let done = false;
    function finish(release) {
      if (done) return;
      done = true;
      open = null;
      if (!win.isDestroyed()) win.destroy();
      resolve(release);
    }
    open = { id: win.webContents.id, finish, view };
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (ev) => ev.preventDefault());
    win.on("closed", () => finish(false));
    win.once("ready-to-show", () => win.show());
    win.loadFile(path.join(__dirname, "computeRelease.html"));
  });
}

module.exports = { ask, buildView, STRINGS };

// Electron preload（sandbox 互換）。レンダラ(React)が backend を叩けるよう API ベース URL を注入する。
// sandbox 下では require が制限されるため、config.json を読まず process.argv（main.js が
// additionalArguments で渡す --graphy-api-base）から受け取る。
const { contextBridge, ipcRenderer } = require("electron");

function argValue(name) {
  const prefix = `--${name}=`;
  const found = process.argv.find((a) => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : null;
}

const apiBase = argValue("graphy-api-base") || "http://localhost:8080";
contextBridge.exposeInMainWorld("__GRAPHY_API_BASE__", apiBase);

// セキュリティ状態（環境設定での確認用）。preload で実値を読める。
contextBridge.exposeInMainWorld("__GRAPHY_SECURITY__", {
  contextIsolation: process.contextIsolated === true,
  sandbox: process.sandboxed === true,
});

// デスクトップ専用 API（ネイティブダイアログ等）。main プロセスへ橋渡し。
contextBridge.exposeInMainWorld("graphyDesktop", {
  pickImportPaths: () => ipcRenderer.invoke("graphy:pick-import"),
  // 単一の出力先フォルダを選ぶ（SeriesExtractor のコピー先など）。
  pickDirectory: () => ipcRenderer.invoke("graphy:pick-directory"),
  // 常駐（閉じてもトレイに残る・ログイン時に起動する）の設定。メインの窓だけが読み書きできる（main が送信元を確かめる）。
  getBackground: () => ipcRenderer.invoke("graphy:background-get"),
  setBackground: (patch) => ipcRenderer.invoke("graphy:background-set", patch),
  // 外部 AI クライアント（MCP）の接続の設定。メインの窓だけが読み書きできる（main が送信元を確かめ、オンにするときの確認も main が描く）。
  getMcp: () => ipcRenderer.invoke("graphy:mcp-get"),
  setMcp: (patch) => ipcRenderer.invoke("graphy:mcp-set", patch),
  // 機能の使用回数（この端末の中だけ）。数えるのは書き込みだけ。読み出し・消去・書き出しはメインの窓だけ（main が送信元を確かめる）。
  countUsage: (id) => ipcRenderer.send("graphy:usage-count", id),
  getUsage: () => ipcRenderer.invoke("graphy:usage-get"),
  setUsage: (patch) => ipcRenderer.invoke("graphy:usage-set", patch),
  clearUsage: () => ipcRenderer.invoke("graphy:usage-clear"),
  exportUsage: () => ipcRenderer.invoke("graphy:usage-export"),
  openViewer: (screen) => ipcRenderer.invoke("graphy:open-viewer", screen),
  focusMain: () => ipcRenderer.invoke("graphy:focus-main"),
  // 外部（RIS など）から「この検査を開く」を受ける。main が解釈・検証した要求だけが来る。購読を外す関数を返す。
  onExternalOpen: (cb) => {
    const h = (_e, parsed) => cb(parsed);
    ipcRenderer.on("graphy:external-open", h);
    return () => ipcRenderer.removeListener("graphy:external-open", h);
  },
  // 受け取れる状態になったと main に知らせる（これまでに溜まった要求が届く）。
  externalOpenReady: () => ipcRenderer.send("graphy:external-open-ready"),
  // 接続中の全ディスプレイ情報を取得（モニター診断パネル用）。
  listDisplays: () => ipcRenderer.invoke("graphy:list-displays"),
  // 指定モニターに目視テストパターンをフルスクリーン表示する。
  openMonitorQc: (displayId) => ipcRenderer.invoke("graphy:open-monitor-qc", displayId),
  // PNG dataURL を OS のネイティブドラッグに乗せて外部へ書き出す。
  startDrag: (dataUrl, filename) => ipcRenderer.send("graphy:start-drag", { dataUrl, filename }),
  // PNG dataURL をクリップボードへ書く。成否を返す。
  copyImage: (dataUrl) => ipcRenderer.invoke("graphy:copy-image", dataUrl),
  // OS 標準のメモリ/システムモニタを起動する。
  openMemoryMonitor: () => ipcRenderer.invoke("graphy:open-memory-monitor"),
  // OS の物理メモリ量を取得（ボリューム構築のバジェット決定用）。
  getMemoryInfo: () => ipcRenderer.invoke("graphy:get-memory-info"),
  // Chromium の GPU 機能状態と GPU 一覧（描画環境の自己診断用）。
  getGpuStatus: () => ipcRenderer.invoke("graphy:gpu-status"),
  // GPU の搭載メモリ（設定＞描画環境）。取れなければ null。
  getGpuMemory: () => ipcRenderer.invoke("graphy:gpu-memory"),
  getGpuMemoryFree: () => ipcRenderer.invoke("graphy:gpu-memory-free"),
  // 描画に使う GPU の選択（設定＞描画環境。反映は再起動）。
  getRenderPrefs: () => ipcRenderer.invoke("graphy:render-prefs-get"),
  setRenderPrefs: (prefs) => ipcRenderer.invoke("graphy:render-prefs-set", prefs),
  retryRenderPrefs: () => ipcRenderer.invoke("graphy:render-prefs-retry"),
  // 外部 URL / mailto を OS の既定アプリで開く。
  openExternal: (url) => ipcRenderer.send("graphy:open-external", url),
  // GitHub Releases の最新版情報を取得（更新確認）。失敗時 null。
  checkForUpdate: () => ipcRenderer.invoke("graphy:check-update"),
  // アプリ内の自動更新（Windows・AppImage。start の mode は "now" | "onQuit"。進捗は onUpdateState）。
  updateStart: (mode) => ipcRenderer.invoke("graphy:update-start", mode),
  updateCancel: () => ipcRenderer.invoke("graphy:update-cancel"),
  updateState: () => ipcRenderer.invoke("graphy:update-state"),
  onUpdateState: (cb) => {
    const h = (_e, st) => cb(st);
    ipcRenderer.on("graphy:update-state", h);
    return () => ipcRenderer.removeListener("graphy:update-state", h);
  },
  // アプリ全体を再起動する（DICOM 自局設定などの反映用）。
  relaunch: () => ipcRenderer.invoke("graphy:relaunch"),
  // DB フォルダ（索引と DICOM 保管庫）。選択と最終確認のダイアログは main が出す。
  // DIMSE TLS のパスワード（OS のキーチェーンに預ける。値は返らない）
  tlsPasswordSet: (which, value) => ipcRenderer.invoke("graphy:tls-password-set", { which, value }),
  tlsPasswordStatus: () => ipcRenderer.invoke("graphy:tls-password-status"),
  // 受信時の匿名化の鍵の書き出し（main が保存ダイアログを出して直接書く。値は返らない）
  receiveAnonKeyExport: () => ipcRenderer.invoke("graphy:receive-anon-key-export"),
  // プラグイン導入の同意（有効にする前に main が確認ダイアログを出す）
  pluginInstallOptIn: (enabled) => ipcRenderer.invoke("graphy:plugin-install-opt-in", { enabled: enabled === true }),
  // プラグインの外部通信（host.net）: 通信先の同意と秘密。秘密の値を返す口は無い（main の pluginNet.js）
  pluginNetConsent: (pluginId) => ipcRenderer.invoke("graphy:plugin-net-consent", pluginId),
  pluginSecretSet: (pluginId, name, value) => ipcRenderer.invoke("graphy:plugin-secret-set", { pluginId, name, value }),
  pluginSecretStatus: (pluginId, name) => ipcRenderer.invoke("graphy:plugin-secret-status", { pluginId, name }),
  pluginSecretClear: (pluginId, name) => ipcRenderer.invoke("graphy:plugin-secret-clear", { pluginId, name }),
  pluginNetGrant: (pluginId, name) => ipcRenderer.invoke("graphy:plugin-net-grant", { pluginId, name }),
  dbFoldersList: () => ipcRenderer.invoke("graphy:db-folders-list"),
  dbFoldersCreate: (title) => ipcRenderer.invoke("graphy:db-folders-create", { title }),
  dbFoldersPick: (title) => ipcRenderer.invoke("graphy:db-folders-pick", { title }),
  dbFoldersSwitch: (folder) => ipcRenderer.invoke("graphy:db-folders-switch", { folder }),
  dbFoldersForget: (folder) => ipcRenderer.invoke("graphy:db-folders-forget", { folder }),
  // 荷物の取り込み。引数にパスは無い（取り込み元は main のダイアログで利用者が選ぶ）
  dbImportStart: () => ipcRenderer.invoke("graphy:db-import-start"),
  dbImportStatus: (jobId) => ipcRenderer.invoke("graphy:db-import-status", { jobId }),
  // ネイティブダイアログ後にレンダラのキーボードフォーカスを復帰させる。
  refocus: () => ipcRenderer.send("graphy:refocus"),
  // Window メニュー: この窓のフルスクリーン・最大化・最小化・元に戻す、と今の状態。
  windowControl: (action) => ipcRenderer.invoke("graphy:window-control", action),
  windowState: () => ipcRenderer.invoke("graphy:window-state"),
  // アプリを終了する（File ＞ 終了）。実行中の処理があれば、main が確認のダイアログを出す。
  requestQuit: () => ipcRenderer.invoke("graphy:request-quit"),
  // API キー等の秘密情報。**取り出す口は無い**（平文を main の外へ出さないため）。
  // 分かるのは「入っているか」「OS のキーチェーンが使えるか」だけ。
  secretSet: (key, value) => ipcRenderer.invoke("graphy:secret-set", { key, value }),
  secretStatus: (key) => ipcRenderer.invoke("graphy:secret-status", key),
  secretClear: (key) => ipcRenderer.invoke("graphy:secret-clear", key),
  // Gemini への中継（CSP でレンダラからは外部 API に届かないため main が肩代わりする）。
  aiGenerate: (req) => ipcRenderer.invoke("graphy:ai-generate", req),
  // 用途 → どこへ何で送るか（同意ダイアログの宛先表示に使う）。
  aiResolve: (capability) => ipcRenderer.invoke("graphy:ai-resolve", capability),
  aiImageGenerate: (req) => ipcRenderer.invoke("graphy:ai-image-generate", req),
  aiReportDraftCheck: () => ipcRenderer.invoke("graphy:ai-report-draft-check"),
  aiReportDraft: (req) => ipcRenderer.invoke("graphy:ai-report-draft", req),
  aiSendLogOpen: () => ipcRenderer.invoke("graphy:ai-sendlog-open"),
  // 会話。アシスタント窓（#assistant）以外から呼ぶと main が forbidden を返す。
  aiChat: (req) => ipcRenderer.invoke("graphy:ai-chat", req),
  assistantMicAccess: () => ipcRenderer.invoke("graphy:assistant-mic-access"),
  aiTranscribe: (req) => ipcRenderer.invoke("graphy:ai-transcribe", req),
  aiChatCancel: (sessionId) => ipcRenderer.invoke("graphy:ai-chat-cancel", sessionId),
  // ストリームの差分。購読解除の関数を返す。
  onAiChatEvent: (cb) => {
    const handler = (_e, ev) => cb(ev);
    ipcRenderer.on("graphy:ai-chat-event", handler);
    return () => ipcRenderer.removeListener("graphy:ai-chat-event", handler);
  },
  // アシスタント窓から 2D ビューアへの表示操作（アシスタント窓以外は main が forbidden）。
  assistantViewerCmd: (sessionId, cmd) => ipcRenderer.invoke("graphy:assistant-viewer-cmd", sessionId, cmd),
  // マクロの保存（アシスタント窓以外は main が forbidden）。
  assistantJournalList: () => ipcRenderer.invoke("graphy:assistant-journal-list"),
  // AI への要求の記録（本文なし）。アシスタント窓以外は main が forbidden。
  assistantRequestLogSummary: () => ipcRenderer.invoke("graphy:assistant-requestlog-summary"),
  assistantRequestLogClear: () => ipcRenderer.invoke("graphy:assistant-requestlog-clear"),
  // 回帰評価（固定質問セット）の結果の保存と一覧。アシスタント窓以外は main が forbidden。
  assistantEvalAppend: (run) => ipcRenderer.invoke("graphy:assistant-eval-append", run),
  assistantEvalList: () => ipcRenderer.invoke("graphy:assistant-eval-list"),
  assistantPluginToolsList: () => ipcRenderer.invoke("graphy:assistant-plugin-tools-list"),
  assistantPluginToolsSet: (pluginId, on) => ipcRenderer.invoke("graphy:assistant-plugin-tools-set", pluginId, on),
  assistantMacrosList: () => ipcRenderer.invoke("graphy:assistant-macros-list"),
  assistantMacrosSave: (macro) => ipcRenderer.invoke("graphy:assistant-macros-save", macro),
  assistantMacrosDelete: (id) => ipcRenderer.invoke("graphy:assistant-macros-delete", id),
  assistantPluginSkillsList: () => ipcRenderer.invoke("graphy:assistant-plugin-skills-list"),
  assistantSkillsList: () => ipcRenderer.invoke("graphy:assistant-skills-list"),
  assistantSkillsSave: (skill) => ipcRenderer.invoke("graphy:assistant-skills-save", skill),
  assistantSkillsDelete: (id) => ipcRenderer.invoke("graphy:assistant-skills-delete", id),
  // 2D ビューア窓側: main が中継してきた命令を受け、結果を返す。受けた命令は 2D 窓が許可リストで再検証する。
  onViewerCmd: (cb) => {
    const handler = (_e, cmd) => cb(cmd);
    ipcRenderer.on("graphy:viewer-cmd", handler);
    return () => ipcRenderer.removeListener("graphy:viewer-cmd", handler);
  },
  viewerCmdResult: (reqId, result) => ipcRenderer.send("graphy:viewer-cmd-result", reqId, result),
  // ローカル AI（この PC の軽量 LLM）の導入・状態。ダウンロードと削除は main が確認ダイアログを出す。
  aiLocalStatus: () => ipcRenderer.invoke("graphy:ai-local-status"),
  aiLocalInstall: (modelId) => ipcRenderer.invoke("graphy:ai-local-install", { modelId }),
  aiLocalCancel: () => ipcRenderer.invoke("graphy:ai-local-cancel"),
  aiLocalImport: (allowUnverified) => ipcRenderer.invoke("graphy:ai-local-import", { allowUnverified: !!allowUnverified }),
  aiLocalCheck: (role) => ipcRenderer.invoke("graphy:ai-local-check", role),
  aiLocalRemoveStt: () => ipcRenderer.invoke("graphy:ai-local-remove-stt"),
  aiLocalRole: (role) => ipcRenderer.invoke("graphy:ai-local-role", role),
  aiLocalRemove: () => ipcRenderer.invoke("graphy:ai-local-remove"),
  onAiLocalEvent: (cb) => {
    const handler = (_e, ev) => cb(ev);
    ipcRenderer.on("graphy:ai-local-event", handler);
    return () => ipcRenderer.removeListener("graphy:ai-local-event", handler);
  },
  // 提供元の一覧と既定。鍵の値は返らない（有無だけ）。
  aiProvidersGet: () => ipcRenderer.invoke("graphy:ai-providers-get"),
  aiProvidersSet: (cfg) => ipcRenderer.invoke("graphy:ai-providers-set", cfg),
  // 既定の切り替えだけ。**この口からは新しい送信先が生えない**ので確認を出さない。
  aiDefaultsSet: (defaults) => ipcRenderer.invoke("graphy:ai-defaults-set", defaults),
  // 検査だけ（書かない）。検査規則をレンダラに二重化しないための口。
  aiProvidersValidate: (cfg) => ipcRenderer.invoke("graphy:ai-providers-validate", cfg),
  // 疎通確認。送る内容は main が決める（呼び出し側は提供元と用途だけ）。
  aiTestConnection: (providerId, capability) =>
    ipcRenderer.invoke("graphy:ai-test-connection", { providerId, capability }),
  // モデル名の一覧。保存済みなら providerId、追加フォームなら { kind, endpoint, apiKey }（公式ホストだけ通る）。
  aiListModels: (args) => ipcRenderer.invoke("graphy:ai-list-models", args),
  // 外部の計算機（Jupyter Server）。トークンの値は返らない（有無だけ）。fw/remote-compute-design.md
  computeEndpointsGet: () => ipcRenderer.invoke("graphy:compute-endpoints-get"),
  // 送信先が増える・変わる保存は main が確認ダイアログを出す
  computeEndpointsSet: (cfg) => ipcRenderer.invoke("graphy:compute-endpoints-set", cfg),
  computeEndpointsValidate: (cfg) => ipcRenderer.invoke("graphy:compute-endpoints-validate", cfg),
  // 接続テスト。渡せるのは id だけ（実行するコードは backend の定数）
  computeTestConnection: (id) => ipcRenderer.invoke("graphy:compute-test-connection", id),
  // 送る前の同意。渡せるのは要求の id だけ（見せる内容は main が backend から取り直し、main の窓で聞く）
  computeConfirm: (requestId) => ipcRenderer.invoke("graphy:compute-confirm", requestId),
  // 一括の計算の間、OS の眠りを止める（true/false）。返すのは「いま実際に止めているか」
  // 院内の推論サーバー。追加・変更は main が確認する。トークンの値は返らない
  inferenceServersGet: () => ipcRenderer.invoke("graphy:inference-servers-get"),
  inferenceServersSet: (cfg) => ipcRenderer.invoke("graphy:inference-servers-set", cfg),
  inferenceTest: (id) => ipcRenderer.invoke("graphy:inference-test", id),
  computeKeepAwake: (on) => ipcRenderer.invoke("graphy:compute-keep-awake", on),
  computeKeepAwakeStatus: () => ipcRenderer.invoke("graphy:compute-keep-awake-status"),
  // Colab（Google でログイン・ランタイムの確保と解放）。トークンは返らない
  computeColabStatus: () => ipcRenderer.invoke("graphy:compute-colab-status"),
  computeColabSignIn: () => ipcRenderer.invoke("graphy:compute-colab-signin"),
  computeColabSignOut: () => ipcRenderer.invoke("graphy:compute-colab-signout"),
  computeColabSpecs: () => ipcRenderer.invoke("graphy:compute-colab-specs"),
  computeColabEnsure: (id) => ipcRenderer.invoke("graphy:compute-colab-ensure", id),
  computeColabRelease: (id) => ipcRenderer.invoke("graphy:compute-colab-release", id),
  // この PC: 検出した Python で Jupyter Server を起動して計算機に入れる（データは送らない）
  computeLocalEnsure: () => ipcRenderer.invoke("graphy:compute-local-ensure"),
  // Drive バックアップ（Google でログイン・保存先を Picker で選ぶ・解除）。トークンは返らない
  gdriveStatus: () => ipcRenderer.invoke("graphy:gdrive-status"),
  gdriveSignIn: () => ipcRenderer.invoke("graphy:gdrive-signin"),
  gdriveSignOut: () => ipcRenderer.invoke("graphy:gdrive-signout"),
  gdriveEnable: (mode) => ipcRenderer.invoke("graphy:gdrive-enable", { mode }),
  gdriveSetCacheLimit: (bytes) => ipcRenderer.invoke("graphy:gdrive-set-cache-limit", { bytes }),
  gdriveDisable: () => ipcRenderer.invoke("graphy:gdrive-disable"),
  gdriveRestore: (title, mode) => ipcRenderer.invoke("graphy:gdrive-restore", { title, mode }),
  gdriveSetMode: (mode) => ipcRenderer.invoke("graphy:gdrive-set-mode", { mode }),
  // この PC の Python と GPU（見て出すだけ）。Python のパスを文字列で渡す口は無い——指定は main のファイル選択と確認を通る
  computeLocalDetect: (opts) => ipcRenderer.invoke("graphy:compute-local-detect", { force: !!(opts && opts.force) }),
  computeLocalCancel: () => ipcRenderer.invoke("graphy:compute-local-cancel"),
  computeLocalPickPython: () => ipcRenderer.invoke("graphy:compute-local-pick-python"),
  computeLocalUseAuto: () => ipcRenderer.invoke("graphy:compute-local-use-auto"),
  // 既定の計算機（未登録で Google にログイン済みなら Colab の T4 を足す。足すのは main）
  computeDefaultSet: (id) => ipcRenderer.invoke("graphy:compute-default-set", id ?? null),
  computeEnsureDefault: () => ipcRenderer.invoke("graphy:compute-ensure-default"),
  // 名前を付けて保存。上書き確認は OS のダイアログが出す。
  saveFile: (payload) => ipcRenderer.invoke("graphy:save-file", payload),
  // 画像のシリーズ書き出し（フォルダへ 1 枚ずつ。トークンは不透明値）
  exportFolderBegin: (payload) => ipcRenderer.invoke("graphy:export-folder-begin", payload),
  exportFolderWrite: (payload) => ipcRenderer.invoke("graphy:export-folder-write", payload),
  exportFolderEnd: (payload) => ipcRenderer.invoke("graphy:export-folder-end", payload),
  // プラグイン向け renderPdf: HTML → PDF のバイト列（保存はしない）。
  renderPdf: (req) => ipcRenderer.invoke("graphy:render-pdf", req),
  // 本体の印刷: 用紙を組んだ HTML → PDF のバイト列、または OS の印刷ダイアログ（mode: "print"）。
  printRender: (req) => ipcRenderer.invoke("graphy:print-render", req),
  // 開くダイアログ（プラグインの H43 file.pickFiles）。ファイルだけ。選んだ絶対パスを返す。
  pickFiles: (payload) => ipcRenderer.invoke("graphy:pick-files", payload),
  // H56: プラグインのフォルダ（選んだフォルダの中にだけ書ける）
  pluginPickDirectory: (payload) => ipcRenderer.invoke("graphy:plugin-pick-directory", payload),
  pluginWriteIntoDirectory: (payload) => ipcRenderer.invoke("graphy:plugin-write-into-directory", payload),
  pluginDownloadIntoDirectory: (payload) => ipcRenderer.invoke("graphy:plugin-download-into-directory", payload),
});

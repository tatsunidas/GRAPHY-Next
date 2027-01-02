// GRAPHY-Next デスクトップ（Electron）メインプロセス。
//
// 役割:
//   1. backend(Spring Boot) を standalone プロファイルで子プロセス起動
//   2. /api/status のヘルスチェックが通るまで待機
//   3. フロントエンド(React ビルド or dev サーバ)をウィンドウに読み込む
//   4. アプリ終了時に backend を確実に停止
//
// 設定: 既定値は config.json。以下の環境変数で個別に上書きできる。
//   GRAPHY_DEV=1               … フロントを Vite dev(config.devServerUrl) から読む
//   GRAPHY_DEVTOOLS=0          … 開発版でも DevTools を開かない（automator 用。読み込み中の DevTools の窓が Playwright の起動を止めることがある）
//   GRAPHY_BACKEND_EXTERNAL=1  … backend を spawn せず、既に起動済みのものに接続
//   GRAPHY_SINGLE_INSTANCE=1   … 単一インスタンスを有効にする（パッケージ版は常に有効。開発版・automator は既定で無効）
//   GRAPHY_BACKEND_PORT        … backend ポート（既定 config.backend.port）
//   GRAPHY_BACKEND_PROFILE     … backend プロファイル（既定 config.backend.profile）
//   GRAPHY_DEV_SERVER_URL      … Vite dev サーバの URL（既定 config.devServerUrl の 5173）

const { app, BrowserWindow, shell, dialog, ipcMain, nativeImage, screen, clipboard, powerSaveBlocker, session, systemPreferences, Tray, Menu } = require("electron");
const { spawn } = require("node:child_process");
const path = require("node:path");
const os = require("node:os");
const http = require("node:http");
const https = require("node:https");
const fs = require("node:fs");
const readline = require("node:readline");

const PROGRESS_PREFIX = "__GRAPHY_PROGRESS__";

const externalOpen = require("./externalOpen");
const emrWatch = require("./emrWatch");
const appUpdate = require("./appUpdate");

// --- 単一インスタンス（外部から検査を開く入口の前提。fw/external-open.md） ---
// 外部（RIS など）が `graphynext://open?...` や `GRAPHY-Next --open-study <UID>` を呼ぶと、2 つ目の起動は、先に動いている
// アプリへ要求を渡して終わる。**パッケージ版か GRAPHY_SINGLE_INSTANCE=1 のときだけ**（開発版・automator は既定で無効。
// 開発機で実アプリが動いていると、同じ userData の鍵でぶつかって開発版が起動できなくなるため）。
// 再起動（app.relaunch・AppImage の起動し直し・GPU 設定の起動し直し）は、前のプロセスの終了と少し重なることがあるので、
// その印があるときは鍵が空くのをしばらく待つ。
let secondaryInstance = false;
if (app.isPackaged || process.env.GRAPHY_SINGLE_INSTANCE === "1") {
  const restarting = process.env.GRAPHY_RELAUNCHED === "1" || process.env.GRAPHY_RENDER_REEXEC === "1";
  let gotLock = app.requestSingleInstanceLock();
  for (let waited = 0; !gotLock && restarting && waited < 15000; waited += 200) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
    gotLock = app.requestSingleInstanceLock();
  }
  if (!gotLock) {
    secondaryInstance = true;
    app.exit(0);
  }
}

const cfg = require("./config.json");
const { createWindowStateKeeper, guardAutoMaximize } = require("./windowState");
const windowControl = require("./windowControl");
const { viewerMenuTemplate } = require("./viewerMenu");
const { createQuitFlow } = require("./quitFlow");
const { buildQuitDialog } = require("./quitMessages");
const messages = require("./startupMessages");
const secretStore = require("./secretStore");
const aiGateway = require("./aiGateway");
const { isAssistantSender } = require("./assistantSender");
const pdfRender = require("./pdfRender");
const { createRelay, createJournal, readJournal, targetWindowName } = require("./viewerRelay");
const { createRequestLog, createEvalStore } = require("./aiRequestLog");
const { createStore: createMacroStore } = require("./assistantMacros");
const { createStore: createSkillStore } = require("./assistantSkills");
const assistantPluginTools = require("./assistantPluginTools");
const assistantExportImage = require("./assistantExportImage");
const { createGate: createAiEgressGate } = require("./aiEgressGate");
const { createReportDraft: createAiReportDraft } = require("./aiReportDraft");
const aiProviders = require("./aiProviders");
const aiConsent = require("./aiConsent");
const { createImageGate } = require("./aiImageGate");
const { createSendLog } = require("./aiSendLog");
const { createApprovalStore } = require("./aiKeylessApproval");
const computeEndpoints = require("./computeEndpoints");
const inferenceServers = require("./inferenceServers");
const localPython = require("./localPython");
const localJupyter = require("./localJupyter");
const localLlm = require("./localLlm");
const localAiInstaller = require("./localAiInstaller");
const dbFolders = require("./dbFolders");
const longPaths = require("./longPaths");
const { resolveDevDataDir } = require("./devDataDir");
const tlsPasswords = require("./tlsPasswords");
const { waitPortFree } = require("./portWait");
const { ensureDefaultEndpoint, resolveDefault, effectiveDefaultId, LOCAL_ID } = require("./computeDefault");
const computeBridge = require("./computeBridge");
const pluginNet = require("./pluginNet");
const { createDbImportFlow, reasonOf } = require("./dbImportFlow");
const { createMcpDbTransfer } = require("./mcpDbTransfer");
const { createMcpDicomOps } = require("./mcpDicomOps");
const { createMcpDicomIo } = require("./mcpDicomIo");
const { createMcpPacs } = require("./mcpPacs");
const { createMcpDicomSend } = require("./mcpDicomSend");
const { createMcpRecipe } = require("./mcpRecipe");
const computeConsent = require("./computeConsent");
const computeRelease = require("./computeRelease");
const computeReleaseConfirm = require("./computeReleaseConfirm");
const computeKeepAwake = require("./computeKeepAwake").create(powerSaveBlocker);
const { createColabAuth, REFRESH_KEY: COLAB_REFRESH_KEY } = require("./colabAuth");
const { createColabApi } = require("./colabApi");
const { createColabRuntimes } = require("./colabRuntimes");
const { createGdriveAuth, REFRESH_KEY: GDRIVE_REFRESH_KEY } = require("./gdriveAuth");
const gdrivePicker = require("./gdrivePicker");
const renderPrefs = require("./renderPrefs");
const rendererRecovery = require("./rendererRecovery");
const gpuMemory = require("./gpuMemory");
const { createBackupFolder, describeBackupFolder } = require("./gdriveFolder");
const gdriveMode = require("./gdriveMode");

const PORT = process.env.GRAPHY_BACKEND_PORT || String(cfg.backend.port);
const PROFILE = process.env.GRAPHY_BACKEND_PROFILE || cfg.backend.profile;
const HEALTH_PATH = cfg.backend.healthPath;
const HEALTH_TIMEOUT_MS = cfg.backend.healthTimeoutMs;
// backend が「何も出力しないまま」黙り込んだと見なすまでの時間。Spring Boot の起動は
// ログを出し続けるので、これを超える沈黙は必ず何かで詰まっている（過去の実例は H2 の
// AUTO_SERVER が行う DNS 正引き/逆引き＝インターネットが無いと 30〜60 秒ブロックする）。
// 沈黙を検出しても待つのはやめない（backend は遅れて立ち上がることがある）。
// 「どの段階で何秒 止まっているか」をスプラッシュに出して、原因を目に見えるようにするためのもの。
const HEALTH_STALL_MS = Number(cfg.backend.healthStallMs || 15000);
const JAR_NAME = cfg.backend.jarName;
// GRAPHY_DEV_SERVER_URL … Vite dev サーバの URL を上書き（既定 5173 以外のポートで自前起動する
// automator 等、複数の dev サーバを並行稼働させたいツール向け）。GRAPHY_DEV=1 のときのみ参照される。
const DEV_URL = process.env.GRAPHY_DEV_SERVER_URL || cfg.devServerUrl;
const WINDOW = cfg.window;
const API_BASE = `http://localhost:${PORT}`;
// セキュリティ設定（config.json の security セクション、無ければ安全な既定）。
const SECURITY = cfg.security || {};

const DEV = process.env.GRAPHY_DEV === "1";
const DEV_DEVTOOLS = process.env.GRAPHY_DEVTOOLS !== "0";
const EXTERNAL_BACKEND = process.env.GRAPHY_BACKEND_EXTERNAL === "1";
// main だけが backend の内部経路（/api/internal/**）を使うための起動ごとの乱数（fw/remote-compute-design.md §4.1）。
// 🔴 レンダラ・preload には渡さない。backend を別に起動する開発（EXTERNAL_BACKEND）では、
//    両方に同じ GRAPHY_MAIN_SECRET を渡したときだけ内部経路が使える（無ければ外部計算機の機能は使えない）。
const MAIN_SECRET = EXTERNAL_BACKEND
  ? (process.env.GRAPHY_MAIN_SECRET || null)
  : computeBridge.createSecret(process.env.GRAPHY_MAIN_SECRET);

// アプリアイコン（Linux/Windows のウィンドウ・タスクバー用。macOS は .icns を使うため無視される）。
// 単一マスター = frontend/public/icons/app/app_icon.png。dev はそこから直接、packaged は
// build 時に renderer へ同梱されたコピー（desktop/renderer/icons/app/app_icon.png）から読む。
// インストーラ/アプリバンドル本体のアイコンは electron-builder が desktop/build/icon.png から生成する（別経路）。
const APP_ICON = DEV
  ? path.join(__dirname, "..", "frontend", "public", "icons", "app", "app_icon.png")
  : path.join(__dirname, "renderer", "icons", "app", "app_icon.png");

let backendProc = null;
// --- 起動診断（失敗したときに「直接的な原因」を出すための材料）---
// backend の直近出力。原因表示に添える technical detail の供給元（メモリは高々数十行）。
const BACKEND_LOG_TAIL = [];
const BACKEND_LOG_TAIL_MAX = 60;
// backend から最後に 1 行でも受け取った時刻。沈黙の検出に使う。
let lastBackendOutputAt = 0;
// 直近に running になった進捗ステップ（どこで止まったかを名指しするため）。
let lastRunningStep = null;
// backend プロセスがヘルスチェック成功前に落ちた場合の記録。
let backendExit = null;
// spawn 自体が失敗した場合（java が無い等）の記録。
let backendSpawnError = null;
let backendHealthy = false;
// この起動で backend が使っている DB フォルダ（resolveStartupDbFolder で決める）。
let activeDbFolder = null;

/** 起動失敗を「コード＋技術的な詳細」で表現する。コードはスプラッシュ側で ja/en に訳す。 */
class StartupError extends Error {
  constructor(code, detail, params) {
    super(code);
    this.code = code;
    this.detail = detail || "";
    this.params = params || {};
  }
}
// 位置記憶対象ビューアのシングルトン参照（画面キー → BrowserWindow）。
// 既に開いていればフォーカスして再利用し、キーごとに前回位置を 1 つ記憶する。
const viewerWins = new Map();
// QR（Query/Retrieve）ウィンドウのシングルトン参照。常駐させたいので 1 枚を再利用する（位置記憶は対象外）。
let qrWin = null;
// モニター診断（テストパターン）ウィンドウのシングルトン参照（指定モニターにフルスクリーン表示）。
let monitorQcWin = null;

// 位置記憶対象ビューアの既定サイズ（初回/保存なしのとき使う）。
const VIEWER_DEFAULTS = {
  "2dviewer": { width: 1400, height: 900 },
  viewer3d: { width: 1400, height: 900 },
  mpr: { width: 1400, height: 900 },
  slicer: { width: 1400, height: 900 },
  curvedmpr: { width: 1400, height: 900 },
  // 仮想内視鏡（断面 3 面＋内視鏡パネル）。
  virtualendo: { width: 1500, height: 950 },
  // ボリュームを持たない 3D（3D QCA の中心線など）。
  geometry3d: { width: 1100, height: 800 },
  // GLAM 解析は図を横に並べるので、やや幅広を既定にする。
  glam: { width: 1250, height: 900 },
  "radiomics-features": { width: 1250, height: 900 },
  "ibsi-check": { width: 1000, height: 860 },
  computejobs: { width: 1150, height: 720 },
  // AI アシスタント（#assistant）。チャットなので縦長。
  // 見ながら使う窓なので、最大化・作業領域いっぱいの大きさは記憶せず、右端寄せで開く（compact の anchorWorkArea は開くときに足す）。
  assistant: { width: 520, height: 780, rememberMaximize: false, compact: { minWidth: 360, minHeight: 420 } },
};

/** 同梱 / 開発時の backend jar のパスを解決する。 */
function resolveBackendJar() {
  const candidates = [
    // 1) パッケージ版（electron-builder extraResources → Contents/Resources/backend）
    path.join(process.resourcesPath || "", "backend", JAR_NAME),
    // 2) 開発時: 直近ビルドの成果物（dev-desktop が毎回ここを再ビルドする。最優先で参照）
    path.join(__dirname, "..", "backend", "target", JAR_NAME),
    // 3) ステージ済みの同梱用コピー（古い可能性があるので最後のフォールバック）
    path.join(__dirname, "resources", "backend", JAR_NAME),
  ];
  return candidates.find((p) => p && fs.existsSync(p)) || null;
}

/** 同梱 JRE の java を優先し、無ければ PATH の java にフォールバック（GRAPHY の run.sh と同様）。 */
function resolveJava() {
  const exe = process.platform === "win32" ? "java.exe" : "java";
  const candidates = [
    path.join(process.resourcesPath || "", "jre", "bin", exe), // electron-builder で同梱
    path.join(__dirname, "resources", "jre", "bin", exe),      // 開発時ステージング
  ];
  return candidates.find((p) => p && fs.existsSync(p)) || "java";
}

/**
 * backend の作業ディレクトリ（＝ H2 DB `./data/graphy-index`・DICOM 保管庫 `./data/dicom`・
 * `./plugins` が作られる場所）を解決する。backend は相対パスでこれらを作るため、CWD を固定する。
 *
 * パッケージ版: OS 標準のユーザーデータ領域直下の "GRAPHY-Next" に固定する。
 *   Windows … %APPDATA%\GRAPHY-Next
 *   macOS   … ~/Library/Application Support/GRAPHY-Next
 *   Linux   … ~/.config/GRAPHY-Next
 * これによりインストール先(≒プログラム本体)とユーザーデータが分離され、アンインストーラが
 * データを「巻き添えで消す/取り残す」ことなく、明示的に（確認のうえ）削除できる。
 *
 * ⚠ フォルダ名は electron の app.getName()（= package.json "name"）ではなく、build.productName と
 *   同じ "GRAPHY-Next" を明示指定する。これによりアンインストーラ側の $APPDATA\GRAPHY-Next
 *   （desktop/build/installer.nsh）・Help＞Uninstall・uninstall スクリプトのパスと完全一致させる。
 *   productName を変える場合はこれら 4 箇所を同時に更新すること。
 *
 * 開発時: 従来どおり CWD（通常 desktop/）をそのまま使い、既存の開発用 desktop/data を壊さない。
 *   環境変数 GRAPHY_DEV_DATA_DIR（絶対パス・既存のフォルダ）を指定すると、DB・プラグイン・設定をそこに固定する
 *   （worktree を作るたびに空の DB になるのを避ける。devDataDir.js）。
 */
const APP_DATA_FOLDER = "GRAPHY-Next";
function resolveDataDir() {
  if (!app.isPackaged) {
    try {
      // GRAPHY_DEV_DATA_DIR があれば開発のデータをそこに固定する（worktree ごとに空の DB にならない）。
      return resolveDevDataDir(process.env, false, process.cwd());
    } catch (e) {
      console.error(`[backend] ${e.message}`);
      dialog.showErrorBox("開発用データフォルダの指定が正しくありません", e.message);
      app.exit(1);
      throw e;
    }
  }
  const dir = path.join(app.getPath("appData"), APP_DATA_FOLDER);
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (e) {
    console.error("[backend] データディレクトリの作成に失敗:", e);
  }
  return dir;
}

let renderPrefsApplied = { env: {}, switches: [] };
// 選択が high でも付けなかった理由（{kind: missing|unconfirmed|failed, reason}）。画面に伝える
let renderGpuFallback = null;

/** 同梱の公式プラグインの置き場を backend に渡す引数（無ければ空）。開発では GRAPHY_BUNDLED_PLUGINS_DIR で試せる。 */
function bundledPluginsArgs() {
  const dir = process.env.GRAPHY_BUNDLED_PLUGINS_DIR
    || (app.isPackaged ? path.join(process.resourcesPath, "bundled-plugins") : null);
  return dir && fs.existsSync(dir) ? [`--graphy.plugins.bundled-dir=${dir}`] : [];
}

function startBackend() {
  // 沈黙の検出はここを起点にする（external モードでは backend の出力が来ないため、
  // 初期化しないと「起動直後に無応答」と誤判定してしまう）。
  lastBackendOutputAt = Date.now();
  if (EXTERNAL_BACKEND) {
    console.log("[backend] external mode — spawn をスキップ");
    return;
  }
  const jar = resolveBackendJar();
  if (!jar) {
    throw new StartupError(
      "jar-missing",
      `${JAR_NAME} (${process.resourcesPath ? path.join(process.resourcesPath, "backend") : "resources/backend"})`,
    );
  }
  const javaCmd = resolveJava();
  // JVM ヒープ上限（config.backend.maxHeapMb、0/未設定なら JVM 既定）。画像処理に向けて調整可能。
  const maxHeapMb = Number(process.env.GRAPHY_MAX_HEAP_MB || cfg.backend.maxHeapMb || 0);
  const jvmArgs = maxHeapMb > 0 ? [`-Xmx${maxHeapMb}m`] : [];
  // stdout/stderr を UTF-8 に固定する。Java 21 は「端末でない出力先」の既定を OS のネイティブ
  // エンコーディングにするため、日本語 Windows では stdout が CP932 で流れてくる。
  // Node 側は UTF-8 で読むので、そのままだと backend のログ行が文字化けする。
  // 進捗行は step で訳すので影響が無かったが、失敗時に backend の最終行を「直接的な原因」として
  // そのまま画面へ出すようになったため、ここで揃える必要がある。
  jvmArgs.push("-Dstdout.encoding=UTF-8", "-Dstderr.encoding=UTF-8");
  // 匿名化の焼き込みで圧縮画素（JPEG 等）を伸長するために要る。dcm4che の OpenCV コーデックは
  // javax.imageio.stream / java.io の private フィールドへリフレクションで触るため。
  // 🔴 **java.base/java.io を忘れると例外では済まず JVM が SIGSEGV で落ちる**（実測）。
  //    片方だけ渡すくらいなら両方渡さないほうが安全なので、必ず 2 つ 1 組で扱うこと。
  //    backend 側は PixelCodec が Module.isOpen で有無を確かめ、無ければ伸長を行わない。
  jvmArgs.push(
    "--add-opens", "java.base/java.io=ALL-UNNAMED",
    "--add-opens", "java.desktop/javax.imageio.stream=ALL-UNNAMED",
  );
  // データ(DB/DICOM/plugins)は CWD 相対で作られるため、CWD を固定する（パッケージ版は userData）。
  const dataDir = resolveDataDir();
  console.log(`[backend] starting: ${jar} (java=${javaCmd}, profile=${PROFILE}, port=${PORT}, maxHeapMb=${maxHeapMb || "default"}, dataDir=${dataDir}, dbFolder=${activeDbFolder})`);
  backendProc = spawn(
    javaCmd,
    [
      ...jvmArgs,
      "-jar",
      jar,
      `--spring.profiles.active=${PROFILE}`,
      `--server.port=${PORT}`,
      // 同梱の公式プラグイン（配布物に resources/bundled-plugins があるときだけ。backend が起動時に、
      // 公式鍵の署名を確かめてから入れる。利用者が消したものは入れ直さない）。fw/plugin-manager-design.md §10
      ...bundledPluginsArgs(),
      // DB フォルダ（索引と DICOM 保管庫）と、DB をまたいで共通の環境設定ファイル
      ...dbFolders.springArgs(activeDbFolder, path.join(dataDir, "settings.json")),
    ],
    {
      cwd: dataDir,
      stdio: ["ignore", "pipe", "pipe"],
      // TLS の受信は起動の途中でキーストアを開くので、キーチェーンのパスワードはここで渡す（起動引数は ps で見える）
      env: { ...process.env, GRAPHY_MAIN_SECRET: MAIN_SECRET, ...tlsPasswords.envFor(secretStore.getSecret) },
    },
  );
  wireBackendOutput(backendProc);
  // spawn 自体の失敗（java.exe が無い＝ENOENT など）。exit は来ないのでここで拾う。
  backendProc.on("error", (err) => {
    console.error("[backend] spawn failed:", err);
    backendSpawnError = new StartupError(
      err.code === "ENOENT" ? "java-missing" : "spawn-failed",
      `${javaCmd}: ${err.message}`,
    );
    backendProc = null;
  });
  backendProc.on("exit", (code, signal) => {
    console.log(`[backend] exited (code=${code})`);
    // ヘルスチェックが通る前の終了だけを「起動失敗」として記録する
    // （終了時の正常な停止と区別する）。
    if (!backendHealthy) {
      backendExit = { code, signal };
    }
    backendProc = null;
  });
}

/** backend の出力を 1 行受け取ったときの共通処理（沈黙検出用の時刻更新＋末尾バッファ）。 */
function noteBackendOutput(line) {
  lastBackendOutputAt = Date.now();
  BACKEND_LOG_TAIL.push(line);
  if (BACKEND_LOG_TAIL.length > BACKEND_LOG_TAIL_MAX) BACKEND_LOG_TAIL.shift();
}

/**
 * backend の出力から「起動できなかった直接の原因」を読み取る。
 * Spring Boot は失敗理由を最後にまとめて出すので、末尾から既知のパターンを探す。
 * 見つからない場合は最後の非空行をそのまま詳細として返す（生の一次情報の方が
 * 「起動に失敗しました」より遥かに役に立つ）。
 */
function classifyBackendFailure(fallbackCode) {
  const tail = BACKEND_LOG_TAIL.join("\n");
  let m = /Port (\d+) was already in use|Web server failed to start.*port (\d+)/i.exec(tail);
  if (m) {
    return new StartupError("port-in-use", tail.split("\n").filter(Boolean).pop() || "", {
      port: m[1] || m[2] || PORT,
    });
  }
  if (/UnsupportedClassVersionError|class file version|Unsupported class file major version/i.test(tail)) {
    return new StartupError("java-too-old", lastMeaningfulLine());
  }
  if (/Unable to access jarfile|Error: Invalid or corrupt jarfile/i.test(tail)) {
    return new StartupError("jar-broken", lastMeaningfulLine());
  }
  if (/Failed to (?:start|configure) a DataSource|Database may be already in use|Locked by another/i.test(tail)) {
    return new StartupError("db-locked", lastMeaningfulLine());
  }
  return new StartupError(fallbackCode, lastMeaningfulLine());
}

/** 末尾の「意味のある」1 行（Spring Boot の装飾行・空行を避ける）。 */
function lastMeaningfulLine() {
  for (let i = BACKEND_LOG_TAIL.length - 1; i >= 0; i--) {
    const s = BACKEND_LOG_TAIL[i].trim();
    if (s && !/^[-*_=\s]+$/.test(s) && !/^\*{3}/.test(s)) return s.slice(0, 300);
  }
  return "";
}

/** backend の stdout/stderr を行単位で読み、進捗行はスプラッシュへ、それ以外はログへ。 */
function wireBackendOutput(proc) {
  if (proc.stdout) {
    readline.createInterface({ input: proc.stdout }).on("line", (line) => {
      const i = line.indexOf(PROGRESS_PREFIX);
      if (i >= 0) {
        lastBackendOutputAt = Date.now();
        try {
          const p = JSON.parse(line.slice(i + PROGRESS_PREFIX.length));
          if (p && p.state === "running" && p.step) lastRunningStep = p.step;
          forwardProgress(p);
        } catch {
          // 進捗行のパース失敗は無視
        }
      } else {
        noteBackendOutput(line);
        console.log("[backend]", line);
      }
    });
  }
  if (proc.stderr) {
    readline.createInterface({ input: proc.stderr }).on("line", (line) => {
      noteBackendOutput(line);
      console.error("[backend]", line);
    });
  }
}

/**
 * ヘルスチェックパスが 200 を返すまでポーリングする。
 *
 * 失敗を「起動に失敗しました」で片付けず、原因を切り分けて {@link StartupError} で返す:
 *   - spawn 失敗（java が無い）/ プロセスがヘルス成功前に終了 → 即座に確定。待たない。
 *   - backend が {@link HEALTH_STALL_MS} 以上 沈黙 → どの段階で何秒 止まっているかを
 *     スプラッシュに出す（待つのはやめない。遅れて立ち上がることがあるため）。
 *   - {@link HEALTH_TIMEOUT_MS} 到達 → 「失敗」ではなく「待ちきれなかった」として報告する
 *     （実際この後 backend が立ち上がって普通に使えることがあるため、断定しない）。
 */
function waitForBackend(timeoutMs = HEALTH_TIMEOUT_MS) {
  const start = Date.now();
  let stallReported = false;
  return new Promise((resolve, reject) => {
    const tick = () => {
      // プロセスが死んでいるなら待つ意味が無い。原因は backend の出力から拾う。
      if (backendSpawnError) return reject(backendSpawnError);
      if (backendExit) {
        const err = classifyBackendFailure("backend-exited");
        err.params.code = String(backendExit.code ?? backendExit.signal ?? "?");
        return reject(err);
      }
      const req = http.get(
        { host: "127.0.0.1", port: PORT, path: HEALTH_PATH, timeout: 2000 },
        (res) => {
          if (res.statusCode !== 200) {
            res.resume();
            return retry();
          }
          // 🔴 200 だけでは足りない。ポートを別のアプリが握っていると、その応答で
          // 「backend は健全」と判定してしまい、本当の原因（backend はポート衝突で
          // 起動できていない）が最後まで表に出ない。応答が GRAPHY-Next のものか確かめる。
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (c) => (body += c.length > 4096 ? c.slice(0, 4096) : c));
          res.on("end", () => {
            let ok = false;
            try {
              ok = JSON.parse(body).app === "GRAPHY-Next";
            } catch {
              ok = false;
            }
            if (!ok) return retry();
            backendHealthy = true;
            resolve();
          });
          res.on("error", retry);
        },
      );
      req.on("error", retry);
      // destroy() に Error を渡さないと 'error' が発火せず、ポーリングが静かに止まる。
      req.on("timeout", () => req.destroy(new Error("health check timeout")));
    };
    const retry = () => {
      const elapsed = Date.now() - start;
      const silent = Date.now() - lastBackendOutputAt;
      if (!stallReported && silent > HEALTH_STALL_MS) {
        stallReported = true;
        forwardProgress({
          step: "stall",
          state: "warn",
          code: "backend-stalled",
          params: { step: lastRunningStep || "init", seconds: Math.round(silent / 1000) },
          detail: lastMeaningfulLine(),
        });
      }
      if (elapsed > timeoutMs) {
        return reject(
          new StartupError("backend-timeout", lastMeaningfulLine(), {
            step: lastRunningStep || "init",
            seconds: Math.round(elapsed / 1000),
          }),
        );
      }
      setTimeout(tick, 500);
    };
    tick();
  });
}

// --- スプラッシュ（起動進捗表示）---
let splashWin = null;
let splashReady = false;
const progressQueue = [];

function createSplash() {
  splashWin = new BrowserWindow({
    width: 520,
    // 段階ごとの経過秒と、失敗時の一次情報（backend の最後のログ行）を出す余白を持たせている。
    // 400 だと「原因」の最終行がちょうど切れる（実測して 430 にした）。
    height: 430,
    frame: false,
    resizable: false,
    center: true,
    show: true,
    backgroundColor: "#0b1b2b",
    icon: APP_ICON,
    webPreferences: {
      preload: path.join(__dirname, "splash-preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });
  splashWin.loadFile(path.join(__dirname, "splash.html"));
  splashWin.webContents.on("did-finish-load", () => {
    splashReady = true;
    for (const p of progressQueue) {
      splashWin.webContents.send("progress", p);
    }
    progressQueue.length = 0;
  });
}

function forwardProgress(obj) {
  if (splashReady && splashWin && !splashWin.isDestroyed()) {
    splashWin.webContents.send("progress", obj);
  } else {
    progressQueue.push(obj);
  }
}

function closeSplash() {
  if (splashWin && !splashWin.isDestroyed()) {
    splashWin.close();
  }
  splashWin = null;
}

// --- 外部から検査を開く（graphynext://open?... ・ --open-study）---
// 要求は main で厳密に解釈し（externalOpen.js）、メインウィンドウの画面が受け取れる状態になってから渡す。
// 画面側（frontend/src/externalOpen）が、検査を探し、設定（受け付ける・確認する）に従って 2D ビューアを開く。
// 🔴 UID・患者情報はログに出さない（件数だけ）。
let mainWin = null;
let externalReady = false;
const externalQueue = [];

function flushExternal() {
  if (!externalReady || !mainWin || mainWin.isDestroyed()) return;
  while (externalQueue.length) mainWin.webContents.send("graphy:external-open", externalQueue.shift());
}

function enqueueExternal(parsed) {
  if (!parsed) return;
  console.log(`[external-open] request received (valid=${parsed.ok ? "yes" : "no"})`);
  externalQueue.push(parsed);
  flushExternal();
}

function showMainWindow() {
  if (mainWin && !mainWin.isDestroyed()) {
    if (mainWin.isMinimized()) mainWin.restore();
    if (hiddenRestore) {
      if (hiddenRestore.maximized) mainWin.maximize();
      if (hiddenRestore.fullScreen) mainWin.setFullScreen(true);
      hiddenRestore = null;
    }
    mainWin.show();
    mainWin.focus();
  } else if (app.isReady()) {
    createWindow();
  }
}

// --- 電子カルテ連携（backend が監視している「いまの患者」の変化を見て、直近の検査を開く）---
// ファイルの読み取り・過去検査の取り込みは backend。main は状態を 1 秒ごとに見て、患者が変わったら（自動で開く設定のとき）、
// 既存の「外部から検査を開く」の経路で、患者 ID だけの要求（latest）を画面へ渡す。窓がトレイで隠れていても止まらない。
// 判定は emrWatch.js（electron を読み込まない純粋なモジュール。emrWatch.test.js）。🔴 患者 ID はログに出さない。
async function emrFetchStatus() {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 2000);
  try {
    const res = await fetch(`${API_BASE}/api/emr/status`, { signal: ctl.signal });
    return res.ok ? await res.json() : null; // web・無効・未起動（404 など）は null
  } finally {
    clearTimeout(t);
  }
}

async function emrPostPrefetch() {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 5000);
  try {
    await fetch(`${API_BASE}/api/emr/prefetch`, { method: "POST", signal: ctl.signal });
  } finally {
    clearTimeout(t);
  }
}

const emrWatcher = emrWatch.createWatcher({
  fetchStatus: emrFetchStatus,
  onOpen: (patientId) => {
    enqueueExternal({ ok: true, req: { patientId, latest: true } });
    showMainWindow();
  },
});

/** トレイの［電子カルテの患者を開く］。無効・患者なしのときは、窓を出すだけ（状態は画面の状態バーで分かる）。 */
async function openEmrFromTray() {
  try {
    await emrWatch.openNow({ fetchStatus: emrFetchStatus, postPrefetch: emrPostPrefetch, enqueue: enqueueExternal });
  } catch (e) {
    console.warn("[emr] open from tray failed:", e && e.message);
  }
  showMainWindow();
}

ipcMain.on("graphy:external-open-ready", (e) => {
  if (!mainWin || mainWin.isDestroyed() || e.sender !== mainWin.webContents) return; // メインウィンドウの画面だけ
  externalReady = true;
  flushExternal();
});

if (!secondaryInstance) {
  // 2 つ目の起動（Windows・Linux）。引数に要求があれば渡し、なければ先のウィンドウを前面に出すだけ。
  app.on("second-instance", (_e, argv) => {
    enqueueExternal(externalOpen.parseArgv(argv));
    showMainWindow();
  });
  // macOS は URL を open-url で渡す（起動前に来ることがあるので ready より前に登録する）。
  app.on("open-url", (e, url) => {
    e.preventDefault();
    enqueueExternal(externalOpen.parseUrl(url));
    showMainWindow();
  });
  // この起動自身の引数（`--open-study` を付けた最初の起動、URL から起動された場合）
  enqueueExternal(externalOpen.parseArgv(process.argv));
}


// --- 常駐（閉じてもトレイに残る・ログイン時に起動する）---
// 既定はどちらもオフ（窓を閉じるとアプリも終わる）。診察室のように予約日の前に事前取得を走らせたい PC で、
// 利用者が環境設定 > 事前取得 からオンにする。オンの間、メインの窓の「閉じる」は隠すだけにして backend を止めない
// （受信の SCP と定時の事前取得が動き続ける）。終了はトレイの［終了］から（更新・OS の終了では隠さず終える）。
const background = require("./background");
let backgroundPrefs = null;
let tray = null;
let quitting = false;
// 終了の承認。利用者が決める終了（Exit・窓の ×・トレイ・Cmd+Q）は quitFlow が確認して承認する。
// main が自分で決める終了（再起動・更新・OS のサインアウト）は、確認なしで承認済みとして進める。
// before-quit の後始末（Colab・backend の停止など）は、承認された終了でだけ走らせる
// （「終了しない」を選んだあとに backend だけ止まる、を防ぐ）。
let quitApproved = false;
const quitGo = () => quitApproved || quitting;
function approveQuit() {
  quitApproved = true;
  quitting = true; // 常駐（トレイ）でも、終了の最中は窓を隠さずに閉じる
}
let startHiddenPending = false; // ログイン時の起動（--hidden）で、最初の表示を見送る
let hiddenRestore = null; // 見送った間に取っておいた、前回の窓の状態（最大化・全画面）

function bgPrefs() {
  if (!backgroundPrefs) {
    backgroundPrefs = background.createBackgroundPrefs({ file: path.join(app.getPath("userData"), "background.json") });
  }
  return backgroundPrefs;
}

function keepInTray() {
  try {
    return bgPrefs().get().keepInTray;
  } catch (e) {
    console.warn("[background] could not read prefs:", e && e.message);
    return false;
  }
}

function trayLabels() {
  return String(app.getLocale()).startsWith("ja")
    ? { open: "開く", emr: "電子カルテの患者を開く", quit: "終了" }
    : { open: "Open", emr: "Open EMR patient", quit: "Quit" };
}

function applyBackground() {
  const p = bgPrefs().get();
  if (p.keepInTray && !tray && process.platform !== "darwin") {
    const l = trayLabels();
    tray = new Tray(nativeImage.createFromPath(APP_ICON).resize({ width: 16, height: 16 }));
    tray.setToolTip("GRAPHY-Next");
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: l.open, click: () => showMainWindow() },
        { label: l.emr, click: () => void openEmrFromTray() },
        { type: "separator" },
        { label: l.quit, click: () => void quitFlow.request("tray") },
      ]),
    );
    tray.on("click", () => showMainWindow());
  } else if (!p.keepInTray && tray) {
    tray.destroy();
    tray = null;
  }
  // 登録はパッケージ版だけ（開発版で登録すると electron.exe が OS の起動項目に入る）。Linux には API が無い。
  if (app.isPackaged && (process.platform === "win32" || process.platform === "darwin")) {
    app.setLoginItemSettings(background.loginItemSettings(p));
  }
}

function backgroundState() {
  const p = bgPrefs().get();
  return {
    ...p,
    loginSupported: app.isPackaged && (process.platform === "win32" || process.platform === "darwin"),
    trayAvailable: process.platform !== "darwin",
  };
}

function isMainSender(e) {
  return !!mainWin && !mainWin.isDestroyed() && e.sender === mainWin.webContents;
}

ipcMain.handle("graphy:background-get", (e) => (isMainSender(e) ? backgroundState() : null));
ipcMain.handle("graphy:background-set", (e, patch) => {
  if (!isMainSender(e)) return { ok: false, error: "forbidden" };
  try {
    bgPrefs().set(patch);
    applyBackground();
    return { ok: true, state: backgroundState() };
  } catch (err) {
    console.warn("[background] set failed:", err && err.message);
    return { ok: false, error: "invalid" };
  }
});
app.on("before-quit", () => {
  if (!quitGo()) return;
  quitting = true;
  emrWatcher.stop();
});

// 機能の使用回数（この端末の中だけ。既定はオフ。外へは送らない）。数える受け口は書き込みだけで、読み出し・消去・書き出しはメインの窓だけ。
const { createUsagePrefs } = require("./usagePrefs");
const { createUsageStats, createUsageRecorder } = require("./usageStats");

let usageInst = null;
function usage() {
  if (!usageInst) {
    const prefs = createUsagePrefs({ file: path.join(app.getPath("userData"), "usage.json") });
    const stats = createUsageStats({ file: path.join(app.getPath("userData"), "usage-stats.json") });
    // プラグインの ID は、同じ PC の backend の導入済み一覧にあるものだけを受ける（任意の文字列を書かせない）。
    const record = createUsageRecorder({ prefs, stats, listPluginIds: async () => ((await fetchPluginList()) || []).map((p) => p.id) });
    usageInst = { prefs, stats, record };
  }
  return usageInst;
}
const usageState = () => ({ enabled: usage().prefs.get().enabled, prefsError: usage().prefs.readError(), statsError: usage().stats.readError(), file: usage().stats.file, rows: usage().stats.summary(30) });

ipcMain.on("graphy:usage-count", (_e, id) => {
  void usage().record(id).catch((err) => console.warn("[usage] count failed:", err && err.message));
});
ipcMain.handle("graphy:usage-get", (e) => (isMainSender(e) ? usageState() : null));
ipcMain.handle("graphy:usage-set", (e, patch) => {
  if (!isMainSender(e)) return { ok: false, error: "forbidden" };
  try {
    usage().prefs.set(patch);
    return { ok: true, state: usageState() };
  } catch (err) {
    console.warn("[usage] set failed:", err && err.message);
    return { ok: false, error: "invalid" };
  }
});
ipcMain.handle("graphy:usage-clear", (e) => {
  if (!isMainSender(e)) return { ok: false, error: "forbidden" };
  try {
    usage().stats.clear();
    return { ok: true, state: usageState() };
  } catch (err) {
    console.warn("[usage] clear failed:", err && err.message);
    return { ok: false, error: "failed" };
  }
});
ipcMain.handle("graphy:usage-export", async (e) => {
  if (!isMainSender(e)) return { ok: false, error: "forbidden" };
  const r = await dialog.showSaveDialog(mainWin, { defaultPath: "graphy-usage.csv", filters: [{ name: "CSV", extensions: ["csv"] }] });
  if (r.canceled || !r.filePath) return { ok: false, error: "cancelled" };
  try {
    fs.writeFileSync(r.filePath, usage().stats.csv(), "utf8");
    return { ok: true };
  } catch (err) {
    console.warn("[usage] export failed:", err && err.code);
    return { ok: false, error: "failed" };
  }
});

// MCP サーバー（外部 AI クライアントが、起動中のこのアプリを使う）。設計: roadmap fw/mcp-server-design.md。既定はすべてオフ。
// 🔴 受け口・同意・患者情報の射影・監査・拒否リストはすべて main 側（mcpBridge / mcpTools / mcpProjection）。中継（graphy-mcp）は転送だけ。
// 🔴 設定の変更は設定画面（main 窓）からだけ。オンにするときは main が確認を描く（描いた確認をレンダラが飛ばせない）。
const { createMcpPrefs, confirmationsFor, pluginAdditions } = require("./mcpPrefs");
const { createMcpAudit } = require("./mcpAudit");
const { createMcpBridge } = require("./mcpBridge");
const { createViewerControl } = require("./mcpViewerControl");
const { createDialogQueue, writeConfirmText, captureConfirmText, pluginWriteConfirmText, pluginSendConfirmText, pluginExposeConfirmText, CONFIRM_TIMEOUT_MS } = require("./mcpConfirm");
let mcpPrefsStore = null;
let mcpBridgeInst = null;
function mcpPrefs() {
  if (!mcpPrefsStore) mcpPrefsStore = createMcpPrefs({ file: path.join(app.getPath("userData"), "mcp.json") });
  return mcpPrefsStore;
}

const MCP_ENABLE_TEXT = {
  enabled: {
    message: "外部の AI クライアント（Claude Desktop など）が、このアプリに接続できるようにします。",
    detail: "接続できるのはこの PC の中だけです。起動のたびに、最初の接続で、接続元の確認をもう一度お聞きします。いつでも設定でオフに戻せます。",
  },
  includePhi: {
    message: "患者情報（氏名・患者 ID・生年月日など）を、接続した AI クライアントへ返せるようにします。",
    detail: "返した内容は、そのクライアントを通じてクラウドの AI へ送られる可能性があります。オフのときは患者情報を伏せ、識別子は仮の札にして返します。",
  },
  allowAnalysis: {
    message: "AI クライアントからの解析の実行（Radiomics の特徴量の計算、線量の DVH とガンマ解析、ROI の複数シリーズの表）と、AI 結果の採否の状態・AI モデルの一覧の読み取りを許可します。",
    detail: "元の画像・マスクは変更しません。計算結果はキャッシュに保存されます。",
  },
  allowViewerControl: {
    message: "AI クライアントが、2D ビューアの表示（窓幅・窓位・スライス・向き・レイアウト・ツール）を操作できるようにします。",
    detail: "いま見ている画面が動きます（対象は、2D ビューアで選んでいるタイル）。元に戻せる操作だけです。ROI の作成・削除は、別の許可（「ROI の作成・計測の全削除を許可する」）が要ります。AI クライアントの「元に戻す」で、行った操作を 1 つずつ戻せます。",
  },
  allowViewerCapture: {
    message: "AI クライアントが、2D ビューアの表示中の画像（画素）を受け取れるようにします。",
    detail: "画像に、患者の氏名・ID などの文字が焼き込まれていることがあります。アプリは、画像の中の患者情報を検出も除去もできません。受け取った画像は、そのクライアントを通じてクラウドの AI へ送られる可能性があります。実行のたびに、アプリが画像を示して確認します（答えなければ取り消し）。確認した上で返した画像の責任は、あなたにあります。",
  },
  allowDbTransfer: {
    message: "AI クライアントが、検査のコピー（外付けドライブなどへの書き出し）・荷物の取り込みと、DICOM の書き出し（匿名化しての書き出しを含む）・フォルダからの取り込みと、2D ビューアの画像（PNG・JPEG・TIFF）の書き出しを依頼できるようにします。",
    detail: "依頼のたびに、アプリが内容を示して確認し（答えなければ取り消し）、フォルダはあなたが選びます。AI クライアントへフォルダの場所は伝えません。書き出す DICOM には患者情報が含まれ、書き出し先は暗号化されません。匿名化して書き出す場合も、画素に焼き込まれた文字は消えず、完全な匿名化は保証されません（AI が選べるのは設定の名前だけで、置き換える値は指定できません）。元のデータは消しません。荷物の取り込みは、今の DB のデータを上書きしません。フォルダからの DICOM の取り込みは、同じ UID の画像を上書きします。2D ビューアの画像の書き出しは、書き出しの窓が前に出て、あなたが内容を確かめて保存先を選び保存したときだけ書き出します（AI クライアントへ保存先・画素は返しません）。四隅の文字を含めると患者情報が画素に残り、匿名化ではありません。",
  },
  allowPacsQuery: {
    message: "AI クライアントが、DICOM の宛先と自局の状態の確認・疎通確認（C-ECHO）・PACS の照会（Q/R）・この PC への取り寄せの依頼をできるようにします。",
    detail: "登録済みの宛先の AE 名と、受信・受信時の匿名化・自動返送の状態を AI に見せます。AI が、登録済みの宛先への疎通確認と照会の通信を起こせます（実行のたびの確認はありません）。照会の結果は、仮の札・被験者の符号・モダリティ・件数だけを AI に返し、患者名・ID・検査日などは返しません（患者情報を返す設定がオンでも同じ）。取り寄せは実行のたびにアプリが内容を示して確認し（答えなければ取り消し）、行き先はこの PC だけです。取り寄せると、手元の同じ画像は上書きされます。ホスト名・IP アドレス・ポートは AI に伝えません。この許可だけでは、この PC から画像を外へ送りません（送信は別の許可です）。",
  },
  allowDicomSend: {
    message: "AI クライアントが、登録済みの DICOM の宛先へ、検査を送る（C-STORE）依頼をできるようにします。",
    detail: "⚠ 画像が、この PC の外へ出ます。送った画像は取り戻せません。依頼のたびに、アプリが患者・検査日・モダリティ・枚数と宛先（接続先を含む）を示して確認します（答えなければ取り消し）。元のまま（匿名化せず）送るので、患者情報が含まれます。宛先は登録済みのものだけで、AI クライアントはホスト名・ポートを指定できず、知ることもありません。宛先が保存する・ほかへ転送するかは、このアプリでは分かりません。「送れた」は、相手が受け付けたという意味です。",
  },
  allowRecipeRun: {
    message: "AI クライアントが、あなたが画面で作った自動化のレシピ（PACS から取り寄せ → 登録済みの宛先へ送信）を起動できるようにします。",
    detail: "⚠ 画像が、この PC の外へ出ます。送った画像は取り戻せません。AI クライアントができるのは、レシピの一覧の確認・起動・状況の確認・中止だけで、レシピの作成・変更・条件や宛先の指定はできません。起動のたびに、アプリが取り寄せる検査の一覧（患者・検査日・モダリティ・枚数）・取り寄せ元と送り先（接続先を含む）を示して確認します（答えなければ取り消し）。ただし、レシピごとに「AI クライアントからの起動で確認を省く」を選んでいる場合、そのレシピは確認なしで実行します（監査記録には、確認を省いたことが残ります）。元のまま（匿名化せず）送るので、患者情報が含まれます。取り寄せた画像は、この PC に残り、同じ画像は上書きされます。「送れた」は、相手が受け付けたという意味です。",
  },
  allowViewerEdit: {
    message: "AI クライアントが、2D ビューアに ROI を作成し（塗りの輪郭化を含む）、計測をすべて削除できるようにします。",
    detail: "データ（ROI・計測）を変える操作です。実行のたびに、アプリが内容を示して確認します（答えなければ取り消し）。ROI の作成と塗りの輪郭化は、AI クライアントの「元に戻す」で追加した ROI だけ消せます。計測の全削除は元に戻せません（ロックされた計測は残ります）。",
  },
};

async function mcpBackend(method, p, { query, body, timeoutMs = 15000 } = {}) {
  const u = new URL(p, API_BASE);
  for (const [k, v] of Object.entries(query || {})) u.searchParams.set(k, String(v));
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(u, { method, headers: body ? { "content-type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined, signal: ctl.signal });
    const text = await res.text();
    if (text.length > 8 * 1024 * 1024) return { status: 502, json: null };
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* JSON でない本文は使わない */
    }
    return { status: res.status, json };
  } finally {
    clearTimeout(timer);
  }
}

// 外部 AI クライアントのための確認ダイアログは、すべてこの待ち行列を通す（同時に 2 枚出さない。mcpConfirm.js）。
const mcpDialogs = createDialogQueue({
  show: (options, signal) => {
    const parent = mainWin && !mainWin.isDestroyed() ? mainWin : undefined;
    return dialog.showMessageBox(parent, { ...options, signal });
  },
});

async function mcpConfirmClient(client) {
  const p = mcpPrefs().get();
  const r = await mcpDialogs.ask({
    type: "warning",
    buttons: ["接続を許可", "拒否"],
    defaultId: 1,
    cancelId: 1,
    title: "外部 AI クライアントの接続",
    message: `外部 AI クライアント「${client}」が、GRAPHY-Next への接続を求めています。`,
    detail: `クライアント名は相手の自己申告で、確認できません。心当たりがなければ［拒否］を選んでください（拒否すると、アプリを再起動するまで受け付けません）。\n現在の設定: 患者情報 = ${p.includePhi ? "返す" : "伏せる"} ／ 解析の実行 = ${p.allowAnalysis ? "許可" : "許可しない"} ／ 2D ビューアの表示操作 = ${p.allowViewerControl ? "許可" : "許可しない"} ／ ROI の作成・計測の全削除 = ${p.allowViewerEdit ? "許可（実行のたびに確認）" : "許可しない"} ／ 画像（画素）を返す = ${p.allowViewerCapture ? "許可（実行のたびに確認）" : "許可しない"} ／ 検査のコピー・DICOM の書き出しと取り込み・2D ビューアの画像の書き出し = ${p.allowDbTransfer ? "依頼を許可（実行のたびに確認）" : "許可しない"} ／ DICOM の宛先の確認・疎通確認・照会・取り寄せ = ${p.allowPacsQuery ? "許可（取り寄せは実行のたびに確認）" : "許可しない"} ／ 宛先への検査の送信（画像が PC の外へ出ます） = ${p.allowDicomSend ? "依頼を許可（実行のたびに確認）" : "許可しない"} ／ レシピの起動（取り寄せ → 送信。画像が PC の外へ出ます） = ${p.allowRecipeRun ? "許可（確認を省く設定のレシピを除き、実行のたびに確認）" : "許可しない"}`,
  });
  return r.response === 0;
}

// ROI の計測値を外部 AI クライアントへ返す前の確認（クライアントごと・起動ごとに最初の 1 回。viewerRelay が数える）。
async function mcpConfirmMeasurements(client, preview, kind) {
  const what = kind === "getPaintedRois" ? "塗りの ROI の一覧" : kind === "getRefPoints" ? "点の ROI の一覧" : "ROI の計測値";
  const r = await mcpDialogs.ask({
    type: "warning",
    buttons: ["返す", "取り消す"],
    defaultId: 1,
    cancelId: 1,
    title: "外部 AI クライアントの接続",
    message: `2D ビューアの${what}を、外部 AI クライアント「${client}」へ返します。`,
    detail: `結果の先頭: ${preview}\n\n返した内容は、そのクライアントを通じてクラウドの AI へ送られる可能性があります。患者情報が含まれていないか確認してください。返しますか？`,
  }, { timeoutMs: CONFIRM_TIMEOUT_MS });
  return r.response === 0;
}

// ROI の作成・計測の全削除を実行する前の確認（**実行のたびに**）。2D 窓が引数と対象を検査（dryRun）して通ったものだけがここへ来る。
// 答えないまま CONFIRM_TIMEOUT_MS が過ぎたら［取り消す］とみなす（AI クライアントが諦めた後に、ダイアログが残らないように）。
async function mcpConfirmViewerWrite(client, id, params, info) {
  const t = writeConfirmText(client, id, params, info);
  if (!t) return false;
  const r = await mcpDialogs.ask({
    type: "warning",
    buttons: [id === "clearMeasurements" ? "削除する" : id === "maskToContour" ? "実行する" : "追加する", "取り消す"],
    defaultId: 1,
    cancelId: 1,
    title: "外部 AI クライアントの操作の確認",
    message: t.message,
    detail: t.detail,
  }, { timeoutMs: CONFIRM_TIMEOUT_MS });
  return r.response === 0;
}

// 2D ビューアの表示中の画像（画素）を外部 AI クライアントへ返す前の確認（**実行のたびに**。サムネイルつき）。焼き込みの患者情報は検出できないので、
// この確認が唯一の関門（責任は利用者。mcpConfirm.captureConfirmText）。答えないまま CONFIRM_TIMEOUT_MS が過ぎたら［取り消す］。
async function mcpConfirmCapture(client, image) {
  let thumb;
  try {
    thumb = nativeImage.createFromBuffer(Buffer.from(image.base64, "base64"));
  } catch {
    return false;
  }
  if (!thumb || thumb.isEmpty()) return false; // 示せない画像は返さない
  const t = captureConfirmText(client, image);
  const r = await mcpDialogs.ask({
    type: "warning",
    icon: thumb.resize({ width: 160 }),
    buttons: ["返す", "取り消す"],
    defaultId: 1,
    cancelId: 1,
    title: "外部 AI クライアントの操作の確認",
    message: t.message,
    detail: t.detail,
  }, { timeoutMs: CONFIRM_TIMEOUT_MS });
  return r.response === 0;
}

// プラグインのツールの結果を外部 AI クライアントへ返す前の確認（クライアント × プラグインで 1 回。viewerRelay が数える）。結果は信用できない文字列。
async function mcpConfirmPluginSend(client, entry, preview) {
  const t = pluginSendConfirmText(client, entry, preview);
  const r = await mcpDialogs.ask({ type: "warning", buttons: ["返す", "取り消す"], defaultId: 1, cancelId: 1, title: "外部 AI クライアントの接続", message: t.message, detail: t.detail }, { timeoutMs: CONFIRM_TIMEOUT_MS });
  return r.response === 0;
}

// プラグインの write ツールを実行する前の確認（**実行のたびに**）。remote-compute を持つプラグインには、別に計算機への送信の同意が出ることを添える。
async function mcpConfirmPluginWrite(client, entry, argsPreview) {
  const t = pluginWriteConfirmText(client, entry, argsPreview);
  const r = await mcpDialogs.ask({ type: "warning", buttons: ["実行する", "取り消す"], defaultId: 1, cancelId: 1, title: "外部 AI クライアントの操作の確認", message: t.message, detail: t.detail }, { timeoutMs: CONFIRM_TIMEOUT_MS });
  return r.response === 0;
}

// MCP に公開するプラグインのツール一覧（backend の GET /api/plugins から組み直したもの。10 秒は使い回す）。公開するかどうかは mcpBridge が mcp.json の pluginTools と照らす。
let mcpPluginEntriesAt = 0;
async function mcpPluginEntries() {
  if (Date.now() - mcpPluginEntriesAt > 10_000) {
    const r = await refreshPluginToolEntries();
    if (r.ok) mcpPluginEntriesAt = Date.now();
  }
  return pluginToolEntries;
}

// 外部 AI クライアントが 2D ビューアの状態・ROI を読む。同じプロセス内の viewerRelay を直接呼ぶ（`graphy:assistant-viewer-cmd` の
// 「チャット窓だけ」の関門は ipcMain の handler にあり、そのまま。2D 窓への送信 graphy:viewer-cmd は main→窓の一方向）。
// kind は mcpTools.VIEWER_KINDS（getState・getMeasurements・action・undo）だけ。ジャーナルの sessionId は `mcp:<クライアント名>`。
// ラベル（SeriesDescription など自由記述）は、患者情報を返す設定のときだけ。画素（captureView）は中継しない。プラグインの pluginTool は、利用者が mcp.json の pluginTools で公開を選んだプラグインのものだけ中継する（write は allowViewerEdit のときだけ。下の kind === "pluginTool"）。
// 表示操作（action）は mcpTools.VIEWER_ACTIONS（元に戻せる display の 11 種）と、allowViewerEdit のときだけ VIEWER_WRITE_ACTIONS（ROI の作成・計測の全削除。
// 実行のたびに利用者へ確認。承認の印 approved は viewerRelay が付ける）。逆操作の履歴（undo）は main だけが持つ（mcpViewerControl）。
let mcpControlInst = null;
function mcpControl() {
  if (!mcpControlInst) mcpControlInst = createViewerControl({ relay: (sid, cmd, opts) => viewerRelay.relay(sid, cmd, opts || {}) });
  return mcpControlInst;
}
function mcpViewer(kind, { client, includePhi, allowViewerEdit, allowDbTransfer }, desc) {
  if (kind === "captureView") {
    // 画像: 2D 窓が取り（読み取りだけ）、png/jpeg・マジック・大きさを main が確かめ（sanitizeCapturedImage）、**毎回**利用者に確認してから返す。
    // imageModelOk は会話の AI のための条件で、MCP には関係ない。
    return viewerRelay.relay(`mcp:${client}`, { kind: "captureView", withRoi: desc.withRoi === true, crop: desc.crop === true }, {
      capture: { external: true, imageModelOk: true, confirmSend: (image) => mcpConfirmCapture(client, image) },
    });
  }
  if (kind === "pluginTool") {
    // プラグインのツール: 名前は main の一覧で引き直す（公開したプラグインだけ。write は allowViewerEdit のときだけ）。結果は信用できない文字列で、
    // 返す前に（クライアント × プラグインで 1 回）内容を示して確認する。2 段目の計算機への送信の同意（remote-compute）はプラグイン側で必ず出る。
    const p = mcpPrefs().get();
    return viewerRelay
      .relay(`mcp:${client}`, { kind: "pluginTool", name: desc.name, params: desc.params }, {
        pluginTools: {
          lookup: (name) => pluginToolEntries.find((x) => x.name === name && p.pluginTools.includes(x.pluginId) && (x.effect !== "write" || p.allowViewerEdit === true)) || null,
          external: true,
          confirmSend: (entry, preview) => mcpConfirmPluginSend(client, entry, preview),
          confirmWrite: (entry, argsPreview) => mcpConfirmPluginWrite(client, entry, argsPreview),
        },
      })
      .then((r) => (r && r.ok === true ? { ok: true, plugin: { untrusted: true, source: r.source, data: r.data, ...(r.truncated ? { truncated: true } : {}) } } : r));
  }
  if (kind === "rtDvh" || kind === "rtGamma") {
    // 線量の解析（読み取りと計算だけ）。一覧に出すのは allowAnalysis がオンのときだけ（mcpTools）。
    return viewerRelay
      .relay(`mcp:${client}`, { kind, params: desc.params, includeLabels: includePhi === true })
      .then((r) => (r && r.ok === true ? { ok: true, data: r.data } : r));
  }
  if (kind === "roiSeriesTable") {
    // シリーズ×ROI の表（読み取りと計算だけ）。一覧に出すのは allowAnalysis がオンのときだけ（mcpTools）。
    return viewerRelay
      .relay(`mcp:${client}`, { kind, params: desc.params, includeLabels: includePhi === true })
      .then((r) => (r && r.ok === true ? { ok: true, data: r.data } : r));
  }
  if (kind === "maskReplace") {
    // 画素置換: 確認は 2D 窓の画素置換の窓（利用者が［作成］を押したときだけ保存する）。
    if (allowViewerEdit !== true) return Promise.resolve({ ok: false, error: "edit-disabled" });
    const w = viewerWins.get("2dviewer");
    if (w && !w.isDestroyed()) w.focus(); // 利用者が答える窓を前に出す
    return viewerRelay
      .relay(`mcp:${client}`, { kind: "maskReplace", client, params: desc.params, includeLabels: includePhi === true })
      .then((r) => (r && r.ok === true ? { ok: true, data: r.data } : r));
  }
  if (kind === "save3dCutSeg") {
    // 切り取りの SEG 保存: 確認は 3D 窓の窓（利用者が［保存］を押したときだけ保存する）。
    if (allowViewerEdit !== true) return Promise.resolve({ ok: false, error: "edit-disabled" });
    const w = viewerWins.get("viewer3d");
    if (w && !w.isDestroyed()) w.focus();
    return viewerRelay
      .relay(`mcp:${client}`, { kind: "save3dCutSeg", client, params: {}, includeLabels: false })
      .then((r) => (r && r.ok === true ? { ok: true, data: r.data } : r));
  }
  if (kind === "saveSc") {
    // SC 保存: 確認は 2D 窓の保存ダイアログ（利用者が［保存］を押したときだけ保存する）。
    if (allowViewerEdit !== true) return Promise.resolve({ ok: false, error: "edit-disabled" });
    const w = viewerWins.get("2dviewer");
    if (w && !w.isDestroyed()) w.focus();
    return viewerRelay
      .relay(`mcp:${client}`, { kind: "saveSc", client, params: desc.params, includeLabels: includePhi === true })
      .then((r) => (r && r.ok === true ? { ok: true, data: r.data } : r));
  }
  if (kind === "exportImage") {
    // 画像の書き出し: 確認と保存先の選択は 2D 窓の書き出しダイアログ（利用者が［保存］を押したときだけ書く）。許可は allowDbTransfer（allowViewerEdit では足りない）。
    if (allowDbTransfer !== true) return Promise.resolve({ ok: false, error: "transfer-disabled" });
    const w = viewerWins.get("2dviewer");
    if (w && !w.isDestroyed()) w.focus();
    return viewerRelay
      .relay(`mcp:${client}`, { kind: "exportImage", client, params: desc.params, includeLabels: false })
      .then((r) => (r && r.ok === true ? { ok: true, data: r.data } : r));
  }
  if (kind === "cut3d" || kind === "undo3d" || kind === "reset3d" || kind === "apply3dShading" || kind === "apply3dPreset" || kind === "set3dSmoothing" || kind === "set3dClipBox" || kind === "set3dLabelColoring" || kind === "set3dRenderMode" || kind === "set3dPhase" || kind === "setEndoView" || kind === "create3dThresholdSurface" || kind === "remove3dThresholdSurface" || kind === "simplify3dSurface") return mcpControl().run3d(client, desc);
  if (kind === "action" || kind === "undo") return mcpControl().run(client, desc, { allowEdit: allowViewerEdit === true, confirm: (id, params, info) => mcpConfirmViewerWrite(client, id, params, info) });
  const opts = kind === "getMeasurements" || kind === "getPaintedRois" || kind === "getRefPoints" ? { measurements: { external: true, confirmSend: (preview, k) => mcpConfirmMeasurements(client, preview, k) } } : {};
  return viewerRelay.relay(`mcp:${client}`, { kind, includeLabels: includePhi === true }, opts);
}

/**
 * 大きな検査のコピーは数分を超える。Node の fetch は応答の開始を 5 分しか待たないので、この要求だけ http で送る（待つ上限は画面と同じ 60 分）。
 */
function mcpCopyStudies(studyUids, targetFolder) {
  const url = new URL("/api/db-transfer", API_BASE);
  const body = JSON.stringify({ studyUids, targetFolder, mode: "copy" });
  return new Promise((resolve) => {
    const req = http.request(url, { method: "POST", headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) } }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        let json = null;
        try {
          json = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch {
          /* JSON でない本文は使わない */
        }
        if (res.statusCode >= 200 && res.statusCode < 300 && json) resolve({ ok: true, body: json });
        else resolve({ ok: false, reason: reasonOf({ status: res.statusCode, body: json }) });
      });
    });
    req.setTimeout(60 * 60 * 1000, () => {
      req.destroy();
      resolve({ ok: false, reason: "timeout" });
    });
    req.on("error", () => resolve({ ok: false, reason: "backend-unreachable" }));
    req.end(body);
  });
}

/** 確認の文面に出す検査の情報。1 つでも見つからなければ null。chunk は 1 回の問い合わせに並べる UID の数。 */
async function mcpDescribeStudies(uids, chunk = uids.length) {
  const rows = [];
  for (let i = 0; i < uids.length; i += chunk) {
    const r = await mcpBackend("GET", "/api/studies", { query: { studyInstanceUid: uids.slice(i, i + chunk).join(",") } });
    if (r.status !== 200 || !Array.isArray(r.json)) return null;
    rows.push(...r.json);
  }
  const found = uids.map((u) => rows.find((s) => s.studyInstanceUid === u));
  return found.every(Boolean) ? found : null;
}

async function mcpPickDirectory(title, properties) {
  const parent = mainWin && !mainWin.isDestroyed() ? mainWin : undefined;
  const result = await dialog.showOpenDialog(parent, { title, properties });
  return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0];
}

// 外部 AI クライアントからの、DICOM の書き出しとフォルダからの取り込み（mcpDicomIo.js）。確認は待ち行列を通し、フォルダは利用者が選ぶ。
function mcpDicomIo(audit, otherBusy) {
  return createMcpDicomIo({
    // UID を 1 本の URL に並べすぎると backend が受け付けないので分ける（UID は最長 64 文字）
    describeStudies: (uids) => mcpDescribeStudies(uids, 50),
    backend: mcpBackend,
    ask: (options, opt) => mcpDialogs.ask(options, opt),
    pickExportDirectory: () => mcpPickDirectory("DICOM の書き出し先のフォルダを選ぶ", ["openDirectory", "createDirectory"]),
    pickImportDirectory: () => mcpPickDirectory("取り込む DICOM のフォルダを選ぶ", ["openDirectory"]),
    otherBusy,
    audit: (record) => audit.append(record),
  });
}

// 外部 AI クライアントからの、検査のコピーと荷物の取り込み（mcpDbTransfer.js）。確認は待ち行列を通し、フォルダは利用者が選ぶ。
function mcpDbTransfer(audit, otherBusy) {
  return createMcpDbTransfer({
    otherBusy,
    describeStudies: (uids) => mcpDescribeStudies(uids, 50),
    ask: (options, opt) => mcpDialogs.ask(options, opt),
    pickTargetDirectory: () => mcpPickDirectory("書き出し先のフォルダを選ぶ（外付けドライブの空のフォルダなど）", ["openDirectory", "createDirectory"]),
    validateTarget: (p) => dbFolders.validateOpen(p),
    copy: mcpCopyStudies,
    importFlow: dbImportFlow,
    audit: (record) => audit.append(record),
  });
}

function mcpBridge() {
  if (!mcpBridgeInst) {
    const audit = createMcpAudit({ file: path.join(app.getPath("userData"), "mcp-audit.jsonl") });
    // DICOM の書き出し・取り込み、検査のコピー、PACS からの取り寄せは、合わせて同時に 1 件（確認とフォルダ選択の画面を重ねない）
    // DICOM の送信（C-STORE）も同じ枠（確認の画面を重ねない）
    const dicomIo = mcpDicomIo(audit, () => transfers.busy() || pacs.busy() || dicomSend.busy() || recipe.busy());
    const transfers = mcpDbTransfer(audit, () => dicomIo.busy() || pacs.busy() || dicomSend.busy() || recipe.busy());
    const dicom = createMcpDicomOps({ backend: mcpBackend });
    const pacs = createMcpPacs({
      backend: mcpBackend,
      destination: dicom.destination,
      destinationByTitle: dicom.destinationByTitle,
      ask: (options, opt) => mcpDialogs.ask(options, opt),
      otherBusy: () => dicomIo.busy() || transfers.busy() || dicomSend.busy() || recipe.busy(),
      audit: (record) => audit.append(record),
    });
    const dicomSend = createMcpDicomSend({
      describeStudies: (uids) => mcpDescribeStudies(uids, 50),
      destination: dicom.destination,
      backend: mcpBackend,
      ask: (options, opt) => mcpDialogs.ask(options, opt),
      otherBusy: () => dicomIo.busy() || transfers.busy() || pacs.busy() || recipe.busy(),
      audit: (record) => audit.append(record),
    });
    // レシピ（取り寄せ → 送信）の起動も同じ枠
    const recipe = createMcpRecipe({
      backend: mcpBackend,
      ask: (options, opt) => mcpDialogs.ask(options, opt),
      otherBusy: () => dicomIo.busy() || transfers.busy() || pacs.busy() || dicomSend.busy(),
      audit: (record) => audit.append(record),
    });
    mcpBridgeInst = createMcpBridge({
      prefs: mcpPrefs(),
      audit,
      mainOps: (kind, ctx, desc) => (kind.startsWith("io") ? dicomIo : kind.startsWith("dicom") ? dicom : kind.startsWith("pacs") ? pacs : kind.startsWith("send") ? dicomSend : kind.startsWith("recipe") ? recipe : transfers).run(kind, ctx, desc),
      backend: mcpBackend,
      confirmClient: mcpConfirmClient,
      viewer: mcpViewer,
      pluginTools: mcpPluginEntries,
      discoveryFile: path.join(app.getPath("userData"), "mcp-endpoint.json"),
    });
  }
  return mcpBridgeInst;
}

// 外部 AI クライアントに登録してもらう中継のコマンド。パッケージ版だけ（開発起動には resources/cli が無い）。
function mcpRelayCommand() {
  if (!app.isPackaged) return undefined;
  return path.join(process.resourcesPath, "cli", process.platform === "win32" ? "graphy-mcp.cmd" : "graphy-mcp");
}

function mcpState() {
  return { prefs: mcpPrefs().get(), readError: mcpPrefs().readError(), listening: mcpBridge().listening(), relayCommand: mcpRelayCommand() };
}

async function mcpApply() {
  try {
    await mcpBridge().apply();
    if (!mcpPrefs().get().enabled && mcpControlInst) mcpControlInst.clear(); // 受け口を止めたら、表示操作の履歴も捨てる
  } catch (e) {
    console.warn("[mcp] could not apply:", e && e.message);
    try {
      mcpPrefs().set({ enabled: false }); // 待ち受けられないのに「有効」と見せない
    } catch {
      /* 書けないときも、以降の受け口は止まっている */
    }
    return false;
  }
  return true;
}

ipcMain.handle("graphy:mcp-get", (e) => (isMainSender(e) ? mcpState() : null));
ipcMain.handle("graphy:mcp-set", async (e, patch) => {
  if (!isMainSender(e)) return { ok: false, error: "forbidden" };
  try {
    const prev = mcpPrefs().get();
    for (const k of confirmationsFor(prev, patch)) {
      const t = MCP_ENABLE_TEXT[k];
      const r = await dialog.showMessageBox(mainWin, { type: "warning", buttons: ["オンにする", "やめる"], defaultId: 1, cancelId: 1, title: "外部 AI クライアントの接続", message: t.message, detail: t.detail });
      if (r.response !== 0) return { ok: false, error: "cancelled", state: mcpState() };
    }
    // プラグインのツールを新しく公開するとき: 実在する（有効で ai-tools の）プラグインだけ。公開するツールの一覧を示して確認する
    const added = pluginAdditions(prev, patch);
    if (added.length > 0) {
      await refreshPluginToolEntries();
      for (const id of added) {
        if (!pluginToolEntries.some((x) => x.pluginId === id)) return { ok: false, error: "unknown-plugin", state: mcpState() };
        const t = pluginExposeConfirmText(id, pluginToolEntries);
        const r = await dialog.showMessageBox(mainWin, { type: "warning", buttons: ["公開する", "やめる"], defaultId: 1, cancelId: 1, title: "外部 AI クライアントの接続", message: t.message, detail: t.detail });
        if (r.response !== 0) return { ok: false, error: "cancelled", state: mcpState() };
      }
    }
    mcpPrefs().set(patch);
  } catch (err) {
    console.warn("[mcp] set failed:", err && err.message);
    return { ok: false, error: "invalid" };
  }
  const applied = await mcpApply();
  return { ok: applied, ...(applied ? {} : { error: "listen-failed" }), state: mcpState() };
});
app.on("before-quit", () => {
  if (!quitGo()) return;
  if (mcpBridgeInst) void mcpBridgeInst.stop(); // 発見用ファイルは同期で消える
});

function createWindow() {
  const keeper = createWindowStateKeeper("main", {
    width: WINDOW.width,
    height: WINDOW.height,
  });
  const win = new BrowserWindow({
    ...keeper.initialBounds, // 前回位置を復元（迷子防止の検証済み）
    show: false, // ロード完了まで隠す（スプラッシュからの切替えを滑らかに）
    icon: APP_ICON,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      // --- セキュリティ（安全な値に固定。無効化しない）---
      contextIsolation: true, // レンダラと preload の world を分離
      nodeIntegration: false, // レンダラに Node を露出しない
      sandbox: true, // レンダラをサンドボックス化（preload は process.argv で API ベースを受領）
      webSecurity: true,
      additionalArguments: [`--graphy-api-base=${API_BASE}`],
    },
  });
  keeper.track(win); // 移動/リサイズ/最大化/閉じるを追従して位置を保存
  windowControl.attachFullScreenShortcut(win); // F11 でフルスクリーン（Win/Linux）
  mainWin = win;
  externalReady = false; // 新しい画面は、読み込んで受け取れると知らせてくるまで、外部からの要求を渡さない
  win.webContents.on("did-start-loading", () => {
    if (mainWin === win) externalReady = false; // 再読み込みのあとも同じ
  });
  win.on("close", (e) => {
    // 常駐がオンなら、閉じずに隠す（終了の最中は隠さない）。ほかの窓（ビューアなど）は従来どおり閉じる。
    if (background.shouldHideOnClose({ keepInTray: keepInTray(), quitting })) {
      e.preventDefault();
      win.hide();
      return;
    }
    // メイン窓の × は Exit と同じ（実行中の処理の確認 → 終了）。macOS は窓を閉じてもアプリが残る慣習なので従来どおり
    if (!quitGo() && process.platform !== "darwin") {
      e.preventDefault();
      void quitFlow.request("window-close");
    }
  });
  win.on("session-end", () => {
    quitting = true; // Windows のサインアウト・シャットダウンを、隠して止めない
  });
  win.on("closed", () => {
    if (mainWin === win) {
      mainWin = null;
      externalReady = false;
      // メインを閉じたら、開いている機能別ウィンドウ（QR・ビューア等）も閉じる。全部閉じると
      // window-all-closed でバックエンドも止まる。close() なので位置記憶の保存などは通常どおり走る。
      for (const w of BrowserWindow.getAllWindows()) {
        if (!w.isDestroyed()) w.close();
      }
    }
  });

  // 外部 URL は既定ブラウザで開き、新規ウィンドウは生成しない。
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  // アプリ内（トップフレーム）の外部ナビゲーションを禁止。
  win.webContents.on("will-navigate", (e, url) => {
    if (url !== win.webContents.getURL()) {
      e.preventDefault();
      if (/^https?:\/\//.test(url)) shell.openExternal(url);
    }
  });

  win.once("ready-to-show", () => {
    if (startHiddenPending) {
      // ログイン時の起動: 窓は出さず、トレイから開く。maximize()・setFullScreen() は隠れた窓を表示してしまうので、
      // 前回の状態の復元は、最初に表示するとき（showMainWindow）まで取っておく。
      startHiddenPending = false;
      hiddenRestore = { maximized: keeper.isMaximized, fullScreen: keeper.isFullScreen };
      closeSplash();
      return;
    }
    if (keeper.isMaximized) win.maximize();
    if (keeper.isFullScreen) win.setFullScreen(true);
    win.show();
    closeSplash(); // メイン表示と同時にスプラッシュを閉じる
  });

  if (DEV) {
    win.loadURL(DEV_URL);
  } else {
    win.loadFile(path.join(__dirname, "renderer", "index.html"));
  }

  // DevTools は dev か、明示的に許可した場合のみ（本番は既定で無効）。
  if ((DEV && DEV_DEVTOOLS) || SECURITY.devTools) {
    win.webContents.openDevTools();
  }
}

// 2D/3D/MPR/Slicer 等の独立ビューアを新規ウィンドウで開く（マルチモニタ運用）。
// 同じフロントを `#<screen>` のハッシュ付きで読み込み、React 側でルーティングする。
// keeper を渡すと前回位置を復元し、以後の移動/リサイズ/最大化を追従保存する（QR 等は未指定＝記憶なし）。
function createViewerWindow(screen, keeper) {
  const bounds = keeper ? keeper.initialBounds : { width: 1400, height: 900 };
  const win = new BrowserWindow({
    ...bounds,
    ...(keeper ? keeper.windowOptions : {}),
    show: keeper ? false : true, // keeper 有りは最大化復元後に表示（ちらつき防止）
    icon: APP_ICON,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      additionalArguments: [`--graphy-api-base=${API_BASE}`],
    },
  });
  const menuTemplate = viewerMenuTemplate(process.platform);
  if (menuTemplate) win.setMenu(Menu.buildFromTemplate(menuTemplate));
  windowControl.attachFullScreenShortcut(win);
  if (keeper) {
    keeper.track(win);
    win.once("ready-to-show", () => {
      if (keeper.isMaximized) win.maximize();
      if (keeper.isFullScreen) win.setFullScreen(true);
      win.show();
      if (keeper.guardAutoMaximize && !keeper.isMaximized) guardAutoMaximize(win);
    });
  }
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => {
    // ハッシュ変更（同一ドキュメント）は許可。別ドキュメントへの遷移のみ禁止。
    const current = win.webContents.getURL();
    if (url.split("#")[0] !== current.split("#")[0]) {
      e.preventDefault();
      if (/^https?:\/\//.test(url)) shell.openExternal(url);
    }
  });
  if (DEV) {
    win.loadURL(`${DEV_URL}#${screen}`);
  } else {
    win.loadFile(path.join(__dirname, "renderer", "index.html"), { hash: screen });
  }
  if ((DEV && DEV_DEVTOOLS) || SECURITY.devTools) {
    win.webContents.openDevTools();
  }
  return win;
}

// 別の窓での作業が終わって、依頼元のメイン画面へ戻る（前面に出すだけ）
ipcMain.handle("graphy:focus-main", () => {
  if (mainWin && !mainWin.isDestroyed()) mainWin.focus();
});

ipcMain.handle("graphy:open-viewer", (_e, screen) => {
  const s = String(screen || "2dviewer");

  // QR ウィンドウは常駐想定のシングルトン（位置記憶は対象外）。
  if (s === "qr") {
    if (qrWin && !qrWin.isDestroyed()) {
      qrWin.focus();
      return;
    }
    qrWin = createViewerWindow("qr");
    qrWin.on("closed", () => { qrWin = null; });
    return;
  }

  // 位置記憶対象ビューアは「1 画面キー = 1 ウィンドウ」のシングルトン。
  // 既に開いていればフォーカスして再利用する。
  const existing = viewerWins.get(s);
  if (existing && !existing.isDestroyed()) {
    existing.focus();
    return;
  }

  const defaults = VIEWER_DEFAULTS[s] || { width: 1400, height: 900 };
  if (defaults.compact && mainWin && !mainWin.isDestroyed()) {
    // メイン窓のあるディスプレイの右端に寄せる（保存位置が無い初回だけ使われる）
    defaults.compact.anchorWorkArea = require("electron").screen.getDisplayMatching(mainWin.getBounds()).workArea; // 引数名 screen が画面キーで electron の screen を隠している
  }
  const keeper = createWindowStateKeeper(s, defaults);
  const win = createViewerWindow(s, keeper);
  viewerWins.set(s, win);
  win.on("closed", () => {
    if (viewerWins.get(s) === win) viewerWins.delete(s);
  });
});

// --- モニター診断（Monitor QC）---
// 目的: 外部センサーを使わない簡易 QC。接続モニターの表示環境を可視化し、
//       選んだモニターにフルスクリーンで目視テストパターンを表示する。
//       絶対輝度/GSDF の定量測定は行わない（フォトメータ必須）。renderer 側 UI に明示する。

// 接続中の全ディスプレイの情報を返す（Settings＞モニター診断パネル用）。
ipcMain.handle("graphy:list-displays", () => {
  const primaryId = screen.getPrimaryDisplay().id;
  return screen.getAllDisplays().map((d) => ({
    id: d.id,
    label: d.label || "",
    primary: d.id === primaryId,
    internal: !!d.internal,
    bounds: d.bounds,
    workArea: d.workArea,
    size: d.size, // 論理サイズ（DIP）
    scaleFactor: d.scaleFactor,
    rotation: d.rotation,
    colorDepth: d.colorDepth,
    colorSpace: d.colorSpace,
    depthPerComponent: d.depthPerComponent,
    displayFrequency: d.displayFrequency,
    monochrome: d.monochrome,
  }));
});

// 指定モニターにテストパターン用ウィンドウをフルスクリーン表示（シングルトン）。
ipcMain.handle("graphy:open-monitor-qc", (_e, displayId) => {
  const id = Number(displayId);
  const target = screen.getAllDisplays().find((d) => d.id === id) || screen.getPrimaryDisplay();
  const b = target.bounds;

  if (monitorQcWin && !monitorQcWin.isDestroyed()) {
    monitorQcWin.setFullScreen(false);
    monitorQcWin.setBounds(b);
    monitorQcWin.setFullScreen(true);
    monitorQcWin.focus();
    return;
  }

  monitorQcWin = new BrowserWindow({
    x: b.x,
    y: b.y,
    width: b.width,
    height: b.height,
    frame: false,
    show: false, // フルスクリーン確定後に表示（ちらつき防止）
    backgroundColor: "#000000",
    icon: APP_ICON,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      additionalArguments: [`--graphy-api-base=${API_BASE}`],
    },
  });
  monitorQcWin.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  monitorQcWin.once("ready-to-show", () => {
    monitorQcWin.setFullScreen(true);
    monitorQcWin.show();
    monitorQcWin.focus();
  });
  if (DEV) {
    monitorQcWin.loadURL(`${DEV_URL}#monitorqc`);
  } else {
    monitorQcWin.loadFile(path.join(__dirname, "renderer", "index.html"), { hash: "monitorqc" });
  }
  monitorQcWin.on("closed", () => { monitorQcWin = null; });
});

// ビューアのタイル画像を外部（デスクトップ/他アプリ）へネイティブドラッグする。
// renderer から PNG dataURL を受け取り、一時ファイルに書き出して startDrag を発火。
// これにより OS が「本物のファイルドラッグ」として扱い、禁止カーソルが出ない。
ipcMain.on("graphy:start-drag", (e, payload) => {
  try {
    const dataUrl = payload && payload.dataUrl;
    if (typeof dataUrl !== "string") return;
    const m = /^data:image\/png;base64,([\s\S]+)$/.exec(dataUrl);
    if (!m) return;
    const buf = Buffer.from(m[1], "base64");
    const safeName = String((payload && payload.filename) || "graphy-capture.png")
      .replace(/[^\w.\-]+/g, "_");
    const filePath = path.join(os.tmpdir(), `graphy-drag-${Date.now()}-${safeName}`);
    fs.writeFileSync(filePath, buf);
    const icon = nativeImage.createFromBuffer(buf).resize({ width: 96 });
    e.sender.startDrag({ file: filePath, icon });
  } catch (err) {
    console.error("[start-drag]", err);
  }
});

// ビューアのタイル画像（PNG dataURL）をクリップボードへ書く。PNG の dataURL 以外は受けない。
ipcMain.handle("graphy:copy-image", (_e, dataUrl) => {
  try {
    if (typeof dataUrl !== "string") return false;
    const m = /^data:image\/png;base64,([\s\S]+)$/.exec(dataUrl);
    if (!m) return false;
    const img = nativeImage.createFromBuffer(Buffer.from(m[1], "base64"));
    if (img.isEmpty()) return false;
    clipboard.writeImage(img);
    return true;
  } catch (err) {
    console.error("[copy-image]", err);
    return false;
  }
});

// OS 標準のメモリ/システムモニタを起動する（System メニューの MemoryMonitor）。
//   Windows … タスクマネージャ (taskmgr)
//   macOS   … アクティビティモニタ (Activity Monitor)
//   Linux   … 代表的なシステムモニタを順に試す
// 子プロセスは detached + unref で親（Electron）から切り離す。
function launchFirstAvailable(cmds) {
  const [head, ...rest] = cmds;
  if (!head) {
    console.error("[memory-monitor] 起動可能なシステムモニタが見つかりません");
    return;
  }
  const child = spawn(head, [], { detached: true, stdio: "ignore" });
  child.on("error", () => launchFirstAvailable(rest)); // 未インストール(ENOENT)なら次候補へ
  child.unref();
}

ipcMain.handle("graphy:open-memory-monitor", () => {
  const opts = { detached: true, stdio: "ignore" };
  if (process.platform === "win32") {
    spawn("taskmgr.exe", [], opts).unref();
  } else if (process.platform === "darwin") {
    spawn("open", ["-a", "Activity Monitor"], opts).unref();
  } else {
    launchFirstAvailable([
      "gnome-system-monitor",
      "plasma-systemmonitor",
      "ksysguard",
      "mate-system-monitor",
      "xfce4-taskmanager",
      "lxtask",
    ]);
  }
});

// OS の物理メモリ量を返す（ボリューム構築のバジェット決定用。fw/volume-memory-guard.md V3）。
// ブラウザからは実搭載量を取る API が無いため、standalone ではここから受け取る。
// process.getSystemMemoryInfo() は KB 単位・32bit 環境で頭打ちになることがあるので os を優先し、
// os が 0 を返した場合だけフォールバックする。
ipcMain.handle("graphy:get-memory-info", () => {
  let totalBytes = os.totalmem();
  let freeBytes = os.freemem();
  if (!totalBytes) {
    try {
      const info = process.getSystemMemoryInfo();
      totalBytes = (info.total || 0) * 1024;
      freeBytes = (info.free || 0) * 1024;
    } catch {
      /* 取れなければ 0 のまま返す（renderer 側でフォールバックする） */
    }
  }
  return { totalBytes, freeBytes };
});

// Chromium が報告した GPU の機能状態と GPU 一覧（設定＞描画環境。fw/render-environment-design.md）。
// getGPUInfo('basic') は Promise、getGPUFeatureStatus() は同期。取れなければ空で返す
// （renderer 側は「未取得」と表示する。0 や hardware で埋めない）。
ipcMain.handle("graphy:gpu-status", async () => {
  let featureStatus = {};
  try {
    featureStatus = app.getGPUFeatureStatus() || {};
  } catch {
    /* 取れなければ空のまま返す */
  }
  let devices = [];
  try {
    const info = await app.getGPUInfo("basic");
    const list = Array.isArray(info?.gpuDevice) ? info.gpuDevice : [];
    devices = list.map((g) => ({
      vendorId: Number(g.vendorId) || 0,
      deviceId: Number(g.deviceId) || 0,
      active: g.active === true,
    }));
  } catch {
    /* 同上 */
  }
  return { featureStatus, devices };
});

// GPU の搭載メモリ（設定＞描画環境）。Chromium は返さないので nvidia-smi に聞く（Linux の NVIDIA のみ。取れなければ null＝不明）。
ipcMain.handle("graphy:gpu-memory", () => gpuMemory.query({ platform: process.platform }));
// 今の GPU ごとの空きメモリ（シネマティックの開始のたびに聞く。Linux の NVIDIA のみ）。
ipcMain.handle("graphy:gpu-memory-free", () => gpuMemory.queryFree({ platform: process.platform }));

// 描画に使う GPU の選択（設定＞描画環境）。supported は GPU 一覧が要るので ready 後にここで返す。
// applied は「この起動で実際に付けたか」（保存した値との食い違い＝再起動待ちを画面が見せる）。
ipcMain.handle("graphy:render-prefs-get", async () => {
  let devices = [];
  try {
    const info = await app.getGPUInfo("basic");
    devices = Array.isArray(info?.gpuDevice) ? info.gpuDevice : [];
  } catch {
    /* 取れなければ空＝節を出さない */
  }
  return {
    platform: process.platform,
    prefs: renderPrefs.load(resolveDataDir()),
    supported: renderPrefs.supported({
      platform: process.platform,
      devices,
      nvidiaGpuCount: renderPrefs.nvidiaGpuCount(),
      amdPresent: renderPrefs.amdGpuPresent(),
    }),
    fallback: renderGpuFallback ? renderGpuFallback.kind : null,
    fallbackReason: renderGpuFallback ? renderGpuFallback.reason : null,
    unverified: renderPrefs.unverifiedGpu({ platform: process.platform, nvidiaPresent: renderPrefs.nvidiaGpuCount() > 0 }),
    appliedHigh: Object.keys(renderPrefsApplied.env).length > 0 || renderPrefsApplied.switches.length > 0,
  };
});

ipcMain.handle("graphy:render-prefs-set", (_e, payload) => {
  const gpu = payload && payload.gpu;
  if (!renderPrefs.VALUES.includes(gpu)) return { ok: false, reason: "bad-value" };
  // 選択を変えたら、前回の失敗・未確定の記録は引き継がない（auto にすれば GPU に関する記録を消す）
  const ok = renderPrefs.save(resolveDataDir(), { gpu });
  if (ok) renderPrefs.saveState(resolveDataDir(), null);
  return { ok };
});

// 前回 GPU が使えなかった（または未確定だった）あとに、もう一度 GPU で試す。記録を消すだけで、反映は再起動
ipcMain.handle("graphy:render-prefs-retry", () => ({ ok: renderPrefs.saveState(resolveDataDir(), null) }));

// 外部 URL / mailto を OS の既定アプリ（ブラウザ・メーラ）で開く（Help メニューのリンク等）。
// URL スキームは http(s) / mailto のみ許可（任意コマンド実行を避ける）。
ipcMain.on("graphy:open-external", (_e, url) => {
  if (typeof url === "string" && /^(https?:|mailto:)/i.test(url)) {
    shell.openExternal(url);
  }
});

// HTTPS GET → JSON（リダイレクト追従・タイムアウト付き）。更新確認用の最小実装。
function httpsGetJson(url, redirects = 3) {
  return new Promise((resolve, reject) => {
    // http は開発（未パッケージ）で GRAPHY_UPDATE_API_BASE を指定したときだけ（appUpdate.releaseApiUrl が返す）。本番は https のみ。
    const lib = !app.isPackaged && /^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url) ? http : https;
    const req = lib.get(
      url,
      { headers: { "User-Agent": "GRAPHY-Next", Accept: "application/vnd.github+json" }, timeout: 8000 },
      (res) => {
        const { statusCode, headers } = res;
        if (statusCode >= 300 && statusCode < 400 && headers.location && redirects > 0) {
          res.resume();
          return resolve(httpsGetJson(headers.location, redirects - 1));
        }
        if (statusCode !== 200) {
          res.resume();
          return reject(new Error(`HTTP ${statusCode}`));
        }
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            resolve(JSON.parse(data));
          } catch (e) {
            reject(e);
          }
        });
      },
    );
    req.on("error", reject);
    req.on("timeout", () => req.destroy(new Error("timeout")));
  });
}

// ── アプリ内の自動更新（Windows の NSIS・Linux の AppImage。設計は appUpdate.js の冒頭）────────────────
// ダウンロードは利用者が「今すぐ」「終了時」を選んだときだけ始める。途中でネットワークが切れたら失敗として見送る。
let updatePlan = null; // 直近の更新確認で選んだ計画（pickAsset）。レンダラには URL を渡さない
function updateContext() {
  const appImage = process.platform === "linux" ? process.env.APPIMAGE || null : null;
  let writable = false;
  if (appImage) {
    try { fs.accessSync(path.dirname(appImage), fs.constants.W_OK); writable = true; } catch { /* 書けない場所の AppImage は自動では入れ替えない */ }
  }
  // APPIMAGE は開発（未パッケージ）でも上書きできる（AppImage の入れ替えの検証用）。パッケージ版は実際の AppImage のときだけ付く
  return {
    platform: process.platform, arch: process.arch, currentVersion: app.getVersion(), appImage, appImageDirWritable: writable,
    allowLocalAssets: appUpdate.devOverrides(process.env, app.isPackaged).allowLocal,
  };
}
const updateCtl = new appUpdate.UpdateController({
  dir: path.join(app.getPath("userData"), "updates"),
  // 公式鍵。開発（未パッケージ）で偽サーバーを指したときだけ、GRAPHY_UPDATE_TRUSTED_KEY の鍵を足せる（パッケージ版は常に公式鍵だけ）
  trustedKeys: [...require("./update-trusted-keys.json").keys, ...appUpdate.devOverrides(process.env, app.isPackaged).extraKey],
  ctx: { appImage: process.env.APPIMAGE || null },
  // 開発（未パッケージ）で偽サーバーを指したときだけ http://127.0.0.1 を許す。パッケージ版は常に https の GitHub だけ
  netOpts: { insecureLocal: !app.isPackaged && !!process.env.GRAPHY_UPDATE_API_BASE },
  deps: { quit: () => { approveQuit(); app.quit(); } }, // 更新の適用は、利用者が選んだ「今すぐ」。確認なしで進める
});
{
  let lastSent = 0;
  updateCtl.on("state", (st) => {
    const now = Date.now();
    // 進捗（downloading / verifying の bytes）は 250 ms ごとに間引く。フェーズが変わったときは必ず送る
    if (st.bytes !== undefined && now - lastSent < 250 && st.bytes < st.total) return;
    lastSent = now;
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) w.webContents.send("graphy:update-state", st);
    }
  });
}
ipcMain.handle("graphy:update-start", async (_e, mode) => {
  if (!updatePlan || !updatePlan.supported) return { ok: false, reason: "no-plan" };
  // start は async なので、拒否（不正な mode・実行中）はここで先に返す（Promise の中に隠れると呼び出し元に届かない）
  if (mode !== "now" && mode !== "onQuit") return { ok: false, reason: "bad-mode" };
  if (updateCtl.isBusy()) return { ok: false, reason: "busy" };
  // 長いので待たない（進捗と結果は graphy:update-state のイベントで届く）。失敗は状態に入る
  void updateCtl.start(updatePlan, mode).catch((e) => console.error("[update] start failed:", e && e.message));
  return { ok: true };
});
ipcMain.handle("graphy:update-cancel", () => { updateCtl.cancel(); return { ok: true }; });
ipcMain.handle("graphy:update-state", () => updateCtl.getState());
// 終了の直前に、保留があれば入れ替える（Windows はインストーラを分離して起動、AppImage はファイルを置き換える）
app.on("quit", () => {
  updateCtl.cancel();
  try { updateCtl.applyOnQuit(); } catch (e) { console.error("[update] apply failed:", e && e.message); }
});

// GitHub Releases の最新版情報を取得（Help＞更新を確認 / 起動時チェック）。
// レンダラは CSP（connect-src が localhost のみ）で api.github.com を叩けないため、
// main プロセスで取得して返す。バージョン比較・UI はレンダラ側で行う。失敗時 null。
ipcMain.handle("graphy:check-update", async () => {
  const repo = (cfg.update && cfg.update.repo) || "";
  if (!repo) return null;
  try {
    const rel = await httpsGetJson(appUpdate.releaseApiUrl(repo, process.env, app.isPackaged));
    if (!rel || !rel.tag_name) return null;
    // 自動更新できる資産（Windows の NSIS・Linux の AppImage）。URL はレンダラへ渡さず main が持つ（開始は update-start）。
    updatePlan = appUpdate.pickAsset(rel, updateContext());
    return {
      auto: appUpdate.describePlan(updatePlan),
      tagName: String(rel.tag_name),
      name: rel.name ? String(rel.name) : String(rel.tag_name),
      body: rel.body ? String(rel.body) : "",
      htmlUrl: rel.html_url ? String(rel.html_url) : `https://github.com/${repo}/releases/latest`,
      publishedAt: rel.published_at ? String(rel.published_at) : null,
    };
  } catch (e) {
    console.error("[update] check failed:", e && e.message);
    return null;
  }
});

// インポート: ネイティブのファイル/フォルダ選択ダイアログ。選んだパスを返す。
ipcMain.handle("graphy:pick-import", async () => {
  const result = await dialog.showOpenDialog(BrowserWindow.getFocusedWindow(), {
    title: "DICOM のインポート（ファイル / フォルダ）",
    properties: ["openFile", "openDirectory", "multiSelections"],
  });
  return result.canceled ? [] : result.filePaths;
});

// プラグイン向けの「開く」ダイアログ（H43 file.pickFiles）。**ファイルだけ**選ばせる（フォルダは不可）。
// 題と拡張子のフィルタはプラグインが渡す。選んだ絶対パスを返す（取り消しは canceled）。
ipcMain.handle("graphy:pick-files", async (e, payload) => {
  const title = (payload && typeof payload.title === "string" && payload.title) || "ファイルを選択";
  const filters = (payload && Array.isArray(payload.filters) && payload.filters.length > 0 && payload.filters) || undefined;
  const properties = ["openFile"];
  if (payload && payload.multiple) properties.push("multiSelections");
  const win = BrowserWindow.fromWebContents(e.sender) || BrowserWindow.getFocusedWindow();
  const result = await dialog.showOpenDialog(win, { title, filters, properties });
  if (result.canceled || result.filePaths.length === 0) return { ok: false, canceled: true };
  return { ok: true, paths: result.filePaths };
});

// 単一フォルダ選択（SeriesExtractor のコピー先など）。選んだ絶対パス（無ければ null）。
ipcMain.handle("graphy:pick-directory", async () => {
  const result = await dialog.showOpenDialog(BrowserWindow.getFocusedWindow(), {
    title: "出力先フォルダを選択",
    properties: ["openDirectory", "createDirectory"],
  });
  return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0];
});

// Window メニュー（フルスクリーン・最大化・最小化・元に戻す）。操作する窓は送信元の窓。
// スプラッシュとモニタ QC の窓（全画面の目視テスト用）は対象外。
function windowControlTarget(e) {
  const win = BrowserWindow.fromWebContents(e.sender);
  if (!win || win.isDestroyed() || win === splashWin || win === monitorQcWin) return null;
  return win;
}
ipcMain.handle("graphy:window-control", async (e, action) => {
  const win = windowControlTarget(e);
  if (!win || !windowControl.ACTIONS.includes(action)) return { ok: false };
  const state = await windowControl.apply(win, action);
  return state ? { ok: true, ...state } : { ok: false };
});
ipcMain.handle("graphy:window-state", (e) => {
  const win = windowControlTarget(e);
  return win ? { ok: true, ...windowControl.getState(win) } : { ok: false };
});

// ─────────────────────────────────────────────────────────────────────────────
// H56: プラグインのフォルダ（バッチの入力・出力先）
//
// 🔴 プラグインが書けるのは、**利用者がこの起動中にフォルダ選択で選んだフォルダの中だけ**。
//   選ばれたフォルダを main が覚え、書き込みの要求はその直下に限る（ファイル名に区切りを許さない・
//   既にあれば「名前 (2).拡張子」にして上書きしない）。
// ─────────────────────────────────────────────────────────────────────────────
const pluginPickedDirs = new Set();

ipcMain.handle("graphy:plugin-pick-directory", async (e, payload) => {
  const title = (payload && typeof payload.title === "string" && payload.title) || "フォルダを選択";
  const win = BrowserWindow.fromWebContents(e.sender) || BrowserWindow.getFocusedWindow();
  const result = await dialog.showOpenDialog(win, { title, properties: ["openDirectory", "createDirectory"] });
  if (result.canceled || result.filePaths.length === 0) return { ok: false, canceled: true };
  const dir = path.resolve(result.filePaths[0]);
  pluginPickedDirs.add(dir);
  return { ok: true, path: dir };
});

/** 選ばれたフォルダの直下の、上書きしないファイルのパス。書けなければ null。 */
function pluginTargetIn(dir, name) {
  const d = path.resolve(String(dir || ""));
  if (!pluginPickedDirs.has(d)) return null;
  const base = path.basename(String(name || ""));
  if (!base || base !== String(name) || base === "." || base === "..") return null;
  const ext = path.extname(base);
  const stem = base.slice(0, base.length - ext.length);
  let target = path.join(d, base);
  for (let i = 2; fs.existsSync(target) && i < 10000; i++) target = path.join(d, `${stem} (${i})${ext}`);
  return target;
}

ipcMain.handle("graphy:plugin-write-into-directory", async (_e, payload) => {
  const target = pluginTargetIn(payload && payload.dir, payload && payload.name);
  if (!target) return { ok: false, error: "directory-not-picked-or-bad-name" };
  const bytes = payload && payload.bytes;
  if (!bytes || typeof bytes.byteLength !== "number") return { ok: false, error: "empty" };
  try {
    fs.writeFileSync(target, Buffer.from(bytes));
    return { ok: true, filePath: target };
  } catch (err) {
    return { ok: false, error: String(err.message) };
  }
});

// ジョブの成果物（H53）を backend から直接フォルダへ落とす（大きな動画をレンダラのメモリに載せない）
ipcMain.handle("graphy:plugin-download-into-directory", async (_e, payload) => {
  const target = pluginTargetIn(payload && payload.dir, payload && payload.name);
  if (!target) return { ok: false, error: "directory-not-picked-or-bad-name" };
  let url;
  try {
    url = new URL(String(payload && payload.url));
  } catch {
    return { ok: false, error: "bad-url" };
  }
  // 自分の backend の成果物だけ
  if (url.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(url.hostname) ||
      !/^\/api\/plugin-jobs\/[A-Za-z0-9-]+\/artifact$/.test(url.pathname)) {
    return { ok: false, error: "bad-url" };
  }
  return await new Promise((resolve) => {
    const req = http.get(url, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        resolve({ ok: false, error: `artifact-${res.statusCode}` });
        return;
      }
      const out = fs.createWriteStream(target);
      res.pipe(out);
      out.on("finish", () => out.close(() => resolve({ ok: true, filePath: target })));
      out.on("error", (err) => resolve({ ok: false, error: String(err.message) }));
    });
    req.on("error", (err) => resolve({ ok: false, error: String(err.message) }));
  });
});

// アプリ全体を再起動する（DICOM 自局設定など、SCP リスナー起動時にしか反映されない設定の変更後に使う）。
// before-quit で stopBackend が走るため、次回起動時に新しい設定で backend が立ち上がる。
ipcMain.handle("graphy:relaunch", () => {
  relaunchApp();
});

// ─────────────────────────────────────────────────────────────────────────────
// DB フォルダ（索引と DICOM 保管庫）の切り替え。切り替えは記録してから再起動する。
// フォルダの選択と最終確認は main が描く（レンダラからは任意のパスへ黙って切り替えられない）。
// ─────────────────────────────────────────────────────────────────────────────
// ─────────────────────────────────────────────────────────────────────────────
// プラグイン導入の同意。有効にする前に main が確認ダイアログを出す（レンダラ・プラグインからは迂回できない）。
// 一般の設定の API（PUT /api/settings）はこのキーを受け付けないので、変える経路はここだけ。
// ─────────────────────────────────────────────────────────────────────────────
ipcMain.handle("graphy:plugin-install-opt-in", async (e, payload) => {
  const enable = !!(payload && payload.enabled === true);
  if (!computeBridge.enabled()) return { ok: false, reason: "main-channel-disabled" };
  if (enable) {
    const ja = String(app.getLocale() || "").startsWith("ja");
    const win = BrowserWindow.fromWebContents(e.sender) || BrowserWindow.getFocusedWindow();
    const choice = dialog.showMessageBoxSync(win, {
      type: "warning",
      buttons: ja ? ["許可する", "取り消す"] : ["Allow", "Cancel"],
      defaultId: 1,
      cancelId: 1,
      title: ja ? "プラグインの導入を許可" : "Allow plugin installation",
      message: ja
        ? "プラグインはこの PC で動くプログラムです。導入を許可しますか？"
        : "Plugins are programs that run on this computer. Allow installing them?",
      detail: ja
        ? "許可すると、環境設定のプラグイン画面から取得・導入できるようになります。信頼できる提供元のものだけを導入してください。"
        : "Once allowed, plugins can be fetched and installed from the Plugins page in Preferences. Install only plugins from sources you trust.",
    });
    if (choice !== 0) return { ok: false, canceled: true };
  }
  const r = await computeBridge.setPluginOptIn(enable);
  return r.ok ? { ok: true, installEnabled: enable } : { ok: false, reason: r.error || `backend-${r.status}` };
});

// プラグインの外部通信（host.net）: 通信先の同意と、秘密（API キー）。値はレンダラへ返さない（pluginNet.js）
const pluginNetMain = pluginNet.create({
  call: (...a) => computeBridge.call(...a),
  secretStore,
  confirm: ({ id, name, hosts }) => {
    const ja = String(app.getLocale() || "").startsWith("ja");
    const choice = dialog.showMessageBoxSync(BrowserWindow.getFocusedWindow(), {
      type: "question",
      buttons: ja ? ["許可する", "取り消す"] : ["Allow", "Cancel"],
      defaultId: 1,
      cancelId: 1,
      title: ja ? "プラグインの外部への通信を許可" : "Allow plugin network access",
      message: ja
        ? `プラグイン「${name}」（${id}）が、次の通信先から公開データを検索・取得します。許可しますか？`
        : `The plugin "${name}" (${id}) will search and download open data from the hosts below. Allow?`,
      detail:
        hosts.map((h) => `・${h}`).join("\n") +
        (ja
          ? "\n\n通信は GRAPHY-Next が代行し、この一覧に無い相手へは出ません。この端末の検査・患者の情報は送りません。"
          : "\n\nGRAPHY-Next makes the requests on the plugin's behalf and never contacts hosts outside this list. No study or patient data on this computer is sent."),
    });
    return choice === 0;
  },
});
ipcMain.handle("graphy:plugin-net-consent", (_e, pluginId) => pluginNetMain.consent(pluginId));
ipcMain.handle("graphy:plugin-secret-set", (_e, p) => pluginNetMain.secretSet(p && p.pluginId, p && p.name, p && p.value));
ipcMain.handle("graphy:plugin-secret-status", (_e, p) => pluginNetMain.secretStatus(p && p.pluginId, p && p.name));
ipcMain.handle("graphy:plugin-secret-clear", (_e, p) => pluginNetMain.secretClear(p && p.pluginId, p && p.name));
ipcMain.handle("graphy:plugin-net-grant", (_e, p) => pluginNetMain.grant(p && p.pluginId, p && p.name));

ipcMain.handle("graphy:db-folders-list", () => dbFolders.list(activeDbFolder));

async function pickDbDirectory(e, title) {
  const win = BrowserWindow.fromWebContents(e.sender) || BrowserWindow.getFocusedWindow();
  const result = await dialog.showOpenDialog(win, { title, properties: ["openDirectory", "createDirectory"] });
  return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0];
}

// 新規: 空のフォルダを選ばせて目印を書く（切り替えはしない。続けて switch を呼ぶ）。
ipcMain.handle("graphy:db-folders-create", async (e, payload) => {
  const p = await pickDbDirectory(e, String((payload && payload.title) || ""));
  if (!p) return { ok: false, canceled: true };
  return dbFolders.create(p);
});

// 開く: DB フォルダか空のフォルダを選ばせて検査する（切り替えはしない）。
ipcMain.handle("graphy:db-folders-pick", async (e, payload) => {
  const p = await pickDbDirectory(e, String((payload && payload.title) || ""));
  if (!p) return { ok: false, canceled: true };
  return dbFolders.validateOpen(p);
});

/**
 * Windows で、この DB フォルダの下の画像のパスが 260 文字を超え得るときの警告文（無ければ空）。
 * OS の「長いパスを有効にする」が切れていると、長いパスのファイルを開けない処理が出る。設定は書き換えない。
 */
function longPathWarning(folder, ja) {
  if (!longPaths.longPathRisk(folder)) return "";
  const max = longPaths.maxStoredPathLength(folder);
  const enabled = longPaths.longPathsEnabled();
  if (enabled === true) return "";
  const state = enabled === false
    ? (ja ? "Windows の「長いパスを有効にする」が無効です。" : "Windows “Enable Win32 long paths” is off.")
    : (ja ? "Windows の「長いパスを有効にする」の状態を確かめられませんでした。" : "Could not read Windows “Enable Win32 long paths”.");
  return ja
    ? `⚠ このフォルダの下の画像のパスは、最長で ${max} 文字（Windows の上限は 260）になり得ます。${state}短いフォルダ名にするか、管理者が長いパスを有効にしてください。`
    : `⚠ Image paths under this folder can reach ${max} characters (Windows limit: 260). ${state} Choose a shorter folder, or have an administrator enable long paths.`;
}

// 切り替え: 検査し直し、利用者に確かめてから記録して再起動する。
ipcMain.handle("graphy:db-folders-switch", (e, payload) => {
  const folder = String((payload && payload.folder) || "");
  const isDefault = folder !== "" && path.isAbsolute(folder) && dbFolders.isDefault(folder);
  const v = isDefault ? { ok: true, folder } : dbFolders.validateOpen(folder);
  if (!v.ok) return v;
  if (activeDbFolder && dbFolders.samePath(v.folder, activeDbFolder)) return { ok: false, reason: "already-active" };
  const ja = String(app.getLocale() || "").startsWith("ja");
  const win = BrowserWindow.fromWebContents(e.sender) || BrowserWindow.getFocusedWindow();
  const choice = dialog.showMessageBoxSync(win, {
    type: "question",
    buttons: ja ? ["切り替えて再起動", "取り消す"] : ["Switch and restart", "Cancel"],
    defaultId: 0,
    cancelId: 1,
    title: ja ? "DB フォルダの切り替え" : "Switch database folder",
    message: ja ? "この DB フォルダに切り替えて、アプリを再起動します。" : "GRAPHY-Next will restart with this database folder.",
    detail: [
      v.folder,
      v.network ? (ja ? "⚠ ネットワーク上のフォルダは、ファイルのロックが不安定なことがあります。" : "⚠ File locking on network folders can be unreliable.") : "",
      longPathWarning(v.folder, ja),
    ].filter(Boolean).join("\n\n"),
  });
  if (choice !== 0) return { ok: false, canceled: true };
  if (v.kind === "empty") dbFolders.writeMarker(v.folder);
  dbFolders.select(v.folder);
  relaunchApp();
  return { ok: true };
});

// 外付けなどの荷物を今の DB に取り込む。フォルダの選択と内容の確認は main が出し、場所はレンダラに返さない（dbImportFlow.js）。
const localeIsJa = () => String(app.getLocale() || "").startsWith("ja");
const dbImportFlow = createDbImportFlow({
  call: computeBridge.call,
  ja: localeIsJa,
  pickDirectory: async () => {
    const result = await dialog.showOpenDialog(mainWin, {
      title: localeIsJa() ? "荷物のあるフォルダを選ぶ（取り込み元）" : "Choose the folder with the transfer package (source)",
      properties: ["openDirectory"],
    });
    return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0];
  },
  confirm: async (detail) => {
    const ja = localeIsJa();
    const r = await dialog.showMessageBox(mainWin, {
      type: "question",
      buttons: ja ? ["取り込む", "取り消す"] : ["Import", "Cancel"],
      defaultId: 1,
      cancelId: 1,
      title: ja ? "荷物の取り込み" : "Import transfer package",
      message: ja ? "この荷物を今の DB に取り込みますか？" : "Import into the current database?",
      detail,
    });
    return r.response === 0;
  },
});
ipcMain.handle("graphy:db-import-start", (e) => (isMainSender(e) ? dbImportFlow.start() : { ok: false, reason: "forbidden" }));
ipcMain.handle("graphy:db-import-status", (e, payload) =>
  (isMainSender(e) ? dbImportFlow.status(String((payload && payload.jobId) || "")) : { ok: false, reason: "forbidden" }));

ipcMain.handle("graphy:db-folders-forget", (_e, payload) => dbFolders.forget(String((payload && payload.folder) || "")));

// ネイティブダイアログ（window.confirm/alert/prompt）を閉じた後、レンダラのキーボード
// フォーカスが失われて入力できなくなる Electron の既知挙動への対処（特に Linux/GTK ダイアログ）。
// クローズ直後の即時 focus はダイアログの終了処理に上書きされがちなので、
//   (1) blur→focus サイクルで WM にフォーカスを明示的に戻す
//   (2) ダイアログのクローズ完了後にも効かせるため次tick でリトライ
// を行う。DOM の activeElement は保持されるため、これで入力欄への打鍵が復帰する。
ipcMain.on("graphy:refocus", (e) => {
  const wc = e.sender;
  if (!wc || wc.isDestroyed()) return;
  const win = BrowserWindow.fromWebContents(wc);
  const apply = () => {
    if (win && !win.isDestroyed()) {
      win.blur();
      win.focus();
    }
    if (!wc.isDestroyed()) wc.focus();
  };
  apply();
  setTimeout(apply, 60); // GTK ダイアログのクローズ完了後に再適用
});

// ─────────────────────────────────────────────────────────────────────────────
// 秘密情報（API キー）— fw/art-of-imaging-design.md §2
//
// 意図的に「取り出す」IPC を持たない。平文が main プロセスの外へ出る経路を作らないため、
// レンダラが知れるのは statusOf が返す「入っているか否か」だけである。
// ─────────────────────────────────────────────────────────────────────────────
/**
 * main だけが書く鍵。🔴 **レンダラ（＝同じ realm のプラグイン）から書かせない。**
 * Colab の refresh token を差し替えられると、ランタイムが**別人の Google アカウント**に作られ、
 * 匿名化したデータとコードがそこへ送られる。書くのはログインの流れ（colabAuth）だけ。
 * Drive の refresh token も同じ（差し替えられると、バックアップ（患者データ）が**別人の Drive**へ送られる。gdriveAuth だけが書く）。
 */
// TLS のパスワードは tlsPasswords の経路だけで扱う（backend への受け渡しと、キーチェーンが無いときの代わりの経路があるため）
const MAIN_ONLY_SECRET_KEYS = new Set([COLAB_REFRESH_KEY, GDRIVE_REFRESH_KEY, ...Object.values(tlsPasswords.KEYS)]);

ipcMain.handle("graphy:secret-set", async (_e, payload) => {
  const key = payload && payload.key;
  const value = payload && payload.value;
  if (MAIN_ONLY_SECRET_KEYS.has(String(key)) || pluginNet.isPluginSecretKey(key)) return { ok: false, persisted: false, reason: "unknown-key" };
  const r = secretStore.setSecret(String(key || ""), String(value == null ? "" : value));
  if (r.ok && isComputeKey(key)) await pushComputeEndpoints();
  if (r.ok && isInferenceKey(key)) await pushInferenceServers();
  return r;
});

ipcMain.handle("graphy:secret-status", (_e, key) =>
  pluginNet.isPluginSecretKey(key) ? { hasValue: false, persisted: false, encryptionAvailable: secretStore.encryptionAvailable() } : secretStore.statusOf(String(key || "")));

ipcMain.handle("graphy:secret-clear", async (_e, key) => {
  if (MAIN_ONLY_SECRET_KEYS.has(String(key)) || pluginNet.isPluginSecretKey(key)) return false; // ログアウトは compute-colab-signout で
  const ok = secretStore.clearSecret(String(key || ""));
  if (ok && isComputeKey(key)) await pushComputeEndpoints();
  if (ok && isInferenceKey(key)) await pushInferenceServers();
  return ok;
});

// ─────────────────────────────────────────────────────────────────────────────
// DIMSE TLS のパスワード。OS のキーチェーンに預け、backend へは main だけが通れる口で渡す。
// 🔴 値はレンダラへ返さない（設定済みかどうかだけ）。
// ─────────────────────────────────────────────────────────────────────────────
ipcMain.handle("graphy:tls-password-set", (_e, payload) =>
  tlsPasswords.setPassword({
    which: String((payload && payload.which) || ""),
    value: payload && typeof payload.value === "string" ? payload.value : null,
    encryptionAvailable: secretStore.encryptionAvailable(),
    setSecret: secretStore.setSecret,
    clearSecret: secretStore.clearSecret,
    call: computeBridge.call,
  }));

ipcMain.handle("graphy:tls-password-status", () =>
  tlsPasswords.status({ statusOf: secretStore.statusOf, encryptionAvailable: secretStore.encryptionAvailable() }));

// 受信時の匿名化の仮名の鍵のバックアップ。鍵は再識別に使えるので、レンダラーへは返さず、
// 保存ダイアログ（上書き確認は OS 任せ）で選ばれた場所へ main が直接書く（所有者だけが読める権限）。
ipcMain.handle("graphy:receive-anon-key-export", async (e) => {
  const r = await computeBridge.call("GET", "/api/internal/dicom/receive-anonymize/key");
  if (!r.ok || !r.body || typeof r.body.key !== "string") return { ok: false, reason: "key-unavailable" };
  const win = BrowserWindow.fromWebContents(e.sender) || BrowserWindow.getFocusedWindow();
  const pick = await dialog.showSaveDialog(win, {
    title: "仮名の鍵を書き出す",
    defaultPath: "receive-anon.key",
    filters: [{ name: "Key", extensions: ["key"] }],
  });
  if (pick.canceled || !pick.filePath) return { ok: false, canceled: true };
  try {
    fs.writeFileSync(pick.filePath, Buffer.from(r.body.key, "base64"), { mode: 0o600 });
    return { ok: true };
  } catch (err) {
    console.error("[receive-anon] 鍵の書き出しに失敗:", err.code || "error"); // 鍵・パスの中身は出さない
    return { ok: false, reason: "write-failed" };
  }
});

/** backend が応答するようになってから 1 回だけ行う処理。 */
function afterBackendReady() {
  // 外部の計算機の接続先を backend へ（失敗してもアプリの起動は止めない）
  pushComputeEndpoints().catch((err) => console.error("[compute] push failed:", err));
  pushInferenceServers().catch((err) => console.error("[inference] push failed:", err));
  pushGdriveConfig().catch((err) => console.error("[gdrive] push failed:", err));
  // 設定に平文で残っている TLS のパスワードをキーチェーンへ移す（失敗しても起動は止めない・平文は消さない）
  migrateTlsPasswords();
}

function migrateTlsPasswords() {
  if (!computeBridge.enabled()) return;
  tlsPasswords
    .migrateLegacy({
      encryptionAvailable: secretStore.encryptionAvailable(),
      setSecret: secretStore.setSecret,
      call: computeBridge.call,
    })
    .then((r) => {
      if (r.moved > 0 || r.reason) console.log(`[tls] 平文のパスワードの移行: moved=${r.moved} cleared=${r.cleared} ${r.reason || ""}`);
    })
    .catch((err) => console.error("[tls] 移行に失敗:", err));
}

// AI 中継。CSP によりレンダラからは外部 API を叩けないため main が肩代わりする。
// 用途 → 提供元の解決と応答の正規化は aiGateway / aiAdapters が行う（fw/ai-routing-design.md）。
// 🔴 画像を送る経路はすべて aiGateway の中で関門（aiImageGate）を通る。確認の窓と記録は main が持つ——
//    プラグインは renderer に import() されるので、renderer 側の確認は迂回できるため。
const aiLocale = () => (localeIsJa() ? "ja" : "en");
const aiConsentParent = () => BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows().find((w) => !w.isDestroyed()) || null;
const aiSendLog = createSendLog({ dir: path.join(app.getPath("userData"), "ai-send-log"), locale: aiLocale });
const aiImageGate = createImageGate({
  confirm: (info) => aiConsent.askSend(aiConsentParent, info, aiLocale()),
  log: (entry) => aiSendLog.append(entry),
});
aiGateway.setImageGate(aiImageGate);
const aiKeylessApprovals = createApprovalStore({ dir: app.getPath("userData") });
aiGateway.setKeylessCheck((endpoint) => aiKeylessApprovals.isApproved(endpoint));

// プラグインの呼び出し元の確認（インストール済みで ai-egress を宣言した id だけ）。claimedPluginId は自己申告。
const aiEgressGate = createAiEgressGate({
  lookupPlugin: async (id) => {
    const list = await fetchPluginList();
    return (list || []).find((p) => p && p.id === id) || null;
  },
});
ipcMain.handle("graphy:ai-generate", async (_e, req) => {
  const g = await aiEgressGate.check(req);
  if (!g.ok) return { ok: false, error: g.error };
  const res = await aiGateway.generate(g.req, { sender: "plugin", pluginName: g.pluginName });
  // 確認の窓での取り消しは、プラグインには従来どおり "canceled" で返す
  return !res.ok && res.error === "egress-canceled" ? { ...res, error: "canceled" } : res;
});
// レポートの［AI の下書き…］。送る前の確認は aiGateway の中の関門が出す。モデルの確認の設定はここで守る。
const aiReportDraft = createAiReportDraft({
  gateway: aiGateway,
  checkModel: async (body) => {
    const res = await fetch(`${API_BASE}/api/ai-models/host-check`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    return res.ok ? res.json() : null;
  },
});
ipcMain.handle("graphy:ai-report-draft-check", () => aiReportDraft.check());
ipcMain.handle("graphy:ai-report-draft", (_e, req) => aiReportDraft.run(req));
// アシスタントの［画像を作る］。会話と同じくアシスタント窓だけが呼べる。
ipcMain.handle("graphy:ai-image-generate", async (e, req) => {
  if (!isAssistantSender(e)) return { ok: false, error: "forbidden" };
  const r = req || {};
  const res = await aiGateway.generate(
    {
      capability: "image-to-image",
      prompt: typeof r.prompt === "string" ? r.prompt.slice(0, 4000) : "",
      imageBase64: typeof r.imageBase64 === "string" ? r.imageBase64 : "",
      mimeType: "image/png",
      origin: r.origin,
    },
    { sender: "assistant" },
  );
  if (!res.ok) return { ok: false, error: res.error };
  return { ok: true, image: res.image, text: res.text, blockReason: res.blockReason, provenance: res.provenance };
});
// 外部への送信の記録（画像と本文は書かない）のフォルダを開く。
ipcMain.handle("graphy:ai-sendlog-open", async () => {
  try {
    const error = await shell.openPath(aiSendLog.ensureDir());
    return error ? { ok: false, error } : { ok: true };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

// 会話（text-to-text・ツール・ストリーミング）。**アシスタント窓（#assistant）だけが呼べる**——
// プラグインは viewer / main 窓の同じ realm にいて、この口が見えてしまうため（assistantSender.js）。
// 結果は invoke の戻り値で返し、ストリームの差分は送信元へ `graphy:ai-chat-event` で押し出す。
ipcMain.handle("graphy:ai-chat", async (e, req) => {
  if (!isAssistantSender(e)) return { ok: false, error: "forbidden" };
  const sessionId = req && typeof req.sessionId === "string" ? req.sessionId : "";
  const onGone = () => aiGateway.cancelChat(sessionId);
  e.sender.once("destroyed", onGone);
  try {
    return await aiGateway.chat(req || {}, {
      onEvent: (ev) => {
        if (!e.sender.isDestroyed()) e.sender.send("graphy:ai-chat-event", { sessionId, ...ev });
      },
    });
  } finally {
    e.sender.removeListener("destroyed", onGone);
  }
});
// マイクの利用可否。macOS は OS の許可ダイアログ(TCC)を出す必要がある(askForMediaAccess)。他の OS は常に true で、
// 拒否されていれば getUserMedia 側が NotAllowedError で教える。署名を入れる時は entitlement device.audio-input も要る。
ipcMain.handle("graphy:assistant-mic-access", async (e) => {
  if (!isAssistantSender(e)) return { ok: false, error: "forbidden" };
  if (process.platform !== "darwin") return { ok: true, status: "unknown" };
  const before = systemPreferences.getMediaAccessStatus("microphone");
  if (before === "granted") return { ok: true, status: before };
  if (before === "denied" || before === "restricted") return { ok: false, status: before };
  const granted = await systemPreferences.askForMediaAccess("microphone");
  return { ok: granted, status: granted ? "granted" : "denied" };
});
// 音声の文字起こし。会話と同じくアシスタント窓だけが呼べる。録音は main に保存しない（aiGateway.transcribe）。
ipcMain.handle("graphy:ai-transcribe", async (e, req) => {
  if (!isAssistantSender(e)) return { ok: false, error: "forbidden" };
  return aiGateway.transcribe(req || {});
});
ipcMain.handle("graphy:ai-chat-cancel", (e, sessionId) => {
  if (!isAssistantSender(e)) return { ok: false, error: "forbidden" };
  return aiGateway.cancelChat(String(sessionId || ""));
});

// アシスタント窓 → 2D ビューア窓の表示操作の中継（desktop/viewerRelay.js）。
// 送れるのはアシスタント窓だけ。宛先は main が決める（#2dviewer の窓だけ）。操作の許可リストと引数の検証は
// 受信側の 2D 窓が行う。履歴は userData/assistant-journal.jsonl（数値・列挙の引数だけ。患者情報は入らない）。
const WRITE_CONFIRM_TEXT = {
  clearMeasurements: {
    message: "2D ビューアの計測線（長さ・角度など）をすべて消します。",
    detail: "元に戻せません。ロックされた計測は残ります。実行しますか？",
  },
  createRoi: {
    message: "2D ビューアの表示中のスライスに、ROI（楕円または矩形）を 1 つ追加します。",
    detail: "アシスタントの「元に戻す」で、この ROI だけを消せます。追加しますか？",
  },
  createContourRoi: {
    message: "2D ビューアの表示中のスライスに、ROI（多角形または自由曲線）を 1 つ追加します。",
    detail: "アシスタントの「元に戻す」で、この ROI だけを消せます。追加しますか？",
  },
  maskToContour: {
    message: "2D ビューアの塗りの ROI を、スライスごと・塊ごとの輪郭の ROI にします。",
    detail: "元の塗りは消さずに隠します。アシスタントの「元に戻す」で、追加した輪郭を消して塗りを表示に戻せます。実行しますか？",
  },
};
const viewerRelay = createRelay({
  resolveTarget: (kind) => {
    const w = viewerWins.get(targetWindowName(kind));
    return w && !w.isDestroyed() ? w.webContents : null;
  },
  journal: (entry) => createJournal({ file: path.join(app.getPath("userData"), "assistant-journal.jsonl") })(entry),
});
ipcMain.handle("graphy:assistant-viewer-cmd", (e, sessionId, cmd) => {
  if (!isAssistantSender(e)) return { ok: false, error: "forbidden" };
  if (cmd && typeof cmd === "object" && cmd.kind === "exportImage") {
    // 画像の書き出し: 依頼元は main が固定し、確認は 2D 窓の書き出しダイアログ（利用者が［保存］を押したときだけ書く）。MCP の許可設定は効かない別系統。
    const p = assistantExportImage.prepare(cmd);
    if (p.error) return { ok: false, error: "bad-arguments" };
    const w2 = viewerWins.get("2dviewer");
    if (!w2 || w2.isDestroyed()) return { ok: false, error: "no-viewer" };
    w2.focus();
    return viewerRelay.relay(sessionId, p.cmd).then((r) => assistantExportImage.project(r));
  }
  // seriesLabel（自由記述）を状態に含めてよいのは、会話の宛先がローカルと判定できるときだけ。判定は main が行う。
  const dest = aiGateway.resolveCapability("text-to-text");
  const includeLabels = !!(dest && dest.ok && dest.local === true);
  const win = BrowserWindow.fromWebContents(e.sender);
  const noteCapture = (r) => {
    // 「表示中の画像」の出所は、ここで main が受け取った画像との一致だけで決める（画面側の申告は使わない）。
    if (cmd && cmd.kind === "captureView" && r && r.ok && r.image) aiImageGate.noteCapture(r.image.base64, r.image);
    return r;
  };
  return viewerRelay.relay(sessionId, cmd && typeof cmd === "object" ? { ...cmd, includeLabels } : cmd, {
    // プラグインのツール: 名前は main の一覧（利用者がオンにしたものだけ）で引き直す。結果を外部 AI へ返す前に承認を取る。
    pluginTools: {
      lookup: (name) => {
        const on = pluginToolStore.enabled();
        return pluginToolEntries.find((x) => x.name === name && on.has(x.pluginId)) || null;
      },
      external: !(dest && dest.ok && dest.thisPc === true),
      confirmSend: async (entry, preview) => {
        if (!win || win.isDestroyed()) return false;
        const r = await dialog.showMessageBox(win, {
          type: "warning",
          buttons: ["送る", "取り消す"],
          defaultId: 1,
          cancelId: 1,
          title: "アシスタントの操作の確認",
          message: `プラグイン「${entry.pluginName}」のツールの結果を、外部の AI（${dest && dest.label ? dest.label : "不明"}）へ送ります。`,
          detail: `結果の先頭: ${preview}\n\n患者情報が含まれていないか確認してください。送りますか？`,
        });
        return r.response === 0;
      },
      // 書き込み（effect:"write"）のツールは、実行のたびに承認を取る。既定は「取り消す」。文面の主語は main が決める。
      // ツールの説明はプラグインが書いた信用できない文字列なので、そう示して引用する。
      confirmWrite: async (entry, argsPreview) => {
        if (!win || win.isDestroyed()) return false;
        const r = await dialog.showMessageBox(win, {
          type: "warning",
          buttons: ["実行する", "取り消す"],
          defaultId: 1,
          cancelId: 1,
          title: "アシスタントの操作の確認",
          message: `プラグイン「${entry.pluginName}」のツール「${entry.tool}」が、データを変更します。`,
          detail: `ツールの説明（プラグインの記述）: ${entry.description.replace(/^\[plugin: [^\]]*\] (\(writes data\) )?/, "")}\n引数: ${argsPreview}\n\n元に戻せない場合があります。実行しますか？`,
        });
        return r.response === 0;
      },
    },
    // ROI の計測値: この PC 以外が宛先のときは、返す前に承認を取る（セッションに 1 回）。
    measurements: {
      external: !(dest && dest.ok && dest.thisPc === true),
      confirmSend: async (preview) => {
        if (!win || win.isDestroyed()) return false;
        const r = await dialog.showMessageBox(win, {
          type: "warning",
          buttons: ["送る", "取り消す"],
          defaultId: 1,
          cancelId: 1,
          title: "アシスタントの操作の確認",
          message: `2D ビューアの ROI の計測値を、外部の AI（${dest && dest.label ? dest.label : "不明"}）へ送ります。`,
          detail: `結果の先頭: ${preview}\n\n患者情報が含まれていないか確認してください。送りますか？`,
        });
        return r.response === 0;
      },
    },
    // 表示中のタイルの画像（焼き込み文字に患者情報がありうる）: 確認は、指示と一緒に送る時点の関門（aiImageGate）が毎回取る。
    // 会話は text-to-text の提供元が image-to-text のモデルを持つときだけ画像を送るので、同じ提供元のときだけ「対応」とする。
    capture: {
      external: false,
      imageModelOk: (() => {
        const img = aiGateway.resolveCapability("image-to-text");
        return !!(dest && dest.ok && img && img.ok && img.providerId === dest.providerId);
      })(),
    },
    // 🔴 データを変える操作は、実行のたびにここ（main の描くダイアログ）で承認を取る。文面は main が持つ（レンダラの値は使わない）。
    confirm: async (id) => {
      const text = WRITE_CONFIRM_TEXT[id];
      if (!text || !win || win.isDestroyed()) return false;
      const r = await dialog.showMessageBox(win, {
        type: "warning",
        buttons: ["実行する", "取り消す"],
        defaultId: 1,
        cancelId: 1,
        title: "アシスタントの操作の確認",
        message: text.message,
        detail: text.detail,
      });
      return r.response === 0;
    },
  }).then(noteCapture);
});
// プラグインが宣言した AI ツール（aiTools[]）の一覧とオン/オフ。一覧は backend の GET /api/plugins（検査済み）から main が組み直す。
// 既定は全プラグインがオフ。アシスタント窓の設定パネルで利用者が切り替える。
const pluginToolStore = assistantPluginTools.createToggleStore({ file: path.join(app.getPath("userData"), "assistant-plugin-tools.json") });
let pluginToolEntries = [];
// backend の GET /api/plugins（検査済み・有効なプラグインのみ）。取れなければ null。
async function fetchPluginList() {
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 5000);
    try {
      const res = await fetch(`${API_BASE}/api/plugins`, { signal: ctl.signal });
      if (!res.ok) return null;
      const body = await res.json();
      return Array.isArray(body) ? body : null;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}
async function refreshPluginToolEntries() {
  const list = await fetchPluginList();
  if (!list) return { ok: false, error: "backend" };
  pluginToolEntries = assistantPluginTools.buildEntries(list);
  return { ok: true };
}
// プラグインが宣言したスキル（検査して組み直したもの。assistantPluginTools.buildSkills）。実行できるかどうかは、利用者がそのプラグインの
// ツールをオンにしているか（フロントの validateSkill が有効なツールだけを通す）で決まる。
ipcMain.handle("graphy:assistant-plugin-skills-list", async (e) => {
  if (!isAssistantSender(e)) return { ok: false, error: "forbidden" };
  const list = await fetchPluginList();
  if (!list) return { ok: false, error: "backend" };
  return { ok: true, skills: assistantPluginTools.buildSkills(list) };
});
async function listPluginTools() {
  const r = await refreshPluginToolEntries();
  if (!r.ok) return r;
  const on = pluginToolStore.enabled();
  return { ok: true, tools: pluginToolEntries.map((x) => ({ ...x, enabled: on.has(x.pluginId) })) };
}
ipcMain.handle("graphy:assistant-plugin-tools-list", (e) => (isAssistantSender(e) ? listPluginTools() : { ok: false, error: "forbidden" }));
ipcMain.handle("graphy:assistant-plugin-tools-set", async (e, pluginId, on) => {
  if (!isAssistantSender(e)) return { ok: false, error: "forbidden" };
  const r = pluginToolStore.set(pluginId, on === true);
  return r.ok ? listPluginTools() : r;
});
// マクロ（表示操作の並び）の保存。形と大きさだけ main が見る（assistantMacros.js）。再生時の検証は 2D 窓が毎回行う。
const macroStore = createMacroStore({ file: path.join(app.getPath("userData"), "assistant-macros.json") });
// スキル（検証済み操作を入力・確認つきで並べたもの）の保存。形と大きさだけ main が見る（assistantSkills.js）。実行時の検証はアシスタント窓と 2D 窓が毎回行う。
const skillStore = createSkillStore({ file: path.join(app.getPath("userData"), "assistant-skills.json") });
ipcMain.handle("graphy:assistant-skills-list", (e) => (isAssistantSender(e) ? skillStore.list() : { ok: false, error: "forbidden" }));
ipcMain.handle("graphy:assistant-skills-save", (e, s) => (isAssistantSender(e) ? skillStore.save(s) : { ok: false, error: "forbidden" }));
ipcMain.handle("graphy:assistant-skills-delete", (e, id) => (isAssistantSender(e) ? skillStore.remove(id) : { ok: false, error: "forbidden" }));
// AI への要求の記録（本文なし。aiRequestLog.js）。会話の完了ごとに gateway が 1 件書く。読み取りと消去はアシスタント窓だけ。
const aiRequestLog = createRequestLog({ file: path.join(app.getPath("userData"), "ai-requests.jsonl") });
aiGateway.setRequestLogHook((record) => aiRequestLog.append(record));
ipcMain.handle("graphy:assistant-requestlog-summary", (e) => (isAssistantSender(e) ? aiRequestLog.summary() : { ok: false, error: "forbidden" }));
const aiEvalStore = createEvalStore({ file: path.join(app.getPath("userData"), "ai-eval.jsonl") });
ipcMain.handle("graphy:assistant-eval-append", (e, run) => (isAssistantSender(e) ? aiEvalStore.append(run) : { ok: false, error: "forbidden" }));
ipcMain.handle("graphy:assistant-eval-list", (e) => (isAssistantSender(e) ? aiEvalStore.list() : { ok: false, error: "forbidden" }));
ipcMain.handle("graphy:assistant-requestlog-clear", (e) => (isAssistantSender(e) ? aiRequestLog.clear() : { ok: false, error: "forbidden" }));
ipcMain.handle("graphy:assistant-journal-list", (e) =>
  isAssistantSender(e) ? readJournal({ file: path.join(app.getPath("userData"), "assistant-journal.jsonl") }) : { ok: false, error: "forbidden" },
);
ipcMain.handle("graphy:assistant-macros-list", (e) => (isAssistantSender(e) ? macroStore.list() : { ok: false, error: "forbidden" }));
ipcMain.handle("graphy:assistant-macros-save", (e, m) => (isAssistantSender(e) ? macroStore.save(m) : { ok: false, error: "forbidden" }));
ipcMain.handle("graphy:assistant-macros-delete", (e, id) => (isAssistantSender(e) ? macroStore.remove(id) : { ok: false, error: "forbidden" }));
ipcMain.on("graphy:viewer-cmd-result", (e, reqId, result) => {
  viewerRelay.handleResult(e.sender, reqId, result);
});

// 用途 → どこへ何で送るか。**同意ダイアログに出す宛先をレンダラが知るため**に要る。
// 🔑 解決の権限は main に 1 つだけ置く（レンダラ側に同じ計算を持つと、同意画面に出す宛先と
//    実際の宛先がずれる余地ができる）。
ipcMain.handle("graphy:ai-resolve", (_e, capability) =>
  aiGateway.resolveCapability(String(capability || "")),
);

// 提供元の一覧と用途ごとの既定。**鍵は含まない**（secretStore が持ち、値は返らない）。
ipcMain.handle("graphy:ai-providers-get", () => {
  const c = aiProviders.get();
  return {
    providers: c.providers.map((p) => ({
      id: p.id,
      label: p.label,
      kind: p.kind,
      endpoint: p.endpoint,
      models: p.models,
      // 設定で差を吸収する項目（段 5）。**鍵は含まれない。**
      ...(p.auth !== undefined ? { auth: p.auth } : {}),
      // 鍵なし（ループバックのローカルモデル）。画面が鍵の欄・警告を出し分ける。
      ...(p.auth === "none" ? { keyless: true } : {}),
      ...(p.toolMode ? { toolMode: p.toolMode } : {}),
      ...(p.pathStyle ? { pathStyle: p.pathStyle } : {}),
      ...(p.apiVersion ? { apiVersion: p.apiVersion } : {}),
      ...(p.paths ? { paths: p.paths } : {}),
      ...(p.headers ? { headers: p.headers } : {}),
      // 平文 http の宛先。画面が印を出す（院内アドレスのみ許される）。
      ...(p.plaintext ? { plaintext: true } : {}),
      // 鍵なしの院内サーバーは、宛先が承認済みか（未承認には送らない）。
      ...(p.auth === "none" && !aiProviders.isThisPcProvider(p) ? { keylessApproved: aiKeylessApprovals.isApproved(p.endpoint) } : {}),
      ...(aiProviders.isThisPcProvider(p) ? { thisPc: true } : {}),
      // 鍵が入っているかだけを返す。**値は返さない。**
      hasApiKey: !!aiProviders.secretKeyCandidates(p.id).find((k) => secretStore.statusOf(k).hasValue),
      secretKey: aiProviders.secretKeyFor(p.id),
    })),
    defaults: c.defaults,
    fallbacks: c.fallbacks,
    problems: c.problems,
    capabilities: aiProviders.CAPABILITIES,
  };
});
/**
 * 用途ごとの既定だけを差し替える。**確認は出さない**（日常操作を重くしない）。
 *
 * <p>🔑 提供元の一覧を渡させないので、**この口からは新しい送信先が生えない**。
 */
ipcMain.handle("graphy:ai-defaults-set", (_e, defaults) => {
  const current = aiProviders.get();
  return aiProviders.save({
    providers: current.providers,
    defaults: { ...current.defaults, ...(defaults || {}) },
    fallbacks: current.fallbacks,
  });
});

/** 提供元 1 件の「送信先としての同一性」。ここが変わったら利用者に聞く。 */
function destinationOf(p) {
  return JSON.stringify({
    endpoint: p.endpoint,
    paths: p.paths || null,
    auth: p.auth || null,
    pathStyle: p.pathStyle || null,
    headers: p.headers || null,
  });
}

/**
 * 提供元の一覧を保存する。
 *
 * <p>🔴 **新しい送信先が増える／変わるときは main が利用者に聞く。** この口はレンダラに
 * 公開されており、プラグインも同じ realm に居るので呼べてしまう——**悪意やバグのある
 * プラグインが「自分のサーバを提供元として追加し、既定にする」ことを防ぐ唯一の実効的な手段が
 * これ**（ダイアログは main が描くのでレンダラから偽装・迂回できない）。
 */
ipcMain.handle("graphy:ai-providers-set", async (e, rawCfg) => {
  // 🔴 ローカル LLM(local-llm)の宛先は main だけが書き換える。画面（＝プラグインも同じ realm）から来た値は差し戻す。
  const cfg = rawCfg && Array.isArray(rawCfg.providers)
    ? { ...rawCfg, providers: localLlm.pinManaged(rawCfg.providers, aiProviders.get().providers) }
    : rawCfg;
  const incoming = (cfg && Array.isArray(cfg.providers) ? cfg.providers : []);
  const before = new Map(aiProviders.get().providers.map((p) => [p.id, destinationOf(p)]));
  const added = [];
  for (const p of incoming) {
    if (!p || typeof p.endpoint !== "string") continue;
    const prev = before.get(p.id);
    if (prev === undefined || prev !== destinationOf(p)) added.push(`${p.id}: ${p.endpoint}`);
  }
  // API キーを使わない院内の宛先は、本体の窓で宛先ごとに承認を取る（承認の無い宛先には何も送らない）。
  const approvedNow = new Set();
  for (const p of aiProviders.validate(cfg || {}).providers) {
    if (p.auth !== "none" || aiProviders.isThisPcProvider(p) || aiKeylessApprovals.isApproved(p.endpoint)) continue;
    const parent = () => BrowserWindow.fromWebContents(e.sender) || aiConsentParent();
    const ok = await aiConsent.askKeyless(parent, { label: p.label, endpoint: p.endpoint, plaintext: p.plaintext === true }, aiLocale());
    if (!ok) return { ok: false, canceled: true, problems: [] };
    aiKeylessApprovals.approve(p.endpoint);
    approvedNow.add(p.id);
  }
  const toConfirm = added.filter((line) => !approvedNow.has(line.split(": ")[0]));
  if (toConfirm.length > 0) {
    const win = BrowserWindow.fromWebContents(e.sender) || BrowserWindow.getFocusedWindow();
    const choice = dialog.showMessageBoxSync(win, {
      type: "warning",
      buttons: ["許可する", "取り消す"],
      defaultId: 1,
      cancelId: 1,
      title: "外部 AI の送信先を変更します",
      message: "以下の送信先を追加・変更しようとしています。",
      detail: `${toConfirm.join("\n")}\n\nここへ画像と指示が送られます。心当たりがない場合は取り消してください。`,
    });
    if (choice !== 0) return { ok: false, canceled: true, problems: [] };
  }
  // 🔴 自動フォールバックの設定は画面から渡されない。保存で黙って消さないよう現在の値を引き継ぐ。
  const result = aiProviders.save({ ...(cfg || {}), fallbacks: (cfg && cfg.fallbacks) ?? aiProviders.get().fallbacks });
  // 使われなくなった宛先の承認は消す（作り直したら、もう一度聞く）。
  if (result.ok) aiKeylessApprovals.prune(aiProviders.get().providers.filter((p) => p.auth === "none").map((p) => p.endpoint));
  if (result.ok && added.length > 0) {
    console.log(`[ai] registry change: ${added.join(" / ")}`);
  }
  return result;
});

// 検査だけ（**書かない**）。設定画面が入力中に叩く。
// 🔴 検査規則をレンダラ側に書き写さないため（二重に持つと必ずずれる）。
ipcMain.handle("graphy:ai-providers-validate", (_e, cfg) => aiProviders.validate(cfg || {}));

/**
 * 接続テスト（疎通確認）。
 *
 * <p>🔑 **私たちが全社を事前検証することはできない**ので、利用者が自分で確かめる手段を持つ。
 * 送るのは 1×1 の白画像と固定の指示だけ（`aiGateway` 内の定数）。**患者画像は使わない。**
 *
 * <p>🔴 **画像生成の疎通は 1 枚生成＝課金が発生する**ので、ここで確認を取る。
 * `dialog` は main が描くので、レンダラ（＝プラグイン）からは迂回できない。
 */
ipcMain.handle("graphy:ai-test-connection", async (e, payload) => {
  const providerId = String((payload && payload.providerId) || "");
  const capability = String((payload && payload.capability) || "");
  if (capability === "image-to-image") {
    const win = BrowserWindow.fromWebContents(e.sender) || BrowserWindow.getFocusedWindow();
    const choice = dialog.showMessageBoxSync(win, {
      type: "warning",
      buttons: ["実行する", "取り消す"],
      defaultId: 1,
      cancelId: 1,
      title: "接続を確かめる（画像生成）",
      message: "画像を 1 枚生成するため、提供元に課金されます。",
      detail: `提供元: ${providerId}\n1×1 の白い画像と短い指示だけを送ります（患者の画像は送りません）。`,
    });
    if (choice !== 0) return { ok: false, verdict: "canceled", error: "canceled" };
  }
  return aiGateway.testConnection({ providerId, capability });
});

// ── ローカル AI（llama-server + 小型モデル）。設計: fw/ai-routing-design.md §18 ──
// 🔴 取得先は同梱マニフェストの固定 URL だけ（renderer から URL は受けない）。
// 🔴 renderer（＝プラグインも同じ realm）から呼べるので、ダウンロードと削除は main の確認ダイアログを必ず通す。
let localAiManifest = null;

function sendLocalAiEvent(ev) {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send("graphy:ai-local-event", ev);
  }
}

function initLocalAi() {
  try {
    const manifest = require("./localAiManifest.json");
    const problems = localAiInstaller.validateManifest(manifest);
    if (problems.length > 0) {
      console.error(`[ai] local manifest is invalid: ${problems.join(" / ")}`);
      return;
    }
    localAiManifest = manifest;
    const ai = localLlm.init({ dataDir: resolveDataDir(), manifest, aiProviders, emit: sendLocalAiEvent });
    aiGateway.setPrepareHook((provider, signal) => ai.prepare(provider, signal));
    const swept = ai.sweepStale(); // 前回 Electron が落ちて残った llama-server があれば止める（目印が一致したものだけ）
    if (swept.swept) console.log(`[ai] stopped a leftover local llm (pid ${swept.pid})`);
  } catch (e) {
    console.error("[ai] local llm init failed:", e && e.message);
  }
  offerLocalAiFirstRun();
}

/** インストーラのチェックボックスが置いたフラグ。あれば一度だけ導入を提案する（ダウンロード自体はここで確認を取る）。 */
function offerLocalAiFirstRun() {
  const flag = path.join(resolveDataDir(), "first-run-local-llm.flag");
  if (!fs.existsSync(flag)) return;
  try { fs.unlinkSync(flag); } catch { /* 消せなくても提案は 1 回で済ませたい */ }
  const ai = localLlm.get();
  if (!ai || ai.status().runtime.installed) return;
  setTimeout(() => {
    const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed()) || null;
    const choice = dialog.showMessageBoxSync(win, {
      type: "question",
      buttons: ["今すぐ導入する", "あとで"],
      defaultId: 1,
      cancelId: 1,
      title: "ローカル AI の導入",
      message: "インターネットに接続できないときも使える、この PC 上の軽量 AI を導入しますか?",
      detail: "設定の AI タブからいつでも導入できます。導入には数 GB のダウンロードが必要です。",
    });
    if (choice === 0) runLocalAiInstall(win, localAiManifest && localAiManifest.defaultModelId);
  }, 4000);
}

function formatBytes(n) {
  return n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`;
}

async function runLocalAiInstall(win, modelId) {
  const ai = localLlm.get();
  if (!ai || !localAiManifest) return { ok: false, error: "unavailable" };
  const st = ai.status();
  const llm = localAiManifest.models.find((m) => m.id === modelId);
  const stt = llm ? null : (localAiManifest.sttModels || []).find((m) => m.id === modelId);
  const md = llm || stt;
  if (!md) return { ok: false, error: "unknown-model" };
  const rtAsset = localAiManifest.runtime.assets[st.platform];
  if (!rtAsset) return { ok: false, error: "unsupported-platform" };
  const modelSize = stt ? md.size + md.mmproj.size : md.size + (md.lora ? md.lora.size : 0);
  const have = stt ? st.stt.installed && st.stt.id === md.id : st.model.installed && st.model.id === md.id;
  const total = (st.runtime.installed ? 0 : rtAsset.size) + (have ? 0 : modelSize);
  const choice = dialog.showMessageBoxSync(win, {
    type: "question",
    buttons: ["ダウンロードする", "取り消す"],
    defaultId: 1,
    cancelId: 1,
    title: stt ? "ローカルの音声入力をダウンロードします" : "ローカル AI をダウンロードします",
    message: `${formatBytes(total)} をダウンロードして、この PC に保存します。`,
    detail: `実行ファイル: llama.cpp ${localAiManifest.runtime.build} (MIT)\nモデル: ${md.label} (${md.license})${md.lora ? `\n追加ファイル（LoRA アダプタ）: ${md.lora.file}` : ""}\n取得元: github.com / huggingface.co\n\n取得したファイルは SHA-256 を確かめてから使います。`,
  });
  if (choice !== 0) return { ok: false, error: "canceled" };
  return ai.install({ modelId: md.id });
}

ipcMain.handle("graphy:ai-local-status", () => {
  const ai = localLlm.get();
  return ai ? { ...ai.status(), defaultModelId: localAiManifest.defaultModelId } : { supported: false };
});
ipcMain.handle("graphy:ai-local-install", (e, payload) => {
  const win = BrowserWindow.fromWebContents(e.sender) || BrowserWindow.getFocusedWindow();
  return runLocalAiInstall(win, payload && typeof payload.modelId === "string" ? payload.modelId : undefined);
});
ipcMain.handle("graphy:ai-local-cancel", () => { const ai = localLlm.get(); if (ai) ai.cancelInstall(); return { ok: true }; });
ipcMain.handle("graphy:ai-local-check", async (_e, role) => {
  const ai = localLlm.get();
  return ai ? ai.check(role === "stt" ? "stt" : "llm") : { ok: false, error: "unavailable" };
});
ipcMain.handle("graphy:ai-local-remove-stt", async (e) => {
  const ai = localLlm.get();
  if (!ai) return { ok: false, error: "unavailable" };
  const win = BrowserWindow.fromWebContents(e.sender) || BrowserWindow.getFocusedWindow();
  const c = dialog.showMessageBoxSync(win, {
    type: "warning", buttons: ["削除する", "取り消す"], defaultId: 1, cancelId: 1,
    title: "ローカルの音声入力を削除します", message: "ダウンロードした音声認識のモデルを削除します(会話用のモデルは残ります)。",
  });
  if (c !== 0) return { ok: false, error: "canceled" };
  return ai.removeStt();
});
ipcMain.handle("graphy:ai-local-role", (_e, p) => {
  const ai = localLlm.get();
  if (!ai) return { ok: false, error: "unavailable" };
  return ai.setRole({
    ...(p && typeof p.fallback === "boolean" ? { fallback: p.fallback } : {}),
    ...(p && typeof p.makeDefault === "boolean" ? { makeDefault: p.makeDefault } : {}),
  });
});
ipcMain.handle("graphy:ai-local-import", async (e, payload) => {
  const ai = localLlm.get();
  if (!ai) return { ok: false, error: "unavailable" };
  const win = BrowserWindow.fromWebContents(e.sender) || BrowserWindow.getFocusedWindow();
  const allowUnverified = !!(payload && payload.allowUnverified === true);
  if (allowUnverified) {
    const c = dialog.showMessageBoxSync(win, {
      type: "warning",
      buttons: ["続ける", "取り消す"],
      defaultId: 1,
      cancelId: 1,
      title: "検証できないモデルを使います",
      message: "公式の一覧にない GGUF モデルは、中身を検証できません。",
      detail: "提供元と内容を自分で確かめたファイルだけを選んでください。",
    });
    if (c !== 0) return { ok: false, error: "canceled" };
  }
  const picked = await dialog.showOpenDialog(win, {
    title: "ローカル AI のファイルを選択（llama.cpp の配布ファイル、または GGUF モデル）",
    properties: ["openFile"],
    filters: [{ name: "llama.cpp / GGUF", extensions: ["zip", "gz", "tgz", "gguf"] }],
  });
  if (picked.canceled || picked.filePaths.length === 0) return { ok: false, error: "canceled" };
  return ai.importFile({ file: picked.filePaths[0], allowUnverified });
});
ipcMain.handle("graphy:ai-local-remove", async (e) => {
  const ai = localLlm.get();
  if (!ai) return { ok: false, error: "unavailable" };
  const win = BrowserWindow.fromWebContents(e.sender) || BrowserWindow.getFocusedWindow();
  const c = dialog.showMessageBoxSync(win, {
    type: "warning",
    buttons: ["削除する", "取り消す"],
    defaultId: 1,
    cancelId: 1,
    title: "ローカル AI を削除します",
    message: "ダウンロードした実行ファイルとモデルを削除します。",
  });
  if (c !== 0) return { ok: false, error: "canceled" };
  return ai.remove();
});

/**
 * モデル名の一覧を取る。GET だけで、課金も患者データの送信も無いので確認は出さない。
 *
 * <p>🔴 宛先は main が決める（保存済みの提供元＝保存済みの接続先と鍵／未保存＝組み込みの公式ホストだけ）。
 * レンダラ（＝プラグイン）が渡せるのは提供元の id か、追加フォームの候補だけ。
 */
ipcMain.handle("graphy:ai-list-models", async (_e, payload) => {
  const p = payload && typeof payload === "object" ? payload : {};
  return aiGateway.listModels({
    providerId: typeof p.providerId === "string" ? p.providerId : undefined,
    kind: typeof p.kind === "string" ? p.kind : undefined,
    endpoint: typeof p.endpoint === "string" ? p.endpoint : undefined,
    apiKey: typeof p.apiKey === "string" ? p.apiKey : undefined,
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 外部の計算機（Jupyter Server）— fw/remote-compute-design.md
//
// 接続先は compute-endpoints.json、トークンは secretStore（compute.endpoint.<id>.token）。
// backend にはトークン込みで内部経路から入れる（backend はメモリにだけ持つ）。
// ─────────────────────────────────────────────────────────────────────────────
function isComputeKey(key) {
  return typeof key === "string" && /^compute\.endpoint\.[a-z0-9-]{1,32}\.token$/.test(key);
}

/** 接続先をトークン込みで backend へ入れ直す（起動時・保存時・トークン変更時）。 */
async function pushComputeEndpoints() {
  if (!computeBridge.enabled()) return { ok: false, error: "main-channel-disabled" };
  const all = computeEndpoints.get().endpoints;
  const jupyter = all
    .filter((e) => e.kind !== "colab")
    .map((e) => ({ id: e.id, label: e.label, url: e.url, kind: "jupyter",
      token: secretStore.getSecret(computeEndpoints.secretKeyFor(e.id)) || null }));
  // Colab は確保したランタイムだけ（URL とトークンはランタイムごとに Colab が決める）
  const colabIds = new Set(all.filter((e) => e.kind === "colab").map((e) => e.id));
  const colab = colabRuntimes ? colabRuntimes.endpoints().filter((e) => colabIds.has(e.id)) : [];
  // 「この PC」は main が起動しているあいだだけ（URL とトークンは起動のたびに変わる。保存しない）
  const local = localJupyter.endpoint();
  return computeBridge.pushEndpoints([...jupyter, ...colab, ...(local ? [local] : [])]);
}

// ── 院内の推論サーバー（fw/inference-server-design.md）────────────────────────
// 画像を送る同意は計算機と同じ窓（graphy:compute-confirm）。ここは登録だけ。
function isInferenceKey(key) {
  return typeof key === "string" && /^compute\.inference\.[a-z0-9-]{1,32}\.token$/.test(key);
}

async function pushInferenceServers() {
  if (!computeBridge.enabled()) return { ok: false, error: "main-channel-disabled" };
  const servers = inferenceServers.get().servers.map((s) => ({ id: s.id, label: s.label, kind: s.kind, url: s.url,
    token: secretStore.getSecret(inferenceServers.secretKeyFor(s.id)) || null }));
  const r = await computeBridge.call("PUT", "/api/internal/inference/servers", { servers });
  if (!r.ok) console.error(`[inference] push failed (status=${r.status} ${r.error || ""})`);
  return r;
}

ipcMain.handle("graphy:inference-servers-get", () => {
  const c = inferenceServers.get();
  return {
    servers: c.servers.map((s) => ({ ...s, secretKey: inferenceServers.secretKeyFor(s.id),
      hasToken: secretStore.statusOf(inferenceServers.secretKeyFor(s.id)).hasValue })),
    problems: c.problems,
    available: computeBridge.enabled(),
  };
});

/** 送り先が増える・変わる保存は main が利用者に聞く（プラグインも同じ口を呼べるため）。 */
ipcMain.handle("graphy:inference-servers-set", async (e, cfg) => {
  const checked = inferenceServers.validate(cfg || {});
  if (!checked.ok) return { ok: false, problems: checked.problems };
  const current = inferenceServers.get().servers;
  const before = new Map(current.map((s) => [s.id, inferenceServers.destinationOf(s)]));
  const added = checked.servers
    .filter((s) => before.get(s.id) !== inferenceServers.destinationOf(s))
    .map((s) => `${s.id}: ${s.url}${s.plaintext ? "  (http・暗号化なし)" : ""}`);
  if (added.length > 0) {
    const win = BrowserWindow.fromWebContents(e.sender) || BrowserWindow.getFocusedWindow();
    const ja = String(app.getLocale() || "").startsWith("ja");
    const choice = dialog.showMessageBoxSync(win, {
      type: "warning",
      buttons: ja ? ["許可する", "取り消す"] : ["Allow", "Cancel"],
      defaultId: 1,
      cancelId: 1,
      title: ja ? "推論サーバーを追加・変更します" : "Add or change an inference server",
      message: ja ? "以下の推論サーバーを登録しようとしています。" : "The following inference server is about to be registered.",
      detail: `${added.join("\n")}\n\n${ja
        ? "ここへ匿名化した画像が送られます（送るたびに確認します）。心当たりがない場合は取り消してください。"
        : "De-identified images will be sent there (you are asked every time). Cancel if you did not expect this."}`,
    });
    if (choice !== 0) return { ok: false, canceled: true, problems: [] };
  }
  const keep = new Set(checked.servers.map((s) => s.id));
  const result = inferenceServers.save({ servers: checked.servers });
  if (result.ok) {
    for (const s of current) if (!keep.has(s.id)) secretStore.clearSecret(inferenceServers.secretKeyFor(s.id));
    if (added.length > 0) console.log(`[inference] registry change: ${added.join(" / ")}`);
    await pushInferenceServers();
  }
  return result;
});

/** 接続の確認（画像は送らない）。 */
ipcMain.handle("graphy:inference-test", async (_e, id) => {
  await pushInferenceServers();
  const r = await computeBridge.call("POST", `/api/internal/inference/servers/${encodeURIComponent(String(id || ""))}/test`, null, 30000);
  return r.ok && r.body ? r.body : { ok: false, state: "unreachable", error: r.error || `backend-${r.status}` };
});

// ── Google Drive バックアップ（計画: ~/.claude/plans/graphy-next-db-googledrive-agile-cupcake.md、実測: fw/gdrive-p0.md）──
// ログイン・Picker・保存先フォルダの作成は main。同期そのものは backend（refresh token は内部経路でメモリにだけ渡す）。
// 設定は DB フォルダごと（db-folders.json）。有効にできるのは今開いている DB だけ。
let gdriveAuth = null;

function initGdrive() {
  gdriveAuth = createGdriveAuth({
    dirs: [__dirname, resolveDataDir()],
    secrets: secretStore,
    openExternal: (url) => shell.openExternal(url),
  });
}

/** backend へ Drive の設定を入れ直す（起動時・ログイン／ログアウト・有効化／解除のあと）。トークンは backend のメモリにだけ置かれる。 */
/** この PC の識別子（排他ロックの持ち主を区別する）。DB フォルダを別の PC へ移しても付いていかないよう、データ置き場に持つ。 */
function gdriveDeviceId() {
  const file = path.join(resolveDataDir(), "gdrive-device-id");
  try {
    const v = fs.readFileSync(file, "utf8").trim();
    if (/^[A-Za-z0-9-]{8,64}$/.test(v)) return v;
  } catch {
    // 初回
  }
  const id = require("node:crypto").randomUUID();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, id, { mode: 0o600 });
  return id;
}

async function pushGdriveConfig() {
  if (!computeBridge.enabled()) return { ok: false, error: "main-channel-disabled" };
  const cfg = activeDbFolder ? dbFolders.getGdrive(activeDbFolder) : null;
  const client = gdriveAuth && gdriveAuth.clientInfo();
  const refresh = secretStore.getSecret(GDRIVE_REFRESH_KEY);
  const enabled = !!(cfg && client);
  const body = enabled
    ? {
        enabled: true,
        clientId: client.clientId,
        clientSecret: client.clientSecret,
        refreshToken: refresh || null, // 無ければ backend は「要ログイン」状態で待つ
        folderId: cfg.driveFolderId,
        driveId: cfg.driveId,
        email: cfg.email,
        name: cfg.name,
        deviceId: gdriveDeviceId(),
        host: os.hostname(),
        cache: cfg.mode === "cache",
        cacheLimitBytes: cfg.cacheLimitBytes || dbFolders.DEFAULT_CACHE_LIMIT_BYTES,
      }
    : { enabled: false };
  const r = await computeBridge.call("PUT", "/api/internal/gdrive/config", body);
  if (!r.ok) console.error(`[gdrive] backend への設定の登録に失敗 (status=${r.status} ${r.error || ""})`);
  return r;
}

/** 画面へ返す状態（トークン・API キーは返さない）。 */
ipcMain.handle("graphy:gdrive-status", async () => {
  const client = gdriveAuth && gdriveAuth.clientInfo();
  const cfg = activeDbFolder ? dbFolders.getGdrive(activeDbFolder) : null;
  return {
    configured: !!client,
    pickerReady: !!(client && client.pickerApiKey),
    signedIn: !!gdriveAuth && gdriveAuth.signedIn(),
    email: gdriveAuth ? await gdriveAuth.ensureEmail() : null,
    folder: cfg
      ? {
          name: cfg.name,
          shared: !!cfg.driveId,
          email: cfg.email,
          mode: cfg.mode || "backup",
          cacheLimitBytes: cfg.cacheLimitBytes || dbFolders.DEFAULT_CACHE_LIMIT_BYTES,
        }
      : null,
    defaultCacheLimitBytes: dbFolders.DEFAULT_CACHE_LIMIT_BYTES,
    minCacheLimitBytes: dbFolders.MIN_CACHE_LIMIT_BYTES,
  };
});

/** backend の Drive 同期の状態（取れなければ null）。切替・解除の条件の判断に使う。 */
async function gdriveBackendStatus() {
  const r = await computeBridge.call("GET", "/api/gdrive/status");
  return r.ok && r.body && typeof r.body === "object" ? r.body : null;
}

// モードの切替（ローカル正本のバックアップ ↔ Drive 正本のキャッシュ）。条件は gdriveMode.canSwitchMode。
ipcMain.handle("graphy:gdrive-set-mode", async (e, payload) => {
  const cfg = activeDbFolder ? dbFolders.getGdrive(activeDbFolder) : null;
  if (!cfg) return { ok: false, error: "not-enabled" };
  const verdict = gdriveMode.canSwitchMode(cfg.mode || "backup", payload && payload.mode, await gdriveBackendStatus());
  if (!verdict.ok) return { ok: false, error: verdict.error };
  if (verdict.noop) return { ok: true };
  const saved = dbFolders.setGdriveMode(activeDbFolder, payload.mode);
  if (!saved.ok) return { ok: false, error: saved.reason };
  await pushGdriveConfig();
  return { ok: true };
});

// モード A のキャッシュ上限（バイト）。下限未満・モード A でないときは受け付けない。
ipcMain.handle("graphy:gdrive-set-cache-limit", async (e, payload) => {
  if (!activeDbFolder) return { ok: false, error: "not-ready" };
  const saved = dbFolders.setGdriveCacheLimit(activeDbFolder, payload && payload.bytes);
  if (!saved.ok) return { ok: false, error: saved.reason };
  await pushGdriveConfig();
  return { ok: true };
});

ipcMain.handle("graphy:gdrive-signin", async () => {
  if (!gdriveAuth) return { ok: false, error: "not-ready" };
  const r = await gdriveAuth.signIn();
  if (r.ok) await pushGdriveConfig();
  return r;
});

ipcMain.handle("graphy:gdrive-signout", async () => {
  if (!gdriveAuth) return { ok: false, error: "not-ready" };
  const r = await gdriveAuth.signOut();
  await pushGdriveConfig();
  return r;
});

// 有効にする: Picker で保存先の親を選ぶ → 直下にバックアップ用フォルダを作る → 記録して backend へ。
ipcMain.handle("graphy:gdrive-enable", async (e, payload) => {
  if (!gdriveAuth || !activeDbFolder) return { ok: false, error: "not-ready" };
  const mode = payload && payload.mode ? payload.mode : "backup";
  if (!dbFolders.GDRIVE_MODES.includes(mode)) return { ok: false, error: "invalid-mode" };
  const client = gdriveAuth.clientInfo();
  if (!client) return { ok: false, error: "no-oauth-client" };
  if (!client.pickerApiKey) return { ok: false, error: "no-picker-key" };
  if (!gdriveAuth.signedIn()) return { ok: false, error: "not-signed-in" };
  if (dbFolders.getGdrive(activeDbFolder)) return { ok: false, error: "already-enabled" };
  const token = await gdriveAuth.accessToken();
  if (!token) return { ok: false, error: "token" };
  const locale = String(app.getLocale() || "").startsWith("ja") ? "ja" : "en";
  // 利用者の既定ブラウザで開く（Picker は Google のセッションを使う。gdrivePicker.js）
  const picked = await gdrivePicker.pick({
    token,
    apiKey: client.pickerApiKey,
    projectNumber: client.projectNumber,
    locale,
    openExternal: (url) => shell.openExternal(url),
  });
  if (!picked.ok) return { ok: false, error: picked.error, canceled: picked.error === "cancelled" };
  const made = await createBackupFolder({ token, parentId: picked.id, dbName: path.basename(activeDbFolder) });
  if (!made.ok) return { ok: false, error: made.error };
  const saved = dbFolders.setGdrive(activeDbFolder, {
    driveFolderId: made.folderId,
    driveId: made.driveId,
    name: made.name,
    email: gdriveAuth.email(),
    mode,
    cacheLimitBytes: mode === "cache" ? dbFolders.DEFAULT_CACHE_LIMIT_BYTES : null,
  });
  if (!saved.ok) return { ok: false, error: saved.reason };
  await pushGdriveConfig();
  return { ok: true, name: made.name, parentName: made.parentName, shared: !!made.driveId };
});

// 復元: Drive のバックアップ（GRAPHY-DB-… フォルダ）を Picker で選び、空のフォルダへ取り戻す。
// 取り戻しは backend が行う（進み具合は画面が /api/gdrive/restore で見る）。終わったら画面が通常の切替を呼ぶ。
ipcMain.handle("graphy:gdrive-restore", async (e, payload) => {
  if (!gdriveAuth) return { ok: false, error: "not-ready" };
  const client = gdriveAuth.clientInfo();
  if (!client) return { ok: false, error: "no-oauth-client" };
  if (!client.pickerApiKey) return { ok: false, error: "no-picker-key" };
  if (!gdriveAuth.signedIn()) return { ok: false, error: "not-signed-in" };
  const token = await gdriveAuth.accessToken();
  const refresh = secretStore.getSecret(GDRIVE_REFRESH_KEY);
  if (!token || !refresh) return { ok: false, error: "token" };
  const locale = String(app.getLocale() || "").startsWith("ja") ? "ja" : "en";
  const picked = await gdrivePicker.pick({
    token,
    apiKey: client.pickerApiKey,
    projectNumber: client.projectNumber,
    locale,
    openExternal: (url) => shell.openExternal(url),
  });
  if (!picked.ok) return { ok: false, error: picked.error, canceled: picked.error === "cancelled" };
  const dest = await pickDbDirectory(e, String((payload && payload.title) || ""));
  if (!dest) return { ok: false, canceled: true };
  const made = dbFolders.create(dest); // 空のフォルダだけを受け付け、目印を書く
  if (!made.ok) return { ok: false, error: made.reason };
  const cacheMode = payload && payload.mode === "cache";
  const r = await computeBridge.call("POST", "/api/internal/gdrive/restore", {
    clientId: client.clientId,
    clientSecret: client.clientSecret,
    refreshToken: refresh,
    sourceFolderId: picked.id,
    destDir: made.folder,
    indexOnly: cacheMode, // モード A: 索引だけ取り、DICOM は必要なときに取り寄せる
  });
  if (!r.ok) return { ok: false, error: (r.body && r.body.error) || r.error || "restore-start" };
  if (cacheMode) {
    // 復元先を同じ Drive フォルダへ紐付ける（索引の台帳が指すのはこのフォルダ）。
    // 開始時に紐付けるのは、途中でアプリが閉じても「Drive につながっていない DB」を残さないため
    // （つながっていれば、足りない分は最初の同期で Drive から索引へ戻る）。失敗したら外す。
    const meta = await describeBackupFolder({ token, folderId: picked.id });
    dbFolders.setGdrive(made.folder, {
      driveFolderId: picked.id,
      driveId: meta.ok ? meta.driveId : null,
      name: meta.ok && meta.name ? meta.name : picked.name,
      email: gdriveAuth.email(),
      mode: "cache",
      cacheLimitBytes: dbFolders.DEFAULT_CACHE_LIMIT_BYTES,
    });
    gdriveMode
      .watchRestore({
        getProgress: async () => {
          const pr = await computeBridge.call("GET", "/api/gdrive/restore");
          return pr.ok ? pr.body : null;
        },
        onFailed: () => dbFolders.clearGdrive(made.folder),
      })
      .catch((err) => console.error("[gdrive] restore watch failed:", err));
  }
  return { ok: true, folder: made.folder, mode: cacheMode ? "cache" : "backup" };
});

// 解除: Drive のデータには触れない（消さない）。確認してから設定を外す。
ipcMain.handle("graphy:gdrive-disable", async (e) => {
  const cfgNow = activeDbFolder ? dbFolders.getGdrive(activeDbFolder) : null;
  if (!cfgNow) return { ok: false, error: "not-enabled" };
  // モード A で手元に無いファイルがあるうちは解除しない（解除すると、取り寄せる手段を失う）。先に「すべてローカルに保存」
  const allowed = gdriveMode.canDisable(cfgNow.mode || "backup", cfgNow.mode === "cache" ? await gdriveBackendStatus() : null);
  if (!allowed.ok) return { ok: false, error: allowed.error };
  const ja = String(app.getLocale() || "").startsWith("ja");
  const win = BrowserWindow.fromWebContents(e.sender) || BrowserWindow.getFocusedWindow();
  const choice = dialog.showMessageBoxSync(win, {
    type: "question",
    buttons: ja ? ["バックアップを止める", "取り消す"] : ["Stop backing up", "Cancel"],
    defaultId: 1,
    cancelId: 1,
    title: ja ? "Drive バックアップの解除" : "Stop Drive backup",
    message: ja ? "この DB の Drive バックアップを止めます。" : "Drive backup of this database will stop.",
    detail: cfgNow.mode === "cache"
      ? ja
        ? "この DB の全データは手元にあります。解除すると、Drive ではなく手元が正本になります。Drive にあるデータは消しません。"
        : "All data of this database is on this computer. After stopping, this computer (not Drive) holds the master copy. Data on Drive is not deleted."
      : ja ? "Drive にあるデータは消しません。" : "Data already on Drive is not deleted.",
  });
  if (choice !== 0) return { ok: false, canceled: true };
  dbFolders.clearGdrive(activeDbFolder);
  await pushGdriveConfig();
  return { ok: true };
});

// ── Colab（fw/remote-compute-design.md §15）──────────────────────────────────
// ログインは colabAuth（refresh token は secretStore・main だけ）、API は colabApi（公式 v1beta だけ）、
// ランタイムは colabRuntimes（確保・トークン更新・解放）。backend からは普通の Jupyter に見える。
let colabAuth = null;
let colabApi = null;
let colabRuntimes = null;

function initColab() {
  colabAuth = createColabAuth({
    // 開発時は desktop/、配布物はアプリの中かデータの置き場（.gitignore 済み・配布物にはビルド時に入れる）
    dirs: [__dirname, resolveDataDir()],
    secrets: secretStore,
    openExternal: (url) => shell.openExternal(url),
  });
  colabApi = createColabApi(() => colabAuth.accessToken());
  colabRuntimes = createColabRuntimes(colabApi, () => pushComputeEndpoints().then(() => undefined));
}

/** 画面へ返す Colab の状態（トークンは返さない）。 */
ipcMain.handle("graphy:compute-colab-status", async () => ({
  configured: !!colabAuth && colabAuth.configured(),
  signedIn: !!colabAuth && colabAuth.signedIn(),
  email: colabAuth ? await colabAuth.ensureEmail() : null,
}));

// Google でログイン（利用者のブラウザで）
ipcMain.handle("graphy:compute-colab-signin", async () => (colabAuth ? colabAuth.signIn() : { ok: false, error: "not-ready" }));

/**
 * 解放してよいか。実行中のジョブがあれば、main の窓で利用者に聞く（computeRelease.js）。
 * @param ids  解放しようとしている計算機（ランタイムを確保していないものは除いて見る）
 */
function confirmColabRelease(ids, parent) {
  const held = colabRuntimes.endpoints().filter((e) => ids.includes(e.id));
  const locale = String(app.getLocale() || "").startsWith("ja") ? "ja" : "en";
  return computeRelease.guard({
    ids: held.map((e) => e.id),
    call: computeBridge.call,
    confirm: ({ jobs }) => computeReleaseConfirm.ask(parent, { jobs, labels: held.map((e) => e.label || e.id) }, locale),
  });
}
const heldColabIds = () => colabRuntimes.endpoints().map((e) => e.id);

// ログアウト（確保したランタイムを解放してから、Google 側の許可も取り消す）
ipcMain.handle("graphy:compute-colab-signout", async (e) => {
  if (!colabAuth) return { ok: false, error: "not-ready" };
  if (!(await confirmColabRelease(heldColabIds(), BrowserWindow.fromWebContents(e.sender)))) {
    return { ok: false, canceled: true };
  }
  await colabRuntimes.releaseAll();
  return colabAuth.signOut();
});

/** プランと、選べるランタイムの種類（eligible のものに印）。 */
ipcMain.handle("graphy:compute-colab-specs", async () => {
  try {
    const [sub, specs] = await Promise.all([colabApi.subscription(), colabApi.runtimeSpecs()]);
    return { ok: true, tier: sub.tier || null, specs };
  } catch (e) {
    return { ok: false, error: (e && e.code) || String(e && e.message) };
  }
});

/**
 * その Colab 接続先のランタイムを確保する（済んでいれば何もしない）。
 * <p>確保だけでは患者のデータは出ない（データとコードは同意のあとで送る）。利用者の Colab の利用枠は使う。
 */
ipcMain.handle("graphy:compute-colab-ensure", async (_e, id) => {
  const ep = computeEndpoints.byId(String(id || ""));
  if (!ep || ep.kind !== "colab") return { ok: false, error: "not-a-colab-endpoint" };
  if (!colabAuth.signedIn()) return { ok: false, error: "not-signed-in" };
  try {
    return { ok: true, ...(await colabRuntimes.ensure(ep.id, ep.label, ep.spec)) };
  } catch (e) {
    return { ok: false, error: (e && e.code) || String(e && e.message) };
  }
});

// 設定の［解放する］と、プラグインからの解放（H61）
ipcMain.handle("graphy:compute-colab-release", async (e, id) => {
  const target = String(id || "");
  if (!(await confirmColabRelease([target], BrowserWindow.fromWebContents(e.sender)))) {
    return { ok: true, released: false, canceled: true };
  }
  return colabRuntimes.release(target);
});

/**
 * 既定の計算機を用意する（計算機が 1 つも無く、Google にログイン済みなら Colab の T4 を 1 本だけ足す）。
 * <p>確認ダイアログは出さない: 送り先は利用者自身の Google アカウントの Colab に固定で、足しただけでは何も送らない
 * （毎回の実行で同意画面に送り先が出る）。任意の URL を足せる口ではないので、compute-endpoints-set の確認とは別に扱う。
 */
ipcMain.handle("graphy:compute-ensure-default", async () => {
  const r = await ensureDefaultEndpoint({
    endpoints: computeEndpoints,
    enrich: withHasToken,
    local: localSummary,
    colabAuth,
    colabApi,
  });
  if (r.ok && r.added) {
    console.log(`[compute] default endpoint added: ${r.endpointId}`);
    await pushComputeEndpoints();
  }
  return r;
});

/** 登録に「トークンが入っているか」（Colab は Google にログイン済みか）を付ける。トークン自体は渡さない。 */
function withHasToken(e) {
  return e.kind === "colab"
    ? { ...e, hasToken: !!colabAuth && colabAuth.signedIn() }
    : { ...e, hasToken: secretStore.statusOf(computeEndpoints.secretKeyFor(e.id)).hasValue };
}

/**
 * 「この PC」を既定にできるか: usable＝使える Python がある／cuda＝その PyTorch が CUDA の GPU を使える（MPS は数えない）。
 * 検出は走らせる（初回は PyTorch の import で数秒かかりうる。結果は覚える）。
 */
async function localSummary() {
  // 実行の入口（既定の計算機を決める）から呼ばれる。使えないと覚えている結果は検出し直す（ensureLocalCompute と同じ理由）
  const d = await localPython.detect({ retryUnusable: true });
  const usable = !!(d && d.selected && d.usable);
  return { usable, cuda: usable && !!d.capabilities && d.capabilities.accelerator === "cuda" };
}

/** 覚えている検出結果だけから同じ形を作る（走らせない）。まだ無ければ null。 */
function localSummaryPeek() {
  const d = localPython.peek();
  if (!d) return null;
  const usable = !!(d.selected && d.usable);
  return { usable, cuda: usable && !!d.capabilities && d.capabilities.accelerator === "cuda" };
}

// 接続先の一覧。**トークンは含まない**（入っているかだけ）。
ipcMain.handle("graphy:compute-endpoints-get", async () => {
  const c = computeEndpoints.get();
  const endpoints = c.endpoints.map((e) =>
    e.kind === "colab"
      ? { ...withHasToken(e), runtime: colabRuntimes ? colabRuntimes.status(e.id) : { allocated: false } }
      : { ...withHasToken(e), secretKey: computeEndpoints.secretKeyFor(e.id) },
  );
  // 既定の計算機（★の印）。**検出は走らせない**（設定を開くたびに PyTorch の import を待たせない）。
  // 検出がまだなら defaultPending で返し、画面は検出が終わってから取り直す。
  const peeked = localSummaryPeek();
  const chosen = effectiveDefaultId(c.defaultId, endpoints);
  const def = await resolveDefault({ endpoints, defaultId: c.defaultId, local: peeked || { usable: false, cuda: false } });
  const defaultPending = !peeked && (chosen === LOCAL_ID || !endpoints.some((e) => e.id === chosen));
  return {
    endpoints,
    // 解決した既定（"local" を含む）。null＝まだ決まらない（登録が無く自機も使えない）／defaultError＝選んだ先が使えない
    defaultId: def.ok ? def.id : null,
    defaultMode: chosen === null || chosen === undefined ? "auto" : "chosen",
    defaultError: def.ok || defaultPending ? null : def.error,
    defaultPending,
    problems: c.problems,
    local: c.local,
    // 内部経路が使えない（backend を別に起動した開発など）ときは画面が理由を出す
    available: computeBridge.enabled(),
  };
});

/**
 * 既定の計算機を選ぶ（null＝自動に戻す）。登録簿に在る id か "local" だけ受ける。
 * 新しい送り先は増えない（選べるのは既に登録済みのものと「この PC」）ので確認は出さない。毎回の実行の同意は変わらない。
 */
ipcMain.handle("graphy:compute-default-set", (_e, id) => {
  const r = computeEndpoints.setDefaultId(typeof id === "string" ? id : null);
  return r.ok ? { ok: true } : { ok: false, problems: r.problems };
});

// 検査だけ（書かない）。🔴 検査規則をレンダラ側に書き写さない。
ipcMain.handle("graphy:compute-endpoints-validate", (_e, cfg) => computeEndpoints.validate(cfg || {}));

/**
 * 接続先の一覧を保存する。
 *
 * <p>🔴 **送信先が増える／変わるときは main が利用者に聞く**（AI の提供元と同じ。プラグインも
 * レンダラと同じ realm に居てこの口を呼べるので、「自分のサーバを計算機として足す」のを防ぐ手段がこれ）。
 * ここへは匿名化した画像と、プラグインのコードが送られる。
 */
ipcMain.handle("graphy:compute-endpoints-set", async (e, cfg) => {
  const checked = computeEndpoints.validate(cfg || {});
  if (!checked.ok) return { ok: false, problems: checked.problems };
  const before = new Map(computeEndpoints.get().endpoints.map((x) => [x.id, computeEndpoints.destinationOf(x)]));
  const added = checked.endpoints
    .filter((x) => before.get(x.id) !== computeEndpoints.destinationOf(x))
    .map((x) =>
      x.kind === "colab"
        ? `${x.id}: Google Colab（${x.spec.variant.replace(/^VARIANT_/, "")} ${x.spec.accelerator}・あなたの Google アカウント）`
        : `${x.id}: ${x.url}${x.plaintext ? "  (http・暗号化なし)" : ""}`,
    );
  if (added.length > 0) {
    const win = BrowserWindow.fromWebContents(e.sender) || BrowserWindow.getFocusedWindow();
    const choice = dialog.showMessageBoxSync(win, {
      type: "warning",
      buttons: ["許可する", "取り消す"],
      defaultId: 1,
      cancelId: 1,
      title: "外部の計算機を追加・変更します",
      message: "以下の計算機を登録しようとしています。",
      detail: `${added.join("\n")}\n\nここへ匿名化した画像と、プラグインが実行するコードが送られます。心当たりがない場合は取り消してください。`,
    });
    if (choice !== 0) return { ok: false, canceled: true, problems: [] };
  }
  // 消した接続先のトークンは残さない
  const keep = new Set(checked.endpoints.map((x) => x.id));
  const removed = computeEndpoints.get().endpoints.filter((x) => !keep.has(x.id));
  const removedColab = removed.filter((x) => x.kind === "colab").map((x) => x.id);
  if (!(await confirmColabRelease(removedColab, BrowserWindow.fromWebContents(e.sender)))) {
    return { ok: false, canceled: true, problems: [] };
  }
  // 未移行のファイルは、この保存で初めて既定（旧い規則で今効いているもの）を書く。読むだけでは書き換えない。
  const cur = computeEndpoints.get();
  const migrate = cur.defaultId === undefined ? { defaultId: effectiveDefaultId(undefined, cur.endpoints.map(withHasToken)) } : {};
  const result = computeEndpoints.save({ endpoints: checked.endpoints, ...migrate });
  if (result.ok) {
    for (const x of removed) {
      if (x.kind === "colab") await colabRuntimes.release(x.id);
      else secretStore.clearSecret(computeEndpoints.secretKeyFor(x.id));
    }
    if (added.length > 0) console.log(`[compute] registry change: ${added.join(" / ")}`);
    await pushComputeEndpoints();
  }
  return result;
});

// ── この PC の Python と GPU（見て出すだけ。計算はまだ自機に向かない）──────────────────
// 🔴 Python のパスを文字列で受ける口は作らない。指定は main のファイル選択 → 確認を通ったものだけ保存する。
//    実行するのは固定の確認コードだけ（localPython.PROBE）。renderer から来た文字列は子プロセスの引数に入らない。
ipcMain.handle("graphy:compute-local-detect", (_e, opts) => localPython.detect({ force: !!(opts && opts.force === true) }));
ipcMain.handle("graphy:compute-local-cancel", () => {
  localJupyter.cancelStart();
  return localPython.cancel();
});

/**
 * 「この PC」で計算する用意をする: 検出した Python で Jupyter Server を起動し、backend の登録簿へ入れる。
 * 確認ダイアログは出さない——送り先は 127.0.0.1 に固定で、起動しただけでは何も送らない
 * （毎回の実行で同意画面に「この PC」とコードの全文が出る）。使う Python は利用者が設定したか、検出して選ばれたもの。
 */
async function ensureLocalCompute() {
  // 使えないと覚えている結果は検出し直す（起動したまま Jupyter などを入れた人が、再起動なしで通るように）
  const d = await localPython.detect({ retryUnusable: true });
  if (!d.selected || !d.usable) return { ok: false, error: "local-unavailable", reasons: d.reasons || [] };
  const r = await localJupyter.ensure(d.selected.path);
  if (!r.ok) return { ok: false, error: r.error, log: r.log };
  const pushed = await pushComputeEndpoints();
  if (pushed && pushed.ok === false) return { ok: false, error: pushed.error || "push-failed" };
  return { ok: true, endpointId: localJupyter.ENDPOINT_ID };
}
ipcMain.handle("graphy:compute-local-ensure", () => ensureLocalCompute());

ipcMain.handle("graphy:compute-local-pick-python", async (e) => {
  const win = BrowserWindow.fromWebContents(e.sender) || BrowserWindow.getFocusedWindow();
  const r = await dialog.showOpenDialog(win, {
    title: "Python",
    properties: ["openFile"],
    filters: process.platform === "win32" ? [{ name: "python.exe", extensions: ["exe"] }] : [],
  });
  if (r.canceled || r.filePaths.length === 0) return { ok: false, canceled: true };
  const p = r.filePaths[0];
  const v = localPython.validatePythonPath(p);
  let isFile = false;
  try { isFile = fs.statSync(p).isFile(); } catch { /* 下で拒否 */ }
  if (!v.ok || !isFile) return { ok: false, error: v.ok ? "path-not-file" : v.reason };
  // 選んだ Python はこのあとプラグインのコードを実行する先になるので、保存の前に確認する
  const choice = dialog.showMessageBoxSync(win, {
    type: "warning",
    buttons: ["許可する", "取り消す"],
    defaultId: 1,
    cancelId: 1,
    title: "この PC の Python を指定します",
    message: "この Python でプラグインのコードを実行します。",
    detail: p,
  });
  if (choice !== 0) return { ok: false, canceled: true };
  const saved = computeEndpoints.setLocalPython({ mode: "path", path: p });
  if (!saved.ok) return { ok: false, error: saved.problems[0] };
  localPython.invalidate();
  console.log("[compute] local python set by user");
  return { ok: true, path: p };
});

ipcMain.handle("graphy:compute-local-use-auto", async (e) => {
  const win = BrowserWindow.fromWebContents(e.sender) || BrowserWindow.getFocusedWindow();
  const choice = dialog.showMessageBoxSync(win, {
    type: "warning",
    buttons: ["許可する", "取り消す"],
    defaultId: 1,
    cancelId: 1,
    title: "Python を自動で探します",
    message: "指定した Python をやめ、この PC で見つかった Python を使います。",
    detail: "見つかった Python でプラグインのコードを実行します。",
  });
  if (choice !== 0) return { ok: false, canceled: true };
  const saved = computeEndpoints.setLocalPython({ mode: "auto" });
  if (!saved.ok) return { ok: false, error: saved.problems[0] };
  localPython.invalidate();
  return { ok: true };
});

/**
 * 接続テスト。渡せるのは接続先の id だけ——実行するコードは backend の定数
 * （ComputeConnectionTester.PROBE）で、患者のデータもプラグインのコードも送らない。
 */
ipcMain.handle("graphy:compute-test-connection", async (_e, id) => {
  if (String(id || "") === localJupyter.ENDPOINT_ID) {
    const r = await ensureLocalCompute();
    if (!r.ok) return { ok: false, stage: "local", error: r.error };
  } else if (!computeEndpoints.byId(String(id || ""))) {
    return { ok: false, stage: "bridge", error: "unknown-endpoint" };
  }
  await pushComputeEndpoints(); // backend が再起動していても最新を入れてから試す
  return computeBridge.testEndpoint(String(id));
});

/**
 * 外部の計算機へ送る前の同意（fw/remote-compute-design.md §4.2）。
 *
 * <p>🔴 **レンダラが渡せるのは要求の id だけ。** 見せる内容（宛先・データ・コード全文）は main が backend から
 * 取り直し、main の窓（computeConsent）で聞く。承認は見せた内容のハッシュ付きで backend へ返す。
 * 同時に開く同意画面は 1 つだけ（プラグインが要求を連打しても窓が積み上がらない）。
 */
ipcMain.handle("graphy:compute-confirm", async (e, requestId) => {
  if (!computeBridge.enabled()) return { ok: false, error: "main-channel-disabled" };
  const id = String(requestId || "");
  if (!/^(egr|inf)_[0-9a-f-]{36}$/.test(id)) return { ok: false, error: "bad-request-id" };
  if (computeConsent.busy()) return { ok: false, error: "consent-busy" };
  const d = await computeBridge.getEgress(id);
  if (!d.ok || !d.body) return { ok: false, error: "not-pending" };
  const parent = BrowserWindow.fromWebContents(e.sender);
  const locale = String(app.getLocale() || "").startsWith("ja") ? "ja" : "en";
  const { approve, via, shownMs } = await computeConsent.ask(parent, d.body, locale);
  const r = await computeBridge.decideEgress(id, approve, d.body.contentHash, { via, shownMs });
  console.log(`[compute] consent ${id} plugin=${d.body.pluginId} endpoint=${d.body.endpointId} approve=${approve} via=${via} ok=${r.ok}`);
  if (!approve) return { ok: true, approved: false };
  return r.ok ? { ok: true, approved: true } : { ok: false, error: "decision-rejected" };
});

/**
 * 一括の計算が動いている間、OS の眠りを止める（Colab のランタイムが idle で回収されるのを避ける）。
 * メイン画面が台帳の数を見て「一時停止でない一括の組がある」かを渡す。返すのは**いま実際に止めているか**。
 * 窓が閉じる・アプリが終わるときは必ず外す。
 */
const keepAwakeSenders = new WeakSet();
ipcMain.handle("graphy:compute-keep-awake", (e, on) => {
  if (!keepAwakeSenders.has(e.sender)) {
    keepAwakeSenders.add(e.sender);
    e.sender.once("destroyed", () => computeKeepAwake.set(false));
  }
  return { ok: true, active: computeKeepAwake.set(on === true) };
});
// 計算ジョブの窓が「いま眠りを止めているか」を表示するための読み取り（止めたり外したりはしない）
ipcMain.handle("graphy:compute-keep-awake-status", () => ({ ok: true, active: computeKeepAwake.active() }));
app.on("before-quit", () => {
  if (quitGo()) computeKeepAwake.set(false);
});

// 名前を付けて保存。OS ネイティブのダイアログを使うので、**同名ファイルの上書き確認は
// OS が標準で出す**（アプリ側で自前実装しない）。保存したパスを返す。取り消しなら null。
ipcMain.handle("graphy:save-file", async (e, payload) => {
  const defaultName = (payload && payload.defaultName) || "untitled";
  const filters = (payload && Array.isArray(payload.filters) && payload.filters) || [{ name: "PNG", extensions: ["png"] }];
  const bytes = payload && payload.bytes;
  if (!bytes || typeof bytes.byteLength !== "number" || bytes.byteLength === 0) {
    return { ok: false, error: "empty" };
  }
  const win = BrowserWindow.fromWebContents(e.sender) || BrowserWindow.getFocusedWindow();
  const result = await dialog.showSaveDialog(win, { title: "名前を付けて保存", defaultPath: defaultName, filters });
  if (result.canceled || !result.filePath) return { ok: false, canceled: true };
  try {
    fs.writeFileSync(result.filePath, Buffer.from(bytes));
    return { ok: true, filePath: result.filePath };
  } catch (err) {
    console.error("[save] 書き込みに失敗:", err.message);
    return { ok: false, error: String(err.message) };
  }
});

// 画像のシリーズ書き出し: 選んだ場所の下に新しい子フォルダを作り、1 枚ずつ書く（純ロジックは exportFolder.js）。
// 書けるのは、このトークンの子フォルダの中だけ。窓を閉じたら未終了のものは中止扱い（書いた分を消す）。
const exportFolder = require("./exportFolder");
const exportFolders = exportFolder.create();
const exportFolderWatched = new Set();
ipcMain.handle("graphy:export-folder-begin", async (e, payload) => {
  const baseName = payload && payload.baseName;
  if (!exportFolder.isValidBaseName(baseName)) return { ok: false, reason: "invalid-name" };
  const win = BrowserWindow.fromWebContents(e.sender) || BrowserWindow.getFocusedWindow();
  const result = await dialog.showOpenDialog(win, { title: "出力先フォルダを選択", properties: ["openDirectory", "createDirectory"] });
  if (result.canceled || result.filePaths.length === 0) return { ok: false, reason: "canceled" };
  const owner = e.sender.id;
  const r = exportFolders.begin({ parentDir: result.filePaths[0], baseName, owner });
  if (r.ok && !exportFolderWatched.has(owner)) {
    exportFolderWatched.add(owner);
    e.sender.once("destroyed", () => {
      exportFolderWatched.delete(owner);
      exportFolders.abortOwner(owner);
    });
  }
  return r;
});
ipcMain.handle("graphy:export-folder-write", (_e, payload) =>
  exportFolders.write({ token: payload && payload.token, name: payload && payload.name, bytes: payload && payload.bytes }),
);
ipcMain.handle("graphy:export-folder-end", (_e, payload) =>
  exportFolders.end({ token: payload && payload.token, action: payload && payload.action }),
);

// プラグイン向け host.renderPdf。HTML → PDF（表示しない窓・JS 無し・外部通信は全部止める）。保存は別（graphy:save-file）。
// 受け取るのは検証済みの小さな要求だけで、ここで新しい権限は生まれない（書き出しも通信もしない）。
const renderPdfOnce = pdfRender.create({ BrowserWindow, session });
ipcMain.handle("graphy:render-pdf", (_e, req) => renderPdfOnce(req));
// 本体の印刷（PDF・プリンタ）。同じ守りの窓で、検証と順番待ちはプラグイン向けと別。
const printRenderOnce = pdfRender.create({ BrowserWindow, session }, pdfRender.PRINT_PROFILE);
ipcMain.handle("graphy:print-render", (e, req) => printRenderOnce(req, BrowserWindow.fromWebContents(e.sender)));

// 起動を続けても意味が無い（backend が動かない）失敗。スプラッシュは一瞬で閉じてしまうので、
// これらだけは OS のダイアログでも出して、原因が読める状態で残す。
const FATAL_CODES = new Set([
  "jar-missing",
  "jar-broken",
  "java-missing",
  "java-too-old",
  "spawn-failed",
  "port-in-use",
  "db-locked",
  "backend-exited",
]);

/** 起動失敗を「直接的な原因」としてスプラッシュ（と、致命的ならダイアログ）へ出す。 */
function reportStartupFailure(e) {
  console.error("[startup]", e);
  const err = e instanceof StartupError ? e : new StartupError("unknown", String(e && e.message ? e.message : e));
  forwardProgress({
    step: "error",
    state: "error",
    code: err.code,
    params: err.params,
    detail: err.detail,
  });
  if (FATAL_CODES.has(err.code)) {
    const locale = String(app.getLocale() || "").startsWith("ja") ? "ja" : "en";
    const text = messages.format(locale, err.code, err.params);
    // ダイアログは createWindow の後に出す（メインウィンドウの背後に残さない）。
    setTimeout(() => {
      dialog.showErrorBox("GRAPHY-Next", err.detail ? `${text}\n\n${err.detail}` : text);
    }, 0);
  }
}

/**
 * この起動で使う DB フォルダを決める。既定の DB は従来どおり作る（無ければ）。
 * 選んだ DB フォルダが無い（外付けディスクを外した等）ときは**作らずに**利用者に聞く。
 * @returns {string|null} null は「終了」
 */
function resolveStartupDbFolder() {
  const t = dbFolders.messages(app.getLocale());
  for (;;) {
    const folder = dbFolders.currentFolder();
    if (dbFolders.isDefault(folder)) {
      fs.mkdirSync(folder, { recursive: true });
      dbFolders.writeMarker(folder);
      return folder;
    }
    const v = dbFolders.validateOpen(folder);
    if (v.ok) {
      if (v.kind === "empty") dbFolders.writeMarker(folder);
      return folder;
    }
    console.error(`[db-folder] cannot open ${folder}: ${v.reason}`);
    const choice = dialog.showMessageBoxSync({
      type: "warning",
      buttons: [t.retry, t.useDefault, t.quit],
      defaultId: 0,
      cancelId: 2,
      title: t.missingTitle,
      message: t.missingMessage,
      detail: `${folder}\n(${v.reason})`,
    });
    if (choice === 1) dbFolders.select(dbFolders.defaultFolder());
    if (choice === 2) {
      app.quit();
      return null;
    }
  }
}

/** 既定以外の DB で起動できなかったとき、既定の DB で起動し直す道を出す（ロック・途中終了など）。 */
function offerDefaultDbAfterFailure(e) {
  if (EXTERNAL_BACKEND || !activeDbFolder || dbFolders.isDefault(activeDbFolder)) return;
  if (!(e instanceof StartupError) || !FATAL_CODES.has(e.code)) return;
  setTimeout(() => {
    const t = dbFolders.messages(app.getLocale());
    const choice = dialog.showMessageBoxSync({
      type: "question",
      buttons: [t.switchDefault, t.close],
      defaultId: 0,
      cancelId: 1,
      title: t.failedTitle,
      message: t.failedMessage,
      detail: activeDbFolder,
    });
    if (choice === 0) {
      dbFolders.select(dbFolders.defaultFolder());
      relaunchApp();
    }
  }, 0);
}

app.whenReady().then(async () => {
  if (secondaryInstance) return; // 2 つ目の起動は、何もせず終わる（上の app.exit）
  // 電子カルテ連携の監視。backend がまだ起動していない間は、状態が取れないだけで何も起きない（最初に取れた状態が基準）。
  emrWatcher.start();
  // 外部から検査を開く URL（graphynext://）の登録。パッケージ版だけ（開発版は起動の引数が違うので登録しない）。
  if (app.isPackaged) {
    try {
      app.setAsDefaultProtocolClient(externalOpen.SCHEME);
    } catch (e) {
      console.warn("[external-open] could not register the URL scheme:", e && e.message);
    }
  }
  // 前回の更新の残り（更新済みの版のダウンロード・壊れた部分ファイル）を整理し、「終了時に更新」の保留を引き継ぐ
  try { updateCtl.reconcile(app.getVersion()); } catch (e) { console.error("[update] reconcile failed:", e && e.message); }
  // マイクを許すのはアシスタント窓のメインフレームの音声だけ（プラグインに録音させない）。mediaPermission.js
  require("./mediaPermission").install(session.defaultSession);
  // 秘密情報の置き場は backend の CWD（H2・DICOM 保管庫と同じ場所）に揃える。
  secretStore.init(resolveDataDir());
  aiProviders.init(resolveDataDir());
  computeEndpoints.init(resolveDataDir());
  inferenceServers.init(resolveDataDir());
  localPython.init({ dataDir: resolveDataDir(), getSetting: () => computeEndpoints.get().local.python });
  localJupyter.init({ dataDir: resolveDataDir() });
  try {
    const swept = localJupyter.sweepStale(); // 前回 Electron が落ちて残ったものがあれば止める（目印が一致したものだけ）
    if (swept.swept) console.log(`[compute] stopped a leftover local jupyter (pid ${swept.pid})`);
  } catch (e) {
    console.error("[compute] local jupyter sweep failed:", e && e.message);
  }
  initLocalAi();
  initColab();
  initGdrive();
  if (MAIN_SECRET) computeBridge.init({ secret: MAIN_SECRET, apiBase: API_BASE });
  dbFolders.init(resolveDataDir());
  activeDbFolder = resolveStartupDbFolder();
  if (!activeDbFolder) return; // 利用者が「終了」を選んだ
  try {
    startHiddenPending = background.startsHidden({ argv: process.argv, keepInTray: keepInTray() });
    applyBackground();
  } catch (e) {
    console.warn("[background] could not apply:", e && e.message);
  }
  void mcpApply();
  createSplash();
  try {
    // 再起動のあとは、前のアプリの backend がポートを離すのを待つ（後始末と並んで起動するため）
    if (process.env.GRAPHY_RELAUNCHED === "1" && !EXTERNAL_BACKEND) {
      delete process.env.GRAPHY_RELAUNCHED; // backend やほかの子プロセスへ引き継がない
      if (!(await waitPortFree(Number(PORT)))) console.warn(`[backend] port ${PORT} is still in use after waiting`);
    }
    startBackend();
    await waitForBackend();
    afterBackendReady();
  } catch (e) {
    reportStartupFailure(e);
    offerDefaultDbAfterFailure(e);
    // 待ちきれなかっただけなら、裏で待ち続ける（遅れて立ち上がることがある。窓の側は自分で取り直す）。
    if (e instanceof StartupError && e.code === "backend-timeout") {
      waitForBackend(Infinity)
        .then(() => {
          console.log("[startup] backend ready after timeout");
          afterBackendReady();
        })
        .catch(reportStartupFailure);
    }
  }
  createWindow(); // スプラッシュは createWindow の ready-to-show で閉じる

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

function stopBackend() {
  if (backendProc) {
    console.log("[backend] stopping");
    backendProc.kill();
    backendProc = null;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 終了の流れ（Exit メニュー・メイン窓の ×・トレイの［終了］・Cmd+Q）。順序と失敗時の動きは quitFlow.js。
// backend の「いま走っている処理」を聞き、あれば［終了しない／中止して終了］を出す。中止して終了なら、中止 → 全窓を閉じる →
// backend を穏当に止める（Spring の終了処理。Windows の kill() は強制終了で @PreDestroy が走らないので、HTTP の停止を使う）
// → 上限で強制終了 → アプリを終える。外部の backend（GRAPHY_BACKEND_EXTERNAL）は自分で起動したものではないので触らない。
// 上限は計測から導いた数値ではない: 中止の後始末 5 秒、窓の閉じ待ち 3 秒、backend の停止 15 秒（Spring の停止待ち 10 秒＋余裕）。
const QUIT_CANCEL_SETTLE_MS = 5000;
const QUIT_CLOSE_WINDOWS_MS = 3000;
const QUIT_BACKEND_STOP_MS = 15000;
const quitSleep = (ms) => new Promise((r) => setTimeout(r, ms));

function internalFetch(pathname, { method = "GET", timeoutMs = 3000 } = {}) {
  return fetch(`${API_BASE}${pathname}`, {
    method,
    headers: { Authorization: `Bearer ${MAIN_SECRET}` },
    signal: AbortSignal.timeout(timeoutMs),
  });
}

async function quitGetActivity() {
  // 自分で起動した backend が立ち上がっていなければ、走っている処理は無い
  if (EXTERNAL_BACKEND || !MAIN_SECRET || !backendProc || !backendHealthy) return { kind: "none" };
  try {
    const res = await internalFetch("/api/internal/activity");
    if (!res.ok) return { kind: "unknown", reason: `HTTP ${res.status}` };
    const body = await res.json();
    const items = Array.isArray(body && body.items) ? body.items : [];
    return items.length ? { kind: "items", items } : { kind: "none" };
  } catch (e) {
    return { kind: "unknown", reason: String((e && e.message) || e) };
  }
}

async function quitAsk({ items, unknown }) {
  const win = BrowserWindow.getFocusedWindow() || (mainWin && !mainWin.isDestroyed() && mainWin.isVisible() ? mainWin : null);
  const locale = String(app.getLocale() || "").startsWith("ja") ? "ja" : "en";
  const opts = buildQuitDialog({ items, unknown, locale });
  const r = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts);
  return r.response === 1 ? "quit" : "stay";
}

async function quitCancelAll() {
  const res = await internalFetch("/api/internal/cancel-all", { method: "POST", timeoutMs: 8000 });
  if (!res.ok) console.warn(`[quit] cancel-all が失敗しました（HTTP ${res.status}）`);
  // 中止の後始末（エクスポートの書きかけの削除など）が済むのを待つ。済まなくても上限で進む
  const end = Date.now() + QUIT_CANCEL_SETTLE_MS;
  while (Date.now() < end) {
    const a = await quitGetActivity();
    if (a.kind !== "items" || !a.items.some((i) => i.cancellable)) break;
    await quitSleep(300);
  }
}

async function quitCloseWindows() {
  const wins = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed());
  if (wins.length === 0) return;
  await Promise.race([
    Promise.all(wins.map((w) => new Promise((resolve) => { w.once("closed", resolve); w.close(); }))),
    quitSleep(QUIT_CLOSE_WINDOWS_MS),
  ]);
  await quitSleep(300); // 窓が閉じる間に送り出した保存（ROI・マスク）が、backend が生きているうちに届くのを待つ
}

async function quitStopBackend() {
  const proc = backendProc;
  if (!proc || EXTERNAL_BACKEND) return true;
  if (!backendHealthy) {
    // 起動の途中（まだ HTTP が立っていない）。穏当に止める口が無く、守るものも無いので、待たずに止める
    stopBackend();
    return true;
  }
  const exited = new Promise((resolve) => proc.once("exit", () => resolve(true)));
  try {
    await internalFetch("/api/internal/shutdown", { method: "POST" });
  } catch (e) {
    console.warn("[quit] shutdown の要求に失敗しました:", e && e.message);
  }
  const ok = await Promise.race([exited, quitSleep(QUIT_BACKEND_STOP_MS).then(() => false)]);
  if (!ok) {
    console.warn("[quit] backend が上限内に止まらないため強制終了します");
    stopBackend();
  }
  return ok;
}

const quitFlow = createQuitFlow({
  log: (msg, e) => console.warn(`[quit] ${msg}`, (e && e.message) || ""),
  getActivity: quitGetActivity,
  ask: quitAsk,
  approve: approveQuit,
  cancelAll: quitCancelAll,
  closeWindows: quitCloseWindows,
  stopBackend: quitStopBackend,
  quitApp: () => app.quit(),
});
ipcMain.handle("graphy:request-quit", () => {
  void quitFlow.request("menu");
  return { ok: true };
});
// Cmd+Q・OS からの終了など、利用者が決める終了。承認されていなければ止めて、確認の流れへ回す
app.on("before-quit", (event) => {
  if (quitGo()) return;
  event.preventDefault();
  void quitFlow.request("before-quit");
});


app.on("window-all-closed", () => {
  if (quitFlow.isRunning()) return; // 終了の流れが backend の停止とアプリの終了まで運ぶ
  // 常駐中は backend を止めない（隠れたメインの窓があるうちは、ここへは来ない。ビューアだけが残る場合などの保険）
  if (keepInTray() && !quitting) return;
  stopBackend();
  if (background.shouldQuitWhenAllClosed({ keepInTray: false, platform: process.platform })) app.quit();
});

// 確保した Colab のランタイムと、この PC で起動した Jupyter は閉じる前に止める
// （Colab は利用者の利用枠を使い続けない・Jupyter はカーネルが GPU メモリを握ったまま残らない）。
// どちらも非同期なので一度だけ終了を止め、並べて待つ（最大 10 秒。直列にすると終了が延びる）。
let releasedOnQuit = false;
let releasedLocalAi = false;
app.on("before-quit", (event) => {
  if (!quitGo()) return;
  const hasColab = !!colabRuntimes && colabRuntimes.endpoints().length > 0;
  const hasLocal = localJupyter.endpoint() !== null;
  if (releasedOnQuit || (!hasColab && !hasLocal)) return;
  event.preventDefault();
  releasedOnQuit = true;
  const jobs = [];
  if (hasColab) jobs.push(colabRuntimes.releaseAll());
  if (hasLocal) jobs.push(localJupyter.stop());
  Promise.race([Promise.allSettled(jobs), new Promise((r) => setTimeout(r, 10000))]).finally(() => app.quit());
});
app.on("before-quit", (event) => {
  if (!quitGo()) return;
  const ai = localLlm.get();
  if (releasedLocalAi || !ai || !ai.anyRunning()) return;
  event.preventDefault();
  releasedLocalAi = true;
  Promise.race([ai.stop().catch(() => undefined), new Promise((r) => setTimeout(r, 10000))]).finally(() => app.quit());
});
app.on("before-quit", () => {
  if (!quitGo()) return;
  localPython.cancel();
});
app.on("before-quit", () => {
  if (quitGo()) stopBackend();
});
process.on("exit", stopBackend);

/**
 * アプリを再起動する（設定の反映・DB フォルダの切り替え）。
 *
 * <p>開発用の起動（scripts/dev-desktop.sh）では `app.relaunch()` を使わない。新しい Electron がスクリプトの
 * 外で起動し、スクリプトは「アプリが終わった」と見て Vite を止めるので、画面が真っ白になる（2026-10-11）。
 * スクリプトが渡す GRAPHY_DEV_RELAUNCH_EXIT の終了コードで終え、Electron の起動し直しはスクリプトに任せる。
 */
// 標準入出力（0〜2）以外の引き継いだファイル記述子をすべて閉じてから、引数のコマンドに置き換わる。
const CLOSE_INHERITED_FDS_AND_EXEC =
  'for fd in $(ls /proc/$$/fd); do [ "$fd" -gt 2 ] && eval "exec $fd>&-" 2>/dev/null; done; exec "$@"';
const DEV_RELAUNCH_EXIT = app.isPackaged ? 0 : Number(process.env.GRAPHY_DEV_RELAUNCH_EXIT || 0);
let devRelaunchRequested = false;
function relaunchApp() {
  if (DEV_RELAUNCH_EXIT > 0) {
    devRelaunchRequested = true;
  } else if (process.env.APPIMAGE) {
    // AppImage の実行ファイル（process.execPath）は一時的なマウント先にあり、今のアプリが終わると
    // マウントの提供元も終わる。app.relaunch はそこから起動し直す（指定先を渡しても、起動し直す係が
    // 壊れていくマウント先から動くため効かなかった。2026-10-11 実測）。AppImage のファイル自体を
    // 別のプロセスとして起動し、新しいマウント先で動かす。
    // 引き継いだ管（AppImage の実行部分とつながったもの）は閉じてから起動する。閉じないと、前の
    // 実行部分が「アプリがまだ動いている」と見てマウントを片付けず、再起動のたびに残る（実測）。
    // 🔴 bash で行う。dash（多くの /bin/sh）は 2 桁の fd を `exec 23>&-` で閉じられず、シェルごと失敗する（実測）。
    //    bash が無ければ閉じずに起動する（前のマウントが残るだけで、再起動はできる）。
    const opts = { detached: true, stdio: "ignore", env: { ...process.env, GRAPHY_RELAUNCHED: "1" } };
    const args = process.argv.slice(1);
    if (fs.existsSync("/bin/bash")) {
      spawn("/bin/bash", ["-c", CLOSE_INHERITED_FDS_AND_EXEC, "bash", process.env.APPIMAGE, ...args], opts).unref();
    } else {
      spawn(process.env.APPIMAGE, args, opts).unref();
    }
  } else {
    process.env.GRAPHY_RELAUNCHED = "1"; // app.relaunch は今の環境変数を引き継ぐ
    app.relaunch();
  }
  approveQuit(); // main が決めた終了。確認なしで進める（従来どおり）
  app.quit();
}
// 描画に使う GPU の選択（設定＞描画環境）を、GPU プロセスが生まれる前（ready の前）に付ける。保存先は resolveDataDir()
// （開発では GRAPHY_DEV_DATA_DIR）。壊れていても起動は止めない（auto になる）。
//   Windows・macOS … Chromium のスイッチ（force_high_performance_gpu）。ここで付ければ足りる。
//   Linux … PRIME オフロードの環境変数。**GPU プロセスは起動直後に作られる zygote から生まれ、zygote の環境は main.js が動く前に
//     決まる**ので、ここで process.env に足しても効かない（実測 2026-10-21。--no-zygote なら効くが、サンドボックスを切ることになる）。
//     そのため環境変数が無い起動では、足してから 1 回だけ起動し直す（GRAPHY_RENDER_REEXEC で繰り返さない）。起動し直しは
//     app.relaunch が今の環境変数を引き継ぐ（実測）。開発起動（scripts/dev-desktop.sh）は起動し直せない（スクリプトが終了コードを
//     見て Vite を止める）ので、スクリプトが起動前に環境変数を足す（renderPrefsEnv.js）。付いていない開発起動は OS の既定のまま動く。
// 付けた環境変数は子プロセス（backend・Jupyter）にも引き継がれるが、描画（GL・Vulkan）にしか効かない。
function applyRenderPrefsAtStartup() {
  try {
    const dir = resolveDataDir();
    const decision = renderPrefs.decideStartup({
      prefs: renderPrefs.load(dir),
      state: renderPrefs.loadState(dir),
      platform: process.platform,
      nvidiaPresent: renderPrefs.nvidiaGpuCount() > 0,
      amdPresent: renderPrefs.amdGpuPresent(),
      continuing: process.env.GRAPHY_RENDER_REEXEC === "1",
    });
    renderGpuFallback = decision.fallback ? { kind: decision.fallback, reason: decision.reason || null } : null;
    if (decision.nextState !== "keep") renderPrefs.saveState(dir, decision.nextState);
    if (decision.fallback) console.warn(`[render-prefs] GPU を付けずに OS の既定で起動します（${decision.fallback}${decision.reason ? `: ${decision.reason}` : ""}）`);
    const plan = decision.plan;
    for (const s of plan.switches) app.commandLine.appendSwitch(s);
    const missing = Object.entries(plan.env).filter(([k, v]) => process.env[k] !== v);
    for (const [k, v] of missing) process.env[k] = v;
    renderPrefsApplied = { env: plan.env, switches: plan.switches };
    if (missing.length === 0) return;
    if (DEV_RELAUNCH_EXIT > 0 || process.env.GRAPHY_RENDER_REEXEC === "1") {
      // 効いていない起動。「高性能 GPU を使っている」と画面に出さない。確定待ちの印も残さない
      renderPrefsApplied = { env: {}, switches: plan.switches };
      renderPrefs.saveState(dir, null);
      console.warn("[render-prefs] 環境変数が起動前に付いていないため、この起動では高性能 GPU になりません（開発は make dev-desktop 経由で起動してください）");
      return;
    }
    process.env.GRAPHY_RENDER_REEXEC = "1";
    relaunchApp();
    app.exit(0);
  } catch (e) {
    console.error("[render-prefs] 適用できませんでした（OS の既定で起動します）:", e && e.message);
  }
}
if (!secondaryInstance) applyRenderPrefsAtStartup();
// GPU プロセスの異常が重なると Chromium は WebGL を再起動まで止める（3D Viewer を開き直しても戻らない）。止めさせない。
app.disableDomainBlockingFor3DAPIs();

// GPU を付けて起動したあとの見張り（フェイルセーフ）。軽い処理だけ行う（状態ファイルを書いて起動し直すだけ）。
//   - GPU プロセスが使えなくなったら、failed を書いて 1 回だけ OS の既定で起動し直す（起動し直した側は failed を見て付けない）
//   - 15 秒、GPU プロセスの異常が無ければ「確定」として trying を消す。正常終了でも消す（強制終了・フリーズでは残り、次の起動が未確定と判断する）
const RENDER_GPU_CONFIRM_MS = 15000;
let renderGpuFailureHandled = false;
const renderGpuIsHigh = () => Object.keys(renderPrefsApplied.env).length > 0 || renderPrefsApplied.switches.length > 0;
function clearRenderTrying() {
  try {
    const dir = resolveDataDir();
    const st = renderPrefs.loadState(dir);
    if (st && st.status === "trying") renderPrefs.saveState(dir, null);
  } catch {
    /* 消せなければ次の起動が未確定と見なして OS の既定で起動する（安全側） */
  }
}
app.on("child-process-gone", (_e, details) => {
  if (!details || details.type !== "GPU" || !renderPrefs.isGpuFailure(details.reason)) return;
  if (!renderGpuIsHigh() || renderGpuFailureHandled) return;
  renderGpuFailureHandled = true;
  console.warn(`[render-prefs] GPU プロセスが使えなくなりました（${details.reason}）。OS の既定で起動し直します`);
  try {
    renderPrefs.saveState(resolveDataDir(), { status: "failed", reason: details.reason });
  } catch {
    /* 書けなくても起動し直す。次の起動は trying の残りから未確定と判断する */
  }
  // app.relaunch は今の環境変数を引き継ぐので、付けた GPU の指定を外してから起動し直す
  for (const k of [...Object.keys(renderPrefs.LINUX_ENV), ...Object.keys(renderPrefs.LINUX_ENV_AMD), "GRAPHY_RENDER_REEXEC"]) delete process.env[k];
  relaunchApp();
});
// 描画プロセスが落ちたとき（V8 の OOM など）、白いまま残さず読み込み直す。Colab の GPU を確保していれば、解放するか尋ねる。
// 落ちても main は生きているので、Colab のランタイムは保持されたまま残る（放置すると次の実行が too-many-runtimes になる）。
const recovery = rendererRecovery.createRecovery();
const isAppRendererUrl = (url) => (DEV ? String(url).startsWith(DEV_URL) : String(url).includes("/renderer/index.html"));
app.on("web-contents-created", (_e, wc) => {
  wc.on("did-finish-load", () => recovery.onLoaded(wc.id));
  wc.once("destroyed", () => recovery.forget(wc.id));
  // 画面が「閉じる前に確認がいる」とき（確定していないマスクがある）。Electron は何も出さずに閉じるのを止めるので、ここで聞く
  wc.on("will-prevent-unload", (e) => {
    const win = BrowserWindow.fromWebContents(wc);
    const ja = String(app.getLocale() || "").startsWith("ja");
    const options = {
      type: "warning",
      buttons: ja ? ["戻る", "閉じて捨てる"] : ["Back", "Close and discard"],
      defaultId: 0,
      cancelId: 0,
      title: ja ? "確定していないマスクがあります" : "There is an unconfirmed mask",
      message: ja ? "確定していないマスクがあります" : "There is an unconfirmed mask",
      detail: ja ? "閉じると、仮のマスクと指定は消えます。" : "Closing discards the draft mask and the prompts.",
    };
    const choice = win ? dialog.showMessageBoxSync(win, options) : dialog.showMessageBoxSync(options);
    if (choice === 1) e.preventDefault(); // preventDefault＝閉じる
  });
});
app.on("render-process-gone", (_e, wc, details) => {
  const reason = details && details.reason;
  const url = (() => {
    try {
      return wc.getURL();
    } catch {
      return "";
    }
  })();
  if (quitting || !isAppRendererUrl(url)) return; // スプラッシュ・同意の窓などは対象外
  const { action } = recovery.onGone(wc.id, reason);
  if (action === "ignore") return;
  console.warn(`[renderer-recovery] 描画プロセスが落ちました（${reason}, exitCode=${details && details.exitCode}）: ${url} → ${action}`);
  const win = BrowserWindow.fromWebContents(wc);
  if (!win || win.isDestroyed()) return;
  if (action === "reload") {
    try {
      wc.reload();
    } catch (err) {
      console.warn("[renderer-recovery] 読み込み直せませんでした:", err && err.message);
    }
  }
  const colab = !!colabRuntimes && colabRuntimes.endpoints().length > 0;
  const d = rendererRecovery.describe({ giveup: action === "giveup", colab });
  dialog
    .showMessageBox(win, { type: "warning", buttons: d.buttons, defaultId: 0, cancelId: 0, title: "表示が異常終了しました", message: d.message, detail: d.detail })
    .then(async (r) => {
      if (r.response === d.releaseIndex && colabRuntimes && (await confirmColabRelease(heldColabIds(), win))) {
        await colabRuntimes.releaseAll();
      }
    })
    .catch((err) => console.warn("[renderer-recovery] 案内の表示に失敗:", err && err.message));
});
app.whenReady().then(() => {
  if (secondaryInstance || !renderGpuIsHigh()) return;
  setTimeout(() => {
    if (!renderGpuFailureHandled) clearRenderTrying();
  }, RENDER_GPU_CONFIRM_MS).unref();
});
app.on("before-quit", () => {
  if (quitGo() && !renderGpuFailureHandled) clearRenderTrying();
});

// before-quit の後始末（Colab の解放・backend の停止）が済んだあとに、終了コードを付けて終える
app.on("will-quit", (event) => {
  if (!devRelaunchRequested) return;
  event.preventDefault();
  stopBackend();
  app.exit(DEV_RELAUNCH_EXIT);
});

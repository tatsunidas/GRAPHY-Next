// AI への送信の確認と、API キーなしの院内サーバーの承認を聞く窓（main が描く）。
//
// プラグインは画面側と同じ realm に入るので、画面側で描く確認は迂回・偽装できる。この窓は専用の preload と
// 別の webContents を持ち、決定はこの窓からだけ受け付ける（computeConsent.js と同じ作り）。
// 同時に開くのは 1 つ（後から来た分は順番を待つ）。時間切れは取り消し扱い。

const { BrowserWindow, ipcMain } = require("electron");
const path = require("node:path");

const TIMEOUT_MS = 4.5 * 60 * 1000;

const STRINGS = {
  ja: {
    sendTitle: "外部 AI への送信の確認",
    headDisplay: "表示中の画像を、外部の AI へ送ります",
    headOther: "画像を、外部の AI へ送ります",
    headPlugin: "プラグイン「{plugin}」（自己申告）が、画像を外部の AI へ送ろうとしています",
    destination: "送信先",
    model: "モデル",
    instruction: "指示",
    origin: "画像の出所",
    origins: {
      display: "2D ビューアの表示中の画像",
      paste: "貼り付けた画像",
      file: "ファイルから添付した画像",
      video: "添付した動画のコマ",
      plugin: "プラグインが作った画像",
      generated: "AI が生成した画像",
      reportKeyImage: "レポートのキー画像",
      unknown: "出所が分からない画像",
    },
    count: "（{n} 枚）",
    plaintext: "⚠ 暗号化されない http で、院内 LAN をそのまま流れます。",
    notePainted: "塗った後の、実際に送る画像です。塗った範囲の外に氏名・ID などの文字が残っていないか確認してください。クリックすると原寸で開きます。",
    noteLook: "送る前に、画像に患者の氏名・ID などが写っていないか見てください。クリックすると原寸で開きます。",
    noMask: "⚠ マスクが無いので、画像内の文字はそのまま送られます。",
    noMaskHow: "塗ってから送るには: ［取り消す］を押し、文字の所を閉じた ROI で囲んで、［匿名化］の「焼き込みマスク」に登録します。",
    notApplied: "⚠ 登録したマスクを、この画像には塗れませんでした。画像内の文字はそのまま送られます。",
    burnedInTag: "この画像のタグには「画素に文字が焼き込まれている」と記録されています。",
    burnedInUnknown: "元の画像を読めないため、焼き込み文字の記録の有無を確かめられませんでした。",
    strip: "付帯情報（画像に埋め込まれた情報）は落として送ります。",
    cancel: "取り消す",
    send: "送る",
    keylessTitle: "院内のサーバーの承認",
    keylessHead: "API キーなしで、この宛先へ送ることを許可しますか",
    label: "表示名",
    endpoint: "接続先",
    keylessWarn: "この宛先は相手を確かめません（API キーなし）。宛先を間違えると、認証の無い別のサーバーへ画像や指示が届きます。",
    allow: "この宛先を許可する",
  },
  en: {
    sendTitle: "Confirm sending to an external AI",
    headDisplay: "The displayed image will be sent to an external AI",
    headOther: "Images will be sent to an external AI",
    headPlugin: "The plugin \"{plugin}\" (self-reported) wants to send images to an external AI",
    destination: "Destination",
    model: "Model",
    instruction: "Instruction",
    origin: "Image source",
    origins: {
      display: "Image displayed in the 2D viewer",
      paste: "Pasted image",
      file: "Image attached from a file",
      video: "Attached video frames",
      plugin: "Image made by the plugin",
      generated: "AI-generated image",
      reportKeyImage: "Report key images",
      unknown: "Image of unknown source",
    },
    count: " ({n})",
    plaintext: "⚠ Sent over unencrypted http across the hospital LAN.",
    notePainted: "This is the painted image that will actually be sent. Check that no name, ID or other text remains outside the painted area. Click to view at full size.",
    noteLook: "Before sending, check that no patient name, ID or other text is visible. Click to view at full size.",
    noMask: "⚠ There is no mask, so any text in the image is sent as it is.",
    noMaskHow: "To paint it first: press Cancel, draw a closed ROI around the text, and register it under \"burn-in mask\" in Anonymize.",
    notApplied: "⚠ The registered mask could not be applied to this image. Any text in the image is sent as it is.",
    burnedInTag: "The tags of this image say that text is burned into the pixels.",
    burnedInUnknown: "The source images could not be read, so it is unknown whether their tags record burned-in text.",
    strip: "Metadata embedded in the images is removed before sending.",
    cancel: "Cancel",
    send: "Send",
    keylessTitle: "Approve an in-house server",
    keylessHead: "Allow sending to this destination without an API key?",
    label: "Name",
    endpoint: "Endpoint",
    keylessWarn: "This destination is not verified (no API key). If the address is wrong, images and instructions reach another server without authentication.",
    allow: "Allow this destination",
  },
};

/** 開いている窓（webContents.id → {payload, finish}）。 */
const open = new Map();
let tail = Promise.resolve();

ipcMain.on("ai-consent:ready", (e) => {
  const entry = open.get(e.sender.id);
  if (entry) e.sender.send("ai-consent:show", entry.payload);
});
ipcMain.on("ai-consent:decide", (e, approve) => {
  // この窓以外からの決定は受け付けない
  const entry = open.get(e.sender.id);
  if (entry) entry.finish(approve === true);
});

function show(parent, payload, title, size) {
  return new Promise((resolve) => {
    const usable = parent && !parent.isDestroyed() ? parent : undefined;
    const win = new BrowserWindow({
      parent: usable,
      modal: !!usable,
      ...size,
      title,
      show: false,
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, "aiConsent-preload.js"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
      },
    });
    const id = win.webContents.id;
    let done = false;
    const timer = setTimeout(() => finish(false), TIMEOUT_MS);
    function finish(approve) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      open.delete(id);
      if (!win.isDestroyed()) win.destroy();
      resolve(approve);
    }
    open.set(id, { finish, payload });
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (ev) => ev.preventDefault());
    win.on("closed", () => finish(false));
    win.once("ready-to-show", () => win.show());
    win.loadFile(path.join(__dirname, "aiConsent.html"));
  });
}

function queued(run) {
  const next = tail.then(run, run);
  tail = next.catch(() => {});
  return next;
}

/** 画像の送信の確認。@returns Promise<boolean> */
function askSend(parent, info, locale) {
  const strings = STRINGS[locale] || STRINGS.ja;
  return queued(() => show(parent(), { mode: "send", info, strings }, strings.sendTitle, { width: 820, height: 760, minWidth: 560, minHeight: 520 }));
}

/** API キーなしの宛先の承認。@returns Promise<boolean> */
function askKeyless(parent, info, locale) {
  const strings = STRINGS[locale] || STRINGS.ja;
  return queued(() => show(parent(), { mode: "keyless", info, strings }, strings.keylessTitle, { width: 620, height: 400, minWidth: 480, minHeight: 340 }));
}

module.exports = { askSend, askKeyless, STRINGS };

// `node --test`。同意の窓がどう決まったか（ボタン・時間切れ・閉じた）と、表示していた時間。
const test = require("node:test");
const assert = require("node:assert");
const Module = require("node:module");
const { EventEmitter } = require("node:events");

const ipc = new EventEmitter();
let windows = [];
class FakeWindow extends EventEmitter {
  constructor() {
    super();
    this.webContents = Object.assign(new EventEmitter(), { id: windows.push(this), setWindowOpenHandler() {} });
  }
  loadFile() {}
  show() {}
  isDestroyed() { return !!this.destroyed; }
  destroy() { this.destroyed = true; this.emit("closed"); }
  close() { this.destroy(); }
}
const realLoad = Module._load;
Module._load = (request, ...rest) => (request === "electron" ? { BrowserWindow: FakeWindow, ipcMain: ipc } : realLoad(request, ...rest));
const consent = require("./computeConsent");
Module._load = realLoad;

function open(t) {
  windows = [];
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const result = consent.ask(null, {}, "ja");
  return { result, win: windows[0] };
}

test("ボタン: 経路 button と、表示してから決めるまでの時間", async (t) => {
  const { result, win } = open(t);
  t.mock.timers.tick(400); // 表示の前の時間は数えない
  win.emit("ready-to-show");
  t.mock.timers.tick(1500);
  ipc.emit("compute-consent:decide", { sender: win.webContents }, true);
  assert.deepStrictEqual(await result, { approve: true, via: "button", shownMs: 1500 });
});

test("時間切れは timeout（取り消し）", async (t) => {
  const { result, win } = open(t);
  win.emit("ready-to-show");
  t.mock.timers.tick(4.5 * 60 * 1000);
  assert.deepStrictEqual(await result, { approve: false, via: "timeout", shownMs: 270000 });
});

test("窓を閉じたら closed。表示していなければ時間は null（0 で埋めない）", async (t) => {
  const { result, win } = open(t);
  win.close();
  assert.deepStrictEqual(await result, { approve: false, via: "closed", shownMs: null });
});

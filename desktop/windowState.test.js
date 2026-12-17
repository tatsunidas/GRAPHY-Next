// keeper 層の試験。electron を偽物に差し替えて素の Node で回す（`node --test`）。
const test = require("node:test");
const assert = require("node:assert");
const Module = require("node:module");
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wstate-"));
const QHD = { x: 0, y: 0, width: 2560, height: 1295 };
const fakeScreen = {
  getAllDisplays: () => [{ id: 1, workArea: QHD }],
  getDisplayMatching: () => ({ id: 1, workArea: QHD }),
  on() {},
};
const origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === "electron") return { app: { isPackaged: false, getPath: () => tmp }, screen: fakeScreen };
  return origLoad.call(this, request, ...rest);
};
const { createWindowStateKeeper, guardAutoMaximize } = require("./windowState");

function seed(windows) {
  fs.writeFileSync(path.join(tmp, "window-state.dev.json"), JSON.stringify({ version: 1, windows }));
}
const FULL = { x: 0, y: 0, width: 2560, height: 1295, isMaximized: true, isFullScreen: false };
const COMPACT = { minWidth: 360, minHeight: 420, anchorWorkArea: QHD };

// keeper は保存を 1 度だけ読むので、状態ごとに読み直させる
function fresh() {
  delete require.cache[require.resolve("./windowState")];
  return require("./windowState");
}

test("compact: 最大化・いっぱいの保存でも最大化せず、既定の大きさで右端寄せに開く", () => {
  seed({ assistant: FULL });
  const k = fresh().createWindowStateKeeper("assistant", { width: 520, height: 780, rememberMaximize: false, compact: COMPACT });
  assert.strictEqual(k.isMaximized, false);
  assert.strictEqual(k.isFullScreen, false);
  assert.deepStrictEqual(k.initialBounds, { x: 2560 - 520 - 16, y: 16, width: 520, height: 780 });
  assert.strictEqual(k.guardAutoMaximize, true);
  assert.deepStrictEqual(k.windowOptions, { minWidth: 360, minHeight: 420, movable: true, resizable: true, minimizable: true });
});

test("compact: 保存が無い初回も右端寄せ", () => {
  seed({});
  const k = fresh().createWindowStateKeeper("assistant", { width: 520, height: 780, rememberMaximize: false, compact: COMPACT });
  assert.deepStrictEqual(k.initialBounds, { x: 2560 - 520 - 16, y: 16, width: 520, height: 780 });
});

test("他の窓（compact なし）は従来どおり: 最大化もいっぱいの大きさも復元し、追加の窓オプションも付かない", () => {
  seed({ glam: FULL });
  const k = fresh().createWindowStateKeeper("glam", { width: 1250, height: 900 });
  assert.strictEqual(k.isMaximized, true);
  assert.deepStrictEqual(k.initialBounds, { x: 0, y: 0, width: 2560, height: 1295 });
  assert.strictEqual(k.guardAutoMaximize, false);
  assert.deepStrictEqual(k.windowOptions, {});
});

test("guardAutoMaximize: 期間内の最大化だけ元に戻し、期間後は妨げない", async () => {
  const handlers = {};
  let unmax = 0;
  const win = {
    on: (e, f) => { handlers[e] = f; },
    once() {},
    removeListener: (e) => { delete handlers[e]; },
    isDestroyed: () => false,
    unmaximize: () => { unmax++; },
  };
  guardAutoMaximize(win, 50);
  handlers.maximize();
  assert.strictEqual(unmax, 1, "期間内は戻す");
  await new Promise((r) => setTimeout(r, 120));
  assert.strictEqual(handlers.maximize, undefined, "期間後はリスナが外れる（利用者の最大化を妨げない）");
});

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

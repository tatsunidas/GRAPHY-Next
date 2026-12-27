// `node --test`。長いパスの検知（Windows の 260 文字）。
const test = require("node:test");
const assert = require("node:assert");
const lp = require("./longPaths");

test("最長のパスは フォルダ＋区切り 3＋UID 64×3＋.dcm", () => {
  assert.strictEqual(lp.maxStoredPathLength("C:\\db"), 5 + 199);
});

test("Windows で 260 に届くフォルダだけ危険と判定する（境界の前後）", () => {
  const edge = "C".repeat(260 - lp.MAX_RELATIVE); // ちょうど 260
  assert.strictEqual(lp.longPathRisk(edge, "win32"), true);
  assert.strictEqual(lp.longPathRisk(edge.slice(1), "win32"), false);
  assert.strictEqual(lp.longPathRisk("C:\\db", "win32"), false);
});

test("Windows 以外は、長くても危険と判定しない", () => {
  assert.strictEqual(lp.longPathRisk("x".repeat(300), "linux"), false);
  assert.strictEqual(lp.longPathRisk("x".repeat(300), "darwin"), false);
});

test("reg query の出力から LongPathsEnabled を読む（有効・無効・無い）", () => {
  const out = (v) => `\r\nHKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\FileSystem\r\n    LongPathsEnabled    REG_DWORD    ${v}\r\n\r\n`;
  assert.strictEqual(lp.parseLongPathsEnabled(out("0x1")), true);
  assert.strictEqual(lp.parseLongPathsEnabled(out("0x0")), false);
  assert.strictEqual(lp.parseLongPathsEnabled("エラー: 指定されたレジストリ キーまたは値が見つかりませんでした。"), null);
});

test("読めないときは null（無効と決めつけない）。Windows 以外は問い合わせない", () => {
  assert.strictEqual(lp.longPathsEnabled("win32", () => { throw new Error("denied"); }), null);
  let called = false;
  assert.strictEqual(lp.longPathsEnabled("linux", () => { called = true; return ""; }), null);
  assert.strictEqual(called, false);
});

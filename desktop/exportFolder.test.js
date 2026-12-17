const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const ef = require("./exportFolder");

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "expfold-"));
}
const B = "GRAPHY_CT_S3";
const bytes = (n = 4) => new Uint8Array(n).fill(7);

test("baseName: 許す形と拒否", () => {
  for (const ok of ["GRAPHY_CT_S3", "GRAPHY_MR_S12-4"]) assert.ok(ef.isValidBaseName(ok), ok);
  for (const bad of ["", "..", "../x", "GRAPHY_CT_S3/x", "GRAPHY_CT_S3\\x", "/abs", "GRAPHY_CT_S", "graphy_CT_S3", "GRAPHY_CT_S3 ", "GRAPHY_" + "A".repeat(17) + "_S1", null, 5])
    assert.ok(!ef.isValidBaseName(bad), String(bad));
});

test("begin: 不正な baseName は何も作らない", () => {
  const root = tmp();
  const m = ef.create();
  assert.deepStrictEqual(m.begin({ parentDir: root, baseName: "../evil", owner: 1 }), { ok: false, reason: "invalid-name" });
  assert.deepStrictEqual(fs.readdirSync(root), []);
});

test("begin: 同名は (2) (3) と採番し、既存は無傷", () => {
  const root = tmp();
  const m = ef.create();
  const a = m.begin({ parentDir: root, baseName: B, owner: 1 });
  const b = m.begin({ parentDir: root, baseName: B, owner: 1 });
  const c = m.begin({ parentDir: root, baseName: B, owner: 1 });
  assert.deepStrictEqual([a, b, c].map((x) => path.basename(x.displayPath)), [B, `${B} (2)`, `${B} (3)`]);
  assert.notStrictEqual(a.token, b.token);
  assert.match(a.token, /^[0-9a-f]{48}$/);
});

test("begin: 相対パスの親は拒否", () => {
  const m = ef.create();
  assert.strictEqual(m.begin({ parentDir: "rel", baseName: B, owner: 1 }).ok, false);
});

test("write: 不正な名前を拒否（.. 区切り 絶対パス 空 長すぎ 拡張子違い 大文字拡張子）", () => {
  const root = tmp();
  const m = ef.create();
  const { token, displayPath } = m.begin({ parentDir: root, baseName: B, owner: 1 });
  const bad = ["", "..", "../a.png", "a/b.png", "a\\b.png", "/etc/x.png", "C:\\x.png", "a.PNG", "a.DCM", "a.dicom", "a.dcm.exe", "a.txt", "a.png.exe", "a", ".png", "a b.png", "a.png ", "a\0.png", "x".repeat(81) + ".png", "a.jpeg"];
  for (const name of bad) assert.deepStrictEqual(m.write({ token, name, bytes: bytes() }), { ok: false, reason: "invalid-name" }, JSON.stringify(name));
  assert.deepStrictEqual(fs.readdirSync(displayPath), []);
  assert.deepStrictEqual(m.write({ token, name: "x".repeat(80) + ".tif", bytes: bytes() }), { ok: true });
  assert.deepStrictEqual(m.write({ token, name: "GRAPHY_CT_S3_I0007.dcm", bytes: bytes() }), { ok: true });
});

test("write: 未知・非文字列トークンを拒否", () => {
  const m = ef.create();
  for (const token of ["nope", "", undefined, null, 5, {}]) assert.deepStrictEqual(m.write({ token, name: "a.png", bytes: bytes() }), { ok: false, reason: "invalid-token" });
});

test("write: 上書きしない（同じ名前・大文字小文字違い・既存ファイル）", () => {
  const root = tmp();
  const m = ef.create();
  const { token, displayPath } = m.begin({ parentDir: root, baseName: B, owner: 1 });
  assert.strictEqual(m.write({ token, name: "Aa.png", bytes: bytes() }).ok, true);
  assert.deepStrictEqual(m.write({ token, name: "Aa.png", bytes: new Uint8Array([1]) }), { ok: false, reason: "exists" });
  assert.deepStrictEqual(m.write({ token, name: "aa.png", bytes: new Uint8Array([1]) }), { ok: false, reason: "exists" });
  assert.deepStrictEqual(fs.readdirSync(displayPath), ["Aa.png"]);
  assert.strictEqual(fs.readFileSync(path.join(displayPath, "Aa.png")).length, 4);
  // 外から置かれたファイルも上書きせず、自分のものとして記録しない（abort で消さない）
  fs.writeFileSync(path.join(displayPath, "other.png"), "keep");
  assert.deepStrictEqual(m.write({ token, name: "other.png", bytes: bytes() }), { ok: false, reason: "exists" });
  m.end({ token, action: "abort" });
  assert.strictEqual(fs.readFileSync(path.join(displayPath, "other.png"), "utf8"), "keep");
});

test("write: 1 ファイルの上限（256MiB）", () => {
  const root = tmp();
  const m = ef.create();
  const { token, displayPath } = m.begin({ parentDir: root, baseName: B, owner: 1 });
  const fake = { byteLength: ef.MAX_FILE_BYTES + 1 };
  assert.deepStrictEqual(m.write({ token, name: "big.tif", bytes: fake }), { ok: false, reason: "too-large" });
  assert.deepStrictEqual(fs.readdirSync(displayPath), []);
  assert.strictEqual(m.write({ token, name: "ok.tif", bytes: bytes() }).ok, true);
});

test("write: 20000 件の上限", () => {
  const root = tmp();
  const m = ef.create();
  const { token } = m.begin({ parentDir: root, baseName: B, owner: 1 });
  for (let i = 0; i < ef.MAX_FILES; i++) assert.strictEqual(m.write({ token, name: `f${i}.png`, bytes: new Uint8Array(1) }).ok, true);
  assert.deepStrictEqual(m.write({ token, name: "last.png", bytes: bytes() }), { ok: false, reason: "too-many" });
  assert.deepStrictEqual(m.end({ token, action: "commit" }), { ok: true, written: ef.MAX_FILES, removed: 0 });
});

test("write: bytes が無い・不正", () => {
  const root = tmp();
  const m = ef.create();
  const { token } = m.begin({ parentDir: root, baseName: B, owner: 1 });
  assert.strictEqual(m.write({ token, name: "a.png", bytes: undefined }).ok, false);
});

test("end commit: 書いたものは残り、トークンは使えなくなる", () => {
  const root = tmp();
  const m = ef.create();
  const { token, displayPath } = m.begin({ parentDir: root, baseName: B, owner: 1 });
  m.write({ token, name: "a.png", bytes: bytes() });
  m.write({ token, name: "b.tif", bytes: bytes() });
  assert.deepStrictEqual(m.end({ token, action: "commit" }), { ok: true, written: 2, removed: 0 });
  assert.deepStrictEqual(fs.readdirSync(displayPath).sort(), ["a.png", "b.tif"]);
  assert.strictEqual(m.write({ token, name: "c.png", bytes: bytes() }).reason, "invalid-token");
  assert.strictEqual(m.end({ token, action: "abort" }).ok, false);
});

test("end abort: 自分が書いたファイルだけ消え、空なら子フォルダも消える。出力先の別ファイルは無傷", () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, "mine.txt"), "keep-root");
  const m = ef.create();
  const { token, displayPath } = m.begin({ parentDir: root, baseName: B, owner: 1 });
  m.write({ token, name: "a.png", bytes: bytes() });
  m.write({ token, name: "b.png", bytes: bytes() });
  assert.deepStrictEqual(m.end({ token, action: "abort" }), { ok: true, written: 2, removed: 2 });
  assert.ok(!fs.existsSync(displayPath));
  assert.strictEqual(fs.readFileSync(path.join(root, "mine.txt"), "utf8"), "keep-root");
});

test("end abort: 子フォルダに他のファイルがあれば、それは消さず子フォルダも残す", () => {
  const root = tmp();
  const m = ef.create();
  const { token, displayPath } = m.begin({ parentDir: root, baseName: B, owner: 1 });
  m.write({ token, name: "a.png", bytes: bytes() });
  fs.writeFileSync(path.join(displayPath, "foreign.png"), "x");
  assert.deepStrictEqual(m.end({ token, action: "abort" }), { ok: true, written: 1, removed: 1 });
  assert.deepStrictEqual(fs.readdirSync(displayPath), ["foreign.png"]);
});

test("end: 別トークンのファイルには触らない", () => {
  const root = tmp();
  const m = ef.create();
  const a = m.begin({ parentDir: root, baseName: B, owner: 1 });
  const b = m.begin({ parentDir: root, baseName: B, owner: 1 });
  m.write({ token: a.token, name: "a.png", bytes: bytes() });
  m.write({ token: b.token, name: "b.png", bytes: bytes() });
  m.end({ token: a.token, action: "abort" });
  assert.ok(fs.existsSync(path.join(b.displayPath, "b.png")));
  assert.ok(!fs.existsSync(a.displayPath));
});

test("abortOwner: 閉じた窓のトークンだけ中止され、他の窓は残る", () => {
  const root = tmp();
  const m = ef.create();
  const a = m.begin({ parentDir: root, baseName: B, owner: 1 });
  const b = m.begin({ parentDir: root, baseName: B, owner: 2 });
  m.write({ token: a.token, name: "a.png", bytes: bytes() });
  m.write({ token: b.token, name: "b.png", bytes: bytes() });
  assert.strictEqual(m.abortOwner(1), 1);
  assert.ok(!fs.existsSync(a.displayPath));
  assert.ok(fs.existsSync(path.join(b.displayPath, "b.png")));
  assert.strictEqual(m.openCount(), 1);
  assert.strictEqual(m.write({ token: a.token, name: "z.png", bytes: bytes() }).reason, "invalid-token");
});

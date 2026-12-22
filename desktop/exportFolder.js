// 画像のシリーズ書き出し用「フォルダへ 1 枚ずつ書く」の純ロジック。
// 利用者が選んだ場所の下に新しい子フォルダを 1 つ作り、その中にだけ、検査済みの名前で、上書きせずに書く。
// 中止（abort）で消すのは「そのトークンで自分が書いたファイル」だけ（子フォルダの中に他のものがあっても触らない）。
const nodeFs = require("fs");
const nodePath = require("path");
const nodeCrypto = require("crypto");

const BASE_NAME_RE = /^GRAPHY_[A-Za-z0-9]{1,16}_S[A-Za-z0-9-]{1,16}$/;
const FILE_NAME_RE = /^[A-Za-z0-9_-]{1,80}\.(png|jpg|tif|dcm)$/;
const MAX_FILE_BYTES = 256 * 1024 * 1024;
const MAX_FILES = 20000;

function isValidBaseName(name) {
  return typeof name === "string" && BASE_NAME_RE.test(name);
}
function isValidFileName(name) {
  return typeof name === "string" && FILE_NAME_RE.test(name);
}

function create({ fs = nodeFs, path = nodePath, crypto = nodeCrypto } = {}) {
  /** token -> { dir, owner, names:Set(小文字), files:string[](実際に書いた名前) } */
  const sessions = new Map();

  /** parentDir の下に baseName（同名は " (2)" …）の新規フォルダを作る。mkdir は既存なら失敗するので競合しない。 */
  function begin({ parentDir, baseName, owner }) {
    if (!isValidBaseName(baseName)) return { ok: false, reason: "invalid-name" };
    if (typeof parentDir !== "string" || !path.isAbsolute(parentDir)) return { ok: false, reason: "create-failed" };
    for (let i = 1; i < 1000; i++) {
      const dir = path.join(path.resolve(parentDir), i === 1 ? baseName : `${baseName} (${i})`);
      try {
        fs.mkdirSync(dir);
      } catch (err) {
        if (err && err.code === "EEXIST") continue;
        return { ok: false, reason: "create-failed" };
      }
      const token = crypto.randomBytes(24).toString("hex");
      sessions.set(token, { dir, owner, names: new Set(), files: [] });
      return { ok: true, token, displayPath: dir };
    }
    return { ok: false, reason: "create-failed" };
  }

  function write({ token, name, bytes }) {
    const s = typeof token === "string" ? sessions.get(token) : undefined;
    if (!s) return { ok: false, reason: "invalid-token" };
    if (!isValidFileName(name)) return { ok: false, reason: "invalid-name" };
    if (!bytes || typeof bytes.byteLength !== "number") return { ok: false, reason: "write-failed" };
    if (bytes.byteLength > MAX_FILE_BYTES) return { ok: false, reason: "too-large" };
    if (s.files.length >= MAX_FILES) return { ok: false, reason: "too-many" };
    // 大文字小文字を区別しないファイルシステムでの衝突も、ここで先に弾く
    if (s.names.has(name.toLowerCase())) return { ok: false, reason: "exists" };
    const target = path.join(s.dir, name);
    // 書き始める前に記録する（途中で失敗した断片も abort で消せるように）
    s.names.add(name.toLowerCase());
    s.files.push(name);
    try {
      fs.writeFileSync(target, Buffer.from(bytes), { flag: "wx" });
      return { ok: true };
    } catch (err) {
      if (err && err.code === "EEXIST") {
        // 他者のファイルなので、自分が書いたものとして記録しない
        s.files.pop();
        s.names.delete(name.toLowerCase());
        return { ok: false, reason: "exists" };
      }
      return { ok: false, reason: "write-failed" };
    }
  }

  function end({ token, action }) {
    const s = typeof token === "string" ? sessions.get(token) : undefined;
    if (!s) return { ok: false, written: 0, removed: 0 };
    sessions.delete(token);
    const written = s.files.length;
    if (action !== "abort") return { ok: true, written, removed: 0 };
    let removed = 0;
    for (const name of s.files) {
      try {
        fs.unlinkSync(path.join(s.dir, name));
        removed++;
      } catch {
        /* 書けていなかった断片など */
      }
    }
    try {
      fs.rmdirSync(s.dir); // 空のときだけ消える（他のファイルがあれば失敗して残る）
    } catch {
      /* 空でない */
    }
    return { ok: true, written, removed };
  }

  /** ウィンドウを閉じたら、その窓の未終了トークンを abort 扱いにする。 */
  function abortOwner(owner) {
    let n = 0;
    for (const [token, s] of [...sessions]) {
      if (s.owner === owner) {
        end({ token, action: "abort" });
        n++;
      }
    }
    return n;
  }

  return { begin, write, end, abortOwner, openCount: () => sessions.size };
}

module.exports = { create, isValidBaseName, isValidFileName, MAX_FILE_BYTES, MAX_FILES };

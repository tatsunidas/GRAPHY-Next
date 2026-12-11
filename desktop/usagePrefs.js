// 使用回数の記録の設定（userData/usage.json）。electron に依存しない純モジュール。
// 既定はオフ。壊れていたら・読めなければオフに戻し、理由を返す。
const fs = require("node:fs");
const path = require("node:path");

function createUsagePrefs({ file }) {
  function read() {
    let text;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch (e) {
      return { enabled: false, error: e && e.code === "ENOENT" ? null : "unreadable" };
    }
    try {
      const j = JSON.parse(text);
      if (typeof j.enabled !== "boolean") return { enabled: false, error: "corrupt" };
      return { enabled: j.enabled, error: null };
    } catch {
      return { enabled: false, error: "corrupt" };
    }
  }

  return {
    get: () => ({ enabled: read().enabled }),
    readError: () => read().error,
    set(patch) {
      if (!patch || typeof patch !== "object" || typeof patch.enabled !== "boolean" || Object.keys(patch).length !== 1) throw new TypeError("patch");
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ enabled: patch.enabled }), "utf8");
    },
  };
}

module.exports = { createUsagePrefs };

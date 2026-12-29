// API キーを使わない院内サーバーの宛先の承認。宛先（scheme＋host＋port）ごとに 1 回、本体の窓で承認したものだけを残す。
// 🔴 承認を足せるのは main の承認窓の後だけ（画面側・プラグインから書く口は無い）。`electron` を import しない。
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const FILE_NAME = "ai-keyless-approved.json";

function createApprovalStore({ dir, now = Date.now }) {
  const file = path.join(dir, FILE_NAME);

  function read() {
    try {
      const j = JSON.parse(fs.readFileSync(file, "utf8"));
      return Array.isArray(j.approved) ? j.approved.filter((a) => a && typeof a.endpoint === "string") : [];
    } catch {
      return []; // 無い・壊れている → 未承認（送らない側に倒す）
    }
  }
  function write(list) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ approved: list }, null, 2), { encoding: "utf8", mode: 0o600 });
  }

  return {
    isApproved: (endpoint) => read().some((a) => a.endpoint === endpoint),
    approve(endpoint) {
      const list = read().filter((a) => a.endpoint !== endpoint);
      list.push({ endpoint, at: new Date(now()).toISOString() });
      write(list);
    },
    /** 使われなくなった宛先の承認を消す（消してから作り直した宛先は、もう一度聞く）。 */
    prune(endpoints) {
      const keep = new Set(endpoints);
      const list = read();
      const next = list.filter((a) => keep.has(a.endpoint));
      if (next.length !== list.length) write(next);
    },
  };
}

module.exports = { createApprovalStore, FILE_NAME };

// 同意画面の「送るデータ」の行の組み立て（純関数）。画面（computeConsent-view.js）と単体テストの両方が使う。
// 対話の 1 回（detail.items が無い）は今までと同じ平らな行。一括（組あり）は組ごとにまとめ、合計も出す。
(function (root) {
  function buildRows(detail) {
    const batch = Array.isArray(detail.items);
    if (!batch) {
      return {
        batch: false,
        itemCount: 1,
        datasetCount: detail.datasets.length,
        totalBytes: detail.datasets.reduce((a, d) => a + d.bytes, 0),
        rows: detail.datasets.map((d) => ({ key: null, noInput: false, d })),
        refused: [],
      };
    }
    const rows = [];
    for (const it of detail.items) {
      if (it.datasets.length === 0) {
        rows.push({ key: it.key, noInput: true, d: null });
        continue;
      }
      it.datasets.forEach((d, i) => rows.push({ key: i === 0 ? it.key : "", noInput: false, d }));
    }
    return {
      batch: true,
      itemCount: detail.items.length,
      datasetCount: detail.datasets.length,
      totalBytes: detail.datasets.reduce((a, d) => a + d.bytes, 0),
      rows,
      refused: (detail.refused || []).map((r) => ({ key: r.key, reason: r.reason })),
    };
  }

  /**
   * 再実行の注記（同意画面の警告の枠に出す）。再実行でなければ null。版の欄が空なら「不明」（空のまま出さない・0 で埋めない）。
   * {@code changed} は版かパッケージが記録と違うとき（記録のコードで走る旨を添える）。
   */
  function rerunNotice(detail) {
    const r = detail && detail.rerun;
    if (!r) return null;
    return {
      attempt: r.attempt,
      recorded: r.recordedVersion ? r.recordedVersion : null,
      current: r.currentVersion ? r.currentVersion : null,
      changed: r.changed === "true",
    };
  }

  /**
   * 「モデル」の行。常に出す（申告が無ければそう書く）。申告と台帳の状態を見せるだけで、申告どおりかは分からない。
   * 返すのは {@code {text, warn}}。
   */
  function modelLine(detail, s) {
    const m = detail && detail.model;
    if (!m) return { text: s.modelNone, warn: false };
    const status = s.modelStatus[m.status] || s.modelStatus.UNCONFIRMED;
    return {
      text: `${m.name} ${m.version}（${status}${m.registered ? "" : s.modelUnregistered}）`,
      warn: m.status !== "CONFIRMED",
    };
  }

  const api = { buildRows, rerunNotice, modelLine };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.graphyConsentRows = api;
})(typeof window !== "undefined" ? window : globalThis);

// 表示中スライスの値をそのまま保存する。単位の渡し方は window.__unitsMode（none / same / other）。read は読むだけ。
export function activate(host) {
  void (async () => {
    const px = await host.getPixelData();
    const mode = window.__unitsMode;
    if (mode === "read") {
      window.__unitsResult = { ok: true, readUnit: px.unit, max: px.data.reduce((a, b) => Math.max(a, b), 0) };
      return;
    }
    const unit = mode === "same" ? px.unit : mode === "other" ? "Gy" : undefined;
    const res = await host.saveDerivedSeries(px.tileId, {
      seriesDescription: `units ${mode}`,
      frames: [{ sliceIndex: px.sliceIndex, data: px.data }],
      rows: px.rows,
      cols: px.cols,
      unit,
    });
    window.__unitsResult = { ...res, readUnit: px.unit };
  })();
}
export default { activate };

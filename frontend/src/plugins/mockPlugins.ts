/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// backend の /api/plugins が未実装の間、両メニューの配線を動作確認するためのデモ。
// backend が実装され応答を返すようになったら、そちらが優先され本ファイルは不要になる。
import type { PluginManifest, PluginModule } from "./pluginTypes";

/** true の間は /api/plugins 失敗時にデモを表示する。backend 実装後は false でよい。 */
export const MOCK_ENABLED = true;

/** デモ用マニフェスト。bundleUrl 空 = 下の DEMO_MODULES をインラインで使う。 */
export const MOCK_MANIFESTS: PluginManifest[] = [
  {
    id: "demo-invert",
    name: "Demo: Invert (2D)",
    version: "0.0.0",
    frontend: { bundleUrl: "", contributes: ["viewer2d.menu"] },
  },
  {
    id: "demo-context",
    name: "Demo: Context (2D)",
    version: "0.0.0",
    frontend: { bundleUrl: "", contributes: ["viewer2d.menu"] },
  },
  {
    id: "demo-bone-overlay",
    name: "Demo: Bone overlay (2D)",
    version: "0.0.0",
    frontend: { bundleUrl: "", contributes: ["viewer2d.menu"] },
  },
  {
    id: "demo-save-mask",
    name: "Demo: Save mask (2D)",
    version: "0.0.0",
    frontend: { bundleUrl: "", contributes: ["viewer2d.menu"] },
  },
  {
    id: "demo-rois",
    name: "Demo: ROIs (2D)",
    version: "0.0.0",
    frontend: { bundleUrl: "", contributes: ["viewer2d.menu"] },
  },
  {
    id: "demo-hello-main",
    name: "Demo: Hello (MainScreen)",
    version: "0.0.0",
    frontend: { bundleUrl: "", contributes: ["mainscreen.menu"] },
  },
];

/**
 * bundleUrl が空のデモ用インラインモジュール。
 * 本物のプラグインは backend が ES モジュールとして配信し、動的 import で読み込む。
 */
export const DEMO_MODULES: Record<string, PluginModule> = {
  "demo-invert": {
    activate: (host) => {
      if (host.surface === "viewer2d.menu" || host.surface === "viewer2d.toolbar") {
        host.actions.invert();
      }
    },
  },
  // host API H1/H2/H3（fw/plugin-architecture.md §7）の配線確認用。DOM を一切見ずに
  // 「どのシリーズの何スライス目を、どの W/L で見ているか」と、その**生の HU** を答えられることを示す。
  "demo-context": {
    activate: async (host) => {
      if (host.surface !== "viewer2d.menu" && host.surface !== "viewer2d.toolbar") return;
      const targets = host.getTargets();
      if (targets.length === 0) {
        host.notify("no target tile");
        return;
      }
      const lines: string[] = [];
      for (const tg of targets) {
        const vs = host.getViewState(tg.tileId);
        const wl = vs ? `W/L ${vs.windowWidth.toFixed(0)}/${vs.windowCenter.toFixed(0)} ${vs.unit}` : "W/L ?";
        // 🔴 H2 は W/L だけではない。**画面に見えている範囲**（visibleRegion）を出す ——
        // プラグインが「画面のとおりに切り出す」ためにこれだけを見る契約なので、
        // 「拡大・パンが反映されない」と疑われたとき、ここを押せば切り分けられる
        // （2026-09-24 に実際に疑われ、切り分ける手段が無かった）。
        const r = vs?.visibleRegion;
        const view = vs
          ? `rot=${vs.rotation} zoom=${vs.zoom.toFixed(2)} pan=[${vs.pan.map((n) => n.toFixed(0)).join(",")}] ` +
            `flip=${vs.flipH ? "H" : ""}${vs.flipV ? "V" : ""}\n  ` +
            (r
              ? `見えている範囲: ${Math.hypot(r.corners[1][0] - r.corners[0][0], r.corners[1][1] - r.corners[0][1]).toFixed(0)}` +
                `×${Math.hypot(r.corners[2][0] - r.corners[0][0], r.corners[2][1] - r.corners[0][1]).toFixed(0)} px ` +
                `（画面 ${Math.round(r.screenWidth)}×${Math.round(r.screenHeight)}）`
              : "見えている範囲: 取得できず（プラグインは画像全体を使う）")
          : "";
        const px = await host.getPixelData(tg.tileId);
        let stats = "pixels ?";
        if (px) {
          let min = Infinity;
          let max = -Infinity;
          let sum = 0;
          for (const v of px.data) {
            if (v < min) min = v;
            if (v > max) max = v;
            sum += v;
          }
          stats =
            `${px.cols}×${px.rows} ${px.unit} ` +
            `min=${min.toFixed(0)} max=${max.toFixed(0)} mean=${(sum / px.data.length).toFixed(1)}`;
        }
        lines.push(
          `${tg.seriesLabel} [${tg.modality}] slice ${tg.sliceIndex + 1}/${tg.sliceCount} — ${wl}\n  ${view}\n  ${stats}`,
        );
      }
      host.notify(lines.join("\n"));
    },
  },
  // H3 → H4a の一気通貫デモ: 生 HU を読んで閾値マスクを作り、そのまま重ねて見せる。
  // 「読む→計算する→見せる」がプラグイン側だけで完結することの確認。
  "demo-bone-overlay": {
    activate: async (host) => {
      if (host.surface !== "viewer2d.menu" && host.surface !== "viewer2d.toolbar") return;
      const px = await host.getPixelData();
      if (!px) {
        host.notify("no pixels");
        return;
      }
      // 300 HU 以上（骨・造影）を残し、それ以外は NaN＝透明。
      const mask = new Float32Array(px.data.length);
      let hit = 0;
      for (let i = 0; i < px.data.length; i++) {
        if (px.data[i] >= 300) {
          mask[i] = px.data[i];
          hit++;
        } else {
          mask[i] = NaN;
        }
      }
      const ok = host.showOverlay(px.tileId, {
        data: mask,
        rows: px.rows,
        cols: px.cols,
        window: { center: 800, width: 1000 },
        opacity: 0.6,
      });
      host.notify(ok ? `overlay: ${hit} px >= 300 ${px.unit}` : "overlay rejected");
    },
  },
  // H3 → H4b: 生 HU から閾値マスクを作り、派生シリーズとして保存する。
  // 保存前に本体が確認ダイアログを出す（プラグインは黙って書けない）。
  "demo-save-mask": {
    activate: async (host) => {
      if (host.surface !== "viewer2d.menu" && host.surface !== "viewer2d.toolbar") return;
      const px = await host.getPixelData();
      if (!px) {
        host.notify("no pixels");
        return;
      }
      const mask = new Float32Array(px.data.length);
      for (let i = 0; i < px.data.length; i++) mask[i] = px.data[i] >= 300 ? px.data[i] : NaN;
      const res = await host.saveDerivedSeries(px.tileId, {
        seriesDescription: "Bone mask (demo)",
        derivationDescription: "Threshold >= 300 HU",
        frames: [{ sliceIndex: px.sliceIndex, data: mask }],
        rows: px.rows,
        cols: px.cols,
        unit: px.unit,
        // NaN（閾値未満）を何で埋めるかは明示が必須。CT なら空気の −1000 が素直
        // （PixelPaddingValue にも書かれる。本体の W/L や統計は、いまは除外しない）。
        background: -1000,
      });
      host.notify(
        res.ok
          ? `saved: ${res.instanceCount} instance(s), series ${res.seriesInstanceUid}`
          : res.cancelled
            ? "cancelled by user"
            : `failed: ${res.error}`,
      );
    },
  },
  // H5: ユーザーが描いた ROI を読む。RECIST のような時系列計測が「本体の計測値をそのまま使う」
  // ことを示すデモ。長径・短径が 2 系統（ツール値 / 形状からの算出）返る点も確認できる。
  "demo-rois": {
    activate: (host) => {
      if (host.surface !== "viewer2d.menu" && host.surface !== "viewer2d.toolbar") return;
      const rois = host.getRois();
      if (rois.length === 0) {
        host.notify("no ROI — 先に ROI メニューで長径・短径（RECIST）等を描いてください");
        return;
      }
      const mm = (v: number | undefined) => (v === undefined ? "-" : `${v.toFixed(1)}mm`);
      const lines = rois.map((r) => {
        const m = r.measurements;
        const global = r.zScope === "all" ? " ⚠global(スライス位置は無意味)" : "";
        return (
          `[${r.tool}] slice ${r.sliceIndex + 1}${global}\n` +
          `  tool: length=${mm(m.length)} short=${mm(m.shortAxis)}\n` +
          `  shape: long=${mm(m.longAxisMm)} short=${mm(m.shortAxisMm)}` +
          (m.mean !== undefined ? `\n  mean=${m.mean.toFixed(1)}${m.unit ?? ""}` : "") +
          `\n  sop=${r.sopInstanceUid ?? "?"}`
        );
      });
      host.notify(`${rois.length} ROI\n${lines.join("\n")}`);
    },
  },
  "demo-hello-main": {
    activate: (host) => {
      if (host.surface === "mainscreen.menu") {
        host.notify(`Plugin OK — selected study: ${host.selectedStudyUid ?? "(none)"}`);
      }
    },
  },
};

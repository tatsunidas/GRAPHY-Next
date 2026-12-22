/*
 * v0.10.0 操作ガイド: 画像の書き出し・ツールバーの設定・仮想内視鏡ウィンドウを HCC_001 で見せる。
 * 2D は #3 C-A-P。患者 ID は HCC_001 のみを取り込む（GRAPHY_GUIDE_DATA=~/graphy-demo-samples/HCC_001）。
 * 本文は docs/release-guides/v0.10.0/guide.html。番号の順は説明の順と合わせる。
 */
import type { Page } from "@playwright/test";

import type { Scenario } from "../run.js";

const scenario: Scenario = async ({ main, selectSeries, openViewer, shot }) => {
  // 1. 2D: 画像の書き出し窓（範囲 → 含める要素 → 形式）
  await selectSeries("HCC_001", "C-A-P");
  const v = await openViewer("2D Viewer", "2dviewer");
  await v.getByTestId("series-viewer-root").waitFor({ timeout: 60_000 });
  await v.waitForTimeout(3_000);
  await v.setViewportSize({ width: 1280, height: 1000 });
  await v.waitForTimeout(1_500);
  await v.getByTestId("viewer2d-menu-file").click();
  await v.getByTestId("viewer2d-file-export-image").click();
  await v.getByTestId("image-export-dialog").waitFor({ timeout: 30_000 });
  await v.waitForTimeout(2_000);
  await shot(v, "export", [
    v.getByTestId("image-export-elements"),
    v.getByTestId("image-export-preview"),
    v.getByTestId("image-export-save"),
  ]);
  await v.close();

  // 2. メイン画面: ツールバーの項目の表示・非表示と順序
  await main.getByTestId("mainscreen-menu-image").click();
  await main.getByTestId("menu-item-toolbar-custom").click();
  await main.getByTestId("toolbar-customize-dialog").waitFor({ timeout: 10_000 });
  await main.waitForTimeout(600);
  await shot(main, "toolbar", [
    main.getByTestId("toolbar-customize-dialog"),
    main.getByTestId("toolbar-custom-reset"),
  ]);
  await main.getByTestId("toolbar-custom-close").click();

  // 3. 仮想内視鏡: View メニューから開く（選んでいるシリーズで開く）
  await selectSeries("HCC_001", "C-A-P");
  await main.getByTestId("mainscreen-menu-image").click();
  const [endo] = await Promise.all([
    main.context().waitForEvent("page"),
    main.getByTestId("menu-item-virtualendo").click(),
  ]);
  await endo.waitForLoadState();
  await endo.setViewportSize({ width: 1280, height: 720 });
  await endo.getByTestId("ve-endo-pane").waitFor({ timeout: 120_000 });
  await endo.waitForTimeout(6_000);
  // 腹部大動脈（軸位の断面の、椎体の前）に、スライスを変えて 2 点を置く
  const ax = endo.getByTestId("ve-mpr-axial");
  const ab = (await ax.boundingBox())!;
  const aorta = { x: 452 - ab.x, y: 214 - ab.y };
  await ax.dblclick({ position: aorta });
  await endo.waitForTimeout(800);
  await ax.hover({ position: aorta });
  await endo.mouse.wheel(0, -400);
  await endo.waitForTimeout(800);
  await ax.dblclick({ position: aorta });
  await endo.waitForTimeout(6_000);
  await shot(endo, "endo", [
    endo.getByTestId("ve-mpr-axial"),
    endo.getByTestId("ve-endo-pane"),
  ]);
  await endo.close();
};

export default scenario;

export type { Page };

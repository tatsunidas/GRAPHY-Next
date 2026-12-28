/*
 * v0.11.0 操作ガイド: W/L 調整（範囲から自動・階調）・W/L プリセット・MPR の 3D ROI・動画（MP4）の書き出しを
 * HCC_001 で見せる。患者 ID は HCC_001 のみを取り込む（GRAPHY_GUIDE_DATA=~/graphy-demo-samples/HCC_001）。
 * 画像は #2 PRE LIVER（#3 C-A-P は撮影が 2 回重なり、MPR で縞になる）。
 * 本文は docs/release-guides/v0.11.0/guide.html。番号の順は説明の順と合わせる。
 */
import type { Page } from "@playwright/test";

import type { Scenario } from "../run.js";

/** MPR のビューポート要素へ PointerEvent と MouseEvent を送ってドラッグする（spike/mprRoi3dCheck.ts と同じ送り方）。 */
async function dragPane(page: Page, idx: number, from: [number, number], to: [number, number]): Promise<void> {
  await page.evaluate(
    `(function (a) {
      var host = document.querySelectorAll('[data-testid="mpr-viewport"]')[a.idx];
      var r = host.getBoundingClientRect();
      function fire(type, fx, fy, buttons) {
        var init = { bubbles: true, cancelable: true, button: 0, buttons: buttons, pointerId: 1, pointerType: "mouse",
          isPrimary: true, clientX: r.left + r.width * fx, clientY: r.top + r.height * fy };
        host.dispatchEvent(new MouseEvent(type.replace("pointer", "mouse"), init));
        host.dispatchEvent(new PointerEvent(type, init));
      }
      fire("pointerdown", a.from[0], a.from[1], 1);
      for (var i = 1; i <= 8; i++) fire("pointermove", a.from[0] + (a.to[0] - a.from[0]) * i / 8, a.from[1] + (a.to[1] - a.from[1]) * i / 8, 1);
      fire("pointerup", a.to[0], a.to[1], 0);
    })(${JSON.stringify({ idx, from, to })})`,
  );
}

const scenario: Scenario = async ({ selectSeries, openViewer, shot }) => {
  await selectSeries("HCC_001", "PRE LIVER");
  const v = await openViewer("2D Viewer", "2dviewer");
  await v.getByTestId("series-viewer-root").waitFor({ timeout: 60_000 });
  await v.waitForTimeout(4_000);

  // 画像を広く見せるため、左の検索パネルは閉じる
  await v.setViewportSize({ width: 1152, height: 720 });
  await v.getByRole("button", { name: "検索パネル" }).click();
  await v.waitForTimeout(1_000);

  // 肝臓が写る高さまでスライスを送る
  const host = v.getByTestId("viewer2d-canvas-host");
  const hb = (await host.boundingBox())!;
  await v.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
  for (let i = 0; i < 24; i++) {
    await v.mouse.wheel(0, 100);
    await v.waitForTimeout(80);
  }
  await v.waitForTimeout(1_500);

  // 1. W/L 調整: 範囲から自動（肝臓を囲む）と「階調」欄
  await v.getByTestId("viewer2d-menu-image").click();
  await v.getByTestId("menu-wl-adjust").click();
  await v.getByTestId("wl-adjust-range").click();
  const pick = (await v.getByTestId("wl-range-pick").boundingBox())!;
  // 画像は中央に出る。中央からの距離で、肝臓の内側だけを囲む（体の外を含めると窓が空気の値まで広がる）
  const cx = pick.x + pick.width / 2;
  const cy = pick.y + pick.height / 2;
  const u = pick.height / 254; // 254 px は、肝臓の位置を測ったときの画像欄の高さ
  await v.mouse.move(cx - 74 * u, cy - 14 * u);
  await v.mouse.down();
  await v.mouse.move(cx - 46 * u, cy + 16 * u, { steps: 8 });
  await shot(v, "range", [
    { at: v.getByTestId("wl-adjust-range"), side: "left" },
    { at: v.getByTestId("wl-range-box"), side: "left" },
  ]);
  await v.mouse.up();
  await v.waitForTimeout(1_500);
  await shot(v, "tone", [
    { at: v.getByTestId("status-wl-origin"), side: "top" },
    { at: v.getByTestId("wl-adjust-tone"), side: "left" },
  ]);
  await v.getByTestId("wl-adjust-dialog").getByRole("button", { name: "リセット" }).click();
  await v.getByTestId("wl-adjust-dialog").getByRole("button", { name: "閉じる" }).click();

  // 2. W/L プリセット: 一覧（モダリティ・キー）と編集欄
  await v.setViewportSize({ width: 1280, height: 720 });
  await v.getByTestId("viewer2d-menu-image").click();
  await v.getByTestId("viewer2d-menu-wl-preset").click();
  await v.getByTestId("menu-wl-preset-edit").click();
  await v.getByTestId("wl-preset-dialog").waitFor({ timeout: 10_000 });
  await v.getByTestId("wl-preset-row-lung").click();
  await v.getByTestId("wl-preset-edit").click();
  await v.getByTestId("wl-preset-fkey").waitFor({ timeout: 10_000 });
  await v.waitForTimeout(500);
  await shot(v, "preset", [
    { at: v.getByTestId("wl-preset-filter"), side: "left" },
    { at: v.getByTestId("wl-preset-row-lung"), side: "left" },
    { at: v.getByTestId("wl-preset-form-modality"), side: "left" },
    { at: v.getByTestId("wl-preset-fkey"), side: "left" },
  ]);
  await v.getByTestId("wl-preset-close").click();

  // 3. 動画（MP4）の書き出し窓
  await v.getByTestId("viewer2d-menu-file").click();
  await v.getByTestId("viewer2d-file-export-movie").click();
  await v.getByTestId("movie-export-dialog").waitFor({ timeout: 30_000 });
  await v.getByTestId("movie-export-preview").waitFor({ timeout: 60_000 });
  await v.waitForTimeout(2_000);
  await shot(v, "movie", [
    { at: v.getByTestId("movie-export-direction"), side: "left" },
    { at: v.getByTestId("movie-export-start").locator("xpath=ancestor::label"), side: "left" },
    { at: v.getByTestId("movie-export-preview"), side: "left" },
    { at: v.getByTestId("movie-export-save"), side: "left" },
  ]);
  await v.close();

  // 4. MPR: 楕円体の 3D ROI を置き、ROI 計測で容積を読む
  await selectSeries("HCC_001", "PRE LIVER");
  const mpr = await openViewer("MPR Viewer", "mpr");
  await mpr.getByTestId("mpr-roi3d-tool").waitFor({ timeout: 120_000 });
  await mpr.setViewportSize({ width: 1024, height: 576 });
  await mpr.waitForTimeout(6_000);
  await mpr.getByTestId("mpr-wl-preset").selectOption("abdomen");
  // 3 面すべてに断面が出るよう、先に十字線を ROI の中心にする予定の位置へ置く
  const pane = (await mpr.getByTestId("mpr-viewport").first().boundingBox())!;
  await mpr.mouse.move(pane.x + pane.width * 0.29, pane.y + pane.height * 0.46);
  await mpr.mouse.down();
  await mpr.mouse.move(pane.x + pane.width * 0.29 + 1, pane.y + pane.height * 0.46, { steps: 2 });
  await mpr.mouse.up();
  await mpr.waitForTimeout(1_500);
  await mpr.getByTestId("mpr-roi3d-tool").selectOption("ellipsoid");
  await mpr.waitForTimeout(500);
  await dragPane(mpr, 0, [0.20, 0.40], [0.38, 0.52]);
  await mpr.waitForTimeout(1_500);
  await shot(mpr, "mpr", [
    mpr.getByTestId("mpr-roi3d-tool"),
    mpr.getByTestId("mpr-roi3d-overlay-axial").getByTestId("mpr-roi3d-section"),
    mpr.getByTestId("mpr-roi3d-measure"),
  ]);
  await mpr.getByTestId("mpr-roi3d-measure").click();
  const dlg = mpr.getByTestId("mpr-roi3d-dialog");
  await dlg.waitFor({ timeout: 10_000 });
  if ((await dlg.getByTestId("mpr-roi3d-detail").count()) === 0) await dlg.getByTestId("mpr-roi3d-row").first().click();
  await dlg.getByTestId("mpr-roi3d-detail").waitFor({ timeout: 5_000 });
  await mpr.waitForTimeout(500);
  await shot(mpr, "mpr-volume", [
    { at: dlg.getByTestId("mpr-roi3d-volume").first(), side: "left" },
    { at: dlg.getByTestId("mpr-roi3d-formula").locator(".."), side: "left" },
  ]);
  await mpr.close();
};

export default scenario;

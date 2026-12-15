/*
 * v0.9.0 操作ガイド: ROI 範囲選択・MPR スラブの VR・画像オーバーレイの設定を HCC_001 で見せる。
 * 2D は #3 C-A-P、MPR は #2 PRE LIVER（#3 は撮影が 2 回重なり MPR で縞が出るため。v0.3.5 と同じ理由）。
 * 本文は docs/release-guides/v0.9.0/guide.html。番号の順は説明の順と合わせる。
 */
import type { Page } from "@playwright/test";

import type { Scenario } from "../run.js";

const HOST = "viewer2d-canvas-host";

/** canvas 座標（CSS px）の折れ線に沿って、生の Pointer/Mouse イベントでドラッグする（page.mouse は Cornerstone に届かない）。 */
async function dragPath(page: Page, pts: number[][]): Promise<void> {
  await page.evaluate(`
    (function (a) {
      var canvas = document.querySelector('[data-testid="${HOST}"] canvas');
      var r = canvas.getBoundingClientRect();
      function fire(type, x, y, btns) {
        var c = { bubbles: true, cancelable: true, composed: true, clientX: r.left + x, clientY: r.top + y, button: 0, buttons: btns };
        canvas.dispatchEvent(new PointerEvent(type, Object.assign({}, c, { pointerId: 1, pointerType: "mouse", isPrimary: true })));
        canvas.dispatchEvent(new MouseEvent(type.replace("pointer", "mouse"), c));
      }
      fire("pointermove", a[0][0], a[0][1], 0);
      fire("pointerdown", a[0][0], a[0][1], 1);
      for (var i = 1; i <= 8; i++) fire("pointermove", a[0][0] + (a[1][0] - a[0][0]) * i / 8, a[0][1] + (a[1][1] - a[0][1]) * i / 8, 1);
      fire("pointerup", a[1][0], a[1][1], 0);
    })(${JSON.stringify(pts)})
  `);
  await page.waitForTimeout(700);
}

async function pickRoiTool(page: Page, re: RegExp): Promise<void> {
  await page.getByTestId("viewer2d-menu-roi").click();
  await page.getByRole("button", { name: re }).first().click();
  await page.waitForTimeout(300);
}

const scenario: Scenario = async ({ main, selectSeries, openViewer, shot }) => {
  // 1. 2D: ROI を 3 つ描き、S キーの範囲選択ツールで 2 つだけ囲む
  await selectSeries("HCC_001", "C-A-P");
  const v = await openViewer("2D Viewer", "2dviewer");
  await v.getByTestId("series-viewer-root").waitFor({ timeout: 60_000 });
  await v.waitForTimeout(3_000);
  // 画像が大きく見えるよう、検索パネルと下の操作欄をたたむ
  await v.getByRole("button", { name: /検索パネル/ }).click();
  await v.setViewportSize({ width: 1280, height: 1000 });
  await v.waitForTimeout(2_000);
  const box = await v.locator(`[data-testid="${HOST}"] canvas`).first().boundingBox();
  const cx = box!.width / 2, cy = box!.height / 2, r = Math.min(box!.width, box!.height) * 0.4;
  await pickRoiTool(v, /矩形 ROI/);
  await dragPath(v, [[cx - 0.75 * r, cy - 0.3 * r], [cx - 0.25 * r, cy + 0.1 * r]]);
  await v.keyboard.press("Escape");
  await pickRoiTool(v, /楕円 ROI/);
  await dragPath(v, [[cx - 0.05 * r, cy - 0.3 * r], [cx + 0.35 * r, cy + 0.05 * r]]);
  await v.keyboard.press("Escape");
  await pickRoiTool(v, /矩形 ROI/);
  await dragPath(v, [[cx + 1.0 * r, cy + 0.2 * r], [cx + 1.6 * r, cy + 0.6 * r]]);
  await v.keyboard.press("Escape");
  await v.keyboard.press("s");
  await v.waitForTimeout(400);
  await dragPath(v, [[cx - 0.9 * r, cy - 0.8 * r], [cx + 1.5 * r, cy + 0.5 * r]]);
  await v.waitForTimeout(800);
  await shot(v, "roi-range", [v.getByTestId("tool-roi-range"), { at: v.getByTestId("viewer2d-toast"), side: "left" }]);
  await v.close();

  // 2. MPR: スラブを VR に（プリセットと陰影）
  await selectSeries("HCC_001", "PRE LIVER");
  const mpr = await openViewer("MPR Viewer", "mpr");
  await mpr.getByTestId("mpr-slab-projection").waitFor({ timeout: 60_000 });
  await mpr.waitForTimeout(6_000);
  await mpr.getByTestId("mpr-slab-projection").selectOption("VR");
  await mpr.getByTestId("mpr-slab-thickness").selectOption("15");
  await mpr.waitForTimeout(4_000);
  await shot(mpr, "mpr-vr", [
    mpr.getByTestId("mpr-slab-projection"),
    mpr.getByTestId("mpr-slab-thickness"),
    mpr.getByTestId("mpr-slab-vr-preset"),
    mpr.getByTestId("mpr-slab-vr-shade"),
  ]);
  await mpr.close();

  // 3. 設定: 画像オーバーレイを CT 専用の 4 隅に
  await main.getByTestId("mainscreen-menu-system").click();
  await main.getByTestId("menu-item-settings").click();
  await main.getByTestId("settings-cat-overlay").click();
  await main.getByTestId("overlay-target").waitFor({ state: "visible", timeout: 10_000 });
  await main.getByTestId("overlay-target").selectOption("CT");
  await main.getByTestId("overlay-modality-enable").check();
  await main.getByTestId("overlay-tag-topLeft-0").fill("0018,0060");
  await main.getByTestId("overlay-label-topLeft-0").fill("kV");
  await main.waitForTimeout(800);
  await shot(main, "overlay", [
    main.getByTestId("overlay-target"),
    main.getByTestId("overlay-modality-enable"),
    main.getByTestId("overlay-tag-pick-topRight-0"),
  ]);
};

export default scenario;

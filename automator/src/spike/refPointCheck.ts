/*
 * 目印（点の ROI）の 3D ↔ 2D の実機検査。検査用 DICOM は refPointGen.py（空気の中の球 1 個・正解は 3D の形状）。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=19570 GRAPHY_AUTOMATOR_SCP_PORT=19571 GRAPHY_AUTOMATOR_VITE_PORT=19573 \
 *          timeout 900 npx tsx src/spike/refPointCheck.ts
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";
import { dist, getZ, openViewerWith, setZ, tileByDesc } from "./crossPointHelpers.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "ref-point");
const { check, summary } = createChecker();
type Sphere = { c: number[]; r: number };
type Manifest = { spheres: Sphere[]; grid: { dz: number; nz: number } };
type Ann = { uid: string; tool: string; points: number[][] };

const points2d = async (v: Page) => ((await v.evaluate(`window.__graphyDebug.getAnnotationWorldPoints()`)) as Ann[]).filter((a) => a.tool === "GraphyPointROI");
const nearestSphere = (m: Manifest, p: number[]) => m.spheres.map((s) => ({ s, off: Math.abs(dist(p, s.c) - s.r) })).sort((a, b) => a.off - b.off)[0];
const marks = (v3: Page) => v3.getByTestId("viewer3d-point");
const hint = async (v3: Page) => (await v3.getByTestId("viewer3d-point-hint").textContent()) ?? "";

async function open3d(d: DesktopDriver, v2: Page): Promise<Page> {
  const v3 = await d.waitForNewPage(
    async () => {
      await v2.getByTestId("viewer2d-menu-view").click();
      await v2.getByTestId("menu-viewer3d").click();
    },
    (u) => u.includes("viewer3d"),
  );
  await v3.getByTestId("viewer3d-point-toggle").waitFor({ timeout: 180_000 });
  await v3.waitForTimeout(3000);
  return v3;
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  const gen = path.join(OUT, "data");
  fs.rmSync(gen, { recursive: true, force: true });
  const manifest = path.join(OUT, "manifest.json");
  execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "src", "spike", "refPointGen.py"), gen, manifest], { stdio: "ignore" });
  const M = JSON.parse(fs.readFileSync(manifest, "utf8")) as Manifest;

  const d = new DesktopDriver();
  await d.start();
  try {
    await resetDb(d.ports.http);
    await importPaths(d.ports.http, [gen]);
    const main = d.page;
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await main.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await selectFirstStudy(main, createStepRecorder());
    const v2 = await openViewerWith(d, "RP-AX");
    const ax = await tileByDesc(v2, "RP-AX");
    await setZ(v2, ax.root, 0);
    const v3 = await open3d(d, v2);
    await v3.screenshot({ path: path.join(OUT, "0-3d.png") });

    console.log("\n[1] 3D で打つ → 2D に点の ROI ができる");
    check((await points2d(v2)).length === 0, "始めは点が 0 件");
    await v3.getByTestId("viewer3d-point-toggle").click();
    await v3.waitForTimeout(800);
    check((await v3.getByTestId("viewer3d-point-note").count()) === 0, "2D 窓があるので注意書きは出ない");
    // 球は画面の中央に出る。中心から外した所を押す（表面の奥行きがスライスの間になる）
    const area = (await v3.getByTestId("viewer3d-points").boundingBox())!;
    const at = { x: area.x + area.width / 2 + 90, y: area.y + area.height / 2 + 40 };
    await v3.mouse.click(at.x, at.y);
    await v3.waitForTimeout(2000);
    const p1 = await points2d(v2);
    check(p1.length === 1, "2D に点が 1 件", { n: p1.length, hint: await hint(v3) });
    const P = p1[0]?.points[0] ?? [NaN, NaN, NaN];
    const near = nearestSphere(M, P);
    check(near.off <= M.grid.dz, "座標は球の表面（面はスライス 1 枚の間隔までしか決まらないので、その範囲内）", { P, off: near.off });
    check(Math.abs(P[2] / M.grid.dz - Math.round(P[2] / M.grid.dz)) > 0.001, "z はスライス位置に丸められていない", P[2]);
    check((await getZ(ax.root)) === Math.round(P[2] / M.grid.dz), "2D は最寄りのスライスへ移った", { z: await getZ(ax.root), expected: Math.round(P[2] / M.grid.dz) });
    check((await marks(v3).count()) === 1 && (await marks(v3).first().getAttribute("data-label")) === "P1", "3D に P1 の印");
    const mx = Number(await marks(v3).first().getAttribute("data-x"));
    const my = Number(await marks(v3).first().getAttribute("data-y"));
    const sb = (await v3.getByTestId("viewer3d-points").boundingBox())!;
    check(Math.hypot(sb.x + mx - at.x, sb.y + my - at.y) <= 2, "印はクリックした画面位置に出る", { mark: [sb.x + mx, sb.y + my], click: at });
    await v2.screenshot({ path: path.join(OUT, "1-2d.png") });
    await v3.screenshot({ path: path.join(OUT, "1-3d.png") });

    console.log("\n[2] 一覧の行 → 2D がそのスライスへ。名前の変更と削除は 2D に反映");
    await setZ(v2, ax.root, 0);
    await v3.getByTestId("viewer3d-point-go").first().click();
    await v2.waitForTimeout(1200);
    check((await getZ(ax.root)) === Math.round(P[2] / M.grid.dz), "行のクリックで 2D が移動", await getZ(ax.root));
    check((await marks(v3).first().getAttribute("data-selected")) === "true", "3D の印が強調される");
    await v3.getByTestId("viewer3d-point-rename").first().click();
    await v3.getByTestId("viewer3d-point-name").fill("TIP");
    await v3.getByTestId("viewer3d-point-name").press("Enter");
    await v3.waitForTimeout(1200);
    check((await marks(v3).first().getAttribute("data-label")) === "TIP", "名前の変更が 3D に反映");
    await v2.getByTestId("viewer2d-menu-roiTools").click();
    await v2.getByRole("button", { name: /ROI マネージャ/ }).first().click();
    await v2.waitForTimeout(1000);
    const names = await v2.locator('[data-testid="roi-row"] input:not([type="checkbox"])').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
    check(names.includes("TIP"), "2D の ROI マネージャにも同じ名前", names);

    console.log("\n[3] 打てない場合");
    await v3.getByTestId("viewer3d-mode-mip").click();
    await v3.waitForTimeout(1500);
    check((await hint(v3)).includes("VR"), "MIP では理由を出す", await hint(v3));
    await v3.mouse.click(at.x + 40, at.y + 40);
    await v3.waitForTimeout(1200);
    check((await points2d(v2)).length === 1, "MIP で押しても点は増えない");
    await v3.getByTestId("viewer3d-mode-vr").click();
    await v3.waitForTimeout(1500);

    console.log("\n[4] 物体を回した後も患者座標で入る");
    await v3.getByTestId("viewer3d-point-toggle").click(); // 回すためにいったん終了
    await v3.getByRole("button", { name: /^(表示|View)$/ }).click();
    await v3.getByRole("button", { name: /回転モード/ }).hover();
    await v3.getByRole("button", { name: /Trackball Actor/ }).click();
    const c = (await v3.getByTestId("viewer3d-points").boundingBox())!;
    await v3.mouse.move(c.x + c.width / 2, c.y + c.height / 2);
    await v3.mouse.down();
    await v3.mouse.move(c.x + c.width / 2 + 60, c.y + c.height / 2 + 25, { steps: 8 });
    await v3.mouse.up();
    await v3.waitForTimeout(1500);
    await v3.getByTestId("viewer3d-point-toggle").click();
    await v3.waitForTimeout(500);
    const moved = { x: c.x + c.width / 2 - 70, y: c.y + c.height / 2 + 50 };
    const mx2 = Number(await marks(v3).first().getAttribute("data-x"));
    check(Math.abs(c.x + mx2 - (sb.x + mx)) > 3, "回すと印の画面位置が動く", { before: sb.x + mx, after: c.x + mx2 });
    await v3.mouse.click(moved.x, moved.y);
    await v3.waitForTimeout(1800);
    const p2 = (await points2d(v2)).find((a) => a.uid !== p1[0]?.uid);
    const off2 = p2 ? nearestSphere(M, p2.points[0]).off : NaN;
    check(!!p2 && off2 <= M.grid.dz, "回転中に打った点も球の表面", { P: p2?.points[0], off: off2 });
    await v3.screenshot({ path: path.join(OUT, "4-rotated.png") });

    console.log("\n[5] 削除・2D 窓を閉じる");
    await v3.getByTestId("viewer3d-point-delete").first().click();
    await v3.waitForTimeout(1500);
    check((await points2d(v2)).length === 1, "3D の削除で 2D の点が減る", (await points2d(v2)).length);
    await v2.waitForTimeout(3000); // 自動保存を待つ
    await v2.close();
    await v3.bringToFront();
    await v3.evaluate("window.dispatchEvent(new Event('focus'))");
    await v3.waitForTimeout(2000);
    check((await v3.getByTestId("viewer3d-point-note").textContent())?.includes("2D ビューア") === true, "2D 窓が無ければ理由を出す");
    check((await marks(v3).count()) === 0, "印は出さない");

    console.log("\n[6] 開き直して残る");
    const again = await d.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
    // 閉じた 2D は空で開くことがあるので、その場合は一覧から足す
    await again.waitForTimeout(3000);
    if ((await again.getByTestId("series-viewer-root").count()) === 0) await again.getByTestId("series-toggle").first().click();
    await again.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await again.waitForTimeout(3000);
    check((await points2d(again)).length === 1, "2D を開き直すと点が残っている", (await points2d(again)).length);
    await v3.waitForTimeout(1500);
    check((await marks(v3).count()) === 1, "3D の印も戻る", await marks(v3).count());
  } finally {
    await d.stop().catch(() => {});
  }
  process.exitCode = summary() ? 1 : 0;
}

void main();

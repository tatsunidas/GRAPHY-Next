/*
 * 画像ごとに数値の型が違うシリーズ（0 だけの画像は 8 bit で読まれる）で、MPR と 3D の画素の明るさが正しいこと、
 * MPR のスライス番号が操作に追従することを、実アプリの画素で測る。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=19790 GRAPHY_AUTOMATOR_SCP_PORT=19791 GRAPHY_AUTOMATOR_VITE_PORT=19793 \
 *          timeout 900 npx tsx src/spike/mprPixelTypeCheck.ts
 *   出力  automator/.results/mpr-pixel-type-check/
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { exitWithSummary, exitWithGeomError } from "./computeSpikeShared.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "mpr-pixel-type-check");
const results: { id: string; pass: boolean }[] = [];
function ok(cond: boolean, id: string, label: string, measured?: unknown): void {
  results.push({ id, pass: cond });
  console.log(`  [${cond ? "ok  " : "FAIL"}] ${label}${measured === undefined ? "" : ` — ${JSON.stringify(measured)}`}`);
}

/** `z` は球の中心の高さ（mm）。背景 0 HU・球 +1000 HU。端のスライスは 0 だけ＝8 bit で読まれる。 */
function makePhantom(name: string, z: number): string {
  const dir = path.join(OUT_DIR, `phantom-${name}`);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const r = spawnSync(
    process.env.GRAPHY_TEST_PYTHON ?? "python3",
    ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-sphere-ct-phantom.py"), dir, "--spheres", JSON.stringify([{ c: [-28, -18, z], r: 6, v: 1000 }]), "--n", "121", "--bg", "0", "--patient-id", `PH-PX-${name}-${Date.now() % 100000}`],
    { encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`ファントム生成に失敗: ${r.stderr}`);
  return dir;
}

/** 要素のスクリーンショットから、指定の点の周りの平均輝度、または（点なしで）全体の最大輝度。上の帯と右下の向きの箱は除く。 */
async function lum(p: Page, testid: string, nth: number, name: string, at?: number[]): Promise<number> {
  const el = p.getByTestId(testid).nth(nth);
  const png = await el.screenshot();
  fs.writeFileSync(path.join(OUT_DIR, `${name}.png`), png);
  const box = (await el.boundingBox())!;
  return (await p.evaluate(`(async function(){
    var img=new Image(); img.src="data:image/png;base64,${png.toString("base64")}"; await img.decode();
    var c=document.createElement("canvas"); c.width=img.width; c.height=img.height;
    var x=c.getContext("2d"); x.drawImage(img,0,0);
    var d=x.getImageData(0,0,c.width,c.height).data, W=c.width, H=c.height, k=W/${box.width};
    var at=${JSON.stringify(at ?? null)}, max=0, s=0, n=0;
    for(var q=0;q<W*H;q++){ var l=0.299*d[q*4]+0.587*d[q*4+1]+0.114*d[q*4+2], px=q%W, py=(q-px)/W;
      if(at){ var r=Math.hypot(px-at[0]*k,py-at[1]*k); if(r>3*k && r<9*k){s+=l;n++;} }
      else if(py>32*k && !(px>W-100*k && py>H-100*k)) max=Math.max(max,l); }
    return at ? s/n : max;
  })()`)) as number;
}

const sliceText = (p: Page) => p.getByText(/^\d+ \/ \d+$/).first().textContent();

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const cases = [
    { name: "three", z: 22, label: "先頭・中央・末尾が暗い" },
    { name: "first", z: 0, label: "先頭と末尾だけが暗い" },
  ];
  const drv = new DesktopDriver();
  await drv.start();
  try {
    const mainPage = drv.page;
    for (const c of cases) {
      console.log(`\n[${c.name}] ${c.label}`);
      const dir = makePhantom(c.name, c.z);
      await resetDb(drv.ports.http);
      const files = fs.readdirSync(dir).filter((f) => f.endsWith(".dcm")).sort().map((f) => path.join(dir, f));
      const imp = await importPaths(drv.ports.http, files);
      ok(imp.imported === files.length, `${c.name}:import`, "取り込めた", imp.imported);
      for (let n = 1; n <= 3; n++) {
        await mainPage.reload().catch(() => {});
        try { await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 40_000 }); break; } catch (e) { if (n === 3) throw e; }
      }
      await openFirstSeriesInViewer(mainPage, createStepRecorder());
      const mpr = await drv.waitForNewPage(() => mainPage.locator('button[title="MPR Viewer"]').click(), (url) => url.includes("mpr"));
      await mpr.getByTestId("mpr-3d-toggle").waitFor({ state: "visible", timeout: 120_000 });
      await mpr.waitForTimeout(4000);
      const target = [-28, -18, c.z];
      const canvasOf = async (world: number[], id: string) =>
        ((await mpr.evaluate(`window.__graphyDebug.mprWorldToCanvasForTest(${JSON.stringify(world)})`)) as Record<string, number[]>)[id];
      const before = await sliceText(mpr);
      if (c.z !== 0) {
        // 冠状で、線から離れた位置を押して軸位の高さを球へ
        const at = await canvasOf([10, -18, c.z], "mpr-coronal");
        const b = (await mpr.getByTestId("mpr-viewport").nth(2).boundingBox())!;
        await mpr.mouse.click(b.x + at[0], b.y + at[1]);
        await mpr.waitForTimeout(1200);
        const after = await sliceText(mpr);
        // 軸位の番号は頭側（+z）から数える
        ok(after === `${61 - c.z} / 121`, `${c.name}:label-click`, "十字線のクリックでスライス番号が変わる", [before, after]);
      }
      const axial = await lum(mpr, "mpr-viewport", 0, `${c.name}-axial`, await canvasOf(target, "mpr-axial"));
      ok(axial >= 240, `${c.name}:mpr`, "MPR: 1000 HU の球が白く出る（輝度 240 以上）", Math.round(axial));
      await mpr.getByTestId("mpr-3d-toggle").click();
      await mpr.waitForTimeout(3000);
      await mpr.evaluate(`window.__graphyDebug.mpr3d()?.setMarkerVisible(false)`);
      await mpr.waitForTimeout(800);
      const mip = await lum(mpr, "mpr-3d-view", 0, `${c.name}-3d`);
      ok(mip >= 240, `${c.name}:3d`, "3D: 球が白く出る（最大の輝度 240 以上）", Math.round(mip));
      const l0 = await sliceText(mpr);
      const b0 = (await mpr.getByTestId("mpr-viewport").nth(0).boundingBox())!;
      await mpr.mouse.move(b0.x + b0.width / 2, b0.y + b0.height / 2);
      for (let i = 0; i < 4; i++) { await mpr.mouse.wheel(0, 120); await mpr.waitForTimeout(150); }
      await mpr.waitForTimeout(800);
      const l1 = await sliceText(mpr);
      ok(l0 !== l1, `${c.name}:label-wheel`, "ホイールでスライス番号が変わる", [l0, l1]);
      await mpr.close().catch(() => {});
    }
  } finally {
    await drv.stop().catch(() => {});
  }
  exitWithSummary({
    name: "MprPixelType",
    passed: results.filter((r) => r.pass).length,
    failures: results.filter((r) => !r.pass).map((r) => r.id),
    info: 0,
    unreached: [],
    neg: false,
  });
}

main().catch((e) => exitWithGeomError("MprPixelType", e));

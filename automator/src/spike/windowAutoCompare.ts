/*
 * 窓の指定が無いときの自動の窓を使う出力（XA のフレーム書き出し・プラグインの重畳・プラグインのビュー）を撮る。
 * 別の版と並べて見るためのもの。
 *
 * 実行:  cd automator && LABEL=new npx tsx src/spike/windowAutoCompare.ts
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { resetDb } from "../backend/dbReset.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { DesktopDriver } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "window-auto-compare", process.env.LABEL ?? "new");
const { check, summary } = createChecker();

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const data = path.join(OUT_DIR, "dicom");
  const gen = spawnSync(process.env.GRAPHY_TEST_PYTHON ?? "python3", ["-I", path.join(AUTOMATOR_ROOT, "src", "spike", "windowAutoCompareSynth.py"), data], { encoding: "utf8" });
  if (gen.status !== 0) throw new Error(`合成データを作れませんでした: ${gen.stderr}`);

  const driver = new DesktopDriver();
  try {
    await driver.start();
    const page = driver.page;
    await resetDb(driver.ports.http);
    const imp = await importPaths(driver.ports.http, [data]);
    check(imp.imported === 1 && imp.failed === 0, "合成 XA を取り込めた", imp);
    await page.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await dismissStartupDialogs(page);
    await page.getByTestId("search-allperiod-chip").click();
    await page.getByTestId("search-submit-button").click();
    await page.locator('[data-testid^="study-row-"]').first().click();
    await page.locator('[data-testid^="series-row-"]').first().click();
    const v = await driver.waitForNewPage(() => page.getByTestId("viewer2d-toolbar-button").click(), (url) => url.includes("2dviewer"));
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 60_000 });
    await v.waitForTimeout(4_000);

    const out = (await v.evaluate(`(async () => {
      const xa = await import("/src/viewer/xaFrameExport.ts");
      const raster = await import("/src/viewer/overlayRaster.ts");
      const plugin = await import("/src/plugins/pluginVolumeScheme.ts");
      const api = await import("/src/plugins/pluginViewportApi.ts");
      const { readModalitySlice } = await import("/src/viewer/pixelCalibration.ts");
      const id = window.__graphyDebug.getImagePixelRange()[0].imageId;
      const zip = await xa.exportFramesAsZip([id], null, "frame");
      let start = -1;
      for (let i = 0; i < zip.length - 4; i++) if (zip[i] === 0x89 && zip[i + 1] === 0x50 && zip[i + 2] === 0x4e && zip[i + 3] === 0x47) { start = i; break; }
      let end = -1;
      for (let i = start; i < zip.length - 8; i++) if (zip[i] === 0x49 && zip[i + 1] === 0x45 && zip[i + 2] === 0x4e && zip[i + 3] === 0x44) { end = i + 8; break; }
      const b64 = (bytes) => { let s = ""; for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768)); return btoa(s); };
      const slice = await readModalitySlice(id);
      const win = raster.autoWindow(slice.values);
      const canvas = document.createElement("canvas");
      canvas.width = slice.width; canvas.height = slice.height;
      const ctx = canvas.getContext("2d");
      const image = ctx.createImageData(slice.width, slice.height);
      for (let i = 0; i < slice.values.length; i++) {
        const g = raster.toGrayLevel(slice.values[i], win);
        image.data.set([g, g, g, 255], i * 4);
      }
      ctx.putImageData(image, 0, 0);
      const el = document.createElement("div");
      el.style.cssText = "position:fixed;left:0;top:0;width:512px;height:512px;z-index:99999;background:#000";
      el.id = "auto-probe";
      document.body.appendChild(el);
      await api.mountValueViewport(el, "auto-probe", { data: Float32Array.from(slice.values), dims: [slice.width, slice.height, 1], unit: "" }, [id], {});
      const mid = (slice.height >> 1) * slice.width + (slice.width >> 1);
      return {
        xaPng: b64(zip.subarray(start, end)),
        overlayPng: canvas.toDataURL("image/png").split(",")[1],
        xa: xa.autoWindow(slice.values),
        overlay: win,
        plugin: plugin.autoWindow(Float32Array.from(slice.values)),
        overlayMid: raster.toGrayLevel(slice.values[mid], win),
      };
    })()`)) as { xaPng: string; overlayPng: string; xa: unknown; overlay: unknown; plugin: unknown; overlayMid: number };
    await v.waitForTimeout(2_000);
    await v.locator("#auto-probe").screenshot({ path: path.join(OUT_DIR, "plugin-view.png") });
    fs.writeFileSync(path.join(OUT_DIR, "xa-export.png"), Buffer.from(out.xaPng, "base64"));
    fs.writeFileSync(path.join(OUT_DIR, "overlay.png"), Buffer.from(out.overlayPng, "base64"));
    const report = { xa: out.xa, overlay: out.overlay, plugin: out.plugin, overlayMid: out.overlayMid };
    fs.writeFileSync(path.join(OUT_DIR, "report.json"), JSON.stringify(report, null, 1));
    console.log(JSON.stringify(report));
    check(out.xaPng.length > 100 && out.overlayPng.length > 100, "XA の書き出しと重畳の画像を撮れた");
  } finally {
    await driver.stop().catch(() => undefined);
  }
}

main()
  .then(() => process.exit(summary() === 0 ? 0 : 1))
  .catch((e) => {
    console.error(e);
    process.exit(2);
  });

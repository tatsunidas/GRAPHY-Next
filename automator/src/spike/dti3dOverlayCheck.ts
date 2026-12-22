/**
 * 本体の 3D 窓で、追跡した線が、画像の VR・MIP・断面と、メッシュ（ROI の面と同じ種類の物体）に重なって見えるかの現状の確認（公開の脳 DTI）。
 * 手術計画の表示（画像の VR + 腫瘍の面 + 神経の走行）に足りない点を、画面で確かめるためのもの。合否ではなく観察が主。
 *
 *   cd automator && DTI_SRC=<DICOM のフォルダ> DTI_TAG=<名前> npx tsx src/spike/dti3dOverlayCheck.ts
 *
 * 各モード（ORTHO・VR・MIP・SLAB・SURFACE）で 3D 窓を撮り、線の色（彩度の高い画素。画像は灰色なので）の画素数を数える。
 * メッシュ（球）を足した状態でも撮る。結果は 合格・失敗・未達 に分けて数える（観察の数値は「計測」に出す）。
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { resetDb } from "../backend/dbReset.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const TAG = process.env.DTI_TAG ?? "run";
const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "dti-3d-overlay", TAG);
const PLUGIN_ID = "vis-tractography";
const PLUGIN_DIR = process.env.DTI_PLUGIN_DIR ?? path.join(os.homedir(), "graphy-workspace", "graphy-next-plugin-tractography");
const UI_JS = process.env.DTI_PLUGIN_UI ?? path.join(PLUGIN_DIR, "ui.js");
const SRC = process.env.DTI_SRC;
const P0 = Number(process.env.DTI_PORT_BASE ?? 28745);

const failures: string[] = [];
const unreached: string[] = [];
const measured: string[] = [];
let passed = 0;
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) { passed++; console.log(`  [ok  ] ${label}`); } else { failures.push(label); console.log(`  [FAIL] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)?.slice(0, 500)}`}`); }
}
const note = (t: string) => { measured.push(t); console.log(`  [計測] ${t}`); };

async function main(): Promise<number> {
  if (!SRC || !fs.existsSync(SRC) || !fs.existsSync(UI_JS) || !fs.existsSync(path.join(PLUGIN_DIR, "plugin.json"))) {
    console.log("【未達】DTI_SRC（DICOM のフォルダ）とプラグインの ui.js・plugin.json が要ります。合格ではありません。");
    return 2;
  }
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const dst = path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID);
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(dst, { recursive: true });
  fs.copyFileSync(path.join(PLUGIN_DIR, "plugin.json"), path.join(dst, "plugin.json"));
  fs.copyFileSync(UI_JS, path.join(dst, "ui.js"));
  console.log(`  プラグインの ui.js: ${UI_JS}（${fs.statSync(UI_JS).size} バイト）`);

  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "dti-seed-ud-"));
  const driver = new DesktopDriver({ http: P0, scp: P0 + 1, vite: P0 + 2 }, { extraElectronArgs: [`--user-data-dir=${userData}`, "--force-device-scale-factor=1"] });
  try {
    await driver.start();
    await resetDb(driver.ports.http);
    const imp = await importPaths(driver.ports.http, [SRC]);
    check(imp.failed === 0 && imp.imported > 0, `（前提）${imp.imported} 枚を取り込めた`, imp);
    const base = `http://localhost:${driver.ports.http}`;
    const studies = (await (await fetch(`${base}/api/studies`)).json()) as { studyInstanceUid: string }[];
    const series = (await (await fetch(`${base}/api/studies/${studies[0].studyInstanceUid}/series`)).json()) as { seriesInstanceUid: string }[];
    const main = driver.page;
    await main.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await main.reload({ waitUntil: "domcontentloaded" });
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await selectFirstStudy(main, createStepRecorder());
    await main.locator(`[data-testid="series-row-${series[0].seriesInstanceUid}"]`).click();
    await main.getByTestId("series-viewer-root").waitFor({ state: "visible", timeout: 15_000 });
    await main.waitForTimeout(1500);
    const viewer = await driver.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
    await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await viewer.waitForTimeout(2500);
    await viewer.setViewportSize({ width: 1900, height: 1150 });

    await viewer.getByTestId("viewer2d-menu-analysis").click();
    await viewer.getByTestId(`plugin-analysis-item-${PLUGIN_ID}`).click();
    const win = viewer.locator(".graphy-plugin-window").last();
    const t = (id: string) => win.locator(`[data-testid="${id}"]`);
    const inWin = (id: string) => `.graphy-plugin-window [data-testid="${id}"]`;
    await t("add-current").click();
    await viewer.waitForFunction((sel) => document.querySelectorAll(sel).length > 6, inWin("input-row"), { timeout: 120_000 });
    await viewer.waitForFunction((sel) => !(document.querySelector(sel) as HTMLButtonElement).disabled, inWin("run"), { timeout: 30_000 });
    await t("run").click();
    await viewer.waitForFunction(() => !!document.querySelector('.graphy-plugin-window [data-testid="msg-ok"], .graphy-plugin-window [data-testid="msg-err"]'), undefined, { timeout: 300_000 });
    check((await t("msg-err").count()) === 0, "🔴 計算が通る");
    await viewer.waitForTimeout(2000);
    const trackText = await (async () => {
      await t("track").scrollIntoViewIfNeeded();
      await t("track").click();
      await viewer.waitForFunction((sel) => /追跡しました|追跡できません/.test(document.querySelector(sel)?.textContent ?? ""), inWin("track-status"), { timeout: 600_000 });
      return (await t("track-status").textContent()) ?? "";
    })();
    check(/追跡しました/.test(trackText), "🔴 全脳の追跡が通る", trackText);
    note(trackText.slice(0, 100));

    await t("tract-show-host").scrollIntoViewIfNeeded();
    const v3d = await driver.waitForNewPage(() => t("tract-show-host").click(), (u) => u.includes("viewer3d"));
    await v3d.setViewportSize({ width: 1500, height: 950 });
    await v3d.locator('[data-testid="viewer3d-mode-vr"]').waitFor({ timeout: 180_000 });
    await v3d.waitForFunction("window.__graphyDebug.getScene3dLines().length >= 1", null, { timeout: 180_000 });
    await v3d.waitForTimeout(3000);
    const st = (await v3d.evaluate("window.__graphyDebug.getScene3dLines(1)")) as { lineCount: number; visible: boolean; bounds: number[] }[];
    check(st.length === 1 && st[0].visible && st[0].lineCount > 1000, "3D 窓に線の束が 1 つ出ている", st);
    note(`3D 窓の線: ${st[0]?.lineCount} 本`);

    /** 3D の描画領域を撮り、彩度の高い画素（線の色）の数と全体の明るさを数える。画像は灰色なので、彩度は線・メッシュの色。 */
    const grab = async (name: string, maskUi = false) => {
      const canvas = v3d.locator("canvas").first();
      const png = await canvas.screenshot({ path: path.join(OUT_DIR, `${name}.png`) });
      const stat = await v3d.evaluate(async ([b64, maskUi]) => {
        const img = new Image(); img.src = "data:image/png;base64," + b64; await img.decode();
        const cv = document.createElement("canvas"); cv.width = img.width; cv.height = img.height;
        const cx = cv.getContext("2d")!; cx.drawImage(img, 0, 0);
        const d = cx.getImageData(0, 0, cv.width, cv.height).data;
        let sat = 0, sum = 0, minX = 1e9, maxX = -1;
        for (let i = 0; i < d.length; i += 4) {
          if (maskUi) {
            // 画面の部品（左上の表示・中央の十字・右下の向きの立方体）は、線でなくても色が付くので除く。
            const px = (i / 4) % cv.width, py = Math.floor(i / 4 / cv.width);
            if ((px < 230 && py < 150) || (Math.abs(px - cv.width / 2) < 25 && Math.abs(py - cv.height / 2) < 25) || (px > cv.width - 150 && py > cv.height - 150)) continue;
          }
          const mx = Math.max(d[i], d[i + 1], d[i + 2]), mn = Math.min(d[i], d[i + 1], d[i + 2]);
          if (mx - mn > 90 && mx > 120) { sat++; if (maskUi) { const qx = (i / 4) % cv.width; if (qx < minX) minX = qx; if (qx > maxX) maxX = qx; } }
          sum += (d[i] + d[i + 1] + d[i + 2]) / 3;
        }
        return { sat, mean: sum / (d.length / 4), w: cv.width, h: cv.height, minX, maxX };
      }, [png.toString("base64"), maskUi] as [string, boolean]);
      return stat;
    };
    const setMode = async (m: string) => { await v3d.locator(`[data-testid="viewer3d-mode-${m}"]`).click(); await v3d.waitForTimeout(3500); };
    const proj = async () => (await v3d.evaluate("window.__graphyDebug.getLinesProjection()")) as {
      projection: { kind: string }; overlayLayer: boolean; actorsInOverlay: number; actorsInBase: number; clipPlanes: number[]; displayModes: string[]; pointsInSlab: number | null; pointsTotal: number;
    };
    /** 2 枚の画像（PNG のファイル）の、色が少しでも違う画素の数。大きさが違えば -1。 */
    const diffPx = async (fa: string, fb: string) => {
      const [x, y] = [fs.readFileSync(fa).toString("base64"), fs.readFileSync(fb).toString("base64")];
      // tsx がページ内の関数に補助関数（__name）を足して動かなくなるので、文字列の式で渡す。
      const expr = `(async () => {
        const load = async (b64) => { const im = new Image(); im.src = "data:image/png;base64," + b64; await im.decode(); const c = document.createElement("canvas"); c.width = im.width; c.height = im.height; const cx = c.getContext("2d"); cx.drawImage(im, 0, 0); return cx.getImageData(0, 0, c.width, c.height); };
        const A = await load(${JSON.stringify(x)}), B = await load(${JSON.stringify(y)});
        if (A.width !== B.width || A.height !== B.height) return -1;
        let n = 0;
        for (let i = 0; i < A.data.length; i += 4) if (Math.abs(A.data[i] - B.data[i]) + Math.abs(A.data[i + 1] - B.data[i + 1]) + Math.abs(A.data[i + 2] - B.data[i + 2]) > 6) n++;
        return n;
      })()`;
      return (await v3d.evaluate(expr)) as number;
    };
    // 旧コード（#1054 時点の main）での同じ画面。DTI_BASE に撮影の出力フォルダを渡すと、変えていないモードが画素で一致するかを見る。
    const BASE = process.env.DTI_BASE ?? "";
    const px: Record<string, { sat: number; mean: number }> = {};
    const ONLY_BASE = !!process.env.DTI_ONLY_BASE; // 旧コード側の撮影（新しい検査用の口が無いので、変えていないモードの画面だけ撮る）
    for (const m of ONLY_BASE ? ["ortho", "vr", "surface"] : ["ortho", "vr", "mip", "minip", "slab", "surface"]) {
      await setMode(m);
      const s2 = await grab(`1-${m}`);
      if (ONLY_BASE) { note(`${m.toUpperCase()}: 線の色の画素 ${s2.sat}`); continue; }
      px[m] = s2;
      const pr = await proj();
      note(`${m.toUpperCase()}: 線の色の画素 ${s2.sat}、平均の明るさ ${s2.mean.toFixed(1)}、線のアクター（本体 ${pr.actorsInBase}・重ね描き ${pr.actorsInOverlay}）、切る面 ${pr.clipPlanes.join(",")}`);
      check(s2.mean > 3, `${m.toUpperCase()}: 画面が真っ黒ではない`, s2);
      const want = m === "mip" || m === "minip" ? "overlay" : m === "slab" ? "slab" : "depth";
      check(pr.projection.kind === want, `${m.toUpperCase()}: 線の描き方が ${want}`, pr.projection);
      if (m === "mip" || m === "minip") {
        check(s2.sat > 1000, `🔴 ${m.toUpperCase()}: 線が色つきで見える（線の色の画素 > 1000。旧コードの MIP は 0）`, s2.sat);
        check(pr.actorsInOverlay === 1 && pr.actorsInBase === 0, `${m.toUpperCase()}: 線は重ね描きの層にある`, pr);
      }
      if (BASE && ["ortho", "vr", "surface"].includes(m)) {
        const d = await diffPx(path.join(BASE, `1-${m}.png`), path.join(OUT_DIR, `1-${m}.png`));
        // VR は、旧コードどうしでも別の起動で約 1 万画素違う（同じ起動の中では 0。揺らぎの原因は未確認）ので、画素一致では判定できない。
        if (m === "vr") note(`VR: 旧コードの画面との差 ${d} 画素（旧コードどうしの別起動の差も約 1 万画素。画素一致では判定しない）`);
        else check(d === 0, `🔴 ${m.toUpperCase()}: 旧コードの画面と画素で一致（変えていない）`, `差の画素 ${d}`);
      }
    }
    if (!BASE) unreached.push("旧コードの画面との画素比較（DTI_BASE 未指定）");
    // VR の描画が毎回同じか（同じ視点で別のモードを通ってから戻して撮り直し、画素を比べる）。旧コードとの差が変更のせいかを切り分ける。
    await setMode("vr");
    await grab("1-vr-again");
    const dVr = await diffPx(path.join(OUT_DIR, "1-vr.png"), path.join(OUT_DIR, "1-vr-again.png"));
    note(`VR を撮り直したときの画素の差: ${dVr}（同じコードの中での揺らぎ）`);
    if (ONLY_BASE) { console.log("旧コード側の撮影のみ（終了）"); return 0; }

    // 範囲入力（step が値の刻みに合わないと fill が拒むので、値を直接入れて input を起こす）。
    const setRange = async (v: number) => {
      await v3d.evaluate(`(() => { const el = document.querySelector('[data-testid="viewer3d-slab-depth"]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(el, "${v}"); el.dispatchEvent(new Event("input", { bubbles: true })); })()`);
      await v3d.waitForTimeout(500);
    };
    // ── スラブ ──
    await setMode("slab");
    const total = (await proj()).pointsTotal;
    const thick = v3d.locator('[data-testid="viewer3d-slab-thickness-input"]');
    const slabAt = async (mm: number) => { await thick.fill(String(mm)); await v3d.waitForTimeout(2500); return { pr: await proj(), s: await grab(`4-slab-${mm}`) }; };
    const thin = await slabAt(5);
    const wide = await slabAt(60);
    const whole = await slabAt(200);
    note(`スラブ 5 mm: 線の点 ${thin.pr.pointsInSlab}/${total}、線の色の画素 ${thin.s.sat}`);
    note(`スラブ 60 mm: 線の点 ${wide.pr.pointsInSlab}/${total}、線の色の画素 ${wide.s.sat}`);
    note(`スラブ 200 mm: 線の点 ${whole.pr.pointsInSlab}/${total}、線の色の画素 ${whole.s.sat}`);
    check(thin.pr.clipPlanes[0] === 2, "スラブ: 線のマッパーに切る面が 2 枚ある", thin.pr.clipPlanes);
    check((thin.pr.pointsInSlab ?? -1) < (wide.pr.pointsInSlab ?? -1) && (wide.pr.pointsInSlab ?? -1) <= (whole.pr.pointsInSlab ?? -1), "スラブの厚みが増えると、範囲の中の線の点が増える（計算）", [thin.pr.pointsInSlab, wide.pr.pointsInSlab, whole.pr.pointsInSlab]);
    check(thin.s.sat > 0 && thin.s.sat < wide.s.sat, `🔴 スラブを薄くすると、線の色の画素が少なくなる（5 mm ${thin.s.sat} < 60 mm ${wide.s.sat}）`, [thin.s.sat, wide.s.sat]);
    check(wide.s.sat <= whole.s.sat, "スラブを厚くしても線の色の画素は減らない", [wide.s.sat, whole.s.sat]);
    // 負例: スラブの深さを脳の外へ動かすと、範囲の中の線が 0 になり、画素も 0 になる。
    await thick.fill("5");
    const depth = v3d.locator('[data-testid="viewer3d-slab-depth"]');
    const maxDepth = Number(await depth.getAttribute("max"));
    await setRange(maxDepth);
    await v3d.waitForTimeout(2500);
    const far = { pr: await proj(), s: await grab("4-slab-far", true) };
    note(`スラブ 5 mm を深さ ${maxDepth.toFixed(0)} mm へ: 線の点 ${far.pr.pointsInSlab}、線の色の画素 ${far.s.sat}`);
    if ((far.pr.pointsInSlab ?? -1) === 0) check(far.s.sat === 0, "🔴 負例: スラブの範囲に線の点が 0 のとき、線の色の画素も 0（範囲外の線を切れている）", far.s.sat);
    else unreached.push(`負例のスラブの深さ（最大 ${maxDepth.toFixed(0)} mm）でも範囲の中に線の点が ${far.pr.pointsInSlab} 個ある。範囲外の設定が取れなかった`);
    await setRange(0);

    // ── クリップ（ボリュームのクリップ箱）と線の束の「表示」（浮き立たせ／埋め込み）──
    // 線だけが写る Surface・正面（y 方向を見る）で、線の色の画素の横の範囲を測る。箱を x の半分に狭めたとき、
    // 浮き立たせ（既定）は線が全部残り、埋め込みは線が片側だけになる（箱の向こう側の線が消える）。
    const volDims = ((await v3d.evaluate("window.__graphyDebug.getViewer3dVolume().dims")) as number[]);
    const lineId = ((await v3d.evaluate("window.__graphyDebug.getScene3dLines(1)")) as { id: string }[])[0].id;
    const fullBox = [0, volDims[0] - 1, 0, volDims[1] - 1, 0, volDims[2] - 1];
    const halfBox = [Math.floor(volDims[0] / 2), volDims[0] - 1, 0, volDims[1] - 1, 0, volDims[2] - 1];
    const setBox = async (e: number[]) => { await v3d.evaluate(`window.__graphyDebug.setViewer3dCropExtent(${JSON.stringify(e)})`); await v3d.waitForTimeout(1500); };
    const front = async () => { await v3d.evaluate(`(() => { const st = window.__graphyDebug.getViewer3dState(); window.__graphyDebug.applyViewer3dCamera({ direction: [0, 1, 0], up: [0, 0, 1], focalPoint: st.focalPoint }); })()`); await v3d.waitForTimeout(1500); };
    const pick = async (mode: "float" | "embedded") => { if (!(await v3d.locator(`[data-testid="scene3d-displaymode-${mode}"]`).isVisible())) await v3d.locator(`[data-testid="scene3d-row-${lineId}"]`).click(); await v3d.locator(`[data-testid="scene3d-displaymode-${mode}"]`).click(); await v3d.waitForTimeout(1500); };
    await setMode("surface");
    await front();
    const c0 = await grab("6-clip-0-full", true);
    await setBox(halfBox);
    const cFloat = await grab("6-clip-1-float", true);
    const prF = await proj();
    await pick("embedded");
    const cEmb = await grab("6-clip-2-embedded", true);
    const prE = await proj();
    note(`クリップ（Surface・正面）: 全域 線の色の画素 ${c0.sat}（横 ${c0.minX}〜${c0.maxX}）／箱を半分に: 浮き立たせ ${cFloat.sat}（横 ${cFloat.minX}〜${cFloat.maxX}）、埋め込み ${cEmb.sat}（横 ${cEmb.minX}〜${cEmb.maxX}）、切る面 浮き立たせ ${prF.clipPlanes} 埋め込み ${prE.clipPlanes}`);
    check(prF.displayModes[0] === "float" && prF.clipPlanes[0] === 0, "既定の線は浮き立たせで、箱が狭まっても切る面が付かない", prF);
    check(Math.abs(cFloat.sat - c0.sat) / c0.sat < 0.01, `浮き立たせ: 箱を狭めても線の色の画素は変わらない（${c0.sat} → ${cFloat.sat}）`, [c0.sat, cFloat.sat]);
    check(prE.displayModes[0] === "embedded" && prE.clipPlanes[0] === 6, "🔴 埋め込みにすると、線に切る面が 6 枚付く（画面の操作で切り替えた）", prE);
    const w = c0.maxX - c0.minX;
    const oneSided = (cEmb.minX - c0.minX > 0.25 * w && cEmb.maxX >= c0.maxX - 0.05 * w) || (c0.maxX - cEmb.maxX > 0.25 * w && cEmb.minX <= c0.minX + 0.05 * w);
    check(cEmb.sat < 0.8 * c0.sat && cEmb.sat > 0.2 * c0.sat && oneSided, `🔴 埋め込み: 線が片側だけになる（画素 ${c0.sat} → ${cEmb.sat}、横 ${c0.minX}〜${c0.maxX} → ${cEmb.minX}〜${cEmb.maxX}）`, [c0, cEmb]);
    // 箱を全域に戻すと、埋め込みのままでも線は全部戻る。
    await setBox(fullBox);
    const cBack = await grab("6-clip-3-box-reset", true);
    check(Math.abs(cBack.sat - c0.sat) / c0.sat < 0.01, `箱を全域に戻すと線が全部戻る（${cBack.sat} vs ${c0.sat}）`, [cBack.sat, c0.sat]);
    // Ortho 中は、埋め込みでも切らない。スラブ中は、スラブの 2 枚＋箱の 6 枚。
    await setBox(halfBox);
    await setMode("ortho");
    const prO = await proj();
    check(prO.clipPlanes[0] === 0, "Ortho 中は埋め込みでも線を切らない（切る面 0）", prO.clipPlanes);
    await setMode("slab");
    const prS = await proj();
    check(prS.clipPlanes[0] === 8, "スラブ中の埋め込みは、スラブの 2 枚＋箱の 6 枚", prS.clipPlanes);
    // VR（利用者の使い方）: 同じ箱で、埋め込みと浮き立たせを撮って、目で確かめる。
    await setMode("vr");
    await grab("6-vr-embedded-cut");
    await pick("float");
    await v3d.waitForTimeout(1500);
    await grab("6-vr-float-cut");
    await setBox(fullBox);
    await pick("float");

    // ── メッシュ（ROI の面と同じ「物体」）: 脳の中心に半径 25 mm の球。線と一緒に撮る（記録のみ）──
    const b = st[0].bounds;
    const center = [(b[0] + b[1]) / 2, (b[2] + b[3]) / 2, (b[4] + b[5]) / 2];
    await v3d.evaluate(`window.__graphyDebug.addSceneForTest3d([${center[0] - 20}, ${center[1]}, ${center[2]}], [${center[0] + 20}, ${center[1]}, ${center[2]}], [${center[0]}, ${center[1]}, ${center[2]}], 25)`);
    await v3d.waitForTimeout(1500);
    for (const m of ["vr", "mip", "slab", "surface", "ortho"]) {
      await setMode(m);
      const s3 = await grab(`2-${m}-with-mesh`);
      note(`${m.toUpperCase()} + メッシュ（球 r=25 mm）: 彩度の高い画素 ${s3.sat}、平均の明るさ ${s3.mean.toFixed(1)}`);
    }
    await v3d.screenshot({ path: path.join(OUT_DIR, "3-window-vr.png") });
    unreached.push("同一患者の T1 画像との重ね（手元の公開データに無い可能性。調べていない）");
    unreached.push("腫瘍の 3D ROI のメッシュ（検査用の球で代用）");
  } finally {
    await driver.stop().catch(() => undefined);
    fs.rmSync(userData, { recursive: true, force: true });
  }
  console.log(`\n合格 ${passed} / 失敗 ${failures.length} / 未達 ${unreached.length}`);
  for (const f of failures) console.log(` - 失敗: ${f}`);
  for (const f of unreached) console.log(` - 未達: ${f}`);
  for (const f of measured) console.log(` - 計測: ${f}`);
  console.log(`出力: ${OUT_DIR}`);
  return failures.length > 0 ? 1 : 0;
}
main().then((c) => { process.exitCode = c; }).catch((e) => { console.error(e); process.exitCode = 1; });

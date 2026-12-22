/*
 * MCP の get_3d_state（labelColoring）と set_3d_label_coloring の実アプリ検査（Electron・実 3D ビューア・実データ）。
 *  - 許可オフで control-disabled／不正な引数・ROI 0 件の enabled=true の拒否（負例）
 *  - 呼び出しが「画面に効く」こと: チェックの状態・［消す］の選択・状態の行・キャンバスの色（操作を出したことと効いたことを別々に見る）
 *  - 前の値で呼び直すと元に戻る／シネマティックがオフのとき effective=false
 *  - 結果に ROI の名前・患者情報を含まない
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=18290 GRAPHY_AUTOMATOR_SCP_PORT=18291 GRAPHY_AUTOMATOR_VITE_PORT=18293 \
 *          timeout 900 npx tsx src/spike/mcp3dLabelColoringCheck.ts
 * 前提: frontend で `npm run build:mcp` 済み。被写体は `~/graphy-demo-samples` の胸部 CT と全身臓器 SEG（VP_DATA で変更可）。
 * 結果は 合格・失敗・未達 に分けて数える。
 */
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { McpStdio } from "./mcpStdioClient.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "mcp-3d-label-coloring");
const DATA = process.env.VP_DATA ?? path.join(process.env.HOME ?? "", "graphy-demo-samples");
const { check, summary } = createChecker();

type AnyWin = { webContents: { getURL(): string; capturePage(r: unknown): Promise<{ toBitmap(): Buffer; getSize(): { width: number; height: number } }> } };

async function open3d(d: DesktopDriver, main: Page): Promise<Page> {
  const v3d = await d.waitForNewPage(() => main.locator('button[title="3D Viewer"]').click(), (u) => u.includes("viewer3d"));
  v3d.on("pageerror", (e) => console.log(`  [3d pageerror] ${String(e).slice(0, 300)}`));
  await v3d.locator('[data-testid="viewer3d-mode-slab"]').waitFor({ timeout: 180_000 });
  await v3d.waitForTimeout(5000);
  await v3d.getByTestId("viewer3d-mode-vr").click();
  await v3d.waitForTimeout(1500);
  return v3d;
}
async function cineOn(v3d: Page): Promise<void> {
  await v3d.getByTestId("viewer3d-cinematic-toggle").click();
  for (let i = 0; i < 60; i++) {
    await v3d.waitForTimeout(500);
    if (await v3d.getByTestId("cine2-confirm-start").count()) await v3d.getByTestId("cine2-confirm-start").click();
    if (await v3d.getByTestId("cine2-resolution").count()) return;
  }
  throw new Error("シネマティックモードが始まらない");
}
/** 3D 窓の中央 50% の、色の濃さ（各画素の max−min）の平均と、画像の大きさ。Electron の capturePage の生の画素。 */
async function chroma(d: DesktopDriver, v3d: Page): Promise<{ chroma: number; w: number; h: number }> {
  await v3d.evaluate("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))");
  await v3d.waitForTimeout(1500);
  const full = (await v3d.locator("canvas").first().boundingBox())!;
  const box = { x: full.x + full.width * 0.25, y: full.y + full.height * 0.25, width: full.width * 0.5, height: full.height * 0.5 };
  return d.app.evaluate(async ({ BrowserWindow }, rect) => {
    const w = BrowserWindow.getAllWindows().find((x: { webContents: { getURL(): string } }) => x.webContents.getURL().includes("viewer3d")) as unknown as AnyWin;
    const img = await w.webContents.capturePage({ x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) });
    const b = img.toBitmap();
    const s = img.getSize();
    let sum = 0;
    for (let i = 0; i < b.length; i += 4) sum += Math.max(b[i], b[i + 1], b[i + 2]) - Math.min(b[i], b[i + 1], b[i + 2]);
    return { chroma: sum / (b.length / 4), w: s.width, h: s.height };
  }, box);
}
const checked = (p: Page) => p.getByTestId("viewer3d-label-coloring").isChecked();
const outsideSelected = async (p: Page, v: "keep" | "hide") => {
  const el = p.getByTestId(`viewer3d-label-outside-${v}`);
  return (await el.getAttribute("aria-pressed")) === "true" || (await el.getAttribute("data-active")) === "true";
};
async function waitState(p: Page, state: string, ms = 180_000): Promise<string> {
  const t0 = Date.now();
  let cur = "";
  while (Date.now() - t0 < ms) {
    cur = (await p.getByTestId("viewer3d-label-status").getAttribute("data-state")) ?? "";
    if (cur === state) return cur;
    await p.waitForTimeout(300);
  }
  return cur;
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  const userData = path.join(OUT, "userdata");
  fs.rmSync(userData, { recursive: true, force: true });
  fs.mkdirSync(userData, { recursive: true });
  const prefs = (control: boolean) => fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ enabled: true, includePhi: false, allowAnalysis: false, allowViewerControl: control }));
  prefs(false);
  const ct = path.join(DATA, "LIDC-IDRI-0001_chest_CT");
  const seg = path.join(DATA, "LIDC-IDRI-0001_chest_CT_SEG_wholeBody", "seg_wholeBody_ct_segmentation.dcm");
  if (!fs.existsSync(ct) || !fs.existsSync(seg)) {
    console.log(`  [未達] 実データが無い: ${DATA}`);
    process.exitCode = 2;
    return;
  }
  const d = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${userData}`] });
  await d.start();
  let mcp: McpStdio | null = null;
  try {
    await resetDb(d.ports.http);
    const a = await importPaths(d.ports.http, [ct]);
    const b = await importPaths(d.ports.http, [seg]);
    check(a.failed === 0 && b.imported === 1, "（前提）胸部 CT と SEG を取り込めた", { a, b });
    const main = d.page;
    await main.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    for (let n = 1; n <= 3; n++) {
      await main.reload().catch(() => {});
      try { await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 40_000 }); break; } catch (e) { if (n === 3) throw e; }
    }
    await openFirstSeriesInViewer(main, createStepRecorder());
    const endpoint = path.join(userData, "mcp-endpoint.json");
    for (let i = 0; i < 300 && !fs.existsSync(endpoint); i++) await new Promise((r) => setTimeout(r, 200));
    await d.app.evaluate(({ dialog }) => {
      (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async () => ({ response: 0, checkboxChecked: false });
    });
    mcp = McpStdio.fromRepo(endpoint, "label-coloring-check");
    await mcp.init();
    const call = (tool: string, args: Record<string, unknown> = {}) => mcp!.call(tool, args);

    console.log("\n[0] 許可オフ（負例）");
    check(/control-disabled/.test((await call("set_3d_label_coloring", { enabled: true })).text), "許可オフで呼ぶと control-disabled");
    prefs(true);

    const v3d = await open3d(d, main);
    await v3d.evaluate("globalThis.__name = (f) => f");

    console.log("\n[1] get_3d_state の labelColoring（既定）と、ROI が 0 件の enabled=true");
    const s0 = (await call("get_3d_state")).json as { labelColoring?: Record<string, unknown> };
    check(!!s0.labelColoring, "get_3d_state に labelColoring がある", s0);
    check(s0.labelColoring?.enabled === false && s0.labelColoring?.outside === "keep" && s0.labelColoring?.effective === false, "既定は enabled=false・outside=keep・effective=false（シネマティックがオフ）", s0.labelColoring);
    const r0 = await call("set_3d_label_coloring", { enabled: true });
    check(r0.isError && /no-rois/.test(r0.text), "ROI が 0 件の enabled=true は no-rois で断る", r0.text);
    check((await checked(v3d)) === false, "断ったあとも、画面のチェックは入っていない");
    for (const bad of [{}, { enabled: "true" }, { outside: "none" }, { enabled: true, extra: 1 }]) {
      const r = await call("set_3d_label_coloring", bad as Record<string, unknown>);
      check(r.isError, `不正な引数 ${JSON.stringify(bad)} は拒否される`, r.text);
    }

    console.log("\n[2] ROI を取り込み、シネマティックをオンにする（画面の操作）");
    await v3d.getByRole("button", { name: /サーバの SEG\/RTSTRUCT を取り込み/ }).click();
    for (let i = 0; i < 600; i++) {
      await v3d.waitForTimeout(500);
      if (i > 4 && (await v3d.getByRole("button", { name: /サーバの SEG\/RTSTRUCT を取り込み/ }).isEnabled().catch(() => false))) break;
    }
    await cineOn(v3d);
    await v3d.waitForTimeout(8000);
    const base = await chroma(d, v3d);
    const base2 = await chroma(d, v3d);
    const noise = Math.abs(base.chroma - base2.chroma);
    console.log(`  （基準）色の濃さ ${base.chroma.toFixed(3)} / ${base2.chroma.toFixed(3)}・画像 ${base.w}×${base.h}`);
    check(base.w > 100 && base.h > 100 && base.w === base2.w && base.h === base2.h, "（前提）撮った画像の大きさが正しく一定", { base, base2 });
    const s1 = (await call("get_3d_state")).json as { labelColoring?: Record<string, unknown> };
    check(s1.labelColoring?.effective === true, "シネマティックの VR では effective=true", s1.labelColoring);

    console.log("\n[3] set_3d_label_coloring {enabled:true} が画面に効く");
    const on = await call("set_3d_label_coloring", { enabled: true });
    check(!on.isError, "enabled=true を受け付ける", on.text);
    const onJ = on.json as Record<string, unknown> | null;
    check(onJ?.enabled === true && onJ?.previousEnabled === false && onJ?.effective === true, "結果に適用後・適用前の値が出る", on.text);
    check((await checked(v3d)) === true, "画面のチェックが入った（DOM）");
    check((await waitState(v3d, "ok")) === "ok", "状態の行が ok になる（準備が完了する）");
    await v3d.waitForTimeout(8000);
    const colored = await chroma(d, v3d);
    await v3d.screenshot({ path: path.join(OUT, "label-on.png") });
    const s2 = (await call("get_3d_state")).json as { labelColoring?: Record<string, unknown> };
    check(s2.labelColoring?.state === "ok" && Number(s2.labelColoring?.labelCount) > 1 && Number(s2.labelColoring?.textureBytes) > 0, "get_3d_state の state=ok・labelCount と textureBytes が出る", s2.labelColoring);
    check(Math.abs(colored.chroma - base.chroma) > 3 * Math.max(noise, 0.01), "画面の色が変わった（変化 > 同じ状態の撮り直しの揺れの 3 倍）", { base: base.chroma, colored: colored.chroma, noise });

    console.log("\n[4] outside=hide");
    const hide = await call("set_3d_label_coloring", { outside: "hide" });
    check(!hide.isError && (hide.json as Record<string, unknown>)?.outside === "hide", "outside=hide を受け付ける", hide.text);
    check((await outsideSelected(v3d, "hide")) === true && (await outsideSelected(v3d, "keep")) === false, "画面の［消す］が選ばれた（DOM）");
    check((await checked(v3d)) === true, "enabled は変わらない（片方だけの指定）");
    await v3d.waitForTimeout(8000);
    const hidden = await chroma(d, v3d);
    check(Math.abs(hidden.chroma - colored.chroma) > 3 * Math.max(noise, 0.01) || hidden.chroma !== colored.chroma, "［消す］で画面が変わった", { colored: colored.chroma, hidden: hidden.chroma });
    await v3d.screenshot({ path: path.join(OUT, "label-hide.png") });

    console.log("\n[5] 前の値で呼び直すと元に戻る");
    const back = await call("set_3d_label_coloring", { enabled: false, outside: "keep" });
    check(!back.isError, "前の値（false・keep）で受け付ける", back.text);
    check((await checked(v3d)) === false, "画面のチェックが外れた（DOM）");
    const sb = (await call("get_3d_state")).json as { labelColoring?: Record<string, unknown> };
    check(sb.labelColoring?.enabled === false && sb.labelColoring?.outside === "keep", "get_3d_state も enabled=false・outside=keep に戻った", sb.labelColoring);
    await v3d.waitForTimeout(8000);
    const restored = await chroma(d, v3d);
    check(Math.abs(restored.chroma - base.chroma) <= 3 * Math.max(noise, 0.01), "画面の色が最初の状態に戻った", { base: base.chroma, restored: restored.chroma, noise });

    console.log("\n[6] シネマティックをオフにすると effective=false（設定は保存される）");
    await v3d.getByTestId("viewer3d-cinematic-toggle").click();
    await v3d.waitForTimeout(2500);
    const off = await call("set_3d_label_coloring", { enabled: true });
    check(!off.isError && (off.json as Record<string, unknown>)?.effective === false, "シネマティックがオフでも受け付け、effective=false を返す", off.text);

    console.log("\n[7] 患者情報・ROI の名前");
    const all = on.text + hide.text + back.text + off.text + JSON.stringify(s0) + JSON.stringify(s2);
    check(!/PATIENT|LIDC|spleen|liver|lung|kidney|heart/i.test(all), "結果に患者情報・ROI の名前を含まない");
  } finally {
    mcp?.close();
    await d.stop().catch(() => {});
  }
  process.exitCode = summary() ? 1 : 0;
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

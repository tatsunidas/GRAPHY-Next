/*
 * MCP の 3D 平滑化（set_3d_smoothing・get_3d_state の平滑化の項目）の実機検証。
 * 実際の中継（stdio）から呼び、適用後の 3D の描画の入力と画面を、ダイアログで同じ σ を選んだ場合と突き合わせる。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=19690 GRAPHY_AUTOMATOR_SCP_PORT=19691 GRAPHY_AUTOMATOR_VITE_PORT=19693 \
 *          timeout 1500 npx tsx src/spike/mcp3dSmoothingCheck.ts
 * 前提: frontend で `npm run build:mcp`（desktop/mcp/run.cjs）済み。
 */
import { execFileSync } from "node:child_process";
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

const OUT = path.join(AUTOMATOR_ROOT, ".results", "mcp-3d-smoothing");
const { check, summary } = createChecker();
const N = 96;
const NOISE = 60;
const half = (N - 1) / 2;
// 一様な大きな球の内部（患者座標 x=10±16, y・z=0±16）の index extent。
const BIG = [Math.round(half - 6), Math.round(half + 26), Math.round(half - 16), Math.round(half + 16), Math.round(half - 16), Math.round(half + 16)];
const theory = (sigmaVox: number): number => 1 / Math.pow(2 * Math.sqrt(Math.PI) * sigmaVox, 1.5);

async function shot(v3d: Page, name: string): Promise<Buffer> {
  let prev: Buffer | null = null, cur: Buffer = Buffer.alloc(0);
  for (let i = 0; i < 10; i++) {
    await v3d.waitForTimeout(700);
    cur = await v3d.screenshot();
    if (prev && cur.equals(prev)) break;
    prev = cur;
  }
  fs.writeFileSync(path.join(OUT, `${name}.png`), cur);
  return cur;
}
async function pngDiff(page: Page, a: Buffer, b: Buffer): Promise<number> {
  await page.evaluate("globalThis.__name = (f) => f");
  return (await page.evaluate(async ({ a, b }) => {
    const dec = async (s: string) => {
      const bin = Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
      const bmp = await createImageBitmap(new Blob([bin], { type: "image/png" }));
      const cv = document.createElement("canvas"); cv.width = bmp.width; cv.height = bmp.height;
      const ctx = cv.getContext("2d", { willReadFrequently: true })!; ctx.drawImage(bmp, 0, 0);
      return ctx.getImageData(0, 0, cv.width, cv.height);
    };
    const A = await dec(a), B = await dec(b);
    if (A.width !== B.width || A.height !== B.height) return -1;
    let s = 0;
    for (let i = 0; i < A.data.length; i += 4) s += (Math.abs(A.data[i] - B.data[i]) + Math.abs(A.data[i + 1] - B.data[i + 1]) + Math.abs(A.data[i + 2] - B.data[i + 2])) / 3;
    return s / (A.width * A.height);
  }, { a: a.toString("base64"), b: b.toString("base64") })) as number;
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  const gen = path.join(OUT, "data");
  fs.rmSync(gen, { recursive: true, force: true });
  execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-sphere-ct-phantom.py"), gen, "--spheres", JSON.stringify([{ c: [10, 0, 0], r: 36, v: 300 }, { c: [-30, 0, 0], r: 6, v: 400 }]), "--n", String(N), "--bg", "0", "--noise-sd", String(NOISE), "--patient-id", "PH-SMOOTH"], { stdio: "pipe" });
  const userData = path.join(OUT, "userdata");
  fs.rmSync(userData, { recursive: true, force: true });
  fs.mkdirSync(userData, { recursive: true });
  const prefs = (control: boolean) => fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ enabled: true, includePhi: false, allowAnalysis: false, allowViewerControl: control }));
  prefs(false);

  const d = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${userData}`] });
  await d.start();
  let mcp: McpStdio | null = null;
  const seen: string[] = [];
  try {
    await resetDb(d.ports.http);
    await d.page.evaluate("localStorage.setItem('graphy.update.skipVersion', '0.6.2'); localStorage.setItem('graphy.locale','ja')");
    await d.page.reload({ waitUntil: "domcontentloaded" });
    await importPaths(d.ports.http, [gen]);
    await d.page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await openFirstSeriesInViewer(d.page, createStepRecorder());

    const endpoint = path.join(userData, "mcp-endpoint.json");
    for (let i = 0; i < 300 && !fs.existsSync(endpoint); i++) await new Promise((r) => setTimeout(r, 200));
    await d.app.evaluate(({ dialog }) => {
      (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async () => ({ response: 0, checkboxChecked: false });
    });
    mcp = McpStdio.fromRepo(endpoint, "smoothing-check");
    await mcp.init();
    const call = async (tool: string, args: Record<string, unknown> = {}) => {
      const r = await mcp!.call(tool, args);
      seen.push(r.text);
      return r;
    };
    const names = async () => ((await mcp!.request("tools/list")).result as { tools: { name: string }[] }).tools.map((t) => t.name);

    console.log("\n[1] 許可がオフ・3D 窓なし");
    check(!(await names()).includes("set_3d_smoothing"), "許可がオフなら set_3d_smoothing は一覧に出ない");
    check(/control-disabled/.test((await call("set_3d_smoothing", { sigmaMm: 1 })).text), "オフで呼ぶと control-disabled");
    prefs(true);
    const nv = await call("set_3d_smoothing", { sigmaMm: 1 });
    check(nv.isError && /no-viewer/.test(nv.text), "3D 窓が無ければ no-viewer", nv.text);
    check((await names()).includes("set_3d_smoothing"), "許可をオンにすると一覧に出る");

    const open3d = async (): Promise<Page> => {
      const v = await d.waitForNewPage(() => d.page.locator('button[title="3D Viewer"]').click(), (u) => u.includes("viewer3d"));
      await v.locator('[data-testid="viewer3d-mode-mip"]').waitFor({ timeout: 180_000 });
      await v.locator('[data-testid="viewer3d-mode-mip"]').click();
      await v.waitForTimeout(4000);
      return v;
    };
    const dbg = <T>(v: Page, code: string): Promise<T> => v.evaluate(`window.__graphyDebug.${code}`) as Promise<T>;
    const mapper = (v: Page) => dbg<{ mean: number; std: number; smoothed: boolean } | null>(v, `getViewer3dMapperInput(${JSON.stringify(BIG)})`);
    const state = async () => {
      const r = await call("get_3d_state");
      return { r, j: r.json as { smoothingSigmaMm?: number; smoothingComputing?: boolean; cuts?: number } | null };
    };
    const waitIdle = async () => {
      for (let i = 0; i < 100; i++) {
        const s = await state();
        if (s.j && s.j.smoothingComputing === false) return s;
        await new Promise((r) => setTimeout(r, 200));
      }
      return state();
    };
    const openDialog = async (v: Page) => {
      await v.getByRole("button", { name: "表示", exact: true }).click();
      await v.getByTestId("viewer3d-menu-smoothing").click();
      await v.getByTestId("smooth-dialog").waitFor({ timeout: 20_000 });
    };

    console.log("\n[2] 基準: 平滑化なしの描画と、ダイアログで σ=1.5 を選んだ描画");
    let v3d = await open3d();
    const s0 = await state();
    check(!s0.r.isError && s0.j?.smoothingSigmaMm === 0 && s0.j.smoothingComputing === false, "get_3d_state に smoothingSigmaMm:0・smoothingComputing:false", s0.r.text.slice(0, 300));
    const base = await mapper(v3d);
    check(!!base && !base.smoothed && base.std > NOISE * 0.9 && base.std < NOISE * 1.1, "（前提）描画の入力は雑音入りで、平滑化されていない", base);
    const sDef = await shot(v3d, "01-default");
    await v3d.close().catch(() => {});
    v3d = await open3d();
    const sDef2 = await shot(v3d, "02-default-session2");
    const floor = await pngDiff(v3d, sDef, sDef2);
    await openDialog(v3d);
    await v3d.evaluate(() => {
      const el = document.querySelector('[data-testid="smooth-sigma"]') as HTMLInputElement;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, "1.5");
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await waitIdle();
    await v3d.getByTestId("smooth-close").click();
    const sUi = await shot(v3d, "03-ui-sigma1.5");
    await v3d.close().catch(() => {});

    console.log("\n[3] MCP で σ=1.5（ダイアログを開いたまま）");
    v3d = await open3d();
    await openDialog(v3d);
    const set = await call("set_3d_smoothing", { sigmaMm: 1.5 });
    const sj = set.json as { sigmaMm?: number; computing?: boolean } | null;
    check(!set.isError && sj?.sigmaMm === 1.5 && typeof sj.computing === "boolean", "適用できた（sigmaMm・computing だけが返る）", set.text);
    check(Object.keys(sj ?? {}).sort().join() === "computing,sigmaMm", "返す項目は sigmaMm と computing だけ", Object.keys(sj ?? {}));
    const idle = await waitIdle();
    check(idle.j?.smoothingSigmaMm === 1.5 && idle.j.smoothingComputing === false, "get_3d_state で、計算が終わって σ=1.5 になったと分かる", idle.r.text.slice(0, 300));
    check(/1\.5 mm/.test((await v3d.getByTestId("smooth-sigma-value").textContent()) ?? ""), "開いているダイアログの表示が MCP の値に追従");
    await v3d.getByTestId("smooth-close").click();
    const m = await mapper(v3d);
    const ratio = (m?.std ?? 0) / (base?.std ?? 1);
    const t15 = theory(1.5);
    check(!!m?.smoothed && ratio > t15 * 0.85 && ratio < t15 * 1.15, `描画の入力の標準偏差の比が理論値 ${t15.toFixed(4)} の ±15% 以内`, { ratio, t15 });
    const sMcp = await shot(v3d, "04-mcp-sigma1.5");
    const dUi = await pngDiff(v3d, sUi, sMcp), dDef = await pngDiff(v3d, sDef, sMcp);
    console.log(`  雑音の床 ${floor.toFixed(3)}／MCP とダイアログの描画の差 ${dUi.toFixed(3)}／MCP と平滑化なしの描画の差 ${dDef.toFixed(3)}`);
    check(dUi <= floor * 1.5 + 0.02 && dUi < dDef / 3, "MCP で適用した描画が、ダイアログで選んだ描画と一致（雑音の床の範囲）", { floor, dUi, dDef });
    check(dDef > floor * 3 + 0.05, "適用後の描画は平滑化なしの描画と違う（前提）", { floor, dDef });

    console.log("\n[4] 0 で戻す・エラー");
    const off = await call("set_3d_smoothing", { sigmaMm: 0 });
    check(!off.isError && (off.json as { sigmaMm?: number } | null)?.sigmaMm === 0, "sigmaMm:0 で戻せる", off.text);
    await waitIdle();
    const mb = await mapper(v3d);
    check(!!mb && !mb.smoothed && mb.std === base?.std, "描画の入力が元の配列に戻る", mb);
    for (const bad of [{}, { sigmaMm: -1 }, { sigmaMm: 3.5 }, { sigmaMm: "1" }, { sigmaMm: 1, extra: 1 }]) {
      const b = await call("set_3d_smoothing", bad);
      check(b.isError && /(bad|missing|unknown)-arg/.test(b.text), `不正な引数は拒否される: ${JSON.stringify(bad)}`, b.text);
    }
    check((await state()).j?.smoothingSigmaMm === 0, "不正な呼び出しで状態は変わらない");

    console.log("\n[5] 監査・患者情報");
    const audit = fs.readFileSync(path.join(userData, "mcp-audit.jsonl"), "utf8");
    check(/set_3d_smoothing/.test(audit), "監査ログにツール名が残る");
    const journal = path.join(userData, "assistant-journal.jsonl");
    check(fs.existsSync(journal) && /set3dSmoothing/.test(fs.readFileSync(journal, "utf8")) && /mcp:smoothing-check/.test(fs.readFileSync(journal, "utf8")), "操作の記録に set3dSmoothing が mcp:<クライアント名> で残る");
    check(!seen.some((t) => /PH-SMOOTH|PHANTOM|1\.2\.826|Digital sphere|Spheres/.test(t)) && !audit.includes("PH-SMOOTH"), "応答・監査に患者の値・UID が無い");
    await v3d.close().catch(() => {});
  } finally {
    mcp?.close();
    await d.stop().catch(() => {});
  }
  process.exitCode = summary() ? 1 : 0;
}

void main();

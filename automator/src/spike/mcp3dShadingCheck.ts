/*
 * MCP の 3D 陰影プリセット（list_3d_shading_presets・apply_3d_shading_preset）の実機検証。
 * 実際の中継（stdio）から呼び、適用後の 3D の描画を、ダイアログで同じプリセットを選んだ描画と画素で突き合わせる。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=19690 GRAPHY_AUTOMATOR_SCP_PORT=19691 GRAPHY_AUTOMATOR_VITE_PORT=19693 \
 *          timeout 1500 npx tsx src/spike/mcp3dShadingCheck.ts
 * MCP_SHADING_NEG=1 は負例（適用を外した本体に対して走らせ、落ちることを見る）。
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

const OUT = path.join(AUTOMATOR_ROOT, ".results", "mcp-3d-shading");
const { check, summary } = createChecker();

const PARAMS = { enabled: true, ambient: 0.55, diffuse: 0.25, specular: 0.85, specularPower: 30, gradientOpacity: false, gradientOpacityMin: 0, gradientOpacityMax: 500, computeNormalFromOpacity: false, scattering: 0.2, giReach: 0.9, anisotropy: -0.4, ambientOcclusion: false };
const preset = (id: string, name: string, over: Record<string, unknown> = {}, pathTrace?: Record<string, number>) => JSON.stringify({ v: 1, id, name, params: { ...PARAMS, ...over }, ...(pathTrace ? { pathTrace } : {}) });
/** aaaa1111 だけが持つ、シネマティックモードの光と質感（残りは既定で補われる）。他のプリセットは古い形（無し）。 */
const LOOK_A = { exposure: 0.8, lightAzimuthDeg: -45, clearcoat: 0.6 };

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
  execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-sphere-ct-phantom.py"), gen, "--spheres", JSON.stringify([{ c: [0, 0, 0], r: 22, v: 1200 }, { c: [-26, 10, 8], r: 10, v: 600 }, { c: [24, -14, -10], r: 12, v: 900 }]), "--n", "96", "--patient-id", `PH-SHADE-${Date.now() % 100000}`]);
  const userData = path.join(OUT, "userdata");
  fs.rmSync(userData, { recursive: true, force: true });
  fs.mkdirSync(userData, { recursive: true });
  const prefs = (control: boolean) => fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ enabled: true, includePhi: false, allowAnalysis: false, allowViewerControl: control }));
  prefs(false);

  const d = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${userData}`] });
  await d.start();
  let mcp: McpStdio | null = null;
  const seen: string[] = [];
  const http = `http://localhost:${d.ports.http}/api/settings`;
  const settings = async (): Promise<Record<string, string>> => (await (await fetch(http)).json()) as Record<string, string>;
  const put = async (u: Record<string, string>) => (await fetch(http, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(u) })).status;
  try {
    await resetDb(d.ports.http);
    const stale = Object.entries(await settings()).filter(([k, v]) => k.startsWith("cine.preset.") && v !== "").map(([k]) => k);
    if (stale.length) await put(Object.fromEntries(stale.map((k) => [k, ""])));
    await d.page.evaluate("localStorage.setItem('graphy.update.skipVersion', '0.6.2'); localStorage.setItem('graphy.locale','ja')");
    await d.page.reload({ waitUntil: "domcontentloaded" });
    await importPaths(d.ports.http, [gen]);
    await d.page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await openFirstSeriesInViewer(d.page, createStepRecorder());

    const endpoint = path.join(userData, "mcp-endpoint.json");
    for (let i = 0; i < 300 && !fs.existsSync(endpoint); i++) await new Promise((r) => setTimeout(r, 200));
    console.log(`  受け口の発見ファイル: ${fs.existsSync(endpoint) ? "あり" : "なし"}`);
    await d.app.evaluate(({ dialog }) => {
      (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async () => ({ response: 0, checkboxChecked: false });
    });
    mcp = McpStdio.fromRepo(endpoint, "shading-check");
    try {
      await mcp.init();
    } catch (e) {
      console.log(`  MCP 接続に失敗: ${String(e)} ／ stderr: ${(mcp as unknown as { stderr: string }).stderr.slice(0, 600)}`);
      throw e;
    }
    const call = async (tool: string, args: Record<string, unknown> = {}) => {
      const r = await mcp!.call(tool, args);
      seen.push(r.text);
      return r;
    };
    const names = async () => ((await mcp!.request("tools/list")).result as { tools: { name: string }[] }).tools.map((t) => t.name);

    console.log("\n[1] 準備: 保存済みプリセットを置く");
    ok(await put({ "cine.preset.aaaa1111": preset("aaaa1111", "施設A 軟部", {}, LOOK_A), "cine.preset.bbbb2222": preset("bbbb2222", "広い値域", { gradientOpacity: true, gradientOpacityMin: -90000, gradientOpacityMax: 90000 }), "cine.preset.cccc3333": preset("cccc3333", "同名"), "cine.preset.dddd4444": preset("dddd4444", "同名"), "cine.preset.bad00001": "{" }) < 300, "プリセット 4 件と壊れた 1 件を設定ストアへ置けた");
    function ok(c: boolean, label: string, m?: unknown) { check(c, label, m); }

    console.log("\n[2] 許可がオフ・3D 窓なし");
    const off = await names();
    check(off.includes("list_3d_shading_presets") && !off.includes("apply_3d_shading_preset"), "一覧は出て、適用は出ない");
    check(/control-disabled/.test((await call("apply_3d_shading_preset", { id: "aaaa1111" })).text), "オフで適用すると control-disabled");
    const l0 = await call("list_3d_shading_presets");
    check(l0.isError && /no-viewer/.test(l0.text), "3D 窓が無ければ一覧も no-viewer", l0.text);
    prefs(true);
    const n0 = await call("apply_3d_shading_preset", { id: "aaaa1111" });
    check(n0.isError && /no-viewer/.test(n0.text), "3D 窓が無ければ適用も no-viewer", n0.text);

    const open3d = async (): Promise<Page> => {
      const v = await d.waitForNewPage(() => d.page.locator('button[title="3D Viewer"]').click(), (u) => u.includes("viewer3d"));
      await v.locator('[data-testid="viewer3d-mode-slab"]').waitFor({ timeout: 180_000 });
      await v.waitForTimeout(5000);
      return v;
    };
    const openDialog = async (v: Page) => {
      await v.getByRole("button", { name: "設定", exact: true }).click();
      await v.getByText("Cinematic レンダリング設定…").click();
      await v.getByTestId("cine-preset-select").waitFor({ state: "visible", timeout: 20_000 });
    };
    const closeDialog = async (v: Page) => {
      await v.getByRole("button", { name: "閉じる", exact: true }).click();
      await v.getByTestId("cine-preset-select").waitFor({ state: "detached", timeout: 10_000 });
    };

    console.log("\n[3] 一覧");
    let v3d = await open3d();
    const sDef = await shot(v3d, "01-default");
    const l1 = await call("list_3d_shading_presets");
    const j1 = l1.json as { presets?: { id: string; name: string; params: Record<string, unknown>; pathTrace?: Record<string, number>; isDefault: boolean }[]; broken?: number } | null;
    check(!l1.isError && j1?.presets?.length === 4 && j1.broken === 1, "保存済み 4 件・壊れた 1 件", l1.text.slice(0, 300));
    const a = j1?.presets?.find((p) => p.id === "aaaa1111");
    check(!!a && JSON.stringify(a.params) === JSON.stringify(JSON.parse((await settings())["cine.preset.aaaa1111"]).params), "一覧の 12 個の値が設定ストアの値と一致");
    check(j1?.presets?.map((x) => x.name).sort().join("|") === ["同名", "同名", "広い値域", "施設A 軟部"].sort().join("|"), "利用者が付けた名前がそのまま返る", j1?.presets?.map((x) => x.name));
    check(!!a && Object.keys(a.params).length === 13, "値の項目数（陰影の有効を含めて 13）", Object.keys(a?.params ?? {}).length);
    const lookOf = async (v: Page) => (await v.evaluate("window.__graphyDebug.getCinematicLook()")) as Record<string, number>;
    const lookDef = await lookOf(v3d);
    check(!!a?.pathTrace && Object.keys(a.pathTrace).length === 9 && a.pathTrace.exposure === 0.8 && a.pathTrace.lightAzimuthDeg === -45 && a.pathTrace.clearcoat === 0.6 && a.pathTrace.roughness === lookDef.roughness, "一覧に光と質感（pathTrace）の 9 個が返る。保存した 3 個は保存値、残りは既定", a?.pathTrace);
    const old = j1?.presets?.find((p) => p.id === "bbbb2222");
    check(!!old?.pathTrace && JSON.stringify(old.pathTrace) === JSON.stringify(lookDef), "光と質感の無い古い形のプリセットは、既定の値で返る", old?.pathTrace);

    console.log("\n[4] 描画の基準: ダイアログで選んだ描画");
    await v3d.close().catch(() => {});
    v3d = await open3d();
    const sDef2 = await shot(v3d, "02-default-session2");
    const floor = await pngDiff(v3d, sDef, sDef2);
    await openDialog(v3d);
    await v3d.getByTestId("cine-preset-select").selectOption({ value: "aaaa1111" });
    await v3d.waitForTimeout(800);
    await closeDialog(v3d);
    const sUi = await shot(v3d, "03-ui-selected");
    await v3d.close().catch(() => {});

    console.log("\n[5] MCP で適用（ダイアログを開いたまま）");
    v3d = await open3d();
    await openDialog(v3d);
    const lookBefore = await lookOf(v3d);
    const ap = await call("apply_3d_shading_preset", { id: "aaaa1111" });
    const aj = ap.json as { applied?: string; clamped?: boolean } | null;
    check(!ap.isError && aj?.applied === "aaaa1111" && aj.clamped === false, "id で適用できた（applied・clamped:false）", ap.text);
    await v3d.waitForTimeout(800);
    check((await v3d.getByTestId("cine-preset-select").inputValue()) === "aaaa1111", "開いているダイアログの選択が追従");
    const lookAfter = await lookOf(v3d);
    check(lookBefore.exposure === 1.5 && lookAfter.exposure === 0.8 && lookAfter.lightAzimuthDeg === -45 && lookAfter.clearcoat === 0.6, "適用で、光と質感も変わる（露出 1.5 → 0.8 など）", { lookBefore, lookAfter });
    check((await v3d.getByTestId("cine-look-exposure-value").textContent()) === "0.80", "開いているダイアログの光と質感の表示も追従");
    check((await v3d.evaluate(`(() => { const r = document.querySelector('[data-testid="cine-preset-row"]').parentElement; return Array.from(r.querySelectorAll('input[type=checkbox]')).filter(i => !i.closest('[data-testid="cine-preset-row"]'))[0].checked; })()`)) === true, "ダイアログの陰影チェックが ON");
    await closeDialog(v3d);
    const sMcp = await shot(v3d, "04-mcp-applied");
    const dMcpUi = await pngDiff(v3d, sUi, sMcp), dMcpDef = await pngDiff(v3d, sDef, sMcp);
    console.log(`  雑音の床 ${floor.toFixed(3)}／MCP とダイアログの描画の差 ${dMcpUi.toFixed(3)}／MCP と既定の描画の差 ${dMcpDef.toFixed(3)}`);
    check(dMcpUi <= floor * 1.5 + 0.02 && dMcpUi < dMcpDef / 3, "適用後の描画が、ダイアログで選んだ描画と一致（雑音の床の範囲）", { floor, dMcpUi, dMcpDef });
    check(dMcpDef > floor * 3, "適用後の描画は既定の描画と違う（前提）", { floor, dMcpDef });

    console.log("\n[6] 名前・値域・エラー");
    const byName = await call("apply_3d_shading_preset", { name: "施設A 軟部" });
    check(!byName.isError && (byName.json as { applied?: string } | null)?.applied === "aaaa1111", "名前で適用できる", byName.text);
    const wide = await call("apply_3d_shading_preset", { id: "bbbb2222" });
    check(!wide.isError && (wide.json as { clamped?: boolean } | null)?.clamped === true, "値域外の勾配不透明度は丸めて clamped:true", wide.text);
    check((await lookOf(v3d)).exposure === 1.5, "古い形のプリセットを適用すると、光と質感は既定に戻る", await lookOf(v3d));
    const amb = await call("apply_3d_shading_preset", { name: "同名" });
    check(amb.isError && /preset-ambiguous/.test(amb.text), "名前が重複すれば preset-ambiguous", amb.text);
    const nf = await call("apply_3d_shading_preset", { id: "zzzz9999" });
    check(nf.isError && /preset-not-found/.test(nf.text), "未知の id は preset-not-found", nf.text);
    for (const bad of [{}, { id: "aaaa1111", name: "x" }, { id: "AB" }, { name: "" }]) {
      const b = await call("apply_3d_shading_preset", bad);
      check(b.isError && /bad-arg/.test(b.text), `不正な引数は bad-arg: ${JSON.stringify(bad)}`, b.text);
    }
    const kept = await settings();
    check(!!kept["cine.preset.aaaa1111"] && !!kept["cine.preset.bbbb2222"] && JSON.parse(kept["cine.preset.bbbb2222"]).params.gradientOpacityMax === 90000, "適用しても保存済みのプリセットは変わらない（丸めた値を書き戻さない）");

    console.log("\n[7] 監査・患者情報");
    const audit = fs.readFileSync(path.join(userData, "mcp-audit.jsonl"), "utf8");
    check(/apply_3d_shading_preset/.test(audit) && /list_3d_shading_presets/.test(audit), "監査ログにツール名が残る");
    check(/"outcome":"preset-not-found"/.test(audit) && /"outcome":"preset-ambiguous"/.test(audit), "監査ログに結果の符号が残る");
    const journal = path.join(userData, "assistant-journal.jsonl");
    check(fs.existsSync(journal) && /apply3dShading/.test(fs.readFileSync(journal, "utf8")) && /mcp:shading-check/.test(fs.readFileSync(journal, "utf8")), "操作の記録に apply3dShading が mcp:<クライアント名> で残る");
    check(!seen.some((t) => /PH-SHADE|PHANTOM|1\.2\.826|Digital sphere|Spheres/.test(t)) && !audit.includes("PH-SHADE"), "応答・監査に患者の値・UID が無い");
  } finally {
    mcp?.close();
    await d.stop().catch(() => {});
  }
  process.exitCode = summary() ? 1 : 0;
}

void main();

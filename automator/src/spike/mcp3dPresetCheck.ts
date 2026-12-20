/*
 * MCP の 3D VR プリセット（list_3d_presets・apply_3d_preset）の実機検証。実際の中継（stdio）から呼び、
 * 適用後の色・不透明度の関数と陰影を、画面の選択欄で選んだときと突き合わせる。名前は患者情報の設定がオンのときだけ返る。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=… GRAPHY_AUTOMATOR_SCP_PORT=… GRAPHY_AUTOMATOR_VITE_PORT=… npx tsx src/spike/mcp3dPresetCheck.ts
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { McpStdio } from "./mcpStdioClient.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "mcp-3d-preset");
const { check, summary } = createChecker();

const CINE = { enabled: true, ambient: 0.55, diffuse: 0.25, specular: 0.85, specularPower: 30, gradientOpacity: false, gradientOpacityMin: 0, gradientOpacityMax: 500, computeNormalFromOpacity: false, scattering: 0.2, giReach: 0.9, anisotropy: -0.4, ambientOcclusion: false };
const preset = (id: string, name: string, group: string) =>
  JSON.stringify({ v: 1, id, name, group, modality: "CT", lut: { v: 1, id: "lutaaaa1", n: name, r: 1, a: { u: "" }, s: [{ k: "p", p: [[-1000, 0], [100, 0], [900, 0.4], [3000, 0.4]] }], b: [500], c: [[0, 255, 0], [255, 0, 255]] }, cine: CINE });

type Lut = { rgba: number[]; cine: Record<string, unknown> };
const same = (a: Lut, b: Lut) => a.rgba.length === 1024 && a.rgba.every((v, i) => v === b.rgba[i]) && JSON.stringify(a.cine) === JSON.stringify(b.cine);

async function main(): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  const gen = path.join(OUT, "data");
  fs.rmSync(gen, { recursive: true, force: true });
  execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-sphere-ct-phantom.py"), gen, "--spheres", JSON.stringify([{ c: [0, 0, 0], r: 22, v: 1200 }, { c: [-26, 10, 8], r: 10, v: 600 }]), "--n", "96", "--patient-id", `PH-P3DM-${Date.now() % 100000}`]);
  const userData = path.join(OUT, "userdata");
  fs.rmSync(userData, { recursive: true, force: true });
  fs.mkdirSync(userData, { recursive: true });
  const prefs = (control: boolean, includePhi = false) => fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ enabled: true, includePhi, allowAnalysis: false, allowViewerControl: control }));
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
    const stale = Object.entries(await settings()).filter(([k, v]) => k.startsWith("viewer3d.preset.") && v !== "").map(([k]) => k);
    if (stale.length) await put(Object.fromEntries(stale.map((k) => [k, ""])));
    check((await put({ "viewer3d.preset.aaaa1111": preset("aaaa1111", "施設A胸部", "秘密の群"), "viewer3d.preset.cccc3333": preset("cccc3333", "同名", ""), "viewer3d.preset.dddd4444": preset("dddd4444", "同名", "") })) < 300, "プリセット 3 件を設定ストアへ置けた");
    const storedBefore = JSON.stringify(Object.entries(await settings()).filter(([k]) => k.startsWith("viewer3d.preset.")).sort());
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
    mcp = McpStdio.fromRepo(endpoint, "preset-check");
    await mcp.init();
    const call = async (tool: string, args: Record<string, unknown> = {}) => {
      const r = await mcp!.call(tool, args);
      seen.push(r.text);
      return r;
    };
    const names = async () => ((await mcp!.request("tools/list")).result as { tools: { name: string }[] }).tools.map((t) => t.name);

    console.log("\n[1] 許可がオフ・3D 窓なし");
    const off = await names();
    check(off.includes("list_3d_presets") && !off.includes("apply_3d_preset"), "一覧は出て、適用は出ない");
    check(/control-disabled/.test((await call("apply_3d_preset", { id: "aaaa1111" })).text), "オフで適用すると control-disabled");
    prefs(true);
    check(/no-viewer/.test((await call("apply_3d_preset", { id: "aaaa1111" })).text), "3D 窓が無ければ no-viewer");

    const v = await d.waitForNewPage(() => d.page.locator('button[title="3D Viewer"]').click(), (u) => u.includes("viewer3d"));
    await v.locator('[data-testid="viewer3d-mode-slab"]').waitFor({ timeout: 180_000 });
    await v.getByTestId("viewer3d-mode-vr").click();
    await v.waitForTimeout(5000);
    const lut = async () => (await v.evaluate("window.__graphyDebug.getLut3d()")) as Lut;
    const sel = v.getByTestId("viewer3d-vr-preset");
    const choose = async (value: string) => { await sel.selectOption(value); await v.waitForTimeout(800); };

    console.log("\n[2] 画面で選んだ値と、MCP で当てた値");
    await choose("user:aaaa1111");
    const ui = await lut();
    await choose("none");
    const none = await lut();
    await choose("CT-AAA");
    const aaa = await lut();
    check(!same(ui, aaa) && !same(ui, none), "（前提）3 つの状態は互いに違う");
    const ap = await call("apply_3d_preset", { id: "aaaa1111" });
    await v.waitForTimeout(800);
    check(!ap.isError && (ap.json as { applied?: string } | null)?.applied === "aaaa1111", "id で適用できた", ap.text);
    check(same(await lut(), ui), "色・不透明度の 256 段と陰影が、画面で選んだときと一致");
    check((await sel.inputValue()) === "user:aaaa1111", "選択欄もそのプリセットになる", await sel.inputValue());
    await v.screenshot({ path: path.join(OUT, "applied.png") });
    const b = await call("apply_3d_preset", { id: "CT-AAA" });
    await v.waitForTimeout(800);
    check(!b.isError && same(await lut(), aaa) && (await sel.inputValue()) === "CT-AAA", "組み込みを当てられる", b.text);
    // 本体が足した既定のプリセット（頭頸部）も、組み込みとして当てられる
    const hn = await call("apply_3d_preset", { id: "CT-Head-Neck-Muscle" });
    await v.waitForTimeout(800);
    const hnLut = await lut();
    check(!hn.isError && (await sel.inputValue()) === "CT-Head-Neck-Muscle" && !same(hnLut, aaa) && !same(hnLut, none), "本体が足した既定のプリセットを当てられ、画の設定が変わる", hn.text);
    await v.screenshot({ path: path.join(OUT, "applied-head-neck.png") });
    const hnList = (await call("list_3d_presets", {})).json as { builtin?: string[] } | null;
    check(!!hnList?.builtin?.includes("CT-Head-Neck-Muscle") && !!hnList.builtin.includes("CT-Head-Neck-Translucent"), "一覧の組み込みに 2 件が出る", JSON.stringify(hnList?.builtin));
    await call("apply_3d_preset", { id: "none" });
    await v.waitForTimeout(800);
    check((await sel.inputValue()) === "none" && JSON.stringify((await lut()).rgba) === JSON.stringify(none.rgba), "none で戻せる");

    console.log("\n[3] 名前と患者情報の設定");
    const hidden = await call("list_3d_presets");
    const hj = hidden.json as { builtin?: string[]; presets?: { id: string; group: string | null; name?: string }[] } | null;
    check(!hidden.isError && hj?.presets?.length === 3 && !!hj.builtin?.includes("CT-Bone"), "一覧: 自作 3 件と組み込み", hidden.text.slice(0, 300));
    check(!/施設A胸部|秘密の群|同名|groupName|"name"/.test(hidden.text) && hj?.presets?.find((p) => p.id === "aaaa1111")?.group === "g1", "設定オフでは名前・グループ名が出ず、番号だけ", hidden.text);
    const byName = await call("apply_3d_preset", { name: "施設A胸部" });
    await v.waitForTimeout(800);
    check(!byName.isError && same(await lut(), ui) && !byName.text.includes("施設A胸部"), "設定オフでも名前で適用でき、返事に名前が無い", byName.text);
    prefs(true, true);
    const shown = await call("list_3d_presets");
    check(shown.text.includes("施設A胸部") && shown.text.includes("秘密の群"), "設定オンでは名前とグループ名が返る", shown.text.slice(0, 300));
    seen.pop();
    prefs(true);

    console.log("\n[4] 失敗");
    for (const [args, code] of [[{ name: "同名" }, "preset-ambiguous"], [{ id: "zzzz9999" }, "preset-not-found"], [{}, "bad-arg"], [{ id: "a/b" }, "bad-arg"]] as const) {
      const r = await call("apply_3d_preset", args);
      check(r.isError && r.text.includes(code), `${JSON.stringify(args)} は ${code}`, r.text);
    }
    await choose("none");
    await v.getByTestId("viewer3d-mode-mip").click();
    await v.waitForTimeout(1500);
    const mip = await lut();
    const r = await call("apply_3d_preset", { id: "aaaa1111" });
    await v.waitForTimeout(800);
    check(r.isError && /not-vr-mode/.test(r.text) && JSON.stringify((await lut()).rgba) === JSON.stringify(mip.rgba), "MIP 表示では not-vr-mode で、何も変えない", r.text);

    console.log("\n[5] 保存値・監査・患者情報");
    check(JSON.stringify(Object.entries(await settings()).filter(([k]) => k.startsWith("viewer3d.preset.")).sort()) === storedBefore, "適用しても保存値は変わらない");
    const audit = fs.readFileSync(path.join(userData, "mcp-audit.jsonl"), "utf8");
    check(/apply_3d_preset/.test(audit) && /list_3d_presets/.test(audit) && /"outcome":"not-vr-mode"/.test(audit), "監査ログにツール名と結果が残る");
    check(!seen.some((t) => /PH-P3DM|1\.2\.826|施設A胸部|秘密の群/.test(t)) && !audit.includes("PH-P3DM") && !audit.includes("施設A胸部"), "設定オフの応答・監査に患者の値・UID・名前が無い");
    await put({ "viewer3d.preset.aaaa1111": "", "viewer3d.preset.cccc3333": "", "viewer3d.preset.dddd4444": "" });
  } finally {
    mcp?.close();
    await d.stop().catch(() => {});
  }
  process.exitCode = summary() ? 1 : 0;
}

void main();

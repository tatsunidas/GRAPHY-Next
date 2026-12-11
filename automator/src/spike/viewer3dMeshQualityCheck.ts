/*
 * 3D ビューアの「面の品質」（できた面の間引き・平滑化）の実アプリ検査（ダイアログと MCP の両方）。
 *
 * 合成 CT（中心が原点・半径 18 mm の球）からしきい値の面を作り、
 *  - ダイアログを既定のまま［計算］→［面を追加］: 三角形が半分になり、閉じたまま、頂点の半径・体積が式と合う。元の面は変わらない
 *  - 追加した面を STL に書き出し、本体の関数を使わずに（Python で）三角形数と体積を数えて、画面の値と一致する
 *  - 書き出した STL（頂点が重複し、面積 0 の三角形を含む形）を読み込むと体積が出て、「修復 / 検証」でも閉じていて、
 *    修復した面・間引いた面も閉じたまま
 *  - 指定を変えると［面を追加］が押せない／ROI の物体ではボタンが無効
 *  - MCP: simplify_3d_surface（許可オフ・不正な引数・存在しない id・上限・名前を返さない）
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=19690 GRAPHY_AUTOMATOR_SCP_PORT=19691 GRAPHY_AUTOMATOR_VITE_PORT=19693 \
 *          timeout 900 npx tsx src/spike/viewer3dMeshQualityCheck.ts
 * 前提: backend jar、frontend で `npm run build:mcp` 済み。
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

const OUT = path.join(AUTOMATOR_ROOT, ".results", "viewer3d-mesh-quality");
const { check, summary } = createChecker();

const N = 128;
const R = 18;
const TRUE_VOL = (4 / 3) * Math.PI * R ** 3;
const O = [0, 0, 0];

interface Stat {
  id: string; name: string; kind: string; origin: string | null; volumeMm3: number | null; surfaceAreaMm2: number | null;
  numTriangles: number | null; r: { min: number; max: number } | null;
}
const dbg = <T>(p: Page, code: string): Promise<T> => p.evaluate(`window.__graphyDebug.${code}`) as Promise<T>;
const stats = (p: Page) => dbg<Stat[]>(p, `getSceneMeshStats(${JSON.stringify(O)})`);
const num = (s: string | null) => Number((s ?? "").replace(/[^0-9.]/g, ""));
const text = (p: Page, id: string) => p.getByTestId(id).textContent();

/** バイナリ STL を、本体のコードを使わずに数える。 */
const PY_STL = `
import sys, struct
d = open(sys.argv[1], "rb").read()
n = struct.unpack_from("<I", d, 80)[0]
assert len(d) == 84 + 50 * n, (len(d), n)
v = 0.0
for i in range(n):
    a, b, c = (struct.unpack_from("<3f", d, 84 + 50 * i + 12 + 12 * k) for k in range(3))
    v += a[0]*(b[1]*c[2]-b[2]*c[1]) - a[1]*(b[0]*c[2]-b[2]*c[0]) + a[2]*(b[0]*c[1]-b[1]*c[0])
print(n, abs(v) / 6, len(d))
`;

async function select(p: Page, id: string): Promise<void> {
  await p.getByTestId(`scene3d-row-${id}`).click();
}

async function exportStl(p: Page, to: string): Promise<void> {
  await p.evaluate(`(() => {
    const orig = URL.createObjectURL.bind(URL);
    window.__stl = null;
    URL.createObjectURL = (b) => { window.__stl = b; URL.createObjectURL = orig; return orig(b); };
    HTMLAnchorElement.prototype.__click = HTMLAnchorElement.prototype.__click || HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () { if (!this.download) this.__click(); };
  })()`);
  await p.getByRole("button", { name: /STL を書き出し|Export STL/ }).click();
  const b64 = (await p.evaluate(`new Promise((res) => { const f = new FileReader(); f.onload = () => res(f.result.split(",")[1]); f.readAsDataURL(window.__stl); })`)) as string;
  fs.writeFileSync(to, Buffer.from(b64, "base64"));
}

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  const userData = path.join(OUT, "userdata");
  fs.mkdirSync(userData, { recursive: true });
  const prefs = (control: boolean) => fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ enabled: true, includePhi: false, allowAnalysis: false, allowViewerControl: control }));
  prefs(false);
  const dir = path.join(OUT, "p1");
  execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-sphere-ct-phantom.py"), dir, "--spheres", JSON.stringify([{ c: O, r: R, v: 700 }]), "--n", String(N), "--bg", "-1000", "--patient-id", "PH-MQUAL"], { stdio: "pipe" });

  const d = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${userData}`] });
  await d.start();
  let mcp: McpStdio | null = null;
  const seen: string[] = [];
  try {
    const page = d.page;
    await resetDb(d.ports.http);
    await page.evaluate("localStorage.setItem('graphy.update.skipVersion', '0.6.2'); localStorage.setItem('graphy.locale','ja')");
    await page.reload({ waitUntil: "domcontentloaded" });
    const imp = await importPaths(d.ports.http, [dir]);
    check(imp.imported === N && imp.failed === 0, `（前提）合成 CT（球）${N} 枚を取り込めた`, imp);
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 120_000 });
    await openFirstSeriesInViewer(page, createStepRecorder());

    const endpoint = path.join(userData, "mcp-endpoint.json");
    for (let i = 0; i < 300 && !fs.existsSync(endpoint); i++) await new Promise((r) => setTimeout(r, 200));
    // MCP の初回の同意の窓は「許可」で通す。
    await d.app.evaluate(({ dialog }) => {
      (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async () => ({ response: 0, checkboxChecked: false });
    });
    mcp = McpStdio.fromRepo(endpoint, "mqual-check");
    await mcp.init();
    const call = async (tool: string, args: Record<string, unknown> = {}) => {
      const r = await mcp!.call(tool, args);
      seen.push(r.text);
      return r;
    };
    const names = async () => ((await mcp!.request("tools/list")).result as { tools: { name: string }[] }).tools.map((t) => t.name);

    const v = await d.waitForNewPage(() => page.locator('button[title="3D Viewer"]').click(), (url) => url.includes("viewer3d"));
    const pageErrors: string[] = [];
    v.on("pageerror", (e) => pageErrors.push(e.message.slice(0, 200)));
    await v.locator('[data-testid="viewer3d-mode-mip"]').waitFor({ timeout: 300_000 });
    await v.waitForTimeout(3000);
    await v.evaluate("globalThis.__name = (f) => f");

    console.log("\n[0] 許可がオフ（MCP）");
    check(!(await names()).includes("simplify_3d_surface"), "許可がオフならツールは一覧に出ない");
    check(/control-disabled/.test((await call("simplify_3d_surface", { objectId: "mesh-1" })).text), "オフで呼ぶと control-disabled");
    prefs(true);
    check((await names()).includes("simplify_3d_surface"), "許可をオンにすると一覧に出る");

    const made = (await call("create_3d_threshold_surface", { threshold: -150, smooth: false })).json as { objectId: string };
    const src = (await stats(v)).find((o) => o.id === made.objectId)!;
    check(!!src && (src.numTriangles ?? 0) > 2000 && Math.abs((src.volumeMm3 ?? 0) / TRUE_VOL - 1) < 0.06, "（前提）球の面ができた（体積は 4/3πr³ の ±6%）", src);

    console.log("\n[1] ダイアログを既定のまま［計算］→［面を追加］");
    await select(v, src.id);
    await v.getByTestId("scene3d-mesh-quality").click();
    check((await v.getByTestId("mesh-quality-keep").inputValue()) === "50" && (await v.getByTestId("mesh-quality-smoothing").inputValue()) === "none", "既定は 50 %・平滑化なし");
    check(await v.getByTestId("mesh-quality-add").isDisabled(), "計算の前は［面を追加］が押せない");
    await v.getByTestId("mesh-quality-compute").click();
    await v.getByTestId("mesh-quality-table").waitFor({ timeout: 60_000 });
    const dlgText = (await v.getByTestId("mesh-quality-dialog").innerText());
    check(!dlgText.includes("{{") && !/meshQuality\./.test(dlgText), "文言に差し込み漏れ・訳の抜けが無い", dlgText);
    const before = num(await text(v, "mesh-quality-triangles-before"));
    const after = num(await text(v, "mesh-quality-triangles-after"));
    check(before === src.numTriangles, "元の三角形数が、一覧の面と一致", { before, src: src.numTriangles });
    check(Math.abs(after / before - 0.5) < 0.02, "結果は約半分", { before, after });
    check((await stats(v)).length === 1, "［面を追加］を押すまで面は増えない");
    await v.screenshot({ path: path.join(OUT, "1-dialog.png") });
    const volAfter = num(await text(v, "mesh-quality-volume-after"));
    await v.getByTestId("mesh-quality-add").click();
    await v.getByTestId("mesh-quality-message").waitFor();
    const list = await stats(v);
    const added = list.find((o) => o.origin === "quality")!;
    check(list.length === 2 && added?.numTriangles === after, "面が 1 つ増え、三角形数が画面の値と一致", { added: added?.numTriangles, after });
    check(!!added?.r && added.r.min > R - 1.5 && added.r.max < R + 1.5, "追加した面の頂点が半径 18 mm（±1.5 mm）", added?.r);
    check(Math.abs((added?.volumeMm3 ?? 0) / (src.volumeMm3 ?? 1) - 1) < 0.01, "体積の変化は ±1%", { a: added?.volumeMm3, s: src.volumeMm3 });
    const kept = list.find((o) => o.id === src.id)!;
    check(kept.numTriangles === src.numTriangles && kept.volumeMm3 === src.volumeMm3, "元の面は変わらない");
    await v.getByTestId("mesh-quality-keep").fill("25");
    check(await v.getByTestId("mesh-quality-add").isDisabled() && (await v.getByTestId("mesh-quality-table").count()) === 0, "指定を変えると結果が消え、［面を追加］が押せない");
    await v.getByTestId("mesh-quality-close").click();

    console.log("\n[2] STL に書き出して、独立に数える");
    await select(v, added.id);
    const stl = path.join(OUT, "half.stl");
    await exportStl(v, stl);
    const [n, vol, bytes] = execFileSync("python3", ["-I", "-c", PY_STL, stl], { encoding: "utf8" }).trim().split(" ").map(Number);
    check(n === after, "STL の三角形数が画面の値と一致", { n, after });
    check(Math.abs(vol / 1000 - volAfter) < 0.02, "STL の体積が画面の値（mL）と一致", { stl: vol / 1000, ui: volAfter });
    check(bytes === 84 + 50 * after, "STL の大きさが 84＋50×三角形数", bytes);

    console.log("\n[3] STL を読み込み直す（頂点が重複した形）");
    await v.locator('input[type="file"][accept=".stl,.obj"]').setInputFiles(stl);
    await v.waitForTimeout(2000);
    const imported = (await stats(v)).find((o) => o.id !== src.id && o.id !== added.id)!;
    check(imported?.numTriangles === after, "（前提）読み込んだ STL の三角形数", imported?.numTriangles);
    check(!!imported?.volumeMm3 && Math.abs(imported.volumeMm3 / vol - 1) < 0.001, "読み込んだ STL に体積が出て、独立に数えた値と一致", { app: imported?.volumeMm3, py: vol });

    console.log("\n[3b] 修復 / 検証");
    await select(v, imported.id);
    await v.getByRole("button", { name: /修復|Repair/ }).first().click();
    const cell = async (label: string) => ((await v.locator("tr", { hasText: label }).locator("td").last().textContent()) ?? "").trim();
    await v.getByRole("button", { name: "検証", exact: true }).click();
    await v.locator("tr", { hasText: "閉曲面" }).waitFor({ timeout: 30_000 });
    const zero = Number(await cell("面積 0 の三角形"));
    check(zero > 0, "（前提）この STL には面積 0 の三角形がある", zero);
    check((await cell("閉曲面")) === "はい" && (await cell("境界エッジ")) === "0", "閉じていると判定する", [await cell("閉曲面"), await cell("境界エッジ")]);
    await v.screenshot({ path: path.join(OUT, "3-repair.png") });
    const n0 = (await stats(v)).length;
    await v.getByRole("button", { name: /修復 → 新規メッシュ/ }).click();
    await v.waitForTimeout(2000);
    const repaired = (await stats(v)).filter((o) => o.kind !== "roi").at(-1)!;
    check((await stats(v)).length === n0 + 1 && repaired.numTriangles === after && !!repaired.volumeMm3 && Math.abs(repaired.volumeMm3 / vol - 1) < 0.001, "修復した面は三角形が減らず、体積が出る（閉じたまま）", repaired);
    await v.getByRole("button", { name: "✕" }).click();
    // 行のクリックは選択の切り替え。外れたら押し直す。
    await select(v, imported.id);
    if ((await v.getByTestId("scene3d-mesh-quality").count()) === 0) await select(v, imported.id);
    await v.getByTestId("scene3d-mesh-quality").click();
    await v.getByTestId("mesh-quality-smoothing").selectOption("standard");
    await v.getByTestId("mesh-quality-compute").click();
    await v.getByTestId("mesh-quality-table").waitFor({ timeout: 60_000 });
    const v2 = num(await text(v, "mesh-quality-volume-after"));
    check((await text(v, "mesh-quality-volume-before")) !== "—" && v2 > 0 && Math.abs(v2 / volAfter - 1) < 0.05, "閉じたまま（体積が出る）で、体積は ±5%", { v2, volAfter });
    check(Math.abs(num(await text(v, "mesh-quality-triangles-after")) / after - 0.5) < 0.02, "さらに半分になる");
    await v.getByTestId("mesh-quality-add").click();
    await v.getByTestId("mesh-quality-message").waitFor();
    await v.getByTestId("mesh-quality-close").click();

    console.log("\n[4] ROI の物体ではボタンが無効");
    const box = { dims: [8, 8, 8], spacing: [1, 1, 1], origin: [30, 30, 0], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
    await dbg(v, `addRoiBoxForTest3d(${JSON.stringify(box)}, [2, 5, 2, 5, 2, 5], "box")`);
    await v.waitForTimeout(800);
    const roi = (await stats(v)).find((o) => o.kind === "roi")!;
    check(!!roi, "（前提）ROI の物体を足せた", (await stats(v)).map((o) => o.kind));
    if (roi) {
      await select(v, roi.id);
      check(await v.getByTestId("scene3d-mesh-quality").isDisabled(), "ROI では［面の品質…］が無効");
    }

    console.log("\n[5] MCP");
    const bad = await call("simplify_3d_surface", { objectId: made.objectId, keepPercent: 0 });
    check(bad.isError && /keepPercent|bad-arg|out-of-range/.test(bad.text), "割合 0 は断る", bad.text);
    const nf = await call("simplify_3d_surface", { objectId: "mesh-999" });
    check(nf.isError && /not-found/.test(nf.text), "無い id は not-found", nf.text);
    const countBefore = (await stats(v)).length;
    const r = await call("simplify_3d_surface", { objectId: made.objectId, keepPercent: 20 });
    const j = r.json as { objectId?: string; triangles?: number; trianglesBefore?: number; volumeMm3?: number } | null;
    const m = (await stats(v)).find((o) => o.id === j?.objectId);
    check(!r.isError && (await stats(v)).length === countBefore + 1 && m?.numTriangles === j?.triangles && j?.trianglesBefore === src.numTriangles, "面が 1 つ増え、数値が画面の面と一致", { text: r.text, m: m?.numTriangles });
    check(!!m?.volumeMm3 && Math.abs((j?.volumeMm3 ?? 0) - m.volumeMm3) < 1, "体積も一致", { mcp: j?.volumeMm3, m: m?.volumeMm3 });
    await call("simplify_3d_surface", { objectId: made.objectId });
    const lim = await call("simplify_3d_surface", { objectId: made.objectId });
    check(lim.isError && /limit/.test(lim.text), "後処理の面が 4 個あると limit", lim.text);
    check(!seen.some((t) => /half|Surface|PH-MQUAL|1\.2\.826/.test(t)), "応答に面の名前・ファイル名・患者の情報が無い");
    await v.screenshot({ path: path.join(OUT, "5-scene.png") });
    check(pageErrors.length === 0, "画面の例外が無い", pageErrors);
  } finally {
    mcp?.close();
    await d.stop();
  }
  process.exitCode = summary() ? 1 : 0;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

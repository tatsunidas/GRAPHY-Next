/*
 * MCP の 3D の切り抜きの箱（set_3d_clip_box・get_3d_state の clipBox）の実機検証。
 *
 * 実行:  cd automator && npx tsx src/spike/mcp3dClipBoxCheck.ts
 * 前提: frontend で `npm run build:mcp`（desktop/mcp/run.cjs）済み。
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

const OUT = path.join(AUTOMATOR_ROOT, ".results", "mcp-3d-clip-box");
const { check, summary } = createChecker();
const N = 96;

type Box = { centerMm: number[]; sizeMm: number[] };
const same = (a: Box | undefined, b: Box) => !!a && JSON.stringify([a.centerMm, a.sizeMm]) === JSON.stringify([b.centerMm, b.sizeMm]);

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const gen = path.join(OUT, "data");
  execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-sphere-ct-phantom.py"), gen, "--spheres", JSON.stringify([{ c: [10, 0, 0], r: 36, v: 300 }]), "--n", String(N), "--bg", "0", "--patient-id", "PH-BOX"], { stdio: "pipe" });
  const userData = path.join(OUT, "userdata");
  fs.mkdirSync(userData, { recursive: true });
  const prefs = (control: boolean) => fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ enabled: true, includePhi: false, allowAnalysis: false, allowViewerControl: control }));
  prefs(false);

  const d = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${userData}`] });
  await d.start();
  let mcp: McpStdio | null = null;
  try {
    await resetDb(d.ports.http);
    await d.page.evaluate("localStorage.setItem('graphy.update.skipVersion', '0.6.2'); localStorage.setItem('graphy.locale','ja')");
    await d.page.reload({ waitUntil: "domcontentloaded" });
    await importPaths(d.ports.http, [gen]);
    await d.page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await openFirstSeriesInViewer(d.page, createStepRecorder());

    const endpoint = path.join(userData, "mcp-endpoint.json");
    for (let i = 0; i < 300 && !fs.existsSync(endpoint); i++) await new Promise((r) => setTimeout(r, 200));
    // 初めての接続の確認には「許可」で答える。
    await d.app.evaluate(({ dialog }) => {
      (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async () => ({ response: 0, checkboxChecked: false });
    });
    mcp = McpStdio.fromRepo(endpoint, "clip-box-check");
    await mcp.init();
    const call = (tool: string, args: Record<string, unknown> = {}) => mcp!.call(tool, args);
    const names = async () => ((await mcp!.request("tools/list")).result as { tools: { name: string }[] }).tools.map((t) => t.name);
    const state = async () => {
      const r = await call("get_3d_state");
      return { r, box: (r.json as { clipBox?: Box } | null)?.clipBox };
    };

    check(!(await names()).includes("set_3d_clip_box"), "許可がオフなら set_3d_clip_box は一覧に出ない");
    check(/control-disabled/.test((await call("set_3d_clip_box", { sizeMm: [10, 10, 10] })).text), "オフで呼ぶと control-disabled");
    prefs(true);
    const nv = await call("set_3d_clip_box", { sizeMm: [10, 10, 10] });
    check(nv.isError && /no-viewer/.test(nv.text), "3D 窓が無ければ no-viewer", nv.text);
    check((await names()).includes("set_3d_clip_box"), "許可をオンにすると一覧に出る");

    const v = await d.waitForNewPage(() => d.page.locator('button[title="3D Viewer"]').click(), (u) => u.includes("viewer3d"));
    await v.locator('[data-testid="viewer3d-mode-mip"]').waitFor({ timeout: 180_000 });
    await v.waitForTimeout(5000);
    const extent = () => v.evaluate("window.__graphyDebug.getViewer3dCropExtent()") as Promise<number[] | null>;
    const field = async (key: string) => Promise.all([0, 1, 2].map(async (i) => Number(await v.getByTestId(`viewer3d-clipbox-${key}-${i}`).inputValue())));

    const s0 = await state();
    check(!s0.r.isError && !!s0.box && s0.box.sizeMm.every((x) => x > 0), "get_3d_state の clipBox は初め全体", s0.r.text.slice(0, 400));
    const full = s0.box!;
    const before = await extent();
    check((await v.getByTestId("viewer3d-clipbox").count()) === 0, "（前提）クリップ箱は切ってある");

    const center = [full.centerMm[0] + 5, full.centerMm[1], full.centerMm[2]];
    const set = await call("set_3d_clip_box", { centerMm: center, sizeMm: [20, 30, 40] });
    const sj = set.json as { clipBox?: Box; previousClipBox?: Box; clamped?: boolean } | null;
    check(!set.isError && same(sj?.clipBox, { centerMm: center, sizeMm: [20, 30, 40] }) && same(sj?.previousClipBox, full) && sj?.clamped === false, "★ 指定した中心・大きさになり、前の値も返る", set.text);
    check(same((await state()).box, { centerMm: center, sizeMm: [20, 30, 40] }), "★ get_3d_state が同じ値を返す");
    await v.getByTestId("viewer3d-clipbox").waitFor({ timeout: 20_000 });
    check((await field("size")).join(",") === "20,30,40", "★ 3D の欄も同じ値で、クリップ箱が出る", await field("size"));
    const cut = await extent();
    check(!!cut && JSON.stringify(cut) !== JSON.stringify(before) && cut[1] - cut[0] < (before?.[1] ?? 0), "★ 描画の範囲が狭くなる", { before, cut });
    check(!/1\.2\.|2\.25\./.test(set.text), "返り値に UID が無い", set.text);
    await v.screenshot({ path: path.join(OUT, "1-box.png") });

    for (const [args, pattern] of [[{ sizeMm: [0, 1, 1] }, /bad-arg/], [{ centerMm: [0, 0, 100001] }, /bad-arg/], [{}, /bad-arg/], [{ centerMm: [5000, 0, 0] }, /outside-volume/]] as const) {
      const r = await call("set_3d_clip_box", args);
      check(r.isError && pattern.test(r.text), `断る: ${JSON.stringify(args)}`, r.text);
    }
    check(same((await state()).box, { centerMm: center, sizeMm: [20, 30, 40] }), "【負例】断った呼び出しでは箱が変わらない");

    const back = await call("set_3d_clip_box", { centerMm: full.centerMm, sizeMm: full.sizeMm });
    check(!back.isError && same((await state()).box, full), "前の値で呼ぶと全体に戻る", back.text);
    check(JSON.stringify(await extent()) === JSON.stringify(before), "描画の範囲も戻る", await extent());
  } finally {
    mcp?.close();
    await d.stop().catch(() => undefined);
  }
  process.exitCode = summary() ? 1 : 0;
}

void main();

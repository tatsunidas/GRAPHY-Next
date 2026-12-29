/*
 * Lesion Evanesco の Choi 基準（濃度＝腫瘍の平均 HU）と、平均値の単位が記録に入る経路の実アプリ検査。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=18751 GRAPHY_AUTOMATOR_SCP_PORT=18752 GRAPHY_AUTOMATOR_VITE_PORT=18753 \
 *          timeout 1500 npx tsx src/spike/lesionDensityCheck.ts
 *
 * `lesionDensitySynth.py` の合成 CT（3 患者×3 回。円板の大きさは同じで HU だけが変わる）を、楕円 ROI（統計が付く）で測る。
 *   A  100→80→70 HU:  濃度 −20%・−30% で PR（大きさは変わらない＝濃度だけで PR）。腫瘍内結節の状態を付けると PD、戻すと PR
 *   B  100→90→85 HU:  −10% は PR でなく SD。−15% ちょうどは PR（閾値は「以上」）
 *   C  −30→−45→−20 HU: 基線の平均が負なので濃度の変化率は出さない（「濃度なし」）。大きさも同じなので、濃度 PR を除外できず NE（設計）。
 * 平均値と単位は、backend の保存領域（記録）から直接読んで、合成 CT の正解（HU）と突き合わせる。
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import type { Page } from "@playwright/test";

import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { dragOnCanvasHost } from "../common/pointerDrag.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const PLUGIN_REPO = process.env.LESION_EVANESCO_REPO ?? path.join(os.homedir(), "graphy-workspace", "graphy-next-plugin-lesion-evanesco");
const PLUGIN_ID = "lesion-evanesco";
const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "lesion-density-check");
const { check, summary } = createChecker();
type J = Record<string, any>;
interface PatientCase { patientId: string; hu: number[]; dates: string[]; files: string[] }

function installPlugin(): void {
  const uiJs = path.join(PLUGIN_REPO, "ui.js");
  if (!fs.existsSync(uiJs)) throw new Error(`${uiJs} がありません。先に (cd ${PLUGIN_REPO} && npm run build)（Node 22）を実行してください。`);
  const dst = path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID);
  fs.mkdirSync(dst, { recursive: true });
  fs.copyFileSync(path.join(PLUGIN_REPO, "plugin.json"), path.join(dst, "plugin.json"));
  fs.copyFileSync(uiJs, path.join(dst, "ui.js"));
}

interface Row { date: string; sld: string; response: string; reason: string }
function readRows(viewer: Page): Promise<Row[]> {
  return viewer.evaluate(`
    (function () {
      var rows = [], tb = document.querySelector('[data-testid="le-timeline"] tbody');
      if (!tb) return rows;
      var trs = tb.querySelectorAll("tr");
      for (var i = 0; i < trs.length; i++) { var t = trs[i].querySelectorAll("td"), c = [];
        for (var j = 0; j < t.length; j++) c.push((t[j].textContent || "").trim());
        rows.push({ date: c[1] || "", sld: c[2] || "", response: c[5] || "", reason: c[7] || "" }); }
      return rows;
    })()
  `) as Promise<Row[]>;
}

async function openStudyViewer(driver: DesktopDriver, studyUid: string): Promise<Page> {
  const main = driver.page;
  await main.getByTestId("search-allperiod-chip").click();
  await main.getByTestId("search-submit-button").click();
  await main.getByTestId(`study-row-${studyUid}`).click({ timeout: 20_000 });
  await main.locator('[data-testid^="series-row-"]').first().click({ timeout: 20_000 });
  const viewer = await driver.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
  await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 20_000 });
  await viewer.waitForTimeout(2500);
  return viewer;
}

/** 楕円 ROI を円板の中に描く（始点＝画面の中央＝円板の中心。円板の半径は画面で約 80px、ROI は始点から 30px 角）。 */
async function drawEllipse(viewer: Page): Promise<void> {
  await viewer.getByTestId("viewer2d-menu-roi").click();
  await viewer.getByRole("button", { name: /楕円 ROI|Ellipse ROI/ }).first().click();
  await viewer.waitForTimeout(300);
  await dragOnCanvasHost(viewer, "viewer2d-canvas-host", 30, 30, 0, 10, { fracX: 0.5, fracY: 0.5 });
  await viewer.waitForTimeout(1200);
}

async function openPanel(viewer: Page): Promise<void> {
  await viewer.getByTestId("viewer2d-menu-plugins").click();
  await viewer.getByTestId(`plugin-item-${PLUGIN_ID}`).click();
  await viewer.getByTestId("lesion-evanesco-panel").waitFor({ state: "visible", timeout: 15_000 });
  await viewer.waitForTimeout(1500);
}

async function setTrackingId(viewer: Page): Promise<void> {
  await viewer.locator('tr[data-testid^="le-lesion-"]').last().click();
  await viewer.getByTestId("le-tracking-id").fill("1");
  await viewer.getByTestId("le-tracking-id").blur();
  await viewer.waitForTimeout(4000); // 共有ストアへの保存（間引き）
}

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  installPlugin();
  const data = path.join(OUT_DIR, "data");
  const mf = path.join(OUT_DIR, "manifest.json");
  const g = spawnSync("python3", ["-I", path.join(import.meta.dirname, "lesionDensitySynth.py"), data, mf], { encoding: "utf8" });
  if (g.status !== 0) throw new Error(`合成データを作れません: ${g.stderr}`);
  const M = JSON.parse(fs.readFileSync(mf, "utf8")) as Record<string, PatientCase>;

  const portsTaken = (): string => spawnSync("bash", ["-c", "ss -ltnp | grep -E ':1875[123]\\b' || true"], { encoding: "utf8" }).stdout.trim();
  let driver!: DesktopDriver;
  try {
    // 起動は 180 秒でタイムアウトすることがある（原因は未確認）。起動前に専用ポートが空いていることを確かめ、失敗したら自分の分だけ止めてやり直す。
    for (let attempt = 1; ; attempt++) {
      const taken = portsTaken();
      if (taken) throw new Error(`専用ポート 18751〜18753 が使用中です（起動しません）:\n${taken}`);
      driver = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${path.join(OUT_DIR, "userdata")}`] });
      try {
        await driver.start();
        break;
      } catch (e) {
        console.log(`  [起動失敗 ${attempt}] ${String(e).slice(0, 70)}`);
        await driver.stop().catch(() => undefined);
        if (attempt >= 3) throw e;
        for (let i = 0; i < 30 && portsTaken(); i++) await new Promise((r) => setTimeout(r, 1000));
      }
    }
    const base = `http://127.0.0.1:${driver.ports.http}`;
    await resetDb(driver.ports.http);
    const uids: Record<string, string[]> = {};
    for (const [key, c] of Object.entries(M)) {
      uids[key] = [];
      for (const f of c.files) {
        const res = await fetch(`${base}/api/import/paths`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ paths: [f] }) });
        const j = (await res.json()) as J;
        check(res.ok && j.imported === 1, `${path.basename(f)} を取り込めた`, j);
        uids[key].push(j.studyInstanceUids[0]);
      }
    }
    await driver.page.reload({ waitUntil: "domcontentloaded" });
    await driver.page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });

    /** 保存領域（記録）から、日付ごとの病変の平均値・単位を読む。 */
    const storedMeans = async (patientId: string): Promise<{ date: string; mean: number | null; unit: string | null }[]> => {
      const r = await fetch(`${base}/api/plugin-store/${PLUGIN_ID}?patientKey=${encodeURIComponent(patientId)}`);
      const dto = (await r.json()) as J;
      const rec = JSON.parse(dto.json ?? "{}").record ?? {};
      return (rec.timepoints ?? []).map((tp: J) => {
        const l = (tp.lesions ?? [])[0] ?? {};
        return { date: String(tp.studyDate ?? "").slice(0, 10), mean: typeof l.meanValue === "number" ? l.meanValue : null, unit: l.meanUnit ?? null };
      });
    };

    const state: Record<string, Page> = {};
    for (const [key, c] of Object.entries(M)) {
      console.log(`\n[患者 ${key}] HU ${c.hu.join(" → ")}`);
      let viewer: Page | null = null;
      for (let tp = 0; tp < 3; tp++) {
        if (viewer) await viewer.close().catch(() => undefined);
        viewer = await openStudyViewer(driver, uids[key][tp]);
        await drawEllipse(viewer);
        await openPanel(viewer);
        await setTrackingId(viewer);
        check((await viewer.locator('tr[data-testid^="le-lesion-"]').count()) === tp + 1, `${key}: TP${tp} を測ると病変行が ${tp + 1} 本になる（前の回は記録から補う）`);
      }
      state[key] = viewer!;
      await viewer!.getByTestId("le-criteria").selectOption("choi");
      await viewer!.waitForTimeout(1000);
      const rows = await readRows(viewer!);
      await viewer!.screenshot({ path: path.join(OUT_DIR, `${key}-choi.png`) });
      console.log(`    行: ${JSON.stringify(rows.map((r) => `${r.date} ${r.response} | ${r.reason}`))}`);
      check(rows.length === 3, `${key}: 3 回分の行が出る`, rows.length);

      // --- 記録に入った平均値と単位（LR-LE-006）---
      const st = await storedMeans(c.patientId);
      check(st.length === 3, `${key}: 記録に 3 回分が入っている`, st);
      for (let i = 0; i < 3; i++) {
        const s = st.find((x) => x.date === c.dates[i].replace(/(\d{4})(\d\d)(\d\d)/, "$1-$2-$3"));
        check(!!s && s.mean !== null && Math.abs(s.mean - c.hu[i]) < 0.5, `${key}: ${c.dates[i]} の平均値 ${s?.mean} は 合成 CT の円板の HU ${c.hu[i]}`, s);
        check(s?.unit === "HU", `${key}: ${c.dates[i]} の単位が記録に "HU" で入る`, s?.unit);
      }

      const dens = (hu: number): number => ((hu - c.hu[0]) / c.hu[0]) * 100;
      const sign = (v: number): string => `${v >= 0 ? "+" : "-"}${Math.abs(v).toFixed(1)}%`;
      if (key === "A") {
        check(rows[1].response === "PR" && rows[2].response === "PR", "A: 濃度の減少（−20%・−30%）で PR（大きさは変わらない）", rows.map((r) => r.response));
        check(rows[1].reason.includes(`density ${sign(dens(80))} (${(80 - 100).toFixed(1)} HU)`) && rows[2].reason.includes(`density ${sign(dens(70))} (${(70 - 100).toFixed(1)} HU)`), "A: 理由の濃度変化が、HU から計算した値（−20.0%・−30.0%）と一致する", rows.map((r) => r.reason));
        check(!rows[1].reason.includes("size decrease") && rows[1].reason.includes("density decrease"), "A: PR の根拠は濃度だけ（大きさの減少ではない）", rows[1].reason);
        // 腫瘍内結節: 3 回目の病変に状態を付ける → PD、戻すと PR
        await state[key].locator('tr[data-testid^="le-lesion-"]').last().click();
        await state[key].getByTestId("le-status").selectOption("INTRATUMORAL_NODULE");
        await state[key].waitForTimeout(1500);
        const rn = await readRows(state[key]);
        check(rn[2].response === "PD" && /intratumoral nodule/i.test(rn[2].reason), "A: 状態を「腫瘍内結節」にすると 3 回目は PD", [rn[2].response, rn[2].reason]);
        await state[key].screenshot({ path: path.join(OUT_DIR, "A-nodule.png") });
        await state[key].locator('tr[data-testid^="le-lesion-"]').last().click();
        await state[key].getByTestId("le-status").selectOption("MEASURED");
        await state[key].waitForTimeout(1500);
        const rb = await readRows(state[key]);
        check(rb[2].response === "PR", "A: 状態を「測定済み」に戻すと 3 回目は PR に戻る", rb[2].response);
      } else if (key === "B") {
        check(rows[1].response === "SD" && rows[1].reason.includes(`density ${sign(dens(90))}`), "B: 濃度 −10.0% は PR にならず SD", [rows[1].response, rows[1].reason]);
        check(rows[2].response === "PR" && rows[2].reason.includes(`density ${sign(dens(85))}`), "B: 濃度 −15.0% ちょうどは PR（閾値は「以上」）", [rows[2].response, rows[2].reason]);
      } else {
        check(rows[1].reason.includes("density unavailable") && rows[2].reason.includes("density unavailable"), "C: 基線の平均 HU が負なので、濃度の変化率は出さない（「濃度なし」）", rows.map((r) => r.reason));
        // 設計（choi.ts）: 濃度の変化率が出せず、大きさでも PR でないときは、濃度による PR を除外できないので NE。
        // 素朴に d×100 ≦ d0×85 と比べると −45×100 ≦ −30×85 が真になり、誤って PR にしてしまう（基線の平均が負のとき）。
        check(rows[1].response === "NE" && rows[2].response === "NE", "C: 負の平均で濃度 PR を誤って出さず、判定不能（NE）にする（素朴な式なら −45 ≦ −30×0.85 で PR になる）", rows.map((r) => r.response));
        const st2 = await storedMeans(c.patientId);
        check(st2.every((s) => s.mean !== null && s.mean < 0), "C: 負の平均値が 0 や正に直されず、そのまま記録される", st2.map((s) => s.mean));
      }
      await viewer!.close().catch(() => undefined); // 次の患者の検査に、前の患者のパネルを持ち越さない
    }
  } finally {
    await driver.stop().catch(() => undefined);
  }
  if (summary() > 0) process.exitCode = 1;
}

await main();

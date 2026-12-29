/*
 * 実機検証: host.readTags、保存する DICOM の来歴と機器の名乗り、時間連結の心位相の並び。
 *
 * 実行: cd automator && GRAPHY_TEST_PYTHON=<pydicom と numpy のある python> npx tsx src/spike/hostSaveCheck.ts
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "playwright";

import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "host-save-check");
const { check, summary } = createChecker();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Row = { depth: number; name: string; value: string };

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  const data = path.join(OUT_DIR, "dicom");
  fs.mkdirSync(data, { recursive: true });
  execFileSync(process.env.GRAPHY_TEST_PYTHON ?? "python3", [path.join(AUTOMATOR_ROOT, "scripts", "make-phase-series.py"), data]);
  const plugin = path.join(DESKTOP_RUN_DATA_DIR, "plugins", "host-save-check");
  fs.rmSync(plugin, { recursive: true, force: true });
  fs.cpSync(path.join(AUTOMATOR_ROOT, "plugins", "host-save-check"), plugin, { recursive: true });

  const driver = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${path.join(OUT_DIR, "userdata")}`] });
  try {
    await driver.start();
    const base = `http://127.0.0.1:${driver.ports.http}`;
    const get = async <T>(p: string): Promise<T> => {
      const r = await fetch(base + p);
      if (!r.ok) throw new Error(`${r.status} ${p}`);
      return (await r.json()) as T;
    };
    await resetDb(driver.ports.http);
    await importPaths(driver.ports.http, [data]);
    const study = (await get<{ studyInstanceUid: string }[]>("/api/studies"))[0].studyInstanceUid;
    const seriesList = () => get<{ seriesInstanceUid: string; seriesNumber: number; modality: string }[]>(`/api/studies/${study}/series`);
    const series1 = (await seriesList()).find((s) => s.seriesNumber === 1)!.seriesInstanceUid;
    const instances = (se: string) => get<{ sopInstanceUid: string }[]>(`/api/studies/${study}/series/${se}/instances`);
    const tagsOf = async (se: string) => get<Row[]>(`/api/studies/${study}/series/${se}/instances/${(await instances(se))[0].sopInstanceUid}/tags`);
    const values = (rows: Row[], name: string) => rows.filter((r) => r.name === name).map((r) => r.value);

    const main = driver.page;
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await sleep(2000);
    const later = main.getByRole("button", { name: /^(後で|Later)$/ });
    if (await later.isVisible().catch(() => false)) await later.click();
    await main.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await openFirstSeriesInViewer(main, createStepRecorder());
    const v: Page = await driver.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await sleep(2500);
    await v.getByTestId("viewer2d-menu-plugins").click();
    await v.getByTestId("plugin-item-host-save-check").click();
    await v.waitForFunction("!!window.__hs", undefined, { timeout: 15_000 });

    console.log("\n[1] host.readTags");
    const sop = (await instances(series1))[0].sopInstanceUid;
    const read = (await v.evaluate(
      ([st, se, so]) => (window as any).__hs.readTags({ studyInstanceUID: st, seriesInstanceUID: se, sopInstanceUID: so, tags: ["Modality", "SliceThickness", "NominalPercentageOfCardiacPhase", "PatientID", "00100010", "KVP"] }),
      [study, series1, sop] as const,
    )) as { values: Record<string, { value: string }>; missing: string[]; refused: string[] };
    check(read.values.Modality?.value === "CT" && Number(read.values.SliceThickness?.value) === 2 && Number(read.values.NominalPercentageOfCardiacPhase?.value) === 75, "指定した属性が返る", read.values);
    check(JSON.stringify(read.refused) === JSON.stringify(["PatientID", "00100010"]) && JSON.stringify(read.missing) === JSON.stringify(["KVP"]), "患者の属性は断り、無い属性は missing", read);

    console.log("\n[2] 保存する SEG の来歴");
    const saveSeg = async (algorithm: unknown, name: string) => {
      const before = new Set((await seriesList()).map((s) => s.seriesInstanceUid));
      const pending = v.evaluate(
        async ([se, alg, label]) => {
          const host = (window as any).__hs;
          const vol = await host.loadVolume({ seriesUid: se });
          const mask = new Uint8Array(vol.data.length);
          for (let i = 0; i < vol.data.length; i++) mask[i] = vol.data[i] > -500 ? 1 : 0;
          return host.saveSegmentation({
            reference: { seriesUid: se },
            grid: { dims: vol.dims, spacing: vol.spacing, ipp: vol.ipp, iop: vol.iop, sliceStep: vol.sliceStep },
            seriesDescription: label,
            segments: [{ label: "square", data: mask }],
            algorithm: alg ?? undefined,
          });
        },
        [series1, algorithm, name] as const,
      );
      await v.getByTestId("plugin-save-confirm").waitFor({ state: "visible", timeout: 30_000 });
      await v.getByTestId("plugin-save-confirm-button").click();
      const res = (await pending) as { ok: boolean; error?: string };
      check(res.ok === true, `${name}: 保存できる`, res);
      let added: string | undefined;
      for (let i = 0; i < 30 && !added; i++) {
        added = (await seriesList()).find((s) => !before.has(s.seriesInstanceUid))?.seriesInstanceUid;
        if (!added) await sleep(500);
      }
      return tagsOf(added!);
    };
    const ai = await saveSeg({ type: "AUTOMATIC", name: "square-net", version: "1.2", environment: "cpu" }, "with algorithm");
    check(values(ai, "SegmentAlgorithmType").join() === "AUTOMATIC" && values(ai, "SegmentAlgorithmName").join() === "square-net" && values(ai, "AlgorithmVersion").join() === "1.2", "来歴が書かれる", ai.filter((r) => r.name.includes("Algorithm")));
    check(values(ai, "Manufacturer")[0] === "Visionary Imaging Services, Inc.", "機器の名乗りはこのアプリ", values(ai, "Manufacturer"));
    const manual = await saveSeg(null, "without algorithm");
    check(values(manual, "SegmentAlgorithmType").join() === "MANUAL" && values(manual, "AlgorithmVersion").length === 0, "指定が無ければ MANUAL", manual.filter((r) => r.name.includes("Algorithm")));

    console.log("\n[3] プラグインの設定（64 KB まで）");
    const same = await v.evaluate(async () => {
      const host = (window as any).__hs;
      const big = "x".repeat(10_000);
      await host.saveSettings({ big });
      return (await host.loadSettings()).big === big;
    });
    check(same, "10,000 文字の設定を保存して読み戻せる");

    console.log("\n[4] 時間連結の並び");
    const panel = v.getByTestId("left-panel");
    const pick = async (numbers: number[]) => {
      const clear = panel.getByRole("button", { name: /^(選択を解除|Clear selection)$/ });
      if (await clear.isVisible().catch(() => false)) await clear.click();
      const picks = panel.getByTestId("series-concat-pick");
      for (let i = 0; i < (await picks.count()); i++) {
        const t = (await picks.nth(i).evaluate((e) => (e.nextElementSibling as HTMLElement | null)?.textContent ?? "")).trim();
        if (numbers.includes(Number(/^#(\d+)/.exec(t)?.[1]))) await picks.nth(i).check();
      }
      await panel.getByTestId("series-concat-open").click();
      const dlg = v.getByTestId("open-concat-dialog");
      await dlg.getByTestId("open-concat-status").waitFor({ state: "visible", timeout: 30_000 });
      await sleep(1500);
      // 同じ位置のシリーズでも空間の連結が通るため、時間は利用者が選ぶ
      await dlg.getByTestId("open-concat-axis-t").check();
      const source = (await dlg.getByTestId("open-concat-order-source").textContent()) ?? "";
      const rows = await dlg.getByTestId("open-concat-phase").allTextContents();
      await v.screenshot({ path: path.join(OUT_DIR, `concat-${numbers.join("-")}.png`) });
      await dlg.getByRole("button", { name: /^(キャンセル|Cancel)$/ }).click();
      await dlg.waitFor({ state: "hidden", timeout: 10_000 });
      return { source, order: rows.map((s) => /#(\d+)/.exec(s)?.[1]), rows };
    };
    const rr = await pick([1, 2]);
    check(/心位相/.test(rr.source) && rr.order.join() === "2,1" && /0% R-R/.test(rr.rows[0]) && /75% R-R/.test(rr.rows[1]), "心位相の順（取得時刻の順とは逆）で、名前に位相が出る", rr);
    const plain = await pick([3, 4]);
    check(/取得日時/.test(plain.source) && plain.order.join() === "3,4" && !plain.rows.some((r) => r.includes("R-R")), "心位相が無ければ今までどおり", plain);
  } finally {
    await driver.stop();
    fs.rmSync(plugin, { recursive: true, force: true });
  }
  if (summary()) process.exitCode = 1;
}

void main();

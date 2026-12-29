/*
 * 実機検証: host の reslice / saveReslice（プラグインが指定した斜めの平面）と、患者座標の形の提案。
 * 合成の PET（`scripts/make-linear-field-pet.py`。値が患者座標の一次式・ガントリ傾斜）で、SUV を適用した状態で確かめる。
 * 真値は一次式から出す（本体の断面の計算は使わない）。保存したファイルは pydicom で読み戻す。
 *
 * 実行: cd automator && GRAPHY_TEST_PYTHON=<pydicom と numpy のある python> npx tsx src/spike/pluginResliceCheck.ts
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

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "plugin-reslice-check");
const { check, summary } = createChecker();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** 一次式の真値 [Bq/mL]（合成データの式）。 */
const truth = (x: number, y: number, z: number) => 2500 + 20 * x - 30 * y + 5 * z;
/** Bq/mL → SUV。投与の 1 時間後の残存量で割る。 */
const SUV = (60 * 1000) / (2.0e8 * 2 ** (-3600 / 6586.2));

const DUMP = `
import json, sys, numpy as np, pydicom
d = pydicom.dcmread(sys.argv[1])
px = np.frombuffer(d.PixelData, "<i2") * float(d.RescaleSlope) + float(d.RescaleIntercept)
print(json.dumps({"values": px.tolist(), "slope": float(d.RescaleSlope), "rows": d.Rows, "cols": d.Columns,
  "ipp": [float(x) for x in d.ImagePositionPatient], "iop": [float(x) for x in d.ImageOrientationPatient],
  "spacing": [float(x) for x in d.PixelSpacing], "units": str(d.get("Units", "")), "frame": str(d.get("FrameOfReferenceUID", "")),
  "imageType": list(d.ImageType), "description": str(d.get("SeriesDescription", "")),
  "derivation": str(d.get("DerivationDescription", "")),
  "equipment": [str(x.get("ManufacturerModelName", "")) for x in d.get("ContributingEquipmentSequence", [])]}))
`;

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  const data = path.join(OUT_DIR, "dicom");
  const python = process.env.GRAPHY_TEST_PYTHON ?? "python3";
  execFileSync(python, [path.join(AUTOMATOR_ROOT, "scripts", "make-linear-field-pet.py"), data]);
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
    check((await importPaths(driver.ports.http, [data])).imported === 20, "合成データを取り込めた");
    const study = (await get<{ studyInstanceUid: string }[]>("/api/studies"))[0].studyInstanceUid;
    const seriesOf = () => get<{ seriesInstanceUid: string; seriesDescription: string }[]>(`/api/studies/${study}/series`);
    const source = (await seriesOf())[0].seriesInstanceUid;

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
    await v.getByTestId("viewer2d-menu-image").click();
    await v.getByTestId("menu-suv").click();
    await v.getByTestId("suv-apply").click({ timeout: 10_000 });
    await sleep(1500);
    await v.getByTestId("viewer2d-menu-plugins").click();
    await v.getByTestId("plugin-item-host-save-check").click();
    await v.waitForFunction("!!window.__hs", undefined, { timeout: 15_000 });
    await v.evaluate("window.__name = (f) => f");
    await v.evaluate((se) => {
      const spec = { source: { seriesUid: se }, plane: { origin: [31.5, 38, 28.5], normal: [1 / 3, 2 / 3, 2 / 3] }, fovMm: [30, 24] };
      (window as any).__spec = spec;
    }, source);

    console.log("\n[1] 断面の計算");
    const got = await v.evaluate(async () => {
      const r = await (window as any).__hs.reslice((window as any).__spec);
      return r.error ? r : { dims: r.dims, m: r.indexToWorld, data: Array.from(r.data) as number[], unit: r.unit };
    });
    check(!got.error && JSON.stringify(got.dims) === "[30,24,1]", "断面が返る", got.error ?? got.dims);
    let worst = 0;
    let finite = 0;
    for (let n = 0; n < (got.data?.length ?? 0); n++) {
      const i = n % got.dims[0], j = Math.floor(n / got.dims[0]);
      const p = [0, 1, 2].map((q) => got.m[q * 4] * i + got.m[q * 4 + 1] * j + got.m[q * 4 + 3]);
      if (!Number.isFinite(got.data[n])) continue;
      finite++;
      worst = Math.max(worst, Math.abs(got.data[n] / SUV - truth(p[0], p[1], p[2])));
    }
    check(finite === 720 && worst < 0.5, "全画素が SUV の値で、一次式の真値と一致（差は Bq/mL 換算で 0.5 未満）", { finite, worst });

    console.log("\n[2] 断る要求");
    const errors = await v.evaluate(async () => {
      const w = window as any;
      return {
        closed: await w.__hs.reslice({ ...w.__spec, source: { seriesUid: "1.2.3" } }),
        normal: await w.__hs.reslice({ ...w.__spec, plane: { origin: [0, 0, 0], normal: [0, 0, 0] } }),
      };
    });
    check(!!errors.closed.error && !!errors.normal.error, "開いていないシリーズ・長さ 0 の法線は断る", errors);

    console.log("\n[3] 保存");
    const dialog = v.getByTestId("plugin-save-confirm");
    const save = async (press: "confirm" | "cancel") => {
      const pending = v.evaluate("window.__hs.saveReslice({ ...window.__spec, seriesDescription: 'oblique' })") as Promise<any>;
      const shown = await dialog.waitFor({ state: "visible", timeout: 30_000 }).then(() => true, () => false);
      if (!shown) return pending;
      await v.screenshot({ path: path.join(OUT_DIR, `confirm-${press}.png`) });
      await v.getByTestId(press === "confirm" ? "plugin-save-confirm-button" : "plugin-save-cancel").click();
      return pending;
    };
    const cancelled = await save("cancel");
    check(cancelled.cancelled === true && (await seriesOf()).length === 1, "取り消すと何も増えない", cancelled);
    const saved = await save("confirm");
    check(saved.ok === true, "保存できる", saved);
    if (saved.ok) {
      const list = await get<{ sopInstanceUid: string }[]>(`/api/studies/${study}/series/${saved.seriesInstanceUid}/instances`);
      const file = path.join(OUT_DIR, "saved.dcm");
      const r = await fetch(`${base}/api/studies/${study}/series/${saved.seriesInstanceUid}/instances/${list[0].sopInstanceUid}/file`);
      if (!r.ok) throw new Error(`${r.status} file`);
      fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
      const d = JSON.parse(execFileSync(python, ["-c", DUMP, file], { encoding: "utf8" }));
      let saveWorst = 0;
      for (let n = 0; n < d.values.length; n++) {
        const i = n % d.cols, j = Math.floor(n / d.cols);
        const p = [0, 1, 2].map((q) => d.ipp[q] + d.iop[q] * i * d.spacing[1] + d.iop[3 + q] * j * d.spacing[0]);
        saveWorst = Math.max(saveWorst, Math.abs(d.values[n] - truth(p[0], p[1], p[2])));
      }
      check(list.length === 1 && d.values.length === 720 && saveWorst <= d.slope / 2 + 0.5,
        "保存した値は Bq/mL で、保存した位置の真値と一致（SUV は割り戻す）", { saveWorst, slope: d.slope });
      check(d.units === "BQML" && d.description === "[Plugin] oblique", "単位と説明", [d.units, d.description]);
      const frame = await v.evaluate(async (se) => (await (window as any).__hs.loadVolume({ seriesUid: se })).frameOfReferenceUid, source);
      check(!!d.frame && d.frame === frame, "元と同じ座標系", [d.frame, frame]);
      check(d.imageType.join("\\") === "DERIVED\\SECONDARY\\RESLICE" && d.derivation.startsWith("Oblique reslice") && d.equipment.includes("Host Save Check"),
        "種類・作り方・出所", [d.imageType, d.derivation, d.equipment]);
    }

    console.log("\n[4] 患者座標の形の提案（host の proposeGeometryObjects）");
    const patientKey = (await v.evaluate("window.__hs.getTargets()[0].patientKey")) as string;
    const stored = async () => {
      const r = await fetch(`${base}/api/rois/${encodeURIComponent(patientKey)}`);
      if (!r.ok) throw new Error(`GET /api/rois → ${r.status}`);
      return (JSON.parse(((await r.json()) as { json: string | null }).json ?? "{}").geometry ?? []) as any[];
    };
    const proposed = await v.evaluate(async (se) => {
      const w = window as any;
      return w.__hs.proposeGeometryObjects({ seriesUid: se }, [
        { kind: "plane", label: "plane A", plane: { origin: [0, 0, 10], normal: [0, 0, 1] } },
        { kind: "point", point: [5, 5, 25], pluginKey: "p1" },
        { kind: "point", point: [1, 2] },
      ]);
    }, source);
    check(proposed.ok === true && proposed.ids.length === 2 && proposed.rejected.length === 1, "2 件を置き、壊れた 1 件は断る", proposed);
    const saved2 = await stored();
    const forUid = await v.evaluate(async (se) => (await (window as any).__hs.loadVolume({ seriesUid: se })).frameOfReferenceUid, source);
    check(saved2.length === 2 && saved2.every((g) => g.review === "proposed" && g.provenance.pluginId === "host-save-check" && g.space.frameOfReferenceUid === forUid),
      "保存ファイルに提案として残り、出所と座標系は本体が入れる", saved2);
    const read = await v.evaluate(async () => (window as any).__hs.getGeometryObjects({ kinds: ["point"] }));
    check(read.length === 1 && read[0].pluginKey === "p1" && JSON.stringify(read[0].point) === "[5,5,25]", "読み戻せる", read);
    const none = await v.evaluate(async () => (window as any).__hs.proposeGeometryObjects({ seriesUid: "1.2.3" }, [{ kind: "point", point: [0, 0, 0] }]));
    check(none.ok === false && (await stored()).length === 2, "開いていないシリーズには置けない", none);
    const removed = await v.evaluate(async (ids) => (window as any).__hs.withdrawGeometryProposals(ids), proposed.ids as string[]);
    check(removed === 2 && (await stored()).length === 0, "取り下げると保存ファイルからも消える", removed);
  } finally {
    await driver.stop();
    fs.rmSync(plugin, { recursive: true, force: true });
  }
  if (summary()) process.exitCode = 1;
}

void main();

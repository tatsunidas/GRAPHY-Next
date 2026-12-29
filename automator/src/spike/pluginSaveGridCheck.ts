/*
 * 実機検証: host の saveVolumeSeries（新しい格子・Parametric Map・数値ファントム）と saveAnnotationState（GSPS）。
 * 合成データだけを使う（make-phase-series.py）。保存したインスタンスは本体の API で取り出して pydicom で読み戻す。
 *
 * 実行: cd automator && GRAPHY_TEST_PYTHON=<pydicom と numpy のある python> npx tsx src/spike/pluginSaveGridCheck.ts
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

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "plugin-save-grid-check");
const { check, summary } = createChecker();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const near = (a: number[] | undefined, b: number[], tolerance = 1e-4) =>
  !!a && a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= tolerance);

/** 保存されたファイルを pydicom で読む（本体の書き手・読み手を通らない確認）。 */
const DUMP = `
import json, sys, numpy as np, pydicom
d = pydicom.dcmread(sys.argv[1])
def s(k): return str(d.get(k, ""))
def fl(v): return [float(x) for x in v]
out = {k: s(k) for k in ["SOPClassUID","Modality","PatientID","PatientName","StudyInstanceUID","FrameOfReferenceUID","SeriesDescription","ContentLabel","ContentDescription","ConversionType"]}
out["equipment"] = [str(x.get("ManufacturerModelName","")) for x in d.get("ContributingEquipmentSequence", [])]
if "FloatPixelData" in d:
    out["float32"] = np.frombuffer(d.FloatPixelData, "<u4").tolist()
if "PixelData" in d:
    out["stored"] = np.frombuffer(d.PixelData, "<i2").tolist()
if "SharedFunctionalGroupsSequence" in d:
    g = d.SharedFunctionalGroupsSequence[0]
    out["iop"] = fl(g.PlaneOrientationSequence[0].ImageOrientationPatient)
    out["pixelSpacing"] = fl(g.PixelMeasuresSequence[0].PixelSpacing)
    out["ipp"] = fl(d.PerFrameFunctionalGroupsSequence[0].PlanePositionSequence[0].ImagePositionPatient)
elif "ImageOrientationPatient" in d:
    out["iop"] = fl(d.ImageOrientationPatient); out["pixelSpacing"] = fl(d.PixelSpacing); out["ipp"] = fl(d.ImagePositionPatient)
if "GraphicAnnotationSequence" in d:
    a = d.GraphicAnnotationSequence
    out["annotations"] = [{"sop": x.ReferencedImageSequence[0].ReferencedSOPInstanceUID,
        "graphics": [[o.GraphicType, fl(o.GraphicData)] for o in x.get("GraphicObjectSequence", [])],
        "texts": [[t.UnformattedTextValue, fl(t.AnchorPoint)] for t in x.get("TextObjectSequence", [])]} for x in a]
print(json.dumps(out))
`;

interface SeriesRow {
  seriesInstanceUid: string;
  seriesNumber: number;
  modality: string;
}

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  const data = path.join(OUT_DIR, "dicom");
  fs.mkdirSync(data, { recursive: true });
  const python = process.env.GRAPHY_TEST_PYTHON ?? "python3";
  execFileSync(python, [path.join(AUTOMATOR_ROOT, "scripts", "make-phase-series.py"), data]);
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
    const studies = () => get<{ studyInstanceUid: string; patientId: string }[]>("/api/studies");
    const study = (await studies())[0].studyInstanceUid;
    const seriesOf = (st: string) => get<SeriesRow[]>(`/api/studies/${st}/series`);
    const series1 = (await seriesOf(study)).find((s) => s.seriesNumber === 1)!.seriesInstanceUid;
    const count = async () => {
      let n = 0;
      for (const s of await studies()) n += (await seriesOf(s.studyInstanceUid)).length;
      return n;
    };
    const sopsOf = async (st: string, se: string) =>
      (await get<{ sopInstanceUid: string; instanceNumber: number }[]>(`/api/studies/${st}/series/${se}/instances`))
        .sort((a, b) => a.instanceNumber - b.instanceNumber)
        .map((i) => i.sopInstanceUid);
    let files = 0;
    const dump = async (st: string, se: string, sop: string) => {
      const r = await fetch(`${base}/api/studies/${st}/series/${se}/instances/${sop}/file`);
      if (!r.ok) throw new Error(`${r.status} file`);
      const file = path.join(OUT_DIR, `saved-${++files}.dcm`);
      fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
      return JSON.parse(execFileSync(python, ["-c", DUMP, file], { encoding: "utf8" }));
    };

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
    // tsx が関数に付ける名前付けの補助は、ページ側には無い
    await v.evaluate("window.__name = (f) => f");

    // 要求はページ側で作る（Float32Array は evaluate の引数で渡せない）
    await v.evaluate(
      ([st, se]) => {
        const w = window as any;
        const reference = { studyUid: st, seriesUid: se };
        const c = Math.cos(Math.PI / 6);
        const s = Math.sin(Math.PI / 6);
        const grid = { dims: [10, 8, 3], spacing: [1.5, 2, 2.5], ipp: [3, -4, 5], iop: [c, s, 0, -s, c, 0], sliceStep: [0, 0, 2.5] };
        const values = (n: number, f: (i: number) => number) => Float32Array.from({ length: n }, (_, i) => f(i));
        const regrid = () => ({
          reference,
          grid,
          data: values(240, (i) => (i === 7 ? NaN : i - 100)),
          background: -1000,
          seriesDescription: "regrid",
          algorithm: { type: "AUTOMATIC", name: "square-net", version: "1.2" },
        });
        w.__req = {
          regrid,
          phantom: () => ({ grid, data: values(240, (i) => i), modality: "OT", seriesDescription: "phantom" }),
          refused: {
            "直交しない向き": () => ({ ...regrid(), grid: { ...grid, iop: [1, 0, 0, 1, 0, 0] } }),
            "間隔が 0": () => ({ ...regrid(), grid: { ...grid, spacing: [0, 2, 2.5] } }),
            "値の欠け": () => ({ ...regrid(), data: values(239, () => 1) }),
            "NaN で背景なし": () => ({ ...regrid(), background: undefined }),
            "参照の無い PT": () => ({ grid, data: values(240, () => 1), modality: "PT", unit: "BQML", seriesDescription: "pt" }),
            "CT を参照した PT": () => ({ ...regrid(), modality: "PT", unit: "BQML" }),
            "保管庫に無い参照": () => ({ ...regrid(), reference: { studyUid: st, seriesUid: "1.2.3" } }),
          },
        };
      },
      [study, series1] as const,
    );

    const dialog = v.getByTestId("plugin-save-confirm");
    const text = async (id: string) => ((await v.getByTestId(id).textContent()) ?? "").trim();
    /** 保存を呼び、窓の中身を読んでから、保存か取り消しを押す。 */
    const save = async (expr: string, press: "confirm" | "cancel", ids: string[], shot: string) => {
      const pending = v.evaluate(expr) as Promise<any>;
      const shown = await dialog.waitFor({ state: "visible", timeout: 30_000 }).then(() => true, () => false);
      if (!shown) return { result: await pending, seen: {} as Record<string, string> };
      const seen: Record<string, string> = {};
      for (const id of ids) seen[id] = await text(id);
      await v.screenshot({ path: path.join(OUT_DIR, `${shot}.png`) });
      await v.getByTestId(press === "confirm" ? "plugin-save-confirm-button" : "plugin-save-cancel").click();
      return { result: await pending, seen };
    };

    console.log("\n[1] 新しい格子の保存");
    const gridRows = ["plugin-save-description", "plugin-save-patient", "plugin-save-type", "plugin-save-grid", "plugin-save-algorithm"];
    const saved = await save("window.__hs.saveVolumeSeries(window.__req.regrid())", "confirm", gridRows, "confirm-volume");
    check(saved.result.ok === true && saved.result.studyInstanceUid === study, "保存できる（参照の検査に足す）", saved.result);
    check(
      saved.seen["plugin-save-description"] === "[Plugin] regrid" && saved.seen["plugin-save-patient"].includes("SYNTH-PHASE") &&
        saved.seen["plugin-save-type"] === "CT" && saved.seen["plugin-save-grid"] === "10 x 8 x 3" && saved.seen["plugin-save-algorithm"] === "square-net 1.2",
      "確認の窓に患者・種類・格子・来歴が出る",
      saved.seen,
    );
    const se1 = saved.result.seriesInstanceUid as string;
    const d1 = await dump(study, se1, (await sopsOf(study, se1))[1]);
    const c = Math.cos(Math.PI / 6);
    const sn = Math.sin(Math.PI / 6);
    check(near(d1.iop, [c, sn, 0, -sn, c, 0]) && near(d1.ipp, [3, -4, 7.5]) && near(d1.pixelSpacing, [2, 1.5]), "向き・位置・間隔が一致", d1.iop);
    check(d1.stored.length === 80 && d1.stored.every((x: number, i: number) => x === 80 + i - 100), "2 枚目の画素が一致", d1.stored?.slice(0, 5));
    check(d1.PatientID === "SYNTH-PHASE" && d1.equipment.includes("square-net") && d1.equipment.includes("Host Save Check"), "患者を引き継ぎ、出所と来歴が残る", d1.equipment);
    const sourceFor = await v.evaluate(async (se) => (await (window as any).__hs.loadVolume({ seriesUid: se })).frameOfReferenceUid, series1);
    check(!!d1.FrameOfReferenceUID && d1.FrameOfReferenceUID !== sourceFor, "指定が無ければ別の座標系", [d1.FrameOfReferenceUID, sourceFor]);
    const volume = await v.evaluate(
      async ([st, se]) => {
        const r = await (window as any).__hs.loadVolume({ studyUid: st, seriesUid: se });
        return { dims: r.dims, spacing: r.spacing, ipp: r.ipp, iop: r.iop, first: Array.from(r.data.slice(0, 10)) as number[] };
      },
      [study, se1] as const,
    );
    check(
      JSON.stringify(volume.dims) === "[10,8,3]" && near(volume.spacing, [1.5, 2, 2.5]) && near(volume.ipp, [3, -4, 5]) &&
        near(volume.first, [-100, -99, -98, -97, -96, -95, -94, -1000, -92, -91]),
      "本体で開き直しても格子と値が一致（NaN は背景の値）",
      volume,
    );

    console.log("\n[2] 取り消し");
    const before = await count();
    const cancelled = await save("window.__hs.saveVolumeSeries(window.__req.regrid())", "cancel", [], "cancel");
    await sleep(1500);
    check(cancelled.result.ok === false && cancelled.result.cancelled === true && (await count()) === before, "取り消すとシリーズ数は変わらない", { result: cancelled.result, before, after: await count() });

    console.log("\n[3] Parametric Map");
    const pm = await save(
      `(async () => {
        const host = window.__hs;
        const v = await host.loadVolume({ seriesUid: ${JSON.stringify(series1)} });
        const data = Float32Array.from(v.data, (_, i) => (i % 11 === 0 ? NaN : (i % 97) / 97));
        window.__sent = Array.from(new Uint32Array(data.slice(0, 1024).buffer));
        return host.saveVolumeSeries({
          reference: { studyUid: v.studyUid, seriesUid: v.seriesUid }, sameFrameOfReference: true, grid: v, data,
          seriesDescription: "probability",
          parametricMap: { label: "lesion prob", explanation: "病変の確率", unitCode: "1", unitMeaning: "probability" },
        });
      })()`,
      "confirm",
      ["plugin-save-type"],
      "confirm-pm",
    );
    check(pm.result.ok === true && pm.seen["plugin-save-type"] === "Parametric Map", "保存できる", pm);
    const se2 = pm.result.seriesInstanceUid as string;
    const d2 = await dump(study, se2, (await sopsOf(study, se2))[0]);
    const sent = (await v.evaluate("window.__sent")) as number[];
    check(d2.SOPClassUID === "1.2.840.10008.5.1.4.1.1.30" && d2.ContentLabel === "LESION_PROB" && d2.ContentDescription === "病変の確率", "ContentLabel と説明は呼び出し側の内容", d2);
    check(d2.float32.length === 1024 && d2.float32.every((x: number, i: number) => x === sent[i]), "float の値がビット単位で一致（NaN を含む）", d2.float32?.slice(0, 3));
    check(d2.FrameOfReferenceUID === sourceFor && near(d2.ipp, [0, 0, 0]) && near(d2.iop, [1, 0, 0, 0, 1, 0]) && near(d2.pixelSpacing, [1, 1]), "同じ座標系と指定すれば引き継ぐ", d2.FrameOfReferenceUID);

    console.log("\n[4] 数値ファントム");
    const studiesBefore = (await studies()).length;
    const ph = await save("window.__hs.saveVolumeSeries(window.__req.phantom())", "confirm", ["plugin-save-study"], "confirm-phantom");
    check(ph.result.ok === true && /PHANTOM/.test(ph.seen["plugin-save-study"]), "窓に新しい検査と出る", ph);
    const all = await studies();
    check(all.length === studiesBefore + 1 && all.some((s) => s.studyInstanceUid === ph.result.studyInstanceUid && s.patientId === "PHANTOM"), "新しい検査（PHANTOM）になる", all);
    const d3 = await dump(ph.result.studyInstanceUid, ph.result.seriesInstanceUid, (await sopsOf(ph.result.studyInstanceUid, ph.result.seriesInstanceUid))[0]);
    check(d3.PatientID === "PHANTOM" && d3.ConversionType === "SYN" && d3.stored[79] === 79, "実在の患者に結び付けない", d3.PatientID);

    console.log("\n[5] 不正な要求");
    const n = await count();
    const refusedNames = (await v.evaluate("Object.keys(window.__req.refused)")) as string[];
    for (const name of refusedNames) {
      const r = await save(`window.__hs.saveVolumeSeries(window.__req.refused[${JSON.stringify(name)}]())`, "cancel", [], "refused");
      check(r.result.ok === false && !r.result.cancelled && typeof r.result.error === "string", `${name}: 窓を出さずに断る`, r.result);
    }
    check((await count()) === n, "何も増えない");

    console.log("\n[6] 枠・矢印・文字（GSPS）");
    const sops = await sopsOf(study, series1);
    const annotate = (sop: string) =>
      `window.__hs.saveAnnotationState(${JSON.stringify({
        reference: { studyUid: study, seriesUid: series1 },
        seriesDescription: "findings",
        items: [
          { sopInstanceUid: sop, type: "box", from: [8, 8], to: [24, 24] },
          { sopInstanceUid: sop, type: "arrow", from: [2, 2], to: [8, 8] },
          { sopInstanceUid: sop, type: "text", at: [3, 28], text: "病変の候補" },
        ],
      })})`;
    const gs = await save(annotate(sops[1]), "confirm", ["plugin-save-patient", "plugin-save-shapes", "plugin-save-texts", "plugin-save-images"], "confirm-gsps");
    check(gs.result.ok === true && gs.seen["plugin-save-shapes"] === "2" && gs.seen["plugin-save-texts"] === "1" && gs.seen["plugin-save-images"] === "1", "保存できる（窓に件数が出る）", gs);
    const d4 = await dump(study, gs.result.seriesInstanceUid, gs.result.sopInstanceUid);
    const ann = d4.annotations?.[0];
    check(
      ann?.sop === sops[1] && ann.graphics.length === 3 && near(ann.graphics[0][1], [8, 8, 24, 8, 24, 24, 8, 24, 8, 8]) &&
        near(ann.graphics[1][1], [2, 2, 8, 8]) && ann.texts[0][0] === "病変の候補" && near(ann.texts[0][1], [3, 28]),
      "図形と文字の座標が一致",
      d4.annotations,
    );
    check(d4.SeriesDescription === "[Plugin] findings" && d4.equipment.includes("Host Save Check"), "出所が残る", [d4.SeriesDescription, d4.equipment]);
    const n2 = await count();
    const gc = await save(annotate(sops[0]), "cancel", [], "cancel-gsps");
    await sleep(1500);
    check(gc.result.cancelled === true && (await count()) === n2, "取り消すと増えない", gc.result);
    const bad = await save(annotate("1.2.3.4"), "cancel", [], "refused-gsps");
    check(bad.result.ok === false && !bad.result.cancelled && (await count()) === n2, "参照に無い画像は窓を出さずに断る", bad.result);
  } finally {
    await driver.stop();
    fs.rmSync(plugin, { recursive: true, force: true });
  }
  if (summary()) process.exitCode = 1;
}

void main();

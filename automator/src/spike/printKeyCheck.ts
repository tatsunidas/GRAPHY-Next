/*
 * 「キー画像のみ」の印刷の実機検査（Electron ＋ backend ＋ 合成データ）。
 *
 * キー画像は API で登録する（確定済み 1 つと下書き 1 つ。1 枚は両方に入れる）。印刷の窓の件数、PDF の画像の数と大きさ、
 * 画素値（既定の窓・指定したフレーム）、見出し、別の検査の画像が混ざらないこと、キー画像の無い検査で選べないことを見る。
 *
 * 実行: cd automator && timeout 590 npx tsx src/spike/printKeyCheck.ts
 * 前提: backend jar、python3（pydicom・numpy・Pillow）、poppler-utils。データは合成（患者情報なし）。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { DesktopDriver } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "print-key");
let passed = 0;
const failures: string[] = [];
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) {
    passed++;
    console.log(`  [ok  ] ${label}`);
  } else {
    failures.push(label);
    console.log(`  [FAIL] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
  }
}
function run(cmd: string, args: string[]): string {
  const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`${cmd}: ${r.stderr}`);
  return r.stdout;
}

/**
 * PDF に埋め込まれた画像ごとに、大きさと、元の画素に既定の窓を当てた期待の画像との差（最大と、2 を超える画素の割合）。
 * 縁の 1 画素や模様の境目まで一致すれば、元の行列のまま・切れずに描けている。期待の画像は DICOM を直接読んで作る。
 */
const IMAGES = `
import glob, json, sys
import numpy as np
import pydicom
from PIL import Image
want = {}
def window(v, c, w):
    return np.clip((v - (c - 0.5)) / (w - 1) + 0.5, 0, 1) * 255
for p in glob.glob(sys.argv[2] + "/a/*.dcm"):
    ds = pydicom.dcmread(p)
    if ds.Modality == "US":
        want["US"] = np.asarray(Image.fromarray(ds.pixel_array).convert("L")).astype(float)
        continue
    if ds.Modality == "PT":
        v = ds.pixel_array.astype(float) * float(ds.RescaleSlope)
        # 窓の指定が無ければ画素値の範囲。
        want[f"PT{ds.InstanceNumber}"] = window(v, float(ds.WindowCenter), float(ds.WindowWidth)) if "WindowCenter" in ds else (v - v.min()) / (v.max() - v.min()) * 255
        continue
    if ds.Modality == "CR":
        # 窓の指定なし＝画素値の範囲。MONOCHROME1 は反転。縦の画素間隔が 2 倍なので、縦に 2 倍の形。
        v = ds.pixel_array.astype(float)
        want["CR"] = np.repeat(255 - (v - v.min()) / (v.max() - v.min()) * 255, 2, axis=0)
        continue
    px = ds.pixel_array.astype(float) * float(getattr(ds, "RescaleSlope", 1)) + float(getattr(ds, "RescaleIntercept", 0))
    frames = px if px.ndim == 3 else px[None]
    for k, f in enumerate(frames):
        name = f"CT{ds.InstanceNumber}" if ds.Modality == "CT" else f"XA{k + 1}"
        want[name] = window(f, float(ds.WindowCenter), float(ds.WindowWidth))
out = []
for p in sorted(glob.glob(sys.argv[1] + "-*.png")):
    im = Image.open(p)
    if im.mode == "L" and np.asarray(im).min() == 255:
        continue  # 透過のマスク
    a = np.asarray(im.convert("L")).astype(float)
    row = {"w": a.shape[1], "h": a.shape[0], "match": None, "max": 255.0, "off": 1.0}
    for name, w in want.items():
        if w.shape == a.shape:
            d = np.abs(a - w)
            if float((d > 2).mean()) < row["off"] or (float((d > 2).mean()) == row["off"] and float(d.max()) < row["max"]):
                row.update(match=name, max=float(d.max()), off=float((d > 2).mean()))
    out.append(row)
print(json.dumps(out))
`;

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const data = path.join(OUT, "synth");
  run("python3", ["-I", path.join(import.meta.dirname, "printKeySynth.py"), data]);

  const d = new DesktopDriver({}, { extraElectronArgs: ["--force-device-scale-factor=1", `--user-data-dir=${path.join(OUT, "userdata")}`] });
  await d.start();
  try {
    const api = `http://127.0.0.1:${d.ports.http}`;
    const J = async <T>(p: string, method = "GET", body?: unknown): Promise<T> => {
      const r = await fetch(api + p, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      if (!r.ok) throw new Error(`${method} ${p} → ${r.status} ${await r.text()}`);
      return (await r.json()) as T;
    };
    await resetDb(d.ports.http);
    await d.page.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await d.page.reload({ waitUntil: "domcontentloaded" });
    const imp = await importPaths(d.ports.http, [data]);
    check(imp.imported === 9 && imp.failed === 0, "データを取り込めた（9 ファイル）", imp);

    type St = { studyInstanceUid: string; patientId: string };
    const studies = await J<St[]>("/api/studies");
    const study = (id: string) => studies.find((s) => s.patientId === id)!;
    const seriesOf = async (s: St) => J<{ seriesInstanceUid: string; modality: string }[]>(`/api/studies/${s.studyInstanceUid}/series`);
    const instancesOf = async (s: St, se: string) => J<{ sopInstanceUid: string; instanceNumber: number }[]>(`/api/studies/${s.studyInstanceUid}/series/${se}/instances`);
    const a = study("KEYA");
    const aSeries = await seriesOf(a);
    const ctSe = aSeries.find((s) => s.modality === "CT")!.seriesInstanceUid;
    const xaSe = aSeries.find((s) => s.modality === "XA")!.seriesInstanceUid;
    const cts = (await instancesOf(a, ctSe)).sort((x, y) => x.instanceNumber - y.instanceNumber);
    const xaSop = (await instancesOf(a, xaSe))[0].sopInstanceUid;
    const sopOf = async (modality: string) => {
      const se = aSeries.find((s) => s.modality === modality)!.seriesInstanceUid;
      return [(await instancesOf(a, se))[0].sopInstanceUid, se] as const;
    };
    const [crSop, crSe] = await sopOf("CR");
    const [usSop, usSe] = await sopOf("US");
    const ptSe = aSeries.find((s) => s.modality === "PT")!.seriesInstanceUid;
    const pts = (await instancesOf(a, ptSe)).sort((x, y) => x.instanceNumber - y.instanceNumber);
    const key = (sop: string, se: string, annotation: string, sortOrder: number, frameNumber: number | null = null) =>
      ({ sopInstanceUid: sop, seriesInstanceUid: se, frameNumber, label: `LABEL-${annotation}`, annotation, sortOrder });
    const newReport = async (s: St, keyImages: ReturnType<typeof key>[]) => {
      const r = await J<{ id: string }>("/api/reports", "POST", { patientId: s.patientId, studyInstanceUid: s.studyInstanceUid, bodyMarkdown: "x" });
      await J(`/api/reports/${r.id}`, "PUT", { keyImages });
      return r.id;
    };
    // 確定済み: CT1（下書きと重複）と CT2。下書き: CT1・XA のフレーム 5・XA（フレーム指定なし）・CR・US・PT 2 枚。
    const finalId = await newReport(a, [key(cts[0].sopInstanceUid, ctSe, "ANNOT-FINAL-CT1", 0), key(cts[1].sopInstanceUid, ctSe, "ANNOT-CT2", 1)]);
    await J(`/api/reports/${finalId}/finalize`, "POST");
    await newReport(a, [key(cts[0].sopInstanceUid, ctSe, "ANNOT-CT1", 0), key(xaSop, xaSe, "ANNOT-XA5", 1, 5), key(xaSop, xaSe, "ANNOT-XA", 2), key(crSop, crSe, "ANNOT-CR", 3), key(usSop, usSe, "ANNOT-US", 4), key(pts[0].sopInstanceUid, ptSe, "ANNOT-PT1", 5), key(pts[1].sopInstanceUid, ptSe, "ANNOT-PT2", 6)]);
    const b = study("KEYB");
    const bSe = (await seriesOf(b))[0].seriesInstanceUid;
    await newReport(b, [key((await instancesOf(b, bSe))[0].sopInstanceUid, bSe, "OTHERSTUDY", 0)]);
    const statuses = (await J<{ status: string }[]>(`/api/reports?studyUid=${a.studyInstanceUid}`)).map((r) => r.status).sort();
    check(JSON.stringify(statuses) === '["DRAFT","FINAL"]', "前提: 検査 A は確定済み 1 と下書き 1", statuses);

    const openViewer = async (patient: string): Promise<Page> => {
      await d.page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
      await d.page.getByTestId("search-patientid-input").fill(patient);
      await d.page.getByTestId("search-allperiod-chip").click();
      await d.page.getByTestId("search-submit-button").click();
      // 一覧が検索し直した結果（その検査 1 件）に入れ替わるのを待ってから選ぶ。
      const uid = study(patient).studyInstanceUid;
      await d.page.getByTestId(`study-row-${uid}`).waitFor({ state: "visible", timeout: 20_000 });
      await d.page.waitForFunction(() => document.querySelectorAll('[data-testid^="study-row-"]').length === 1, null, { timeout: 20_000 });
      // KEYA は US を開く。画面に出した画像は読み込み済みの状態が変わるので、白黒の画像は開かずに印刷する。
      const series = await seriesOf(study(patient));
      const first = (series.find((s) => s.modality === "US") ?? series[0]).seriesInstanceUid;
      // 取り込み直後の一覧の読み直しで選択が外れることがあるので、外れたら選び直す。
      for (let k = 0; ; k++) {
        try {
          await d.page.getByTestId(`study-row-${uid}`).click();
          await d.page.getByTestId(`series-row-${first}`).click({ timeout: 8000 });
          break;
        } catch (e) {
          if (k >= 3) throw e;
          console.log("  （シリーズ行が消えたので選び直す）");
        }
      }
      await d.page.waitForTimeout(2000);
      const v = await d.waitForNewPage(() => d.page.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
      v.on("pageerror", (e) => console.log(`  [pageerror] ${e.message.slice(0, 200)}`));
      await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
      await d.app.evaluate(({ BrowserWindow }) => {
        for (const w of BrowserWindow.getAllWindows()) if (w.webContents.getURL().includes("2dviewer")) w.setBounds({ x: 0, y: 0, width: 1500, height: 950 });
      });
      await v.waitForTimeout(3000);
      return v;
    };
    const openPrint = async (v: Page) => {
      await v.getByTestId("viewer2d-menu-file").click();
      await v.getByTestId("viewer2d-file-print").click();
      await v.getByTestId("print-dialog").waitFor({ timeout: 15_000 });
      await v.waitForTimeout(2000);
    };
    const ready = async (v: Page) => {
      await v.waitForFunction(() => !(document.querySelector('[data-testid="print-save-pdf"]') as HTMLButtonElement).disabled, null, { timeout: 30_000 });
    };

    console.log("\n[1] キー画像の無い検査では選べない");
    let v = await openViewer("KEYC");
    await openPrint(v);
    check(await v.getByTestId("print-target-key").isDisabled(), "「キー画像のみ」は押せない");
    check((await v.getByTestId("print-key-reason").innerText()).includes("キー画像がありません"), "理由が出る", await v.getByTestId("print-key-reason").innerText());
    await v.close();

    console.log("\n[2] 下書きと確定済みを合わせて 8 枚");
    v = await openViewer("KEYA");
    await openPrint(v);
    const text = await v.getByTestId("print-dialog").innerText();
    const shown = Number(/この検査 (\d+) 枚/.exec(text)?.[1]);
    check(shown === 8, "窓の件数は 8（確定 2 ＋ 下書き 7 のうち重複 1）", { shown });
    await v.getByTestId("print-target-key").check();
    await ready(v);
    check((await v.getByTestId("print-key-window-note").count()) === 1 && (await v.getByTestId("print-include-text").count()) === 0, "既定の窓の注記が出て、撮影の選択は出ない");
    check((await v.getByTestId("print-grid").inputValue()) === "2x2" && (await v.getByTestId("print-page-count").innerText()) === "1 / 2", "既定は 2×2（8 枚で 2 ページ）");
    await v.screenshot({ path: path.join(OUT, "2-dialog.png") });

    const savePdf = async (name: string) => {
      const file = path.join(OUT, `${name}.pdf`);
      await d.app.evaluate(({ dialog }, p) => {
        (dialog as unknown as { showSaveDialog: unknown }).showSaveDialog = async () => ({ canceled: false, filePath: p });
      }, file);
      await v.getByTestId("print-save-pdf").click();
      await v.getByTestId("print-dialog").waitFor({ state: "detached", timeout: 60_000 });
      run("pdfimages", ["-png", file, path.join(OUT, `${name}-img`)]);
      run("pdftoppm", ["-png", "-r", "80", "-f", "1", "-l", "1", "-singlefile", file, path.join(OUT, `${name}-page`)]);
      return {
        pages: Number(/Pages:\s+(\d+)/.exec(run("pdfinfo", [file]))![1]),
        text: run("pdftotext", [file, "-"]).normalize("NFKC"),
        images: JSON.parse(run("python3", ["-I", "-c", IMAGES, path.join(OUT, `${name}-img`), data])) as { w: number; h: number; match: string | null; max: number; off: number }[],
      };
    };
    const pdf = await savePdf("2-key");
    console.log(`  images: ${JSON.stringify(pdf.images)}`);
    const sizes = pdf.images.map((x) => `${x.w}x${x.h}`).sort();
    check(pdf.pages === 2 && JSON.stringify(sizes) === '["128x96","160x120","180x400","256x256","256x256","320x240","320x240","96x128"]', "画像は 8 枚で、元の行列の大きさ（CR は画素間隔に合わせて縦 2 倍）", sizes);
    check(JSON.stringify(pdf.images.map((i) => i.match).sort()) === '["CR","CT1","CT2","PT1","PT2","US","XA1","XA5"]', "中身は CT1・CT2・XA の 1 枚目（指定なし）・XA のフレーム 5・CR・US・PT 2 枚", pdf.images);
    check(pdf.images.every((i) => i.max <= 3), "全画素が、元の画素に既定の窓を当てた値と一致（縁も切れない・反転・カラー・Bq/mL の PET）", pdf.images);
    const order = ["ANNOT-CT1", "ANNOT-XA5", "ANNOT-XA", "ANNOT-CR", "ANNOT-US", "ANNOT-PT1", "ANNOT-PT2", "ANNOT-CT2"];
    check(order.every((s) => pdf.text.includes(s)) && !pdf.text.includes("ANNOT-FINAL-CT1"), "見出しに注釈。重複した画像は下書きの方が 1 回", pdf.text);
    check(pdf.text.includes("LABEL-ANNOT-CT1") && pdf.text.includes("synthetic ct") && pdf.text.includes("synthetic xa"), "見出しにラベルとシリーズ説明", pdf.text);
    check(/1 \/ 8 フレーム/.test(pdf.text) && pdf.text.includes("フレーム 5"), "指定なしは「1 / 8 フレーム」、指定ありはフレーム番号", pdf.text);
    check(pdf.text.includes("KEYA") && !pdf.text.includes("OTHERSTUDY") && !pdf.text.includes("KEYB"), "患者欄はこの検査の患者。別の検査のキー画像は入らない", pdf.text);

    console.log("\n[3] 割り付け 1×2 と、設定の記憶");
    await openPrint(v);
    await v.getByTestId("print-target-key").check();
    await v.getByTestId("print-grid").selectOption("1x2");
    await ready(v);
    check((await v.getByTestId("print-page-count").innerText()) === "1 / 4", "4 ページになる");
    const two = await savePdf("3-1x2");
    check(two.pages === 4 && two.images.length === 8, "PDF も 4 ページ・8 枚", { pages: two.pages, n: two.images.length });
    await openPrint(v);
    check(await v.getByTestId("print-target-layout").isChecked(), "対象の既定は画面の割り付けのまま");
    await v.getByTestId("print-target-key").check();
    check((await v.getByTestId("print-grid").inputValue()) === "1x2", "割り付けを覚えている");
    await v.getByTestId("print-cancel").click();
  } finally {
    await d.stop();
  }
  console.log(`\n結果: ${passed} ok / ${failures.length} FAIL`);
  process.exit(failures.length ? 1 : 0);
}

void main();

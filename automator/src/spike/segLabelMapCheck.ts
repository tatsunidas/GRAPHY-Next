/*
 * Label Map Segmentation とフレーム単位の圧縮（Deflated Image Frame Compression）の読み書きを、実アプリで確かめる。
 *
 * 実行:  cd automator && GRAPHY_TEST_PYTHON=<python> npx tsx src/spike/segLabelMapCheck.ts
 *   検査データは本体と別の実装（highdicom・zlib）で作り、書き出したファイルは pydicom で生のバイトから読み戻す。
 *   出力  automator/.results/seg-labelmap-check/（撮影画像）
 *
 * 前提: backend jar・python（numpy・pydicom・highdicom）。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type { Page, Route } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer, waitForMainScreenReady } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "seg-labelmap-check");
const PY = process.env.GRAPHY_TEST_PYTHON ?? "python3";
const SYNTH = path.join(AUTOMATOR_ROOT, "src", "spike", "segLabelMapSynth.py");
const LABELMAP_CLASS = "1.2.840.10008.5.1.4.1.1.66.7";
const BINARY_CLASS = "1.2.840.10008.5.1.4.1.1.66.4";
const EXPLICIT = "1.2.840.10008.1.2.1";
const DEFLATE_FRAME = "1.2.840.10008.1.2.8.1";

interface Case {
  ct: string; seg: string; study: string; ctSeries: string; segSeries: string; sops: string[];
  sopClass: string; transferSyntax: string; bits: number; numbers: number[]; names: string[];
  pixels: number[]; planes: Record<string, string>;
}
interface Decoded {
  sopClass: string; transferSyntax: string; type: string; bits: number; frames: number;
  planes: Record<string, string>; fragments: number | null; segments: [number, string][]; bytes: number;
}
interface ApiSeg {
  segments: { number: number; label: string; color: number[] | null; frames: { referencedSopInstanceUid: string; imagePositionPatient: number[]; mask: string }[] }[];
}

let passed = 0;
const failures: string[] = [];
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) passed++;
  else failures.push(label);
  console.log(`  [${cond ? "ok  " : "FAIL"}] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
}

const files = (dir: string) => fs.readdirSync(dir).map((f) => path.join(dir, f));
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const sorted = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));

function python(args: string[]): string {
  const r = spawnSync(PY, ["-I", SYNTH, ...args], { encoding: "utf8", maxBuffer: 1 << 24 });
  if (r.status !== 0) throw new Error(`python が失敗: ${r.stderr}`);
  return r.stdout;
}

/** 読み取り API の結果を「番号/スライス」ごとの要約にする（python の要約と同じ作り方）。 */
async function apiSeg(base: string, study: string, series: string): Promise<{ planes: Record<string, string>; segments: ApiSeg["segments"] }> {
  const res = await fetch(`${base}/api/dicom/seg?study=${study}&series=${series}`);
  if (!res.ok) throw new Error(`SEG を読めない: ${res.status} ${await res.text()}`);
  const body = (await res.json()) as ApiSeg;
  const planes: Record<string, string> = {};
  for (const s of body.segments) {
    for (const f of s.frames) {
      planes[`${s.number}/${Math.round(f.imagePositionPatient[2] / 2)}`] = crypto.createHash("sha256").update(Buffer.from(f.mask, "base64")).digest("hex").slice(0, 16);
    }
  }
  return { planes, segments: body.segments };
}

/** 塗りの行ごとの [全画素数, 400 以上の画素数]。全画素数の順。 */
async function paintCounts(v: Page): Promise<number[][]> {
  const out: number[][] = [];
  const n = await v.getByTestId("mask-range-open").count();
  for (let i = 0; i < n; i++) {
    await v.getByTestId("mask-range-open").nth(i).click();
    await v.getByTestId("mask-range-histogram").waitFor({ timeout: 60_000 });
    const count = async (lo: string) => {
      await v.getByTestId("mask-range-lo").fill(lo);
      const text = await v.getByTestId("mask-range-preview").innerText();
      return Number(/(\d+) (?:ボクセル|voxels)/.exec(text)?.[1] ?? NaN);
    };
    out.push([await count("-5000"), await count("400")]);
    await v.getByTestId("mask-range-cancel").click();
  }
  return out.sort((a, b) => a[0] - b[0]);
}

async function withViewer(driver: DesktopDriver, c: Case, body: (v: Page, dialogs: string[]) => Promise<void>): Promise<void> {
  const main = driver.page;
  await main.reload();
  await waitForMainScreenReady(main, 60_000);
  await dismissStartupDialogs(main);
  await main.getByTestId("search-allperiod-chip").click();
  await main.getByTestId("search-submit-button").click();
  await openFirstSeriesInViewer(main, createStepRecorder());
  const v = await driver.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (u: string) => u.includes("2dviewer"));
  const dialogs: string[] = [];
  v.on("dialog", (d) => {
    dialogs.push(d.message());
    void d.accept();
  });
  try {
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await v.waitForTimeout(3_000);
    const canvas = (await v.locator('[data-testid="viewer2d-canvas-host"] canvas').first().boundingBox())!;
    await v.mouse.click(canvas.x + 5, canvas.y + 5);
    await v.getByTestId("viewer2d-menu-roiTools").click();
    await v.getByRole("button", { name: /ROI マネージャ|ROI manager/i }).first().click();
    await v.getByRole("button", { name: "SEG ⬆" }).waitFor({ timeout: 15_000 });
    await body(v, dialogs);
  } finally {
    await v.close().catch(() => undefined);
  }
}

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(path.join(OUT, "data"), { recursive: true });
  const cases = JSON.parse(python(["synth", path.join(OUT, "data")])) as Record<"lm8" | "lm16" | "lmz" | "binz" | "palette", Case>;
  const shot = (v: Page, name: string) => v.screenshot({ path: path.join(OUT, `${name}.png`) });

  const driver = new DesktopDriver();
  await driver.start();
  const base = `http://127.0.0.1:${driver.ports.http}`;
  const importAll = async (dirs: string[]) => {
    await resetDb(driver.ports.http);
    for (const dir of dirs) {
      const r = await importPaths(driver.ports.http, files(dir));
      if (r.imported !== files(dir).length) throw new Error(`取り込めない: ${dir} ${JSON.stringify(r)}`);
    }
  };
  try {
    for (const [name, c] of Object.entries(cases)) {
      console.log(`\n[読み取り] ${name}（${c.sopClass.endsWith("66.7") ? "Label Map" : "今の形式"}・${c.bits} bit・${c.transferSyntax === DEFLATE_FRAME ? "フレーム単位の圧縮" : "非圧縮"}）`);
      await importAll([c.ct, c.seg]);
      const read = await apiSeg(base, c.study, c.segSeries);
      check(same(sorted(read.planes), sorted(c.planes)), "★ 画素が別の実装の書いたとおりに読める（区域・スライスごと）", Object.keys(read.planes).sort());
      check(same(read.segments.map((s) => [s.number, s.label]), c.numbers.map((n, i) => [n, c.names[i]])), "区域の番号と名前", read.segments.map((s) => [s.number, s.label]));
      if (name === "palette") {
        check(same(read.segments.map((s) => s.color), [[255, 0, 0], [0, 0, 255]]), "★ パレット色の Label Map は区域の色を表から取る", read.segments.map((s) => s.color));
      }
      const layout = (await (await fetch(`${base}/api/studies/${c.study}/series/${c.segSeries}/layout`)).json()) as { nC: number; nZ: number; cells: { c: number; z: number; sopInstanceUid: string; frame: number }[] };
      check(layout.nC === 2 && layout.nZ === 3 && layout.cells.length >= 4, "シリーズ表示は区域 2 チャンネル × 3 スライス", { nC: layout.nC, nZ: layout.nZ, cells: layout.cells.length });
      const statuses = await Promise.all(layout.cells.map(async (cell) => (await fetch(`${base}/api/studies/${c.study}/series/${c.segSeries}/instances/${cell.sopInstanceUid}/frames/${cell.frame}/file`)).status));
      check(statuses.every((s) => s === 200), "全部の面が表示用に取り出せる", statuses);

      await withViewer(driver, c, async (v, dialogs) => {
        await v.getByRole("button", { name: "SEG ⬆" }).click();
        await v.getByText(/SEG から 2 個のセグメント|Restored 2 segments/).first().waitFor({ timeout: 60_000 });
        await v.waitForTimeout(2_000);
        await shot(v, `read-${name}`);
        const got = await paintCounts(v);
        const want = c.pixels.map((n) => [n, n]);
        check(same(got, want) && dialogs.length === 0, "★ 画面の塗りがずれずに入る（画素数と置き場所）", { got, want, dialogs });
      });
    }

    console.log("\n[シリーズとして開く] 圧縮した Label Map");
    await importAll([cases.lmz.ct, cases.lmz.seg]);
    await withViewer(driver, cases.lmz, async (v, dialogs) => {
      await v.locator("div", { has: v.getByText(/#10 SEG/) }).filter({ has: v.getByTestId("series-toggle") }).last().getByTestId("series-toggle").click();
      await v.getByText(/C 1\/2/).first().waitFor({ timeout: 30_000 });
      await v.waitForTimeout(3_000);
      /** 表示中の画像の、ほぼ白い画素の数（区域の面は 0 と 255）。 */
      const white = () => v.locator('[data-testid="viewer2d-canvas-host"] canvas').last().evaluate((el) => {
        const canvas = el as HTMLCanvasElement;
        const copy = document.createElement("canvas");
        copy.width = canvas.width;
        copy.height = canvas.height;
        const g = copy.getContext("2d")!;
        g.drawImage(canvas, 0, 0);
        const data = g.getImageData(0, 0, copy.width, copy.height).data;
        let n = 0;
        for (let i = 0; i < data.length; i += 4) if (data[i] > 240 && data[i + 1] > 240 && data[i + 2] > 240) n++;
        return n;
      });
      const shown = await white();
      await shot(v, "series-labelmap");
      check(shown > 500 && dialogs.length === 0, "★ SEG シリーズを開くと区域の面が出る（白い画素がある）", { white: shown, dialogs });
    });

    console.log("\n[書き出し] 画面の「SEG ⬇」と「▾」");
    const src = cases.lm8;
    await importAll([src.ct, src.seg]);
    await withViewer(driver, src, async (v, dialogs) => {
      await v.getByRole("button", { name: "SEG ⬆" }).click();
      await v.getByText(/SEG から 2 個のセグメント|Restored 2 segments/).first().waitFor({ timeout: 60_000 });
      await v.waitForTimeout(2_000);

      const bodies: Record<string, unknown>[] = [];
      v.on("request", (r) => {
        if (r.method() === "POST" && r.url().endsWith("/api/dicom/seg")) bodies.push(r.postDataJSON() as Record<string, unknown>);
      });
      /** 書き出して、新しいシリーズのファイルを別の実装で読む。 */
      const exported = async (name: string, press: () => Promise<void>): Promise<{ series: string; d: Decoded }> => {
        const response = v.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/api/dicom/seg"), { timeout: 60_000 });
        await press();
        const series = ((await (await response).json()) as { seriesInstanceUid: string }).seriesInstanceUid;
        const list = (await (await fetch(`${base}/api/studies/${src.study}/series/${series}/instances`)).json()) as { sopInstanceUid: string }[];
        const bytes = Buffer.from(await (await fetch(`${base}/api/studies/${src.study}/series/${series}/instances/${list[0].sopInstanceUid}/file`)).arrayBuffer());
        const file = path.join(OUT, "data", `${name}.dcm`);
        fs.writeFileSync(file, bytes);
        return { series, d: JSON.parse(python(["decode", file])) as Decoded };
      };
      const viaDialog = (labelmap: boolean, deflate: boolean) => async () => {
        await v.getByTestId("mask-row-export-seg-options").first().click();
        await v.getByTestId("seg-export-dialog").waitFor();
        await v.getByTestId(labelmap ? "seg-export-labelmap" : "seg-export-binary").check();
        await v.getByTestId("seg-export-deflate").setChecked(deflate);
        await v.getByTestId("seg-export-save").click();
      };

      const plain = await exported("plain", () => v.getByRole("button", { name: "SEG ⬇" }).first().click());
      check(plain.d.sopClass === BINARY_CLASS && plain.d.transferSyntax === EXPLICIT && plain.d.type === "BINARY", "★ 「SEG ⬇」は今の形式・非圧縮のまま", { sop: plain.d.sopClass, ts: plain.d.transferSyntax });
      check(!("format" in bodies[0]) && !("deflate" in bodies[0]), "「SEG ⬇」の要求に形式の指定が足されていない", Object.keys(bodies[0]));
      check(same(sorted(plain.d.planes), sorted(src.planes)), "今の形式の画素が読み込んだとおり", Object.keys(plain.d.planes).sort());

      await v.getByTestId("mask-row-export-seg-options").first().click();
      await v.getByTestId("seg-export-dialog").waitFor();
      check(await v.getByTestId("seg-export-binary").isChecked() && !(await v.getByTestId("seg-export-deflate").isChecked()), "窓の初期値は今の形式・圧縮なし");
      await shot(v, "dialog");
      await v.getByTestId("seg-export-cancel").click();

      for (const [name, labelmap, deflate] of [["lm", true, false], ["lm-deflate", true, true], ["bin-deflate", false, true]] as const) {
        const r = await exported(name, viaDialog(labelmap, deflate));
        check(r.d.sopClass === (labelmap ? LABELMAP_CLASS : BINARY_CLASS) && r.d.transferSyntax === (deflate ? DEFLATE_FRAME : EXPLICIT), `★ ${name}: SOP クラスと転送構文`, { sop: r.d.sopClass, ts: r.d.transferSyntax, bits: r.d.bits });
        check(same(sorted(r.d.planes), sorted(src.planes)), `★ ${name}: pydicom が生のバイトから読んだ画素が、元の塗りと同じ`, Object.keys(r.d.planes).sort());
        if (labelmap) check(same(r.d.segments, [[0, "Background"], [1, "liver"], [2, "tumor"]]), `${name}: 区域の一覧`, r.d.segments);
        if (deflate) check(r.d.fragments === r.d.frames, `${name}: 1 フレーム 1 フラグメント`, { fragments: r.d.fragments, frames: r.d.frames });
        console.log(`    ファイル ${r.d.bytes} バイト（今の形式・非圧縮 ${plain.d.bytes}）`);
        const back = await apiSeg(base, src.study, r.series);
        check(same(sorted(back.planes), sorted(src.planes)), `★ ${name}: 本体で読み戻して一致`);
        check((await v.getByTestId("seg-export-dialog").count()) === 0, `${name}: 保存できたら窓を閉じる`);
        await v.waitForTimeout(1_000);
      }

      // 重なる塗りは画面の 1 つのマスクでは作れないので、要求に重なりを足して、本体の断り方と窓の表示を確かめる
      await v.route("**/api/dicom/seg", async (route: Route) => {
        const body = route.request().postDataJSON() as { segments: { frames: { mask: string }[] }[] };
        body.segments[1].frames = body.segments[0].frames;
        await route.continue({ postData: JSON.stringify(body) });
      });
      const seriesBefore = ((await (await fetch(`${base}/api/studies/${src.study}/series`)).json()) as unknown[]).length;
      await viaDialog(true, false)();
      await v.getByTestId("seg-export-overlap").waitFor({ timeout: 30_000 });
      const warning = await v.getByTestId("seg-export-overlap").innerText();
      check(warning.includes("liver") && warning.includes("tumor") && /3,606/.test(warning), "★ 重なる塗りは、名前と画素数を出して Label Map で保存しない", warning);
      check(await v.getByTestId("seg-export-save").isDisabled(), "Label Map のままでは「保存」を押せない");
      await shot(v, "dialog-overlap");
      await v.getByTestId("seg-export-binary").check();
      check(!(await v.getByTestId("seg-export-save").isDisabled()) && (await v.getByTestId("seg-export-overlap").count()) === 0, "今の形式を選ぶと保存できる");
      await v.getByTestId("seg-export-cancel").click();
      await v.unroute("**/api/dicom/seg");
      const seriesAfter = ((await (await fetch(`${base}/api/studies/${src.study}/series`)).json()) as unknown[]).length;
      check(seriesAfter === seriesBefore, "断ったときは何も保存されない", { seriesBefore, seriesAfter });
      check(dialogs.length === 0, "通知の窓は出ない", dialogs);
    });
  } finally {
    await driver.stop().catch(() => undefined);
  }
  console.log(`\n合格 ${passed} / 失敗 ${failures.length}`);
  for (const f of failures) console.log(` - ${f}`);
  console.log(`出力: ${OUT}`);
  process.exit(failures.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

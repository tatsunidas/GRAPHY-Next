/*
 * 確定したレポートの PDF（DICOM PDF・ファイル）の実アプリ検査。
 *
 * レポート管理から確定済みレポートを開き、［DICOM PDF として保存］と［PDF ファイルに保存］を実際に押す。
 * できた PDF を poppler で読む: 日本語の本文と書体、患者欄、全ページの下端の患者 ID とページ番号、キー画像の数、
 * 「キー画像を含める」を外したとき。2 回目の確認と取り消し、一覧に出るシリーズも見る。
 *
 * 実行: cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=… GRAPHY_AUTOMATOR_SCP_PORT=… GRAPHY_AUTOMATOR_VITE_PORT=… timeout 590 npx tsx src/spike/reportPdfCheck.ts
 * 前提: backend jar、python3（pydicom・numpy）、poppler-utils。データは合成（患者情報なし）。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { resetDb } from "../backend/dbReset.js";
import { DesktopDriver } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "report-pdf");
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
const readPdf = (file: string) => {
  const info = run("pdfinfo", [file]);
  const pages = Number(/Pages:\s+(\d+)/.exec(info)![1]);
  const size = /Page size:\s+([\d.]+) x ([\d.]+)/.exec(info)!;
  const pageText = Array.from({ length: pages }, (_, i) => run("pdftotext", ["-layout", "-f", String(i + 1), "-l", String(i + 1), file, "-"]).normalize("NFKC"));
  const images = run("pdfimages", ["-list", file]).split("\n").slice(2).filter((l) => l.trim().split(/\s+/)[2] === "image").length;
  return { pages, w: Number(size[1]), h: Number(size[2]), pageText, text: pageText.join("\n"), fonts: run("pdffonts", [file]), images };
};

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
    check(imp.imported === 9 && imp.failed === 0, "データを取り込めた", imp);

    type St = { studyInstanceUid: string; patientId: string };
    type Se = { seriesInstanceUid: string; modality: string; seriesNumber: number; seriesDescription: string };
    const a = (await J<St[]>("/api/studies")).find((s) => s.patientId === "KEYA")!;
    const seriesOf = () => J<Se[]>(`/api/studies/${a.studyInstanceUid}/series`);
    const first = async (modality: string) => {
      const se = (await seriesOf()).find((s) => s.modality === modality)!.seriesInstanceUid;
      const list = await J<{ sopInstanceUid: string }[]>(`/api/studies/${a.studyInstanceUid}/series/${se}/instances`);
      return { sopInstanceUid: list[0].sopInstanceUid, seriesInstanceUid: se };
    };
    const body = ["## 所見", "", "**右肺上葉**に結節を認めます。<script>alert(1)</script>", "", "| 部位 | 大きさ |", "|---|---|", "| 右上葉 | 8 mm |", "",
      ...Array.from({ length: 60 }, (_, i) => `${i + 1}. 経過観察の所見の行 ${i + 1}。前回と比べて著変を認めません。\n`), "## 結論", "", "末尾の目印XYZ。"].join("\n");
    const draft = await J<{ id: string }>("/api/reports", "POST", { patientId: "KEYA", studyInstanceUid: a.studyInstanceUid, title: "胸部CT 読影レポート", bodyMarkdown: body, clinicalHistory: "咳が続くため精査。" });
    const keys = await Promise.all(["CT", "US", "CR"].map(first));
    await J(`/api/reports/${draft.id}`, "PUT", {
      keyImages: keys.map((k, i) => ({ ...k, frameNumber: null, label: `図${i + 1}`, annotation: `注記-${i + 1}`, sortOrder: i })),
      participants: [{ name: "読影 太郎", staffRole: "PHYSICIAN", participationType: "AUTHOR", organization: "合成病院" }],
    });

    const page = d.page;
    const openReport = async () => {
      await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
      await page.getByTestId("search-patientid-input").fill("KEYA");
      await page.getByTestId("search-allperiod-chip").click();
      await page.getByTestId("search-submit-button").click();
      await page.waitForTimeout(2000);
      await page.getByText("KEYA", { exact: true }).first().click();
      await page.waitForTimeout(500);
      await page.getByRole("button", { name: /レポート管理/ }).first().click();
      await page.locator("tr", { hasText: "胸部CT 読影レポート" }).getByRole("button", { name: "開く", exact: true }).click();
      await page.getByTestId("report-close").waitFor({ timeout: 15_000 });
      await page.waitForTimeout(1500);
    };

    console.log("\n[1] 下書きには PDF の操作を出さない");
    await openReport();
    check((await page.getByTestId("report-pdf-dicom").count()) === 0, "下書き: ボタンが無い");
    await page.getByTestId("report-close").click();
    await J(`/api/reports/${draft.id}/finalize`, "POST");

    console.log("\n[2] DICOM PDF として保存（既定のまま）");
    const before = (await seriesOf()).length;
    await openReport();
    check(await page.getByTestId("report-pdf-keys").isChecked(), "キー画像を含めるは既定で入");
    await page.getByTestId("report-pdf-dicom").click();
    const status = page.getByTestId("report-pdf-status");
    await page.waitForFunction(() => document.querySelector('[data-testid="report-pdf-status"]')?.textContent?.includes("保存しました"), null, { timeout: 90_000 }).catch(() => {});
    check((await status.innerText()).includes("検査にレポートの PDF を保存しました"), "保存の結果が出る", await page.locator("body").innerText().then((x) => x.slice(0, 600)));
    await page.screenshot({ path: path.join(OUT, "dialog.png") });
    const series = await seriesOf();
    const doc = series.find((s) => s.modality === "DOC");
    check(series.length === before + 1 && doc?.seriesNumber === 9003 && doc.seriesDescription === "Report PDF: 胸部CT 読影レポート", "DOC のシリーズが 1 つ増える", series);
    const sop = (await J<{ sopInstanceUid: string }[]>(`/api/studies/${a.studyInstanceUid}/series/${doc!.seriesInstanceUid}/instances`))[0].sopInstanceUid;
    const file = path.join(OUT, "dicom.pdf");
    fs.writeFileSync(file, Buffer.from(await (await fetch(`${api}/api/instances/${sop}/document`)).arrayBuffer()));
    const pdf = readPdf(file);
    console.log(`  ${pdf.pages} ページ ${pdf.w}x${pdf.h}pt 画像 ${pdf.images} 大きさ ${fs.statSync(file).size}`);
    check(pdf.pages >= 2 && Math.abs(pdf.w - 595.3) < 2 && Math.abs(pdf.h - 841.9) < 2, "A4 縦で 2 ページ以上", [pdf.pages, pdf.w, pdf.h]);
    check(["胸部CT 読影レポート", "右肺上葉", "末尾の目印XYZ", "咳が続くため精査", "読影 太郎", "KEYA SYNTH", "2026-01-01", "確定日時", "<script>alert(1)</script>"].every((s) => pdf.text.includes(s.normalize("NFKC"))), "題名・本文・臨床情報・患者欄・著者がある（本文のタグは文字のまま）", pdf.text.slice(0, 500));
    check(Array.from({ length: 60 }, (_, i) => `行 ${i + 1}。`).every((s) => pdf.text.includes(s.normalize("NFKC"))), "60 行すべてがある（ページの境目で失われない）");
    check(pdf.pageText.every((t, i) => t.includes("患者ID KEYA") && new RegExp(`診断用ではありません[^\\n]*[^0-9]${i + 1}\\s*/\\s*${pdf.pages}(?![0-9])`).test(t)), "全ページの下端に患者 ID とページ番号", pdf.pageText.map((t) => t.trim().slice(-120)));
    check(/NotoSansCJKjp|NotoSansJP/i.test(pdf.fonts) && !/CJKsc|CJKtc|CJKkr/i.test(pdf.fonts), "日本語の書体（JP）が埋め込まれる", pdf.fonts);
    check(pdf.images === 3 && ["図1 注記-1", "図2 注記-2", "図3 注記-3"].every((s) => pdf.text.includes(s)), "キー画像 3 枚と説明", pdf.images);
    run("pdftoppm", ["-png", "-r", "60", file, path.join(OUT, "page")]);

    console.log("\n[3] 2 回目は確認し、取り消すと増えない");
    page.once("dialog", (dlg) => {
      check(dlg.message().includes("一度保存しています"), "確認の文面", dlg.message());
      void dlg.dismiss();
    });
    await page.getByTestId("report-pdf-dicom").click();
    await page.waitForTimeout(3000);
    check((await seriesOf()).length === before + 1, "シリーズは増えない");

    console.log("\n[4] キー画像を外して、PDF ファイルに保存");
    const out = path.join(OUT, "file.pdf");
    await d.app.evaluate(({ dialog }, p) => {
      (dialog as unknown as { showSaveDialog: unknown }).showSaveDialog = async () => ({ canceled: false, filePath: p });
    }, out);
    await page.getByTestId("report-pdf-keys").uncheck();
    await page.getByTestId("report-pdf-file").click();
    await page.waitForFunction(() => document.querySelector('[data-testid="report-pdf-status"]')?.textContent === "PDF を保存しました。", null, { timeout: 90_000 });
    const plain = readPdf(out);
    check(plain.images === 0 && plain.text.includes("末尾の目印XYZ") && !plain.text.includes("注記-1"), "画像なしの PDF", [plain.images, plain.pages]);
    check((await seriesOf()).length === before + 1, "ファイル保存ではシリーズは増えない");
    await page.getByTestId("report-close").click();
    await page.screenshot({ path: path.join(OUT, "list.png") });
  } finally {
    await d.stop();
  }
  console.log(`\n結果: ${passed} ok / ${failures.length} FAIL`);
  process.exit(failures.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

/*
 * 匿名化の出力に、文書（PDF）を含めないことの実アプリ検査。
 *
 * 画像と PDF 文書がある検査を行頭でチェックし、匿名化の窓の ZIP ボタンを押して、保存された ZIP の中を pydicom で読む。
 * 文書が 0 件・画像は全件・患者名と ID がどのファイルにも無いこと、画面に除いた件数が出ることを見る。
 *
 * 実行: cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=… GRAPHY_AUTOMATOR_SCP_PORT=… GRAPHY_AUTOMATOR_VITE_PORT=… timeout 590 npx tsx src/spike/anonDocumentCheck.ts
 * 前提: backend jar、python3（pydicom・numpy）。データは合成。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { resetDb } from "../backend/dbReset.js";
import { DesktopDriver } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "anon-document");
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

const READ_ZIP = `
import io, json, sys, zipfile, pydicom
z = zipfile.ZipFile(sys.argv[1])
files = [z.read(n) for n in z.namelist()]
ds = [pydicom.dcmread(io.BytesIO(b)) for b in files]
print(json.dumps({
  "total": len(files),
  "documents": sum(1 for d in ds if (0x0042, 0x0011) in d),
  "leaks": sum(1 for b in files if any(w in b for w in (b"KEYA", b"SYNTH"))),
}))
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
    const page = d.page;
    await resetDb(d.ports.http);
    await page.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await page.reload({ waitUntil: "domcontentloaded" });
    const imp = await importPaths(d.ports.http, [path.join(data, "a")]);
    check(imp.imported > 0 && imp.failed === 0, "データを取り込めた", imp);

    const study = (await J<{ studyInstanceUid: string; patientId: string }[]>("/api/studies")).find((s) => s.patientId === "KEYA")!;
    const pdf = Buffer.from("%PDF-1.4\nKEYA SYNTH\n%%EOF").toString("base64");
    await J("/api/documents/pdf", "POST", { studyInstanceUid: study.studyInstanceUid, seriesDescription: "Report PDF: KEYA", documentTitle: "KEYA SYNTH", pdfBase64: pdf });

    const saved = path.join(OUT, "downloaded.zip");
    await d.app.evaluate(({ session }, sp) => {
      session.defaultSession.removeAllListeners("will-download");
      (globalThis as any).__zip = null;
      session.defaultSession.on("will-download", (_e: unknown, item: any) => {
        item.setSavePath(sp);
        item.once("done", (_ev: unknown, state: string) => ((globalThis as any).__zip = state));
      });
    }, saved);

    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await page.getByTestId("search-patientid-input").fill("KEYA");
    await page.getByTestId("search-allperiod-chip").click();
    await page.getByTestId("search-submit-button").click();
    // 「全期間」と「検索」の 2 回の検索が届き終わる前にチェックすると、一覧の読み直しで外れる
    await page.waitForTimeout(2500);
    await page.locator('[data-testid^="study-row-"]').first().waitFor({ state: "visible", timeout: 15_000 });
    await page.getByTestId("study-check-all").check();
    await page.getByTestId("toolbar-anonymizer-btn").click();
    await page.getByTestId("anonymizer-dialog").waitFor({ state: "visible", timeout: 10_000 });
    await page.getByTestId("anon-zip-btn").click();
    await page.locator('[data-testid="anon-info-message"], [data-testid="anon-error-message"]').first().waitFor({ state: "visible", timeout: 60_000 });
    const failed = (await page.getByTestId("anon-info-message").count()) === 0;
    if (failed) throw new Error(`匿名化できなかった: ${await page.getByTestId("anon-error-message").textContent()}`);

    for (let i = 0; i < 60 && !(await d.app.evaluate(() => (globalThis as any).__zip)); i++) await page.waitForTimeout(500);
    check((await d.app.evaluate(() => (globalThis as any).__zip)) === "completed", "ZIP が保存された");

    const zip = JSON.parse(run("python3", ["-I", "-c", READ_ZIP, saved])) as { total: number; documents: number; leaks: number };
    check(zip.total === imp.imported, "画像は全件ある", { zip, imported: imp.imported });
    check(zip.documents === 0, "文書は 0 件", zip);
    check(zip.leaks === 0, "患者名・ID がどのファイルにも無い", zip);

    const info = await page.getByTestId("anon-info-message").textContent();
    check(/ZIP を出力しました: (\d+) 件/.exec(info ?? "")?.[1] === String(imp.imported), "完了の件数が実際の件数と同じ", info);
    const note = (await page.getByTestId("anon-error-message").textContent({ timeout: 2000 }).catch(() => "")) ?? "";
    check(/文書（PDF など）1 件は/.test(note), "除いた文書の件数が出る", note);
    await page.screenshot({ path: path.join(OUT, "dialog.png") });
  } finally {
    await d.stop();
  }
  console.log(`\n結果: ${passed} ok / ${failures.length} FAIL`);
  if (failures.length) process.exitCode = 1;
}

void main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

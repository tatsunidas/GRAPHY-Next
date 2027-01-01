/*
 * 複数フレームの画像のキー画像が、指定したフレームの画像になるかの実機検査（Electron ＋ backend ＋ 合成データ）。
 *
 * 合成データはフレーム k で明るい四角が左から k 番目にある。レポート編集画面の縮小画像と、印刷の窓のプレビューの
 * 画素から、どのフレームが描かれたかを読む。
 *   [1] 画面で登録（NM の 5 枚目で K）→ 保存される番号は 5
 *   [2] 縮小画像: 7 種類のシリーズの途中と最後のフレーム、番号の無いキー画像（以前の版の保存を含む）
 *   [3] 印刷の窓のプレビュー: 同じキー画像
 *
 * 実行: cd automator && npx tsx src/spike/keyImageFrameCheck.ts
 * 前提: backend jar、python（pydicom・numpy・Pillow）。データは合成（患者情報なし）。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { DesktopDriver } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { setZ } from "./crossPointHelpers.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "key-image-frame");
const NAMES = ["xa", "xarle", "usjpg", "nm", "pm", "seg", "ect"] as const;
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

/** 描かれた画像の明るい四角の横位置からフレーム番号（1 始まり）を読む。四角が無ければ null。 */
const FRAME_OF = `(source, w, h) => {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const g = c.getContext("2d");
  g.drawImage(source, 0, 0, w, h);
  const d = g.getImageData(0, 0, w, h).data;
  let min = 255, max = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 0) { min = Math.min(min, d[i]); max = Math.max(max, d[i]); }
  if (max - min < 40) return null;
  let sum = 0, n = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 0 && d[i] > (min + max) / 2) { sum += (i / 4) % w + 0.5; n++; }
  const k = ((sum / n / w) * 256 - 20) / 30 + 1;
  return Math.abs(k - Math.round(k)) < 0.3 ? Math.round(k) : -1;
}`;

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const data = path.join(OUT, "synth");
  const [python, safe] = process.platform === "win32" ? ["python", "-P"] : ["python3", "-I"];
  const py = spawnSync(python, [safe, path.join(import.meta.dirname, "keyImageFrameSynth.py"), data], { encoding: "utf8" });
  if (py.status !== 0) throw new Error(py.stderr || String(py.error));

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
    check(imp.imported === NAMES.length && imp.failed === 0, `データを取り込めた（${NAMES.length} ファイル）`, imp);

    const study = (await J<{ studyInstanceUid: string; patientId: string }[]>("/api/studies"))[0];
    const uid = study.studyInstanceUid;
    const series = await J<{ seriesInstanceUid: string; seriesDescription: string }[]>(`/api/studies/${uid}/series`);
    const of: Record<string, { se: string; sop: string }> = {};
    for (const s of series) {
      const name = s.seriesDescription.replace("synthetic ", "");
      const insts = await J<{ sopInstanceUid: string }[]>(`/api/studies/${uid}/series/${s.seriesInstanceUid}/instances`);
      of[name] = { se: s.seriesInstanceUid, sop: insts[0].sopInstanceUid };
    }
    check(NAMES.every((n) => of[n]), "前提: 7 シリーズがある", Object.keys(of));

    console.log("\n[1] 画面で登録（NM の 5 枚目で K）");
    await d.page.getByTestId("search-patientid-input").fill(study.patientId);
    await d.page.getByTestId("search-allperiod-chip").click();
    await d.page.getByTestId("search-submit-button").click();
    await d.page.getByTestId(`study-row-${uid}`).waitFor({ state: "visible", timeout: 20_000 });
    for (let k = 0; ; k++) {
      try {
        await d.page.getByTestId(`study-row-${uid}`).click();
        await d.page.getByTestId(`series-row-${of.nm.se}`).click({ timeout: 8000 });
        break;
      } catch (e) {
        if (k >= 3) throw e;
      }
    }
    await d.page.waitForTimeout(1500);
    const v: Page = await d.waitForNewPage(() => d.page.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
    v.on("pageerror", (e) => console.log(`  [pageerror] ${e.message.slice(0, 200)}`));
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await d.app.evaluate(({ BrowserWindow }) => {
      for (const w of BrowserWindow.getAllWindows()) if (w.webContents.getURL().includes("2dviewer")) w.setBounds({ x: 0, y: 0, width: 1500, height: 950 });
    });
    await v.waitForTimeout(3000);
    await setZ(v, v.locator("body"), 4);
    await v.getByTestId("viewer2d-canvas-host").hover();
    await v.waitForTimeout(800);
    await v.screenshot({ path: path.join(OUT, "1-viewer-nm-frame5.png") });
    await v.keyboard.press("k");
    await v.waitForTimeout(1500);
    const reports = await J<{ id: string }[]>(`/api/reports?studyUid=${uid}`);
    type Key = { sopInstanceUid: string; seriesInstanceUid: string; frameNumber: number | null; label: string | null; annotation: string | null; sortOrder: number };
    const saved = reports.length === 1 ? (await J<{ keyImages: Key[] }>(`/api/reports/${reports[0].id}`)).keyImages : [];
    check(saved.length === 1 && saved[0].sopInstanceUid === of.nm.sop && saved[0].frameNumber === 5, "保存されたフレーム番号は 5", saved.map((k) => k.frameNumber));

    // 画面で登録した 1 件に続けて、残りを API で登録する。want は描かれるべきフレーム。
    const cases: { name: string; frame: number | null; want: number }[] = [{ name: "nm", frame: 5, want: 5 }];
    for (const name of NAMES) {
      if (name !== "nm") cases.push({ name, frame: 3, want: 3 });
      cases.push({ name, frame: 8, want: 8 });
    }
    for (const name of NAMES) cases.push({ name, frame: null, want: 1 });
    // 番号の無いキー画像は SOP ごとに 1 件だけが意味を持つ（印刷は SOP＋番号で重複を省く）。
    const keys = cases.map((c, i) => ({ sopInstanceUid: of[c.name].sop, seriesInstanceUid: of[c.name].se, frameNumber: c.frame, label: `K${i}`, annotation: `${c.name}-${c.frame ?? "none"}`, sortOrder: i }));
    await J(`/api/reports/${reports[0].id}`, "PUT", { keyImages: keys });

    console.log("\n[2] レポート編集画面の縮小画像");
    await v.getByTestId("viewer2d-menu-tools").click();
    await v.getByRole("button", { name: /^レポート$/ }).first().click({ timeout: 8000 });
    await v.getByTestId("report-close").waitFor({ state: "visible", timeout: 15_000 });
    await v.waitForTimeout(8000);
    const thumbs = (await v.evaluate(`(() => {
      const frameOf = ${FRAME_OF};
      return [...document.querySelectorAll("canvas")]
        .map((c) => ({ c, card: c.parentElement.parentElement }))
        .filter(({ card }) => /^K\\d+$/.test(card.querySelector("input")?.value ?? ""))
        .map(({ c, card }) => ({ label: card.querySelector("input").value, error: c.parentElement.innerText.trim(), frame: frameOf(c, c.width, c.height) }));
    })()`)) as { label: string; error: string; frame: number | null }[];
    check(thumbs.length === cases.length, `縮小画像が ${cases.length} 枚ある`, thumbs.length);
    cases.forEach((c, i) => {
      const t = thumbs.find((x) => x.label === `K${i}`);
      check(!!t && !t.error && t.frame === c.want, `縮小画像 ${c.name} 番号 ${c.frame ?? "なし"} → フレーム ${c.want}`, t);
    });
    const first = v.locator("canvas").first();
    await first.scrollIntoViewIfNeeded().catch(() => undefined);
    await v.screenshot({ path: path.join(OUT, "2-report.png") });
    // 一覧の全体を 1 枚で見られるように、描かれた縮小画像を並べ直して撮る。
    await v.evaluate(`(() => {
      const sheet = document.createElement("div");
      sheet.id = "key-sheet";
      sheet.style.cssText = "position:fixed;inset:0;z-index:99999;background:#fff;color:#000;display:flex;flex-wrap:wrap;align-content:flex-start;gap:10px;padding:10px;font:13px sans-serif";
      for (const c of document.querySelectorAll("canvas")) {
        const card = c.parentElement.parentElement;
        const inputs = card.querySelectorAll("input");
        if (!/^K\\d+$/.test(inputs[0]?.value ?? "")) continue;
        const box = document.createElement("div");
        const img = new Image();
        img.src = c.toDataURL();
        img.style.cssText = "width:150px;height:150px;object-fit:contain;background:#333;display:block";
        box.append(img, inputs[1].value + (c.parentElement.innerText.trim() ? "（表示できない）" : ""));
        sheet.append(box);
      }
      document.body.append(sheet);
    })()`);
    await v.waitForTimeout(500);
    await v.screenshot({ path: path.join(OUT, "2-thumbs.png") });
    await v.evaluate(`document.getElementById("key-sheet").remove()`);
    await v.getByTestId("report-close").click();
    await v.waitForTimeout(800);

    console.log("\n[3] 印刷の窓のプレビュー");
    await v.getByTestId("viewer2d-menu-file").click();
    await v.getByTestId("viewer2d-file-print").click();
    await v.getByTestId("print-dialog").waitFor({ timeout: 15_000 });
    await v.waitForTimeout(2000);
    await v.getByTestId("print-target-key").check();
    await v.getByTestId("print-preview").waitFor({ timeout: 60_000 });
    // 1 ページに 1 枚ずつではなく、枠ごと（画像が無い枠も含めて）に読むため、1 ページ 1 枚にする。
    await v.getByTestId("print-grid").selectOption("1x1");
    await v.getByTestId("print-preview").waitFor({ timeout: 60_000 });
    for (let i = 0; i < cases.length; i++) {
      await v.waitForTimeout(250);
      const page = (await v.evaluate(`(async () => {
        const frameOf = ${FRAME_OF};
        const img = document.querySelector('[data-testid="print-preview"] img');
        if (!img) return { frame: null, text: document.querySelector('[data-testid="print-preview"]').innerText };
        await img.decode();
        return { frame: frameOf(img, img.naturalWidth, img.naturalHeight), text: document.querySelector('[data-testid="print-preview"]').innerText };
      })()`)) as { frame: number | null; text: string };
      const c = cases[i];
      check(page.text.includes(`${c.name}-${c.frame ?? "none"}`) && page.frame === c.want, `印刷 ${c.name} 番号 ${c.frame ?? "なし"} → フレーム ${c.want}`, page);
      if (c.name === "pm" && c.frame === 3) await v.screenshot({ path: path.join(OUT, "3-print-pm3.png") });
      if (c.name === "usjpg" && c.frame === 8) await v.screenshot({ path: path.join(OUT, "3-print-usjpg8.png") });
      if (i < cases.length - 1) await v.getByTestId("print-next").click();
    }
    await v.getByTestId("print-cancel").click();
  } finally {
    await d.stop();
  }
  console.log(`\n結果: 合格 ${passed} / 失敗 ${failures.length}`);
  process.exit(failures.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

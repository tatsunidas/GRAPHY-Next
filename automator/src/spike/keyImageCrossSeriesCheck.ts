/*
 * キー画像の「他のシリーズへの移動」（`]`・`[`）の実機検証スパイク。
 *
 * 実行（専用ポート・前景）:
 *   cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=18960 GRAPHY_AUTOMATOR_SCP_PORT=18961 GRAPHY_AUTOMATOR_VITE_PORT=18963 \
 *     timeout 900 npx tsx src/spike/keyImageCrossSeriesCheck.ts
 *
 * ct-basic を pydicom で 3 シリーズ（SeriesNumber 1・2・3）に分けた**新しい検査**（全 UID を新規に生成）を取り込む。
 * シリーズ A=1 番（キー画像 2 枚）・B=2 番（キー画像なし）・C=3 番（キー画像 1 枚）。レポートの下書きに API で登録する
 * （K キー・メニューでの登録は keyImageCheck.ts で検証済み）。ここでは「移動」を、タイル数・表示中の画像・通知で見る。
 *   X1 A の最後で `]` → B を飛ばして C が新しいタイルとして足され、C のキー画像の SOP が出る（タイル 1→2）
 *   X2 全体の端（C の最後）で `]` → 動かず通知。タイルは増えない（負例）
 *   X3 `[` → C の前は A（B は飛ばす）。A のタイルは既にあり、増えない
 *   X4 A のタイルは選択状態になり、続けて `[` は A の続き（先頭側）から進む（起点の移動）
 *   X5 A の先頭で `[` → 全体の端。通知して動かない（負例）
 *   前提: 別スタディのキー画像は S1 の対象に混ざらない（API）
 * 結果は 合格・失敗・未達 に分けて数える。終了コードは 失敗か未達があれば 1。
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { waitForMainScreenReady } from "../checklist/items/shared/helpers.js";
import { getZ, setZ, tileByDesc } from "./crossPointHelpers.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "key-image-cross-series");
const CT_DIR = path.join(AUTOMATOR_ROOT, "fixtures", "ct-basic");

let pass = 0;
let fail = 0;
let pending = 0;
function ok(cond: boolean, label: string, detail?: unknown): void {
  if (cond) pass++; else fail++;
  console.log(`${cond ? "PASS" : "FAIL"}  ${label}${detail !== undefined ? " " + JSON.stringify(detail) : ""}`);
}
function unmet(label: string, detail?: unknown): void {
  pending++;
  console.log(`未達  ${label}${detail !== undefined ? " " + JSON.stringify(detail) : ""}`);
}

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  // 検査用の 3 シリーズ（全 UID を新規に）と、別スタディ 1 つ。
  const src = path.join(OUT_DIR, "src");
  fs.mkdirSync(src, { recursive: true });
  const gen = spawnSync("python3", ["-I", "-c", `
import pydicom, sys, os, json
from pydicom.uid import generate_uid
files = [os.path.join(sys.argv[1], f) for f in os.listdir(sys.argv[1]) if not f.startswith("README")]
# ビューアのスライス順（位置）と instanceNumber・API の並びをそろえるため、位置（法線方向）の順に並べてから分ける
def zpos(p):
    ds = pydicom.dcmread(p, stop_before_pixels=True)
    return float(ds.ImagePositionPatient[2])
files.sort(key=zpos)
out = {}
def build(tag, picks, series_defs, study_uid):
    for sn, desc, idxs in series_defs:
        suid = generate_uid()
        for k, i in enumerate(idxs):
            ds = pydicom.dcmread(files[i])
            ds.StudyInstanceUID = study_uid; ds.SeriesInstanceUID = suid; ds.SOPInstanceUID = generate_uid()
            ds.file_meta.MediaStorageSOPInstanceUID = ds.SOPInstanceUID
            ds.SeriesNumber = sn; ds.SeriesDescription = desc; ds.InstanceNumber = k + 1
            ds.save_as(os.path.join(sys.argv[2], f"{tag}{sn}_{k}.dcm"))
        out[f"{tag}{sn}"] = [suid, desc]
s1 = generate_uid()
build("m", None, [(1, "KSA", range(0, 8)), (2, "KSB", range(8, 14)), (3, "KSC", range(14, 22))], s1)
s2 = generate_uid()
build("o", None, [(1, "KSO", range(22, 26))], s2)
out["studies"] = [s1, s2]
print(json.dumps(out))
`, CT_DIR, src], { encoding: "utf-8" });
  if (gen.status !== 0) { unmet("検査用の DICOM を作れない（pydicom が要る）", gen.stderr.slice(0, 300)); console.log(`結果: 合格 ${pass} / 失敗 ${fail} / 未達 ${pending}`); process.exit(1); }
  const made = JSON.parse(gen.stdout) as Record<string, unknown>;
  const [S1, S2] = made.studies as string[];

  const driver = new DesktopDriver();
  await driver.start();
  const page = driver.page;
  const api = `http://127.0.0.1:${driver.ports.http}`;
  const J = async <T>(p: string, init?: RequestInit): Promise<T> => {
    const r = await fetch(api + p, init);
    if (!r.ok) throw new Error(`${p} → ${r.status}`);
    const t = await r.text();
    return (t ? JSON.parse(t) : undefined) as T;
  };
  const post = (b: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) });
  const put = (b: unknown): RequestInit => ({ method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) });
  try {
    console.log("reset-db:", JSON.stringify(await resetDb(driver.ports.http)));
    await importPaths(driver.ports.http, [src]);

    const bySeries = async (studyUid: string) => {
      const ser = await J<{ seriesInstanceUid: string; seriesNumber: number | null }[]>(`/api/studies/${studyUid}/series`);
      const m = new Map<number, { uid: string; sops: string[] }>();
      for (const s of ser) {
        const ins = await J<{ sopInstanceUid: string; instanceNumber: number | null }[]>(`/api/studies/${studyUid}/series/${s.seriesInstanceUid}/instances`);
        ins.sort((a, b) => (a.instanceNumber ?? 0) - (b.instanceNumber ?? 0));
        m.set(s.seriesNumber ?? -1, { uid: s.seriesInstanceUid, sops: ins.map((i) => i.sopInstanceUid) });
      }
      return m;
    };
    const m1 = await bySeries(S1);
    const A = m1.get(1), B = m1.get(2), C = m1.get(3);
    const m2 = await bySeries(S2);
    const O = m2.get(1);
    if (!A || !B || !C || !O || A.sops.length !== 8 || C.sops.length !== 8) { unmet("検査用のスタディが想定どおりに取り込まれていない", { A: A?.sops.length, B: B?.sops.length, C: C?.sops.length }); return; }
    const study = await J<{ patientId: string }[]>("/api/studies");
    const pid = study[0].patientId;

    // 登録（下書き）: S1 は A の 2 枚（z=2・5）と C の 1 枚（z=3）。S2（別スタディ）の O にも 1 枚。
    const reg = async (studyUid: string, keys: { sop: string; series: string }[]) => {
      const rep = await J<{ id: string }>("/api/reports", post({ patientId: pid, studyInstanceUid: studyUid, bodyMarkdown: "x" }));
      await J(`/api/reports/${rep.id}`, put({ keyImages: keys.map((k, i) => ({ sopInstanceUid: k.sop, seriesInstanceUid: k.series, sortOrder: i })) }));
    };
    await reg(S1, [{ sop: A.sops[2], series: A.uid }, { sop: A.sops[5], series: A.uid }, { sop: C.sops[3], series: C.uid }]);
    await reg(S2, [{ sop: O.sops[1], series: O.uid }]);
    const ks = await J<{ images: { sop: string }[] }>(`/api/reports/key-images?studyUid=${S1}`);
    ok(ks.images.length === 3 && !ks.images.some((i) => i.sop === O.sops[1]), "前提: S1 のキー画像は 3 枚で、別スタディの 1 枚は混ざらない（API）", ks.images.length);

    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForMainScreenReady(page);
    const agree = page.getByRole("button", { name: "同意して使う" });
    if (await agree.isVisible({ timeout: 2500 }).catch(() => false)) await agree.click();
    await page.getByRole("button", { name: /^(All|すべて|全期間)$/ }).first().click();
    await page.getByTestId("search-submit-button").click();
    await page.locator(`[data-testid="study-row-${S1}"]`).waitFor({ state: "visible", timeout: 20_000 });
    await page.getByTestId(`study-row-${S1}`).click();
    // A（1 番）を開く
    const seriesRows = page.locator('[data-testid^="series-row-"]');
    await seriesRows.first().waitFor({ state: "visible", timeout: 15_000 });
    await page.getByTestId(`series-row-${A.uid}`).click().catch(async () => { await seriesRows.first().click(); });
    await page.getByTestId("series-viewer-root").waitFor({ state: "visible", timeout: 15_000 });
    await page.waitForTimeout(1500);
    const viewer = await driver.waitForNewPage(
      () => page.getByTestId("viewer2d-toolbar-button").click(),
      (url) => url.includes("2dviewer"),
    );
    await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 20_000 });
    await viewer.waitForTimeout(3500);

    const tiles = () => viewer.locator('[data-testid="series-viewer-root"]').count();
    // キーを押し、通知が出るまで（最長 7 秒）待ってその文を返す（通知は約 2.5 秒で消えるので、あとから読まない）。
    const press = async (k: string): Promise<string> => {
      await viewer.keyboard.press(k);
      for (let i = 0; i < 28; i++) {
        await viewer.waitForTimeout(250);
        const t = (await viewer.getByTestId("viewer2d-toast").textContent({ timeout: 300 }).catch(() => "")) ?? "";
        if (t) { await viewer.waitForTimeout(600); return t; }
      }
      return "";
    };
    const hoverFirst = async () => { await viewer.locator('[data-testid="series-viewer-root"]').first().hover(); };
    // 表示中のキー画像の SOP は、★ の有無と z から API の並びで引く。タイルの z（スライダー）→ 並びの SOP。
    const zOf = async (desc: string) => getZ((await tileByDesc(viewer, desc)).root);

    ok((await tiles()) === 1, "前提: タイルは A の 1 枚だけ", await tiles());
    const ta = await tileByDesc(viewer, "KSA");
    await setZ(viewer, ta.root, 5); // A の最後のキー画像（z=5）
    await hoverFirst();

    // X1
    const t1 = await press("]");
    ok((await tiles()) === 2, "X1: A の最後で ] → 新しいタイルが 1 枚足される（B は飛ばす）", await tiles());
    const tc = await tileByDesc(viewer, "KSC").catch(() => null);
    ok(tc !== null, "X1: 足されたのは C（キー画像の無い B ではない）");
    if (tc) ok((await getZ(tc.root)) === 3, "X1: C のキー画像（z=3）が表示される", await getZ(tc.root));
    const tbOpen = await tileByDesc(viewer, "KSB").then(() => true).catch(() => false);
    ok(!tbOpen, "X1 負例: キー画像の無い B のタイルは開かない");
    ok(/KSC|moved to series/i.test(t1), "X1: 移った通知が出る", t1);
    await viewer.screenshot({ path: path.join(OUT_DIR, "x1-moved.png") });

    // X2
    const t2 = await press("]");
    ok((await tiles()) === 2 && /これ以上|No more/.test(t2), "X2 負例: 全体の端で ] → 動かず通知・タイルは増えない", { tiles: await tiles(), toast: t2 });

    // X3: C の前は A（B は飛ばす）。A は既に開いている → 増えない
    await press("[");
    await viewer.waitForTimeout(800);
    ok((await tiles()) === 2, "X3: [ で A へ戻る・タイルは増えない", await tiles());
    ok((await zOf("KSA")) === 5, "X3: A の末尾のキー画像（z=5）が表示される", await zOf("KSA"));

    // X4: 起点が A に移っている → [ は A の中で前（z=2）へ
    await press("[");
    ok((await zOf("KSA")) === 2, "X4: 続けて [ → A の中の前のキー画像（z=2）へ（起点が A に移っている）", await zOf("KSA"));

    // X5
    const t5 = await press("[");
    ok((await tiles()) === 2 && /これ以上|No more/.test(t5) && (await zOf("KSA")) === 2, "X5 負例: 先頭の前（全体の端）では動かず通知", { toast: t5, z: await zOf("KSA") });

    // ── 登録の宛先（2 枚のタイルを開いたまま、触ったタイルに登録される）──
    // 以前は選択なしのとき常に先頭（1 枚目）のタイルに登録された。触ったタイルに効くこと、先頭に流れないことを API で見る。
    const keysOf = async () => (await J<{ images: { sop: string; series: string }[] }>(`/api/reports/key-images?studyUid=${S1}`)).images;
    const clickTile = async (desc: string) => { const t = await tileByDesc(viewer, desc); await t.root.locator("canvas").first().click({ position: { x: 40, y: 40 } }); await viewer.waitForTimeout(400); return t; };
    const instNo = async (ser: { uid: string; sops: string[] }, sop: string): Promise<number | null> => {
      const ins = await J<{ sopInstanceUid: string; instanceNumber: number | null }[]>(`/api/studies/${S1}/series/${ser.uid}/instances`);
      return ins.find((i) => i.sopInstanceUid === sop)?.instanceNumber ?? null;
    };
    const parseMsg = (m: string) => { const x = /: (\S+) \/ (?:Instance|インスタンス) #(\d+)/.exec(m); return x ? { series: x[1], no: Number(x[2]) } : null; };
    const before = (await keysOf()).length; // A 2 枚＋C 1 枚
    // 2 枚目（C）のタイルを触って K → C のシリーズに登録される
    const tcc = await clickTile("KSC");
    await setZ(viewer, tcc.root, 1);
    const km1 = parseMsg(await press("k"));
    let ks2 = await keysOf();
    ok(km1?.series === "KSC" && km1.no === (await instNo(C, C.sops[1])), "R1 通知: シリーズ名 KSC と、登録した画像のインスタンス番号（API の値）が出る", km1);
    ok(ks2.length === before + 1 && ks2.some((k) => k.sop === C.sops[1] && k.series === C.uid), "R1: 2 枚目のタイル（C）を触って K → C のシリーズに登録される", ks2.length);
    ok(ks2.filter((k) => k.series === A.uid).length === 2, "R1 負例: 先頭（A）には登録されない（A は 2 枚のまま）", ks2.filter((k) => k.series === A.uid).length);
    // 1 枚目（A）のタイルを触って、メニューから登録 → A のシリーズ
    const taa = await clickTile("KSA");
    await setZ(viewer, taa.root, 7);
    await viewer.getByTestId("viewer2d-menu-image").click();
    const itm = viewer.getByTestId("viewer2d-image-keyimage-toggle");
    if (!(await itm.isVisible({ timeout: 1500 }).catch(() => false))) await viewer.getByTestId("viewer2d-menu-image").click();
    await itm.click();
    let m2txt = "";
    for (let i = 0; i < 28 && !m2txt; i++) { await viewer.waitForTimeout(250); m2txt = (await viewer.getByTestId("viewer2d-toast").textContent({ timeout: 300 }).catch(() => "")) ?? ""; }
    const km2 = parseMsg(m2txt);
    ok(km2?.series === "KSA" && km2.no === (await instNo(A, A.sops[7])), "R2 通知: メニュー経由でも KSA とインスタンス番号が出る（先頭タイルの名前ではなく触ったタイル）", km2);
    await viewer.screenshot({ path: path.join(OUT_DIR, "r2-toast.png") });
    await viewer.waitForTimeout(1500);
    ks2 = await keysOf();
    ok(ks2.some((k) => k.sop === A.sops[7] && k.series === A.uid) && ks2.filter((k) => k.series === C.uid).length === 2, "R2: 1 枚目（A）を触ってメニューから登録 → A のシリーズ（C は 2 枚のまま）", { total: ks2.length });
    // 触ったタイルが C に戻れば K は C へ（先頭固定でないことの確認）
    const tcc2 = await clickTile("KSC");
    await setZ(viewer, tcc2.root, 5);
    await viewer.keyboard.press("k");
    await viewer.waitForTimeout(1500);
    ks2 = await keysOf();
    ok(ks2.some((k) => k.sop === C.sops[5] && k.series === C.uid), "R3: C を触り直して K → また C に登録される", ks2.length);
    await viewer.screenshot({ path: path.join(OUT_DIR, "r3-register-second-tile.png") });

    // R4: 解除の通知も、シリーズ名とインスタンス番号を出す（R3 で登録した C の画像をもう一度 K）
    const nBefore = (await keysOf()).length;
    const km4 = parseMsg(await press("k"));
    ks2 = await keysOf();
    ok(ks2.length === nBefore - 1 && !ks2.some((k) => k.sop === C.sops[5]), "R4: 同じ画像で K → API から外れる（1 件減る）", { before: nBefore, after: ks2.length });
    ok(km4?.series === "KSC" && km4.no === (await instNo(C, C.sops[5])), "R4 通知: 解除でもシリーズ名 KSC と、外した画像のインスタンス番号（API の値）が出る", km4);
    await viewer.screenshot({ path: path.join(OUT_DIR, "r4-removed-toast.png") });

    ok(fs.existsSync(path.join(OUT_DIR, "x1-moved.png")), "撮影した");
  } finally {
    console.log(`\n結果: 合格 ${pass} / 失敗 ${fail} / 未達 ${pending}`);
    await driver.stop();
    process.exitCode = fail > 0 || pending > 0 ? 1 : 0;
  }
}

void main().catch((e) => {
  console.error(e);
  process.exit(2);
});

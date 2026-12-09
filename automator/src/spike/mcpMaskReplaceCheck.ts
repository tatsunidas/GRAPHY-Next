/*
 * MCP の ROI の画素置換（create_masked_series）の実機検証。実際の中継（stdio）から呼ぶ。
 * 作ったシリーズは API から取り出し、`scripts/check-mask-replace.py` が合成データの式と突き合わせる（アプリの計算は使わない）。
 * 画面の［画素置換…］でも同じ内容を作り、画素と属性を比べる。確認ダイアログは dialog.showMessageBox のスタブ
 * （文面・ボタンを記録し、ボタンは名前で押す）。無応答の 1 件だけは本物のダイアログを出し、画面を撮る。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=19660 GRAPHY_AUTOMATOR_SCP_PORT=19661 GRAPHY_AUTOMATOR_VITE_PORT=19663 \
 *          timeout 1500 xvfb-run -a -s "-screen 0 1920x1080x24" npx tsx src/spike/mcpMaskReplaceCheck.ts
 *
 * 前提: backend jar・frontend の依存・desktop の electron・desktop/mcp/run.cjs（npm run build:mcp）。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { McpStdio } from "./mcpStdioClient.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "mcp-mask-replace");
const TITLE = "外部 AI クライアントの操作の確認";
const DESC = "SECRET-DESC";
const ROI_NAME = "SECRET-ROI";
const { check, summary } = createChecker();

type Asked = { title: string; message: string; detail: string; buttons: string[]; defaultId?: number; cancelId?: number };
type Dlg = { log: Asked[]; press: string; release: boolean };
type Result = { study: string; series: string; instances: number; roiSlices: number; gapSlices: number; gapFill: string | null; storedValue: number; unit: string; exact: boolean; irreversible: boolean; seriesDescription?: string; roiNames?: string[] };
interface Slice { z: number; region: number; x: [number, number] | null; y: [number, number] | null; other: number; refOk: boolean; positionOk: boolean }

const py = (code: string, args: string[]) => execFileSync("python3", ["-c", code, ...args]).toString();

/** 元の説明を差し替えた版と、欠けの前後の箱が重ならない版（形状補間が空になる）を作る。UID は新しくする。 */
const VARIANT = `
import glob,os,sys,pydicom,numpy as np
from pydicom.uid import generate_uid
src,dst,desc,far=sys.argv[1],sys.argv[2],sys.argv[3],sys.argv[4]=="far"
os.makedirs(dst,exist_ok=True)
st,se,fr=generate_uid(),generate_uid(),generate_uid()
for p in sorted(glob.glob(src+"/*.dcm")):
    d=pydicom.dcmread(p)
    d.StudyInstanceUID,d.SeriesInstanceUID,d.FrameOfReferenceUID=st,se,fr
    d.SOPInstanceUID=d.file_meta.MediaStorageSOPInstanceUID=generate_uid()
    d.SeriesDescription=desc
    if far:
        z=int(d.InstanceNumber)-1
        v=d.pixel_array.copy()
        v[v>=5000]=1000
        if 4<=z<=14 and z!=9:
            a=0 if z<9 else 54
            v[10:20,a:a+10]=5024
        d.PixelData=v.tobytes()
    d.save_as(os.path.join(dst,os.path.basename(p)))
`;

/** 2 つのシリーズの画素と、UID・日時を除く属性を比べる。 */
const COMPARE = `
import glob,json,sys,pydicom
def load(d): return sorted((pydicom.dcmread(p) for p in glob.glob(d+"/*.dcm")), key=lambda x: float(x.ImagePositionPatient[2]))
a,b=load(sys.argv[1]),load(sys.argv[2])
def attrs(d): return {str(e.keyword or e.tag): str(e.value) for e in d if e.VR!="UI" and e.VR not in ("DA","TM","DT") and e.keyword not in ("PixelData","SeriesNumber")}  # SeriesNumber は作るたびに次の番号
diff=sorted({k for x,y in zip(a,b) for k in set(attrs(x))|set(attrs(y)) if attrs(x).get(k)!=attrs(y).get(k)})
print(json.dumps({"counts":[len(a),len(b)],"pixelDiff":sum(x.PixelData!=y.PixelData for x,y in zip(a,b)),"bytes":sum(len(x.PixelData) for x in a),"attrDiff":diff,"compared":len(attrs(a[0]))}))
`;

/** xvfb の画面全体を PNG にする（本物の確認ダイアログを撮る）。 */
const SHOT = `
import struct,subprocess,sys
from PIL import Image
raw=subprocess.check_output(["xwd","-root","-silent"])
h=struct.unpack(">25I",raw[:100])
size,w,ht,order,bpp,bpl,ncolors=h[0],h[4],h[5],h[7],h[11],h[12],h[19]
data=raw[size+ncolors*12:]
Image.frombuffer("RGB",(w,ht),data,"raw","BGRX" if order==0 else "XRGB",bpl,1).save(sys.argv[1])
print(w,ht)
`;

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const raw = path.join(OUT, "raw");
  execFileSync("python3", [path.join(AUTOMATOR_ROOT, "scripts", "make-mask-replace-phantom.py"), raw]);
  const ctDir = path.join(OUT, "phantom");
  const farDir = path.join(OUT, "phantom-far");
  py(VARIANT, [path.join(raw, "ct"), ctDir, DESC, "same"]);
  py(VARIANT, [path.join(raw, "ct"), farDir, DESC, "far"]);

  const userData = path.join(OUT, "userdata");
  fs.mkdirSync(userData, { recursive: true });
  const prefs = (edit: boolean, phi: boolean) => fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ enabled: true, includePhi: phi, allowAnalysis: false, allowViewerControl: true, allowViewerEdit: edit }));
  prefs(false, false);

  const d = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${userData}`, "--force-device-scale-factor=1"] });
  await d.start();
  const base = `http://127.0.0.1:${d.ports.http}`;
  const api = async <T>(p: string): Promise<T> => {
    const res = await fetch(`${base}${p}`);
    if (!res.ok) throw new Error(`${res.status} ${p}`);
    return (await res.json()) as T;
  };
  let mcp: McpStdio | null = null;
  const outputs: string[] = [];
  try {
    const mainPage = d.page;
    // アプリ内の確認（alert / confirm）は閉じて、内容を残す。
    const watch = (p: Page) => p.on("dialog", (x) => { console.log(`  [dialog] ${x.type()} ${x.message()}`); void x.accept().catch(() => {}); });
    watch(mainPage);
    await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await mainPage.waitForTimeout(2000);
    const later = mainPage.getByRole("button", { name: /^(後で|Later)$/ });
    if (await later.isVisible().catch(() => false)) await later.click();
    await mainPage.evaluate("localStorage.setItem('graphy.locale', 'ja')");

    await d.app.evaluate(({ dialog }) => {
      const st = { log: [] as unknown[], press: "取り消す", release: true };
      const g = globalThis as unknown as { __dlg: unknown; __real: unknown };
      g.__dlg = st;
      g.__real = dialog.showMessageBox.bind(dialog);
      (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async (...a: unknown[]) => {
        const o = (a.length > 1 ? a[1] : a[0]) as { title: string; buttons: string[]; cancelId?: number };
        st.log.push({ ...o, signal: undefined, icon: undefined });
        if (o.title !== "外部 AI クライアントの操作の確認") return { response: 0, checkboxChecked: false };
        while (!st.release) await new Promise((r) => setTimeout(r, 100));
        const i = o.buttons.indexOf(st.press);
        return { response: i >= 0 ? i : (o.cancelId ?? o.buttons.length - 1), checkboxChecked: false };
      };
    });
    const dlg = (): Promise<Dlg> => d.app.evaluate(() => (globalThis as unknown as { __dlg: Dlg }).__dlg);
    const set = (patch: Partial<Dlg>) => d.app.evaluate((_a, p) => { Object.assign((globalThis as unknown as { __dlg: Dlg }).__dlg, p); }, patch);
    const asks = async () => (await dlg()).log.filter((x) => x.title === TITLE);

    const endpoint = path.join(userData, "mcp-endpoint.json");
    for (let i = 0; i < 50 && !fs.existsSync(endpoint); i++) await new Promise((r) => setTimeout(r, 200));
    mcp = McpStdio.fromRepo(endpoint, "mask-check");
    await mcp.init();
    const names = async () => ((await mcp!.request("tools/list")).result as { tools: { name: string }[] }).tools.map((t) => t.name);
    const call = async (tool: string, args: Record<string, unknown> = {}) => {
      const r = await mcp!.call(tool, args, 400_000);
      outputs.push(r.text);
      return r;
    };
    const create = (side = "outside", value = -1000) => call("create_masked_series", { side, value });

    let studyUid = "";
    const known = new Set<string>();
    const listSeries = () => api<{ seriesInstanceUid: string }[]>(`/api/studies/${studyUid}/series`);
    const added = async () => (await listSeries()).filter((s) => !known.has(s.seriesInstanceUid));
    /** 新しくできた 1 シリーズのファイルを落とす。 */
    const take = async (label: string): Promise<{ dir: string; uid: string; count: number }> => {
      const made = await added();
      check(made.length === 1, `${label}: 新しいシリーズが 1 つできる`, made.length);
      const uid = made[0].seriesInstanceUid;
      known.add(uid);
      const dir = path.join(OUT, label);
      fs.mkdirSync(dir, { recursive: true });
      const inst = await api<{ sopInstanceUid: string }[]>(`/api/studies/${studyUid}/series/${uid}/instances`);
      for (const [i, x] of inst.entries()) {
        const res = await fetch(`${base}/api/studies/${studyUid}/series/${uid}/instances/${x.sopInstanceUid}/file`);
        if (!res.ok) throw new Error(`file ${res.status}`);
        fs.writeFileSync(path.join(dir, `${i}.dcm`), Buffer.from(await res.arrayBuffer()));
      }
      return { dir, uid, count: inst.length };
    };
    const verify = (dir: string, src: string, side: string, value: number, fill: string) =>
      (JSON.parse(execFileSync("python3", [path.join(AUTOMATOR_ROOT, "scripts", "check-mask-replace.py"), dir, src, side, String(value), fill]).toString()) as { slices: Slice[]; derivation: string; description: string });

    const openSearch = async () => {
      await mainPage.reload();
      await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
      await mainPage.waitForTimeout(1500);
      if (await later.isVisible().catch(() => false)) await later.click();
      await mainPage.getByTestId("search-allperiod-chip").click();
      await mainPage.getByTestId("search-submit-button").click();
      await mainPage.locator('[data-testid^="study-row-"]').first().click({ timeout: 20_000 });
    };
    const openViewer = async (row?: string): Promise<Page> => {
      await openSearch();
      const rows = mainPage.locator('[data-testid^="series-row-"]', row ? { hasText: row } : {});
      await rows.first().click({ timeout: 20_000 });
      const v = await d.waitForNewPage(() => mainPage.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
      watch(v);
      await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
      await v.waitForTimeout(4000);
      return v;
    };
    const openCase = async (folder: string): Promise<Page> => {
      await resetDb(d.ports.http);
      await importPaths(d.ports.http, [folder]);
      studyUid = (await api<{ studyInstanceUid: string }[]>("/api/studies"))[0].studyInstanceUid;
      known.clear();
      for (const s of await listSeries()) known.add(s.seriesInstanceUid);
      return openViewer();
    };
    const canvasBox = async (v: Page) => (await v.getByTestId("series-viewer-root").first().locator("canvas").first().boundingBox())!;
    const openManager = async (v: Page) => {
      await v.getByTestId("viewer2d-menu-roiTools").click();
      await v.getByRole("button", { name: /ROI マネージャ/ }).first().click();
      await v.waitForTimeout(1500);
    };
    const paintedRow = (v: Page) => v.locator('[data-testid="roi-row"][data-kind="painted"]').first();
    const paint = async (v: Page) => {
      const cv = await canvasBox(v);
      await v.mouse.click(cv.x + 5, cv.y + 5);
      await v.getByTestId("viewer2d-menu-roiTools").click();
      await v.getByRole("button", { name: /^しきい値/ }).first().click();
      await v.waitForTimeout(1500);
      for (const [id, val] of [["threshold-lower", "3500"], ["threshold-upper", "4500"]]) {
        await v.getByTestId(id).fill(val);
        await v.getByTestId(id).press("Enter");
      }
      await v.getByTestId("threshold-scope-all").click();
      await v.waitForTimeout(4000);
      await v.getByTestId("threshold-commit").click();
      await v.waitForTimeout(2000);
      await openManager(v);
      const box = paintedRow(v).locator('input:not([type="checkbox"])').first();
      await box.fill(ROI_NAME);
      await box.press("Enter");
      await v.waitForTimeout(500);
    };

    // ── 既定のまま: 矩形 ROI を 1 つ描き、ROI マネージャを開いて呼ぶ ──
    let v = await openCase(ctDir);
    await v.getByTestId("viewer2d-menu-roi").click();
    await v.getByRole("button", { name: /矩形 ROI/ }).first().click();
    const box = await canvasBox(v);
    const side = Math.min(box.width, box.height);
    await v.mouse.move(box.x + box.width / 2 - side * 0.2, box.y + box.height / 2 - side * 0.2);
    await v.mouse.down();
    await v.mouse.move(box.x + box.width / 2 + side * 0.1, box.y + box.height / 2 + side * 0.15, { steps: 8 });
    await v.mouse.up();
    await v.waitForTimeout(1000);

    console.log("\n[1] 設定オフ");
    check(!(await names()).includes("create_masked_series"), "一覧に出ない");
    const off = await create();
    check(off.isError && /edit-disabled/.test(off.text), "呼ぶと edit-disabled", off.text);
    check((await asks()).length === 0 && (await added()).length === 0, "確認を出さず、何も作らない");

    console.log("\n[2] 選択なし（ROI マネージャが閉じている）");
    prefs(true, false);
    check((await names()).includes("create_masked_series"), "オンで一覧に出る");
    const closed = await create();
    check(closed.isError && /no-selected-roi/.test(closed.text), "no-selected-roi", closed.text);
    check((await asks()).length === 0, "確認を出さない");

    console.log("\n[3] 確認の拒否 → 正例（既定のまま）");
    await openManager(v);
    await set({ press: "取り消す" });
    const dec = await create();
    check(dec.isError && /declined/.test(dec.text), "［取り消す］→ declined", dec.text);
    const first = (await asks())[0];
    check(first?.buttons.join() === "作成する,取り消す" && first.defaultId === 1 && first.cancelId === 1, "ボタンは 2 つで、既定は取り消す", first);
    check(first.detail.includes(DESC) && /置換値: -1000 HU/.test(first.detail) && /ROI のあるスライス: (\d+) 枚/.exec(first.detail)?.[1] === "1" && /元に戻せません/.test(first.detail), "確認に元のシリーズ・値・枚数・戻せない旨", first.detail);
    await set({ press: "作成する" });
    const ok = await create();
    const r = ok.json as Result;
    check(!ok.isError && r?.irreversible === true && r.roiSlices === 1 && r.gapSlices === 0 && r.gapFill === null && r.storedValue === -1000 && r.unit === "HU" && r.exact === true, "結果の内訳", ok.text);
    check(r.seriesDescription === undefined && r.roiNames === undefined, "患者情報オフでは説明と ROI 名が無い", ok.text);
    const made = await take("shape-one");
    check(r.instances === made.count && made.count === 20, "枚数が API の一覧と一致する", [r.instances, made.count]);
    const one = verify(made.dir, ctDir, "outside", -1000, "none");
    const kept = one.slices.filter((s) => s.region > 0);
    check(kept.length === 1 && kept[0].region > 100 && one.slices.every((s) => s.other === 0 && s.refOk && s.positionOk), "矩形の内側だけが元の値、他は -1000", kept);
    const list = await call("list_instances", { study: r.study, series: r.series });
    check(!list.isError && (list.json as unknown[]).length === 20, "返った札で list_instances が引ける", list.text.slice(0, 100));
    await openSearch();
    await mainPage.waitForTimeout(1000);
    check((await mainPage.locator('[data-testid^="series-row-"]').count()) === 2, "メイン画面の一覧にもシリーズが 2 行");
    await v.close();

    // ── 塗りの ROI・欠け 1 枚 ──
    v = await openCase(ctDir);
    await paint(v);
    console.log("\n[4] 塗りを作っただけでチェックしていない");
    const none = await create();
    check(none.isError && /no-selected-roi/.test(none.text), "no-selected-roi", none.text);
    await paintedRow(v).getByTestId("roi-row-select").check();

    console.log("\n[5] 欠けあり: 3 つの埋め方");
    const dirs: Record<string, string> = {};
    for (const [fill, label] of [["shape", "形状補間で埋めて作成"], ["or", "前後の和（OR）で埋めて作成"], ["none", "埋めずに作成"]] as const) {
      await set({ press: label });
      const res = await create();
      const x = res.json as Result;
      check(!res.isError && x?.gapFill === fill && x.gapSlices === 1 && x.instances === 20, `${fill}: 結果`, res.text);
      const m = await take(`mcp-${fill}`);
      dirs[fill] = m.dir;
      const rep = verify(m.dir, ctDir, "outside", -1000, fill);
      const at = (z: number) => rep.slices[z];
      check(rep.slices.every((s) => s.other === 0 && s.refOk && s.positionOk), `${fill}: 画素は元の値か -1000 だけ`);
      check([0, 3, 15, 19].every((z) => at(z).region === 0) && at(4).region === 400 && at(4).x![0] === 10 && at(10).region === 400 && at(10).x![0] === 20, `${fill}: 範囲外は置換値、箱は残る`, [at(4), at(10)]);
      const gap = at(9);
      if (fill === "or") check(gap.region === 600 && gap.x![0] === 10 && gap.x![1] === 40, "or: 欠けは [10,40)", gap);
      if (fill === "shape") check(gap.region > 340 && gap.region <= 400 && gap.x![0] === 15 && gap.x![1] === 35, "shape: 欠けは [15,35)", gap);
      if (fill === "none") check(gap.region === 0, "none: 欠けは全面が置換値", gap);
      check(rep.description === `${DESC} (ROI 外 = -1000 HU)` && rep.derivation.includes(ROI_NAME), `${fill}: シリーズ名と説明`, [rep.description, rep.derivation]);
    }
    const gapAsk = (await asks()).at(-1)!;
    check(/ROI の無いスライスが (\d+) 枚/.exec(gapAsk.detail)?.[1] === "1" && gapAsk.detail.includes("#10") && gapAsk.buttons.length === 4 && gapAsk.cancelId === 3 && gapAsk.defaultId === 3, "確認に欠け 1 枚（#10）と 4 つのボタン。既定は取り消す", gapAsk);
    await v.screenshot({ path: path.join(OUT, "01-viewer-selected.png") });

    console.log("\n[6] 画面の［画素置換…］と同じ結果");
    await v.getByTestId("roi-mgr-replace").click();
    await v.getByTestId("replace-side-outside").waitFor({ timeout: 60_000 });
    await v.getByTestId("replace-value").fill("-1000");
    await v.getByTestId("replace-fill-or").check();
    await v.getByTestId("replace-run").click();
    await v.getByTestId("replace-result").filter({ hasText: /作りました|できません/ }).waitFor({ timeout: 120_000 });
    const ui = await take("ui-or");
    const cmp = JSON.parse(py(COMPARE, [ui.dir, dirs.or])) as { counts: number[]; pixelDiff: number; bytes: number; attrDiff: string[]; compared: number };
    check(cmp.counts.join() === "20,20" && cmp.bytes === 20 * 64 * 64 * 2 && cmp.pixelDiff === 0, "画素のバイト列が一致する", cmp);
    check(cmp.compared > 20 && cmp.attrDiff.length === 0, "UID・日時・SeriesNumber を除く属性も一致する", cmp.attrDiff);
    const other = JSON.parse(py(COMPARE, [ui.dir, dirs.shape])) as { pixelDiff: number };
    check(other.pixelDiff === 1, "（比較の負例）埋め方の違う系列とは欠けの 1 枚が違う", other);
    await v.getByTestId("replace-close").click();

    console.log("\n[7] 引数の差し込み・値の拒否");
    const before = (await asks()).length;
    for (const [args, code] of [[{ side: "outside", value: 0, gapFill: "or" }, /unknown-arg:gapFill/], [{ side: "outside", value: 0.5 }, /value-integer-range/]] as const) {
      const res = await call("create_masked_series", args);
      check(res.isError && code.test(res.text), `${code.source}`, res.text);
    }
    check((await asks()).length === before && (await added()).length === 0, "確認を出さず、何も作らない");

    console.log("\n[8] 確認の間に選択を変える");
    await set({ press: "埋めずに作成", release: false });
    const pending = create();
    for (let i = 0; i < 100 && (await asks()).length === before; i++) await v.waitForTimeout(200);
    check((await asks()).length === before + 1, "確認が出ている");
    await paintedRow(v).getByTestId("roi-row-select").uncheck();
    await v.waitForTimeout(500);
    await set({ release: true });
    const changed = await pending;
    check(changed.isError && /selection-changed/.test(changed.text), "selection-changed", changed.text);
    check((await added()).length === 0, "何も作らない");
    await paintedRow(v).getByTestId("roi-row-select").check();

    console.log("\n[9] 患者情報オン");
    prefs(true, true);
    await set({ press: "作成する" }); // 欠けがあるので、この名前のボタンは無い → 取り消し
    const wrong = await create();
    check(wrong.isError && /declined/.test(wrong.text), "欠けがあるときに［作成する］は無い", wrong.text);
    await set({ press: "埋めずに作成" });
    const phi = await create();
    const px = phi.json as Result;
    check(!phi.isError && px.seriesDescription === `${DESC} (ROI 外 = -1000 HU)` && px.roiNames?.[0] === ROI_NAME, "説明と ROI 名が出る", phi.text);
    await take("mcp-phi");
    const phiList = await mcp.call("list_instances", { study: px.study, series: px.series });
    check(!phiList.isError && (phiList.json as unknown[]).length === 20, "オンでも返った値で list_instances が引ける", phiList.text.slice(0, 100));
    outputs.pop(); // 患者情報オンの応答は、下の漏れの検査から外す
    prefs(true, false);

    console.log("\n[10] ThickSlab");
    await v.getByText("ThickSlab", { exact: true }).locator("xpath=..").locator("input").check();
    await v.waitForTimeout(3000);
    const n = (await asks()).length;
    const slab = await create();
    check(slab.isError && /replace-thickSlab/.test(slab.text), "replace-thickSlab", slab.text);
    check((await asks()).length === n && (await added()).length === 0, "確認を出さず、何も作らない");
    await v.getByText("ThickSlab", { exact: true }).locator("xpath=..").locator("input").uncheck();
    await v.waitForTimeout(3000);

    console.log("\n[11] 無応答（本物のダイアログ・120 秒）");
    await d.app.evaluate(({ dialog }) => {
      const g = globalThis as unknown as { __real: unknown; __stub: unknown };
      g.__stub = dialog.showMessageBox;
      (dialog as unknown as { showMessageBox: unknown }).showMessageBox = g.__real;
    });
    const started = Date.now();
    const hang = create();
    await v.waitForTimeout(6000);
    console.log(`  画面: ${py(SHOT, [path.join(OUT, "02-real-dialog.png")]).trim()}`);
    const late = await hang;
    const secs = (Date.now() - started) / 1000;
    check(late.isError && /declined/.test(late.text) && secs > 115 && secs < 180, `答えないと declined（${secs.toFixed(0)} 秒）`, late.text);
    check((await added()).length === 0, "何も作らない");
    await d.app.evaluate(({ dialog }) => {
      (dialog as unknown as { showMessageBox: unknown }).showMessageBox = (globalThis as unknown as { __stub: unknown }).__stub;
    });
    await v.close();

    console.log("\n[12] 作ったシリーズの表示");
    const shown = await openViewer("ROI 外");
    await shown.locator('input[type="range"][max="19"]').fill("4");
    await shown.waitForTimeout(3000);
    await shown.screenshot({ path: path.join(OUT, "03-made-series.png") });
    await shown.close();

    console.log("\n[13] 形状補間で空になる配置");
    v = await openCase(farDir);
    await paint(v);
    await paintedRow(v).getByTestId("roi-row-select").check();
    await set({ press: "取り消す" });
    const far = await create();
    const farAsk = (await asks()).at(-1)!;
    check(far.isError && /declined/.test(far.text) && farAsk.buttons.join() === "前後の和（OR）で埋めて作成,埋めずに作成,取り消す" && /形状補間は使えません/.test(farAsk.detail), "形状補間のボタンが無く、理由が出る", farAsk);
    await v.close();

    console.log("\n[14] 漏れ");
    const read = (f: string) => (fs.existsSync(path.join(userData, f)) ? fs.readFileSync(path.join(userData, f), "utf8") : "");
    const audit = read("mcp-audit.jsonl");
    const journal = read("assistant-journal.jsonl");
    check(/create_masked_series/.test(audit) && /createMaskedSeries/.test(journal), "監査と履歴に呼び出しが残る");
    const all = [...outputs, audit, journal, mcp.stderr].join("\n");
    const truth = [DESC, ROI_NAME, "Replace^Phantom", "MR-PHANTOM", studyUid];
    const leaked = truth.filter((t) => all.includes(t));
    check(leaked.length === 0, "オフの応答・監査・履歴・stderr に 0 件", leaked.length);
  } finally {
    mcp?.close();
    await d.stop();
  }
}

try {
  await main();
} catch (e) {
  console.error(e);
  check(false, "途中で例外");
} finally {
  process.exitCode = summary() ? 1 : 0;
}

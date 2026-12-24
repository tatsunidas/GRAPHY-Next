/*
 * 旧版（v0.10.0）で保存した球・グループ・ROI が、今の版で開いて編集しても失われないことの実アプリ検査。
 *
 * 同じデータフォルダ（AUTOMATOR_DATA_DIR）を 2 つの版で順に開く。このファイルを旧版の作業ツリーの
 * automator/src/spike/ にも写し、PHASE を切り替えて、それぞれの作業ツリーで実行する。
 *
 *   export AUTOMATOR_DATA_DIR=<空のフォルダ>
 *   (旧版) PHASE=seed   npx tsx src/spike/roiOldVersionCompatCheck.ts   円→球・矩形を描き、まとめて、保存する
 *   (今版) PHASE=edit   npx tsx src/spike/roiOldVersionCompatCheck.ts   球の名前と半径を変え、ROI を足す
 *   (旧版) PHASE=verify npx tsx src/spike/roiOldVersionCompatCheck.ts   球・グループ・ROI が残り、値が合う
 *   (旧版) PHASE=negative …同上  保存先から球を抜くと verify の検査が落ちる（検出できることの確認）
 *
 * fixture ct-basic。専用ポートは GRAPHY_AUTOMATOR_HTTP_PORT / _SCP_PORT / _VITE_PORT。
 */
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importFixtureCategory } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { dragOnCanvasHost } from "../common/pointerDrag.js";
import { createStepRecorder } from "../checklist/types.js";

const PHASE = process.env.PHASE ?? "";
const STATE = path.join(DESKTOP_RUN_DATA_DIR, "compat-state.json");
const SHOTS = path.join(DESKTOP_RUN_DATA_DIR, "compat-shots");

let passed = 0;
const failures: string[] = [];
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) { passed++; console.log(`  [ok  ] ${label}`); }
  else { failures.push(label); console.log(`  [FAIL] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`); }
}

interface Sphere { uid: string; center: number[]; radiusMm: number; label?: string; groupId?: string; groupName?: string; seriesUid: string }
interface Roi { roiUid: string; toolName?: string; groupId?: string; groupName?: string; [k: string]: unknown }
interface Doc { rois: Roi[]; spheres?: Sphere[]; solids?: unknown[]; deleted?: Array<{ roiUid: string }> }
interface State { patientKey: string; doc: Doc }

async function patientKeyOf(port: number): Promise<string> {
  const res = await fetch(`http://127.0.0.1:${port}/api/studies`);
  if (!res.ok) throw new Error(`GET /api/studies ${res.status}`);
  const s = ((await res.json()) as Array<{ patientId?: string; patientName?: string; studyInstanceUid: string }>)[0];
  if (!s) throw new Error("検査がありません");
  return s.patientId || s.patientName || s.studyInstanceUid;
}
async function dto(port: number, pk: string): Promise<{ json: string | null; version: number | null }> {
  const res = await fetch(`http://127.0.0.1:${port}/api/rois?patientKey=${encodeURIComponent(pk)}`);
  if (!res.ok) throw new Error(`GET /api/rois ${res.status}`);
  return (await res.json()) as { json: string | null; version: number | null };
}
const docOf = async (port: number, pk: string): Promise<Doc> => {
  const d = await dto(port, pk);
  return d.json ? (JSON.parse(d.json) as Doc) : { rois: [] };
};

const sphereRows = (v: Page) => v.locator('[data-testid="roi-row"][data-kind="sphere"]');
const shapeRows = (v: Page) => v.locator('[data-testid="roi-row"][data-kind="shape"]');

async function openViewer(d: DesktopDriver): Promise<Page> {
  const main = d.page;
  await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 90_000 });
  await openFirstSeriesInViewer(main, createStepRecorder());
  const v = await d.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (url) => url.includes("2dviewer"));
  v.on("console", (m) => { if (m.type() === "error") console.log(`  [renderer error] ${m.text()}`); });
  await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
  await v.waitForTimeout(3000);
  const slider = v.getByTestId("dim-slider-z");
  const mid = Math.floor((Number(await slider.getAttribute("min")) + Number(await slider.getAttribute("max"))) / 2);
  await slider.fill(String(mid));
  await v.waitForTimeout(900);
  return v;
}
async function openManager(v: Page): Promise<void> {
  if (await v.getByTestId("roi-group-make").isVisible().catch(() => false)) return;
  await v.getByTestId("viewer2d-menu-roiTools").click();
  await v.getByText(/^(ROI マネージャ|ROI manager)$/i).first().click();
  await v.getByTestId("roi-group-make").waitFor({ state: "visible", timeout: 10_000 });
  await v.waitForTimeout(800);
}
async function draw(v: Page, toolRe: RegExp, dx: number, dy: number, fracX: number, fracY: number): Promise<void> {
  await v.getByTestId("viewer2d-menu-roi").click();
  await v.getByRole("button", { name: toolRe }).first().click();
  await v.waitForTimeout(300);
  await dragOnCanvasHost(v, "viewer2d-canvas-host", dx, dy, 0, 10, { fracX, fracY });
  await v.waitForTimeout(800);
}
const nameOf = (v: Page) => sphereRows(v).first().locator('input[type="text"]').first();
const saved = (v: Page) => v.waitForTimeout(4000); // 自動保存（デバウンス＋通信）

async function seed(d: DesktopDriver): Promise<void> {
  const port = d.ports.http;
  await resetDb(port);
  await importFixtureCategory(port, "ct-basic");
  const pk = await patientKeyOf(port);
  const v = await openViewer(d);
  await openManager(v);
  await draw(v, /^(◯\s*)?.*(円|Circle)/i, 50, 0, 0.3, 0.35);
  await draw(v, /(矩形|Rectangle)/i, 60, 45, 0.55, 0.55);
  await v.getByTestId("roi-mgr-define-sphere").first().click();
  await v.waitForTimeout(1500);
  check((await sphereRows(v).count()) === 1, "円から球ができる", await sphereRows(v).count());
  await nameOf(v).fill("OLD-SPHERE");
  await v.waitForTimeout(500);
  await sphereRows(v).first().getByTestId("roi-row-select").check();
  await shapeRows(v).last().getByTestId("roi-row-select").check();
  await v.getByTestId("roi-group-make").click();
  await v.waitForTimeout(800);
  check((await v.getByTestId("roi-group-head").count()) >= 1, "グループの見出しが出る");
  await saved(v);
  const doc = await docOf(port, pk);
  check(doc.spheres?.length === 1 && doc.spheres[0].label === "OLD-SPHERE", "旧版の保存に球が 1 件", doc.spheres);
  check(doc.rois.length === 2, "旧版の保存に 2D の ROI が 2 件", doc.rois.length);
  const gid = doc.spheres?.[0]?.groupId;
  check(!!gid && doc.rois.filter((r) => r.groupId === gid).length === 1, "球と矩形が同じグループ", { gid, rois: doc.rois.map((r) => r.groupId) });
  await v.screenshot({ path: path.join(SHOTS, "1-seed.png") });
  fs.writeFileSync(STATE, JSON.stringify({ patientKey: pk, doc } satisfies State));
  await v.close().catch(() => {});
}

async function edit(d: DesktopDriver): Promise<void> {
  const port = d.ports.http;
  const st = JSON.parse(fs.readFileSync(STATE, "utf8")) as State;
  const v = await openViewer(d);
  await openManager(v);
  await v.waitForTimeout(1500);
  check((await sphereRows(v).count()) === 1, "今の版で球の行が出る", await sphereRows(v).count());
  check((await nameOf(v).inputValue()) === "OLD-SPHERE", "今の版で球の名前が合う");
  check((await shapeRows(v).count()) === 2, "今の版で 2D の ROI が 2 行", await shapeRows(v).count());
  await nameOf(v).fill("NEW-SPHERE");
  await sphereRows(v).first().getByTestId("sphere-radius").fill("12");
  await v.waitForTimeout(500);
  await draw(v, /(矩形|Rectangle)/i, 50, 35, 0.3, 0.68);
  await saved(v);
  const doc = await docOf(port, st.patientKey);
  check(doc.spheres?.length === 1 && doc.spheres[0].label === "NEW-SPHERE" && doc.spheres[0].radiusMm === 12, "今の版の保存でも球は spheres に 1 件（名前・半径を反映）", doc.spheres);
  check(doc.rois.length === 3, "ROI が 3 件", doc.rois.length);
  await v.screenshot({ path: path.join(SHOTS, "2-edit.png") });
  fs.writeFileSync(STATE, JSON.stringify({ patientKey: st.patientKey, doc } satisfies State));
  await v.close().catch(() => {});
}

async function verify(d: DesktopDriver, st: State): Promise<void> {
  const port = d.ports.http;
  const want = st.doc.spheres![0];
  const v = await openViewer(d);
  await openManager(v);
  await v.waitForTimeout(1500);
  const n = await sphereRows(v).count();
  check(n === 1, "旧版で球の行が出る", n);
  if (n === 1) {
    check((await nameOf(v).inputValue()) === "NEW-SPHERE", "旧版で球の名前が、今の版で変えた名前");
    check(Number(await sphereRows(v).first().getByTestId("sphere-radius").inputValue()) === 12, "旧版で半径が 12");
  }
  check((await shapeRows(v).count()) === 3, "旧版で 2D の ROI が 3 行", await shapeRows(v).count());
  check((await v.getByTestId("roi-group-head").count()) >= 1, "旧版でグループの見出しが出る");
  // 旧版で編集して保存しても、球とグループが残る
  await draw(v, /(矩形|Rectangle)/i, 40, 40, 0.65, 0.25);
  await saved(v);
  const doc = await docOf(port, st.patientKey);
  const got = doc.spheres?.[0];
  check(doc.spheres?.length === 1 && got?.uid === want.uid, "旧版で保存し直しても球の uid が同じ", doc.spheres);
  check(JSON.stringify(got?.center) === JSON.stringify(want.center) && got?.radiusMm === 12, "中心と半径が合う", got);
  check(!!want.groupId && got?.groupId === want.groupId, "球のグループが残る", { got: got?.groupId, want: want.groupId });
  check(doc.rois.length === 4 && st.doc.rois.every((r) => doc.rois.some((x) => x.roiUid === r.roiUid && x.groupId === r.groupId)), "今の版までの ROI が同じ uid・同じグループで残る", doc.rois.length);
  check(!(doc.deleted ?? []).some((x) => x.roiUid === want.uid), "球に削除の印が付いていない", doc.deleted);
  await v.screenshot({ path: path.join(SHOTS, `${PHASE}.png`) });
  await v.close().catch(() => {});
}

async function main(): Promise<void> {
  if (!["seed", "edit", "verify", "negative"].includes(PHASE) || !process.env.AUTOMATOR_DATA_DIR) throw new Error("使い方はファイル先頭を参照");
  fs.mkdirSync(SHOTS, { recursive: true });
  const d = new DesktopDriver();
  await d.start();
  try {
    if (PHASE === "seed") await seed(d);
    else if (PHASE === "edit") await edit(d);
    else {
      const st = JSON.parse(fs.readFileSync(STATE, "utf8")) as State;
      if (PHASE === "negative") {
        // 球を知らない版が保存し直した状態を作る
        const cur = await dto(d.ports.http, st.patientKey);
        const doc = JSON.parse(cur.json!) as Doc;
        check((doc.spheres?.length ?? 0) === 1, "抜く前は球がある");
        delete doc.spheres;
        const put = await fetch(`http://127.0.0.1:${d.ports.http}/api/rois?patientKey=${encodeURIComponent(st.patientKey)}`, {
          method: "PUT", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ json: JSON.stringify(doc), roiCount: doc.rois.length, version: cur.version }),
        });
        check(put.ok, "球を抜いた文書を書く（2xx）", put.status);
      }
      await verify(d, st);
    }
  } finally {
    await d.stop();
  }
  console.log(`\n合格 ${passed} / 失敗 ${failures.length}`);
  process.exitCode = failures.length ? 1 : 0;
}

void main();

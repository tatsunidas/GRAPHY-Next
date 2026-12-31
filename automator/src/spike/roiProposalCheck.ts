/*
 * ROI の提案（proposeRois）の実機検証スパイク。
 *
 * 実行:  cd automator && npx tsx src/spike/roiProposalCheck.ts
 *
 * 確かめること: 1 辺 20 mm の正方形を渡すと表示中のスライスに置かれ面積 400 mm²・頂点が渡した座標に一致／
 * 破線と「提案:」が画面に出る／面から外れた輪郭は理由つきで置かれない／採用すると取り下げられない／
 * 未採用は取り下げられる／頂点を動かすと「修正済み」／開き直しても出所と採否が戻る。
 */
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importFixtureCategory } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "roi-proposal-check");
const PLUGIN_ID = "roiproposal-check";

const failures: string[] = [];
let passed = 0;
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) {
    passed++;
    console.log(`  [ok  ] ${label}`);
  } else {
    console.log(`  [FAIL] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
    failures.push(label);
  }
}

type P = [number, number, number];
interface Roi { roiUid: string; label: string; review: string; provenance: { source: string; pluginId?: string; pluginVersion?: string }; sliceIndex: number; area: number | null; verticesLps: P[] | null }

async function startPlugin(viewer: Page): Promise<void> {
  await viewer.getByTestId("viewer2d-menu-plugins").click();
  await viewer.getByTestId(`plugin-item-${PLUGIN_ID}`).first().click();
  await viewer.waitForFunction("Boolean(window.__prop)", null, { timeout: 20_000 });
}

/** 画面（SVG）の破線の数と、描かれている文字。 */
async function overlay(viewer: Page): Promise<{ dashed: number; text: string }> {
  return viewer.evaluate(`(() => {
    const host = document.querySelector('[data-testid="viewer2d-canvas-host"]');
    const dashed = [...host.querySelectorAll("svg line, svg path, svg polyline, svg polygon")].filter((e) => (e.getAttribute("stroke-dasharray") || "").replace(/\\s/g, "") === "6,4").length;
    return { dashed, text: [...host.querySelectorAll("svg text")].map((t) => t.textContent).join(" | ") };
  })()`) as Promise<{ dashed: number; text: string }>;
}

async function openManager(viewer: Page): Promise<void> {
  if (await viewer.getByTestId("roi-mgr-row").first().isVisible().catch(() => false)) return;
  await viewer.getByTestId("viewer2d-menu-roiTools").click();
  await viewer.getByRole("button", { name: /ROI マネージャ|ROI manager/i }).first().click();
  await viewer.waitForTimeout(800);
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const dst = path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID);
  fs.mkdirSync(dst, { recursive: true });
  for (const f of ["plugin.json", "ui.js"]) fs.copyFileSync(path.join(AUTOMATOR_ROOT, "plugins", PLUGIN_ID, f), path.join(dst, f));

  const driver = new DesktopDriver();
  await driver.start();
  try {
    await resetDb(driver.ports.http);
    await importFixtureCategory(driver.ports.http, "ct-basic");
    const recorder = createStepRecorder();
    const main = driver.page;
    await openFirstSeriesInViewer(main, recorder);
    const open2d = async () => {
      const page = await driver.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (url: string) => url.includes("2dviewer"));
      await page.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 20_000 });
      return page;
    };
    let viewer = await open2d();
    await viewer.waitForTimeout(2000);
    await startPlugin(viewer);
    const rois = () => viewer.evaluate("window.__prop.rois()") as Promise<Roi[]>;
    check((await viewer.evaluate("window.__prop.hasApi")) === true, "★ 本体が proposeRois・withdrawRoiProposals を渡している");

    const probe = (await viewer.evaluate("window.__prop.probe(256, 256)")) as { ok: boolean; centerLps: P };
    check(probe.ok, "表示中のスライスの中心を取れる", probe);
    const [x, y, z] = probe.centerLps;
    const square = (dx: number, dz = 0): P[] => [[x + dx - 10, y - 10, z + dz], [x + dx + 10, y - 10, z + dz], [x + dx + 10, y + 10, z + dz], [x + dx - 10, y + 10, z + dz]];
    await viewer.waitForTimeout(500);
    check((await rois()).length === 0 && (await overlay(viewer)).dashed === 0, "提案の前は ROI も破線も無い");

    console.log("\n[1] 提案する");
    const res = (await viewer.evaluate(`window.__prop.propose(${JSON.stringify([
      { kind: "closedPolygon", pointsLps: square(-40), label: "A" },
      { kind: "closedPolygon", pointsLps: square(0), label: "B" },
      { kind: "closedPolygon", pointsLps: square(40), label: "C" },
      { kind: "closedPolygon", pointsLps: square(0, 500), label: "far" },
    ])})`)) as { ok: boolean; roiUids: (string | null)[]; rejected: { index: number; reason: string }[] };
    check(res.ok && res.roiUids.filter(Boolean).length === 3, "★ 3 件置ける", res);
    check(res.rejected.length === 1 && res.rejected[0].index === 3 && res.rejected[0].reason === "off-slice", "★ 面から外れた 1 件は理由つきで置かない", res.rejected);
    await viewer.waitForTimeout(1500);
    let list = await rois();
    const by = (label: string) => list.find((r) => r.label === label)!;
    check(list.length === 3 && list.every((r) => r.review === "proposed" && r.provenance.pluginId === PLUGIN_ID && r.provenance.pluginVersion === "0.3.0"), "★ 採否は proposed、出所にプラグインの id と版", list);
    check(Math.abs((by("B").area ?? 0) - 400) < 0.01, "★ 面積 400 mm²（0.01 以内）", by("B").area);
    const off = Math.max(...square(0).map((p) => Math.min(...by("B").verticesLps!.map((q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])))));
    // 描画ライブラリの輪郭は単精度なので、数百 mm の座標では 1e-5 mm 程度の丸めが乗る。
    check(off < 1e-4, "★ 頂点が渡した座標に一致（1e-4 mm 以内）", off);
    const o1 = await overlay(viewer);
    check(o1.dashed >= 3 && /(提案|Proposed): ROI Proposal Check/.test(o1.text), "★ 破線と「提案: <プラグイン名>」が出る", o1);
    await viewer.screenshot({ path: path.join(OUT_DIR, "1-proposed.png") });

    console.log("\n[2] 採用・取り下げ");
    await openManager(viewer);
    check((await viewer.getByTestId("roi-proposal-badge").count()) === 3, "一覧に札が 3 つ");
    await viewer.screenshot({ path: path.join(OUT_DIR, "2-manager.png") });
    await viewer.locator(`[data-testid="roi-mgr-row"][data-roi-uid="${by("A").roiUid}"] [data-testid="roi-accept"]`).click();
    await viewer.waitForTimeout(800);
    list = await rois();
    check(by("A").review === "accepted", "★ ［採用］で accepted", by("A"));
    const n1 = (await viewer.evaluate(`window.__prop.withdraw(${JSON.stringify([by("A").roiUid, by("C").roiUid])})`)) as number;
    await viewer.waitForTimeout(800);
    list = await rois();
    check(n1 === 1 && list.length === 2 && !!by("A") && !by("C"), "★ 取り下げは未採用の 1 件だけ（採用済みは残る）", { n1, left: list.map((r) => r.label) });

    console.log("\n[2b] 書き出し（A は採用済み・B は未採用）");
    const posts: string[] = [];
    viewer.on("request", (r) => {
      if (r.method() === "POST" && /rtstruct|gsps|presentation/i.test(r.url())) posts.push(r.postData() ?? "");
    });
    viewer.on("dialog", (d) => void d.accept());
    for (const id of ["roi-mgr-export-rt", "roi-mgr-export-gsps"]) {
      const before = posts.length;
      await viewer.getByTestId(id).click();
      await viewer.waitForTimeout(3000);
      const body = posts.slice(before).join("");
      check(body.length > 0, `${id}: 書き出しの要求が出る`);
      const xs = [-40, 0].map((dx) => square(dx)[0][0]);
      const has = (v: number) => (body.match(/-?\d+\.\d+/g) ?? []).some((n) => Math.abs(Number(n) - v) < 1e-3);
      if (id === "roi-mgr-export-rt") check(has(xs[0]) && !has(xs[1]), "★ RTSTRUCT に採用済みだけが入る（未採用は入らない）", { accepted: has(xs[0]), proposed: has(xs[1]) });
      else {
        const graphics = (JSON.parse(body) as { graphics: unknown[] }).graphics;
        check(graphics.length === 1, "★ GSPS の図形は採用済みの 1 つだけ", JSON.stringify(graphics).slice(0, 400));
      }
    }

    console.log("\n[3] 形を直すと「修正済み」");
    // B の左上の頂点を掴んで 30 px 動かす
    const frac = (await viewer.evaluate(`(() => { const d = window.__graphyDebug; return d.imagePixelsToCanvasFraction([[256, 256]]); })()`)) as { fx: number; fy: number }[] | null;
    check(!!frac, "画面上の位置が取れる");
    const handle = (await viewer.evaluate(`(() => {
      const host = document.querySelector('[data-testid="viewer2d-canvas-host"]');
      const c = host.querySelector("canvas").getBoundingClientRect();
      const pts = [...host.querySelectorAll("svg circle")].map((e) => e.getBoundingClientRect()).map((r) => [r.x + r.width / 2, r.y + r.height / 2]);
      const mid = c.x + c.width / 2;
      return { pts, mid };
    })()`)) as { pts: [number, number][]; mid: number };
    const canvas = (await viewer.locator('[data-testid="viewer2d-canvas-host"] canvas').first().boundingBox())!;
    // 頂点のハンドルは hover で出る。B は画面中央なので、中央に最も近い頂点を求めるために頂点位置を画素から計算する。
    const corner = (await viewer.evaluate(`window.__graphyDebug.imagePixelsToCanvasFraction([[${256}, ${256}], [${266}, ${256}]])`)) as { fx: number; fy: number }[];
    const spacing = Math.hypot(by("B").verticesLps![1][0] - by("B").verticesLps![0][0], by("B").verticesLps![1][1] - by("B").verticesLps![0][1]) / 20;
    void handle; void spacing;
    const perPx = ((corner[1].fx - corner[0].fx) * canvas.width) / 10;
    const pixelMm = (await viewer.evaluate(`window.__prop.probe(257, 256)`)) as { centerLps: P };
    const mmPerPx = pixelMm.centerLps[0] - x;
    const half = (10 / mmPerPx) * perPx;
    const hx = canvas.x + corner[0].fx * canvas.width - half;
    const hy = canvas.y + corner[0].fy * canvas.height - half;
    await viewer.mouse.move(hx, hy);
    await viewer.waitForTimeout(300);
    await viewer.mouse.down();
    await viewer.mouse.move(hx - 30, hy - 20, { steps: 6 });
    await viewer.mouse.up();
    await viewer.waitForTimeout(1200);
    list = await rois();
    check(by("B").review === "edited", "★ 頂点を動かすと edited", { review: by("B").review, area: by("B").area });
    check(Math.abs((by("B").area ?? 400) - 400) > 5, "形が実際に変わっている", by("B").area);
    check((await viewer.evaluate(`window.__prop.withdraw(${JSON.stringify([by("B").roiUid])})`)) === 0, "★ 修正済みは取り下げられない");
    const added = (await viewer.evaluate(`window.__prop.propose(${JSON.stringify([{ kind: "closedPolygon", pointsLps: square(40), label: "D" }])})`)) as { roiUids: string[] };
    await viewer.waitForTimeout(2500);
    await viewer.screenshot({ path: path.join(OUT_DIR, "3-edited.png") });

    console.log("\n[4] 開き直し");
    await viewer.close();
    viewer = await open2d();
    await viewer.waitForTimeout(3000);
    await startPlugin(viewer);
    list = await rois();
    check(list.length === 3 && by("A")?.review === "accepted" && by("B")?.review === "edited" && by("D")?.review === "proposed", "★ 開き直しても採否が戻る", list.map((r) => [r.label, r.review]));
    check(by("D")?.roiUid === added.roiUids[0] && by("D")?.provenance.pluginId === PLUGIN_ID, "★ 同じ roiUid と出所");
    const o2 = await overlay(viewer);
    check(o2.dashed >= 1 && /(提案|Proposed):/.test(o2.text), "★ 開き直した後も未採用は破線と札", o2);
    await openManager(viewer);
    await viewer.getByTestId("roi-discard-all").click();
    await viewer.waitForTimeout(800);
    list = await rois();
    check(list.length === 2 && !by("D") && (await overlay(viewer)).dashed === 0, "★ ［提案をすべて破棄］で未採用だけ消える", list.map((r) => r.label));
    await viewer.screenshot({ path: path.join(OUT_DIR, "4-after.png") });
  } finally {
    await driver.stop().catch(() => undefined);
  }
  console.log(`\n合格 ${passed} / 失敗 ${failures.length}`);
  for (const f of failures) console.log(` - ${f}`);
  console.log(`出力: ${OUT_DIR}`);
  if (failures.length > 0) process.exit(1);
}

await main();

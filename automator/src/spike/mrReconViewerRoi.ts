/*
 * MR 再構成プラグインの検査の部品: 保管庫に入れたマップを 2D ビューアで開き、管の上に ROI を置いて、平均と単位を読む。
 */
import path from "node:path";
import type { Page } from "@playwright/test";

import type { DesktopDriver } from "../driver/desktopDriver.js";

export interface RoiContext {
  driver: DesktopDriver;
  /** メイン画面（プラグインの窓は閉じてあること）。 */
  page: Page;
  /** backend の場所（http://localhost:<ポート>）。 */
  base: string;
  outDir: string;
  check: (cond: boolean, label: string, detail?: unknown) => void;
}

export interface RoiTarget {
  name: string;
  /** シリーズの説明で探す。seriesUid があれば、そちらで探す。 */
  desc: RegExp;
  seriesUid?: string;
  /** 画像の一辺の画素数。 */
  size: number;
  truth: number;
  tol: number;
  unit: string;
  shot: string;
  /** ROI を置く管の中心（BART の画像 [x, y] の画素）。省略すると管 1。 */
  center?: [number, number];
  /** 表示に使う管の呼び名。省略すると「管 1」。 */
  tube?: string;
}

/** 開いたシリーズの UID を返す。 */
export async function roiInViewer(ctx: RoiContext, o: RoiTarget): Promise<string> {
    const { driver, page, base, check } = ctx;
    const tubeName = o.tube ?? "管 1";
    let b0Study = "";
    let b0Series = "";
    for (const st of (await (await fetch(`${base}/api/studies`)).json()) as { studyInstanceUid: string }[]) {
      const series = (await (await fetch(`${base}/api/studies/${st.studyInstanceUid}/series`)).json()) as { seriesInstanceUid: string; seriesDescription: string | null }[];
      const hit = series.find((se) => (o.seriesUid ? se.seriesInstanceUid === o.seriesUid : o.desc.test(se.seriesDescription ?? "")));
      if (hit) {
        b0Study = st.studyInstanceUid;
        b0Series = hit.seriesInstanceUid;
      }
    }
    check(b0Series !== "", `保管庫に ${o.name} マップのシリーズがある`);
    page.once("dialog", (d) => void d.accept().catch(() => undefined));
    const dates = page.locator('input[type="date"]');
    await dates.nth(0).fill("");
    await dates.nth(1).fill("");
    await page.getByTestId("search-submit-button").click();
    await page.getByTestId(`study-row-${b0Study}`).click({ timeout: 20_000 });
    await page.getByTestId(`series-row-${b0Series}`).click({ timeout: 20_000 });
    await page.waitForTimeout(1500);
    const viewer = await driver.waitForNewPage(
      () => page.getByTestId("viewer2d-toolbar-button").click(),
      (url) => url.includes("2dviewer"),
    );
    await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await viewer.waitForTimeout(4000);
    await viewer.screenshot({ path: path.join(ctx.outDir, `${o.shot}.png`) });
    // 画面の位置と画素の位置の対応を、カーソル位置の表示（状態バーの XY）を 2 点で読んで求める。
    const box = (await viewer.getByTestId("viewer2d-canvas-host").first().locator("canvas").first().boundingBox())!;
    const readXY = async (px: number, py: number) => {
      // 表示は、カーソルが動いたときに更新される。隣から動かして読み、数が出るまで繰り返す。
      for (let attempt = 0; attempt < 6; attempt++) {
        await viewer.mouse.move(px - 3, py - 3);
        await viewer.mouse.move(px, py, { steps: 3 });
        await viewer.waitForTimeout(500);
        const xy = (await viewer.getByTestId("status-xy").first().innerText()).match(/-?\d+(?:\.\d+)?/g) ?? [];
        const value = (await viewer.getByTestId("status-value").first().innerText()).match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/) ?? ["NaN"];
        if (xy.length >= 2) return { fx: Number(xy[xy.length - 2]), fy: Number(xy[xy.length - 1]), value: Number(value[0]) };
      }
      return { fx: NaN, fy: NaN, value: NaN };
    };
    // 値なし（NaN）の画素の上では座標が表示されない（管の壁・物体の外）。中央のまわりの点を順に試し、座標を読めた 2 点を使う。
    const probes: { p: number[]; fx: number; fy: number }[] = [];
    for (const [dx, dy] of [[-0.03, -0.12], [0.03, 0.2], [0.0, 0.0], [-0.05, 0.1], [0.05, -0.1], [0.02, -0.2], [-0.02, 0.15]]) {
      const p = [box.x + box.width * (0.5 + dx), box.y + box.height * (0.5 + dy)];
      const r = await readXY(p[0], p[1]);
      if (Number.isFinite(r.fx) && Number.isFinite(r.fy)) probes.push({ p, fx: r.fx, fy: r.fy });
    }
    const bestPair = (): (typeof probes)[number][] | null => {
      let found: (typeof probes)[number][] | null = null;
      for (const u of probes) {
        for (const v of probes) {
          if (Math.abs(u.fx - v.fx) > 10 && Math.abs(u.fy - v.fy) > 10 && (!found || Math.abs(u.fx - v.fx) > Math.abs(found[0].fx - found[1].fx))) found = [u, v];
        }
      }
      return found;
    };
    let pair = bestPair();
    // 小さい画像では、上の点が値なしの画素に当たって足りないことがある。画像は高さに合わせて表示されるので、高さを単位に点を足して、2 点そろうまで試す。
    for (const [dx, dy] of [[-0.3, -0.05], [0.3, 0.05], [-0.05, -0.3], [0.05, 0.3], [-0.22, -0.22], [0.22, 0.22], [-0.22, 0.22], [0.22, -0.22], [-0.12, 0.05], [0.12, -0.05], [0.05, 0.12], [-0.05, -0.12]]) {
      if (pair) break;
      const p = [box.x + box.width / 2 + box.height * dx, box.y + box.height * (0.5 + dy)];
      const r = await readXY(p[0], p[1]);
      if (Number.isFinite(r.fx) && Number.isFinite(r.fy)) probes.push({ p, fx: r.fx, fy: r.fy });
      pair = bestPair();
    }
    const nan = { p: [NaN, NaN], fx: NaN, fy: NaN };
    const [a, b] = pair ?? [nan, nan];
    const pA = a.p;
    const pB = b.p;
    const toScreen = (fx: number, fy: number) => [pA[0] + ((fx - a.fx) * (pB[0] - pA[0])) / (b.fx - a.fx), pA[1] + ((fy - a.fy) * (pB[1] - pA[1])) / (b.fy - a.fy)];
    const calibrated = Number.isFinite(a.fx) && Number.isFinite(a.fy) && Number.isFinite(b.fx) && Number.isFinite(b.fy) && b.fx !== a.fx && b.fy !== a.fy;
    check(calibrated, `カーソル位置の画素の座標を 2 点で読めた（${a.fx}, ${a.fy}）（${b.fx}, ${b.fy}）`);
    if (!calibrated) throw new Error("2D ビューアのカーソル位置を読めないので、ROI を置けません");
    // 管 1 の中心は、BART の画像 [x, y]（192 画素のとき）で (114.3, 83.6)。プラグインが仮の向きを明示するので、DICOM でも
    // 列が x、行が y になる（反転も転置も無い）。カーソル位置の値（状態バー）が、入れ替えた位置より真値に近いことで確かめる。
    const cx = o.center ? o.center[0] : (114.3 * o.size) / 192;
    const cy = o.center ? o.center[1] : (83.6 * o.size) / 192;
    // 1 画素の値は雑音で真値から外れる（R2* は画素ごとの標準偏差が許容より大きい）ので、ここでは向きを決めるだけにし、
    // 真値との一致は ROI の平均で見る。
    let tube: number[] | null = null;
    let nearest = Infinity;
    const seen: number[] = [];
    for (const cand of [[cx, cy], [cy, cx]]) {
      const scr = toScreen(cand[0], cand[1]);
      const at = await readXY(scr[0], scr[1]);
      console.log(`    画素 (${cand[0]}, ${cand[1]}) のカーソル位置の値: ${at.value}（読んだ座標 ${at.fx}, ${at.fy}）`);
      seen.push(at.value);
      if (Math.abs(at.value - o.truth) < nearest) {
        nearest = Math.abs(at.value - o.truth);
        tube = cand;
      }
    }
    check(tube !== null && seen.length === 2 && Math.abs(seen[0] - seen[1]) > o.tol, `${o.name}: 行と列の 2 通りの位置でカーソル位置の値が違い（${seen.join("、")} ${o.unit}）、真値 ${o.truth} に近い方を${tubeName}とした`);
    const half = (4 * o.size) / 192;
    check(tube?.[0] === cx && tube?.[1] === cy, `${o.name}: ${tubeName}は、列 = BART の x、行 = BART の y の位置にある`, tube);
    const center = tube ?? [cx, cy];
    const corners = [[-half, -half], [half, -half], [half, half], [-half, half]].map((d) => toScreen(center[0] + d[0], center[1] + d[1]));
    await viewer.getByTestId("viewer2d-menu-roi").click();
    await viewer.getByRole("button", { name: /ポリゴン ROI（閉）|Polygon ROI \(closed\)/ }).first().click();
    await viewer.waitForTimeout(300);
    const drawn = await viewer.evaluate(`
      (function (pts) {
        var host = document.querySelector('[data-testid="viewer2d-canvas-host"]');
        var canvas = host && host.querySelector("canvas");
        if (!canvas) return null;
        function fire(type, x, y, btns, detail) {
          var common = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button: 0, buttons: btns, detail: detail || 0 };
          canvas.dispatchEvent(new PointerEvent(type, Object.assign({}, common, { pointerId: 1, pointerType: "mouse", isPrimary: true })));
          canvas.dispatchEvent(new MouseEvent(type.replace("pointer", "mouse"), common));
        }
        for (var i = 0; i < pts.length; i++) {
          fire("pointermove", pts[i][0], pts[i][1], 0);
          fire("pointerdown", pts[i][0], pts[i][1], 1);
          fire("pointerup", pts[i][0], pts[i][1], 0);
        }
        var last = pts[pts.length - 1];
        fire("pointerdown", last[0], last[1], 1, 2);
        fire("pointerup", last[0], last[1], 0, 2);
        canvas.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, composed: true, clientX: last[0], clientY: last[1], detail: 2 }));
        return pts.length;
      })(${JSON.stringify(corners)})
    `);
    check(drawn !== null, "2D ビューアの画像の上に ROI を描いた", drawn);
    await viewer.waitForTimeout(2000);
    const roiLines = (await viewer.evaluate(`
      (function () {
        var host = document.querySelector('[data-testid="viewer2d-canvas-host"]');
        var out = [];
        if (!host) return out;
        host.querySelectorAll("svg text").forEach(function (t) {
          var spans = t.querySelectorAll("tspan");
          if (spans.length) spans.forEach(function (s) { out.push((s.textContent || "").trim()); });
          else out.push((t.textContent || "").trim());
        });
        return out.filter(function (s) { return s.length > 0; });
      })()
    `)) as string[];
    console.log(`    ROI の脇の表示: ${JSON.stringify(roiLines)}`);
    const meanLine = roiLines.find((l) => /平均|Mean/i.test(l)) ?? "";
    const meanValue = Number((meanLine.match(/-?\d+(?:\.\d+)?/) ?? ["NaN"])[0]);
    check(Math.abs(meanValue - o.truth) <= o.tol, `${o.name}: ROI の平均が、${tubeName}の真値 ${o.truth} ${o.unit} と ${o.tol} 以内で合う: ${meanLine}`);
    check(meanLine.includes(o.unit), `${o.name}: ROI の統計に単位（${o.unit}）が出る`);
    await viewer.screenshot({ path: path.join(ctx.outDir, `${o.shot}-roi.png`) });
    await viewer.close();
    return b0Series;
}

/*
 * 実機検証: AI の所見の一覧（移動・重ね描き・採用と却下・履歴・再起動・SR）、検査一覧の AI の列、MCP の読み取り。
 * 合成 CT だけを使う（scripts/make-roi-series-phantom.py）。3 検査 = 所見あり・実行して 0 件・AI の結果なし。
 *
 * 実行（本体の automator フォルダで）:
 *   GRAPHY_TEST_PYTHON=<pydicom と numpy のある python> npx tsx src/spike/findingsListCheck.ts
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";
import { getZ } from "./crossPointHelpers.js";
import { McpStdio } from "./mcpStdioClient.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "findings-list-check");
const PLUGIN_ID = "ai-findings-check";
const { check, summary } = createChecker();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 患者を分けた合成 CT。keep で残すシリーズを選ぶ。 */
function makeStudy(n: number, keep: string[]): string {
  const dir = path.join(OUT, `data${n}`);
  const python = process.env.GRAPHY_TEST_PYTHON ?? "python3";
  execFileSync(python, [path.join(AUTOMATOR_ROOT, "scripts", "make-roi-series-phantom.py"), dir]);
  for (const f of fs.readdirSync(dir)) if (!keep.some((k) => f.startsWith(k))) fs.rmSync(path.join(dir, f));
  execFileSync(python, ["-c", `
import sys, pathlib, pydicom
for p in pathlib.Path(sys.argv[1]).glob("*.dcm"):
    d = pydicom.dcmread(p)
    d.PatientName = d.PatientID = "PHANTOM-0" + sys.argv[2]
    d.save_as(p)
`, dir, String(n)]);
  return dir;
}

const driver = (userData: string) => new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${userData}`, "--force-device-scale-factor=1"] });

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const data = [makeStudy(1, ["s1_", "s2_"]), makeStudy(2, ["s1_"]), makeStudy(3, ["s1_"])];
  const pluginDir = path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID);
  fs.rmSync(pluginDir, { recursive: true, force: true });
  fs.cpSync(path.join(AUTOMATOR_ROOT, "plugins", PLUGIN_ID), pluginDir, { recursive: true });
  const userData = path.join(OUT, "userdata");
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ enabled: true, includePhi: false, allowAnalysis: true }));

  let d = driver(userData);
  let mcp: McpStdio | null = null;
  const errors: string[] = [];
  try {
    await d.start();
    await resetDb(d.ports.http);
    const api = `http://127.0.0.1:${d.ports.http}`;
    const req = async (method: string, url: string, body?: unknown) => {
      const res = await fetch(api + url, { method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
      const text = await res.text();
      return { status: res.status, json: text ? JSON.parse(text) : null };
    };
    const ok = async (method: string, url: string, body?: unknown) => {
      const r = await req(method, url, body);
      if (r.status >= 300) throw new Error(`${method} ${url} -> ${r.status} ${JSON.stringify(r.json)}`);
      return r.json;
    };
    await ok("PUT", "/api/settings", { "operator.name": "", "operator.affiliation": "", "operator.role": "" });
    await importPaths(d.ports.http, data);

    const studies = (await ok("GET", "/api/studies")) as { studyInstanceUid: string; patientId: string }[];
    const studyOf = (n: number) => studies.find((s) => s.patientId === `PHANTOM-0${n}`)!.studyInstanceUid;
    const [a, b, c] = [studyOf(1), studyOf(2), studyOf(3)];
    const seriesOf = async (study: string, number: number) => {
      const list = (await ok("GET", `/api/studies/${study}/series`)) as { seriesInstanceUid: string; seriesNumber: number }[];
      const se = list.find((x) => x.seriesNumber === number)!.seriesInstanceUid;
      const layout = await ok("GET", `/api/studies/${study}/series/${se}/layout`);
      const sops = [...layout.cells].sort((x: { z: number }, y: { z: number }) => x.z - y.z).map((x: { sopInstanceUid: string }) => x.sopInstanceUid) as string[];
      return { uid: se, sops };
    };
    const s1 = await seriesOf(a, 1);
    const s2 = await seriesOf(a, 2);
    const sb = await seriesOf(b, 1);

    const openMain = async () => {
      const main = d.page;
      main.on("pageerror", (e) => errors.push(e.message));
      await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 }).catch(async (e) => {
        for (const [i, w] of d.app.windows().entries()) {
          console.log("窓", i, w.url(), (await w.locator("body").innerText().catch(String)).slice(0, 600));
          await w.screenshot({ path: path.join(OUT, `fail-window${i}.png`) }).catch(() => {});
        }
        throw e;
      });
      await main.evaluate("localStorage.setItem('graphy.locale', 'ja')");
      await main.reload();
      await selectFirstStudy(main, createStepRecorder());
      return main;
    };
    const shot = async (page: Page, name: string) => {
      await page.screenshot({ path: path.join(OUT, `${name}.png`) });
    };
    const openViewer = async (main: Page) => {
      // 先頭の検査が選ばれた状態で開くことがあるので、シリーズの行が無いときだけ押す
      const seriesRow = main.getByTestId(`series-row-${s1.uid}`);
      await seriesRow.waitFor({ state: "visible", timeout: 5_000 }).catch(() => main.getByTestId(`study-row-${a}`).click());
      await seriesRow.click();
      const viewer = await d.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (url) => url.includes("2dviewer"));
      viewer.on("pageerror", (e) => errors.push(e.message));
      await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 }).catch(async (e) => {
        await viewer.screenshot({ path: path.join(OUT, "fail-viewer.png") });
        console.log("ビューアの状態:", errors, (await viewer.locator("body").innerText()).slice(0, 1500));
        throw e;
      });
      await viewer.waitForTimeout(2500);
      return viewer;
    };
    const openPanel = async (viewer: Page) => {
      await viewer.getByTestId("viewer2d-menu-analysis").click();
      await viewer.getByTestId("menu-ai-findings").click();
      await viewer.getByTestId("findings-panel").waitFor({ state: "visible", timeout: 10_000 });
    };

    console.log("\n[1] 記録が 1 件も無いとき: 列もボタンも出ない。欄は読込中・エラー・記録なしを分ける");
    let main = await openMain();
    check((await main.getByTestId(`study-row-${c}`).count()) === 1 && (await main.getByTestId("ai-col-needs-review").count()) === 0, "AI の列は出ない");
    await shot(main, "01-list-no-ai");
    let release: () => void = () => {};
    const held = new Promise<void>((r) => (release = r));
    await d.app.context().route("**/api/ai-findings?*", async (route) => {
      await held;
      await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "test failure" }) });
    });
    let viewer = await openViewer(main);
    check((await viewer.getByTestId("findings-button").count()) === 0, "記録が無い検査ではツールバーのボタンは出ない");
    await openPanel(viewer);
    await viewer.getByTestId("findings-loading").waitFor({ state: "visible", timeout: 10_000 });
    await shot(viewer, "02-loading");
    release();
    await viewer.getByTestId("findings-error").waitFor({ state: "visible", timeout: 15_000 });
    await shot(viewer, "03-error");
    check((await viewer.getByTestId("findings-norun").count()) === 0 && (await viewer.getByTestId("findings-zero").count()) === 0, "読めないときは、記録なしとも 0 件とも言わない");
    await d.app.context().unroute("**/api/ai-findings?*");
    await viewer.evaluate("window.dispatchEvent(new Event('focus'))");
    await viewer.getByTestId("findings-norun").waitFor({ state: "visible", timeout: 15_000 });
    await shot(viewer, "04-no-run");
    check((await viewer.getByTestId("findings-error").count()) === 0, "読み直せたらエラーは消える");

    console.log("\n[2] 所見を記録する");
    const model = { modelId: "det", name: "det-net", version: "1" };
    const record = (study: string, series: string, findings: unknown[]) =>
      ok("POST", `/api/plugins/${PLUGIN_ID}/findings`, { studyUid: study, seriesUid: series, model, allowedClasses: ["nodule", "effusion"], findings });
    // 画素の中心が 0.5 mm なので、四角 A（8〜24 mm）の中心は (16,16)。k は z の順（z = 2k）
    await record(a, s1.uid, [
      { className: "nodule", probability: 0.91, shape: "point", points: [[16, 16, 4]], sopInstanceUid: s1.sops[2], needsReview: true, note: "phantom note" },
      { className: "nodule", probability: 0.55, shape: "box", points: [[40, 40, 2], [56, 56, 2]], sopInstanceUid: s1.sops[1], needsReview: false },
      { className: "effusion", probability: 0.4 },
    ]);
    await record(a, s2.uid, [{ className: "nodule", probability: 0.3, shape: "point", points: [[48, 48, 6]], sopInstanceUid: s2.sops[3] }]);
    await record(b, sb.uid, []);
    await viewer.evaluate("window.dispatchEvent(new Event('focus'))");
    await viewer.getByTestId("finding-card").first().waitFor({ state: "visible", timeout: 15_000 });
    check((await viewer.getByTestId("finding-card").count()) === 4, "所見が 4 件並ぶ");
    check(!!(await viewer.getByTestId("findings-button").textContent())?.includes("4"), "ボタンに件数");
    await shot(viewer, "05-list");

    console.log("\n[3] 押すと該当の画像へ移り、位置が重なる");
    const root = viewer.getByTestId("series-viewer-root").first();
    const card = (i: number) => viewer.getByTestId("finding-card").nth(i);
    const imageNo = async (i: number) => Number((await card(i).textContent())?.match(/の (\d+) 枚目/)?.[1]);
    const overlayPoints = async () => {
      const svg = viewer.getByTestId("finding-overlay").first();
      for (let i = 0; i < 40 && !(await svg.getAttribute("data-points").catch(() => null)); i++) await sleep(200);
      return ((await svg.getAttribute("data-points")) ?? "").split(" ").map((p) => p.split(",").map(Number));
    };
    /** 画面の撮影から、四角 A（灰色で明るい）の重心を求める。アプリの座標計算は使わない。 */
    const squareCentre = async () => {
      const box = (await root.locator("canvas").first().boundingBox())!;
      const png = await viewer.screenshot({ clip: box });
      const r = (await viewer.evaluate(async (b64) => {
        const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
        const bmp = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
        const cv = document.createElement("canvas");
        cv.width = bmp.width;
        cv.height = bmp.height;
        const g = cv.getContext("2d")!;
        g.drawImage(bmp, 0, 0);
        const px = g.getImageData(0, 0, cv.width, cv.height).data;
        let sx = 0, sy = 0, n = 0;
        for (let y = Math.floor(cv.height * 0.12); y < cv.height * 0.88; y++) {
          for (let x = Math.floor(cv.width * 0.12); x < cv.width * 0.88; x++) {
            const i = (y * cv.width + x) * 4;
            if (px[i] > 130 && px[i] < 230 && Math.abs(px[i] - px[i + 1]) < 8 && Math.abs(px[i] - px[i + 2]) < 8) { sx += x; sy += y; n++; }
          }
        }
        return n ? { x: sx / n, y: sy / n, n } : null;
      }, png.toString("base64"))) as { x: number; y: number; n: number } | null;
      return r;
    };
    await card(1).click();
    await viewer.waitForTimeout(1500);
    const z2 = await getZ(root);
    check((await viewer.getByTestId("findings-reason").count()) === 0, "移れない理由は出ない");
    const boxPoints = await overlayPoints();
    check(boxPoints.length === 4, "箱は 4 隅で描く", boxPoints);
    await shot(viewer, "06-goto-box");
    await card(0).click();
    await viewer.waitForTimeout(1500);
    const z1 = await getZ(root);
    check(z1 === z2 + 1 && z1 === (await imageNo(0)) - 1 && z2 === (await imageNo(1)) - 1, "所見の画像へ移り、「何枚目」の表示とも合う",
      { point: [z1, await imageNo(0)], box: [z2, await imageNo(1)] });
    const circle = (await overlayPoints())[0];
    const square = await squareCentre();
    check(!!square && Math.hypot(circle[0] - square.x, circle[1] - square.y) < 4, "印の中心が、四角 A の中心（画面の撮影で測定）に重なる", { circle, square });
    await shot(viewer, "07-goto-point");
    await card(2).click();
    await viewer.waitForTimeout(800);
    check((await getZ(root)) === z1 && (await viewer.getByTestId("finding-overlay").count()) === 0, "位置の無い所見では動かず、印も出ない");

    console.log("\n[4] 採用・却下。名前が空では記録できない");
    const history = async (id: number) => (await ok("GET", `/api/ai-reviews?findingId=${id}`)) as { decision: string }[];
    const listed = () => ok("GET", `/api/ai-findings?studyInstanceUid=${a}`) as Promise<{ findings: { id: number; status: string }[] }[]>;
    const first = (await listed())[0].findings[0].id;
    await card(0).click();
    await viewer.getByTestId("finding-accept").click();
    await viewer.getByTestId("operator-prompt").waitFor({ state: "visible", timeout: 10_000 });
    check(await viewer.getByTestId("operator-prompt-save").isDisabled(), "名前が空のままは保存できない");
    await shot(viewer, "08-name-prompt");
    await viewer.getByTestId("operator-prompt-cancel").click();
    check((await history(first)).length === 0, "やめたら何も記録しない");
    check((await req("POST", "/api/ai-reviews", { findingId: first, decision: "ACCEPTED" })).status === 400, "名前が空の記録は backend も断る");
    await viewer.getByTestId("finding-accept").click();
    await viewer.getByTestId("operator-prompt-name").fill("検査 利用者");
    await viewer.getByTestId("operator-prompt-role").selectOption("PHYSICIAN");
    await viewer.getByTestId("operator-prompt-save").click();
    const waitStatus = async (i: number, status: string) => {
      for (let n = 0; n < 50 && (await card(i).getAttribute("data-status")) !== status; n++) await sleep(200);
      return card(i).getAttribute("data-status");
    };
    check((await waitStatus(0, "ACCEPTED")) === "ACCEPTED", "採用が記録される");
    await viewer.getByTestId("finding-comment").fill("合成の理由");
    await viewer.getByTestId("finding-reject").click();
    check((await waitStatus(0, "REJECTED")) === "REJECTED", "却下へ変えられる");
    await card(1).click();
    await viewer.getByTestId("finding-comment").fill("合成のコメント");
    await viewer.getByTestId("finding-accept").click();
    check((await waitStatus(1, "ACCEPTED")) === "ACCEPTED", "2 件目を採用");
    await shot(viewer, "09-decided");
    await viewer.getByTestId("findings-filter-status").selectOption("ACCEPTED");
    check((await viewer.getByTestId("finding-card").count()) === 1, "状態で絞れる");
    await viewer.getByTestId("findings-filter-status").selectOption("ALL");

    console.log("\n[5] 開いていないシリーズの所見は、開いて移る");
    const tiles = () => viewer.getByTestId("series-viewer-root").count();
    const before = await tiles();
    await card(3).click();
    for (let i = 0; i < 100 && (await viewer.getByTestId("finding-overlay").getAttribute("data-points").catch(() => null)) == null; i++) await sleep(200);
    check((await tiles()) === before + 1 && (await viewer.getByTestId("finding-overlay").count()) === 1, "シリーズがタイルに足され、そこに印が出る", { before, after: await tiles() });
    await shot(viewer, "10-goto-other-series");

    console.log("\n[6] SR への保存");
    const srCount = async () => ((await ok("GET", `/api/studies/${a}/series`)) as { modality: string }[]).filter((x) => x.modality === "SR").length;
    await viewer.getByTestId("findings-sr").click();
    await viewer.getByTestId("findings-sr-confirm").waitFor({ state: "visible" });
    await shot(viewer, "11-sr-confirm");
    await viewer.getByTestId("findings-sr-cancel").click();
    check((await srCount()) === 0, "やめたら保存しない");
    await viewer.getByTestId("findings-sr").click();
    await viewer.getByTestId("findings-sr-save").click();
    await viewer.getByTestId("findings-notice").waitFor({ state: "visible", timeout: 20_000 });
    check((await srCount()) === 1 && !!(await viewer.getByTestId("findings-notice").textContent())?.includes("1 件"), "採用した 1 件を SR に保存", await viewer.getByTestId("findings-notice").textContent());
    await shot(viewer, "12-sr-saved");

    console.log("\n[7] 検査一覧の列（所見あり・0 件・結果なし）");
    await viewer.close();
    await main.reload();
    await selectFirstStudy(main, createStepRecorder());
    await main.getByTestId("ai-col-needs-review").waitFor({ state: "visible", timeout: 20_000 });
    const cells = async (study: string) => {
      const row = main.getByTestId(`study-row-${study}`);
      return Promise.all(["ai-needs-review", "ai-unreviewed", "ai-top"].map(async (id) => ((await row.getByTestId(id).textContent()) ?? "").trim()));
    };
    const [ca, cb, cc] = [await cells(a), await cells(b), await cells(c)];
    check(ca[0] === "0" && ca[1] === "2" && ca[2].includes("nodule 0.30"), "所見のある検査: 要確認は未確認の分だけ・未確認 2・所見は新しい実行の 1 件", ca);
    check(cb[0] === "0" && cb[1] === "0", "実行して 0 件の検査は 0", cb);
    check(cc.every((x) => x === "—"), "AI の結果が無い検査は —", cc);
    const order = async () => (await main.locator('[data-testid^="study-row-"]').evaluateAll((rows) => rows.map((r) => r.getAttribute("data-testid")!.replace("study-row-", ""))));
    await main.getByTestId("ai-col-unreviewed").click();
    check((await order()).join() === [a, b, c].join(), "1 回目は多い順、結果なしは最後", await order());
    await main.getByTestId("ai-col-unreviewed").click();
    check((await order()).join() === [b, a, c].join(), "2 回目は少ない順でも、結果なしは最後", await order());
    await shot(main, "13-list-columns");

    console.log("\n[8] MCP");
    const endpoint = path.join(userData, "mcp-endpoint.json");
    for (let i = 0; i < 50 && !fs.existsSync(endpoint); i++) await sleep(200);
    await d.app.evaluate(({ dialog }) => {
      (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async () => ({ response: 0, checkboxChecked: false });
    });
    mcp = McpStdio.fromRepo(endpoint, "findings-list-check");
    await mcp.init();
    const found = await mcp.call("list_ai_findings", {});
    check(!found.isError && /REJECTED/.test(found.text) && !/nodule|effusion|phantom note|検査 利用者|合成の|PHANTOM|2\.25\./.test(found.text),
      "採否は返り、分類名・自由記述・名前・UID は返らない", found.text.slice(0, 400));
    const counts = await mcp.call("list_ai_finding_counts", {});
    check(!counts.isError && /"findingCount":\s*4/.test(counts.text) && !/2\.25\./.test(counts.text), "検査ごとの件数", counts.text.slice(0, 400));
    mcp.close();
    mcp = null;

    console.log("\n[9] 再起動しても記録が残る。元のシリーズを消すと、理由を出す");
    await d.stop();
    await sleep(3000);
    d = driver(userData);
    await d.start();
    main = await openMain();
    check((await history(first)).map((h) => h.decision).sort().join() === "ACCEPTED,REJECTED", "再起動後も 採用と却下の 2 行が残る", await history(first));
    await ok("DELETE", `/api/series/${a}/${s2.uid}`);
    viewer = await openViewer(main);
    check(!!(await viewer.getByTestId("findings-button").textContent())?.includes("4"), "記録のある検査を開くとボタンが出る");
    await viewer.getByTestId("findings-button").click();
    await viewer.getByTestId("finding-card").first().waitFor({ state: "visible", timeout: 15_000 });
    await card(0).click();
    check((await card(0).getAttribute("data-status")) === "REJECTED", "画面も却下のまま");
    await viewer.getByTestId("finding-history").click();
    await viewer.getByTestId("ai-history-row").first().waitFor({ state: "visible", timeout: 10_000 });
    check((await viewer.getByTestId("ai-history-row").count()) === 2, "履歴が 2 行");
    await shot(viewer, "14-history-after-restart");
    await viewer.getByTestId("ai-history-close").click();
    await card(3).click();
    await viewer.getByTestId("findings-reason").waitFor({ state: "visible", timeout: 10_000 });
    check(!!(await viewer.getByTestId("findings-reason").textContent())?.includes("一覧にありません"), "移れない理由が出る", await viewer.getByTestId("findings-reason").textContent());
    await shot(viewer, "15-missing-series");
    check(errors.length === 0, "画面の例外は 0 件", errors);
  } finally {
    mcp?.close();
    await d.stop();
    fs.rmSync(pluginDir, { recursive: true, force: true });
  }
  if (summary()) process.exitCode = 1;
}

void main();

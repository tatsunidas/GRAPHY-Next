/*
 * 実機検証: 前回検査を並べて、位置を合わせて同期する。合成 CT（priorCompareGen.py）だけを使う。
 *
 *   A. 既知のずれ（z 軸まわり 4°＋(8,-6,21) mm）の 2 検査: 帯 → ［並べる］ → 同じ体の位置の断面が並ぶ。
 *      外すと同じ操作で違う断面になる（負例）。3D ポイントも前回の同じ位置に出る。自動の設定。
 *   B. 自動で合わせられない組: 同期せず並ぶ → 3D ポイントで 1 点ずつ指すと平行移動で同期する。
 *   C. 患者 ID が一部だけ同じ患者・空の患者は候補に出ない。
 *
 * 実行（本体の automator フォルダで）:
 *   GRAPHY_TEST_PYTHON=<pydicom と numpy のある python> npx tsx src/spike/priorCompareCheck.ts
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";
import { blobCentroid, dist, getPoint, getZ, markerOf, setZ, tileByDesc } from "./crossPointHelpers.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "prior-compare-check");
const { check, summary } = createChecker();

interface Study { studyUid: string; seriesUid: string; z0: number; nz: number; desc: string }
interface Manifest {
  nodules: number[][];
  dz: number;
  A: { patientId: string; current: Study; prior: Study };
  A0: { patientId: string; current: Study };
  B: { patientId: string; current: Study; prior: Study };
  E: { patientId: string; current: Study; prior: Study };
}

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const genDir = path.join(OUT, "data");
  const manifestPath = path.join(OUT, "manifest.json");
  const python = process.env.GRAPHY_TEST_PYTHON ?? "python3";
  execFileSync(python, [path.join(AUTOMATOR_ROOT, "src", "spike", "priorCompareGen.py"), genDir, manifestPath], { stdio: "inherit" });
  const M = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Manifest;

  const d = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${path.join(OUT, "userdata")}`, "--force-device-scale-factor=1"] });
  const errors: string[] = [];
  try {
    await d.start();
    const api = `http://127.0.0.1:${d.ports.http}`;
    const req = async (method: string, url: string, body?: unknown): Promise<unknown> => {
      const r = await fetch(api + url, { method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
      if (!r.ok) throw new Error(`${method} ${url} -> HTTP ${r.status}`);
      return r.json();
    };
    await resetDb(d.ports.http);
    await req("PUT", "/api/settings", { "viewer.priorAutoCompare": "false" });
    await importPaths(d.ports.http, [genDir]);
    const main = d.page;
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await main.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await selectFirstStudy(main, createStepRecorder());

    /** メイン画面を読み直し、その検査のシリーズを 2D ビューアで開く。 */
    async function open(study: Study): Promise<Page> {
      await main.reload();
      await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
      await selectFirstStudy(main, createStepRecorder());
      const row = main.locator('[data-testid^="series-row-"]').filter({ hasText: study.desc }).first();
      // 選択済みの検査行をもう一度押すと選択が外れるので、シリーズが出ていないときだけ押す。
      await row.waitFor({ state: "visible", timeout: 5_000 }).catch(() => main.getByTestId(`study-row-${study.studyUid}`).click());
      await row.waitFor({ state: "visible", timeout: 20_000 });
      await row.click();
      const v = await d.waitForNewPage(
        () => main.getByTestId("viewer2d-toolbar-button").click(),
        (url) => url.includes("2dviewer"),
      );
      v.on("pageerror", (e) => errors.push(e.message));
      await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
      await v.waitForTimeout(2500);
      return v;
    }
    const shot = (v: Page, name: string) => v.screenshot({ path: path.join(OUT, `${name}.png`) });
    const textOf = async (v: Page, id: string) => ((await v.getByTestId(id).textContent().catch(() => "")) ?? "").trim();
    const syncOn = async (wrap: Locator) =>
      (await wrap.getByTestId("tile-sync-toggle").evaluate((e) => getComputedStyle(e).color)) === "rgb(11, 92, 173)";
    const tiles = async (v: Page, p: { current: Study; prior: Study }) => ({
      now: await tileByDesc(v, p.current.desc),
      old: await tileByDesc(v, p.prior.desc),
    });
    /** 前回の格子で、今回の体の位置 z（mm）に当たる添字。 */
    const oldIndex = (study: Study, z: number, tz: number) => Math.round((z + tz - study.z0) / M.dz);

    // ───────── A. 合わせられる組 ─────────
    console.log("\n[A] 帯 → 並べる → 位置を合わせて同期");
    let v = await open(M.A.current);
    {
      const banner = v.getByTestId("prior-banner");
      await banner.waitFor({ state: "visible", timeout: 20_000 });
      check((await textOf(v, "prior-banner-study")).includes("188 日前"), "帯に前回（188 日前）が出る", await textOf(v, "prior-banner-study"));
      check((await v.getByTestId("prior-other").count()) === 0, "患者 ID が一部だけ同じ患者の検査は、ほかの過去の検査にも出ない");
      check((await v.getByTestId("series-viewer-root").count()) === 1, "既定では自動で並べない");
      await shot(v, "a1-banner");

      await v.getByTestId("prior-compare").click();
      await v.getByTestId("prior-synced").waitFor({ state: "visible", timeout: 120_000 });
      await v.waitForTimeout(2500);
      const { now, old } = await tiles(v, M.A);
      check((await v.getByTestId("series-viewer-root").count()) === 2, "タイルが 2 枚になる");
      const boxNow = (await now.root.boundingBox())!;
      const boxOld = (await old.root.boundingBox())!;
      check(boxNow.x < boxOld.x, "今回が左・前回が右");
      check((await v.getByTestId("tile-prior-role-current").count()) === 1 && (await v.getByTestId("tile-prior-role-prior").count()) === 1, "見出しに今回・前回が付く");
      check((await syncOn(now.wrap)) && (await syncOn(old.wrap)), "2 枚の同期が入る");
      console.log("   帯:", await textOf(v, "prior-synced"));

      for (const [i, z] of [M.nodules[0][2], M.nodules[1][2]].entries()) {
        await setZ(v, now.root, z / M.dz);
        await v.waitForTimeout(600);
        const got = await getZ(old.root);
        const want = oldIndex(M.A.prior, z, 21);
        check(got === want, `今回 z=${z} mm → 前回は同じ体の位置の断面（添字 ${want}）`, { got, want });
        const a = await blobCentroid(v, now.root);
        const b = await blobCentroid(v, old.root);
        check(!!a && a.n > 20 && !!b && b.n > 20, `結節 ${i + 1} が両方の画面に写る`, { a: a?.n, b: b?.n });
        await shot(v, `a${2 + i}-synced-nodule${i + 1}`);
      }
      // 前回を動かすと今回が逆向きに追う
      await setZ(v, old.root, oldIndex(M.A.prior, 90, 21));
      await v.waitForTimeout(600);
      check((await getZ(now.root)) === 30, "前回を動かすと、今回が同じ体の位置へ移る", await getZ(now.root));

      // 3D ポイント: 今回の結節を指すと、前回の同じ位置に印が出る
      await setZ(v, now.root, M.nodules[0][2] / M.dz);
      await v.waitForTimeout(600);
      await v.getByTestId("tool-cross-point").first().click();
      const blob = (await blobCentroid(v, now.root))!;
      await v.mouse.click(blob.x, blob.y);
      await v.waitForTimeout(1200);
      const point = await getPoint(v);
      check(!!point && dist(point.p, M.nodules[0]) < 3, "今回で指した点が結節の位置", point?.p);
      const marker = await markerOf(old.root);
      const oldBlob = await blobCentroid(v, old.root);
      check(marker?.status === "on" && !!oldBlob && Math.hypot(marker.x! - oldBlob.x, marker.y! - oldBlob.y) < 8, "前回のタイルの結節の上に印が出る", { marker, oldBlob });
      await shot(v, "a4-crosspoint");
      const records = (await req("GET", `/api/registrations?patientKey=${encodeURIComponent(M.A.patientId)}`)) as { recordCount: number };
      check(records.recordCount === 1, "位置合わせの記録が 1 件残る", records.recordCount);

      // 負例: 対応を外して、手で同期を入れる → 同じ操作で違う断面になる
      await v.keyboard.press("Escape");
      await v.getByTestId("prior-unlink").click();
      await v.waitForTimeout(1000);
      check(!(await syncOn(now.wrap)) && !(await syncOn(old.wrap)), "［位置合わせを外す］で同期が切れる");
      const after = (await req("GET", `/api/registrations?patientKey=${encodeURIComponent(M.A.patientId)}`)) as { recordCount: number };
      check(after.recordCount === 0, "今回足した記録は消える", after.recordCount);
      await old.wrap.getByTestId("tile-sync-toggle").click();
      await now.wrap.getByTestId("tile-sync-toggle").click();
      await setZ(v, now.root, M.nodules[1][2] / M.dz);
      await v.waitForTimeout(800);
      const raw = await getZ(old.root);
      check(raw !== oldIndex(M.A.prior, M.nodules[1][2], 21), "変換を外すと違う断面になる（座標のまま）", { raw, linked: oldIndex(M.A.prior, M.nodules[1][2], 21) });
      await shot(v, "a5-unlinked");
    }
    await v.close();

    console.log("\n[A2] 自動で並べる設定");
    await main.reload();
    await main.getByTestId("mainscreen-menu-system").click();
    await main.getByTestId("menu-item-settings").click();
    await main.getByTestId("settings-cat-viewer").click();
    const label = main.getByTestId("settings-dialog").getByText("検査を開いたら、前回検査を自動で並べる", { exact: true });
    await label.scrollIntoViewIfNeeded();
    // 設定のチェックボックスには testid が無いので、ラベルを含むいちばん内側の行から取る。
    const toggle = label.locator('xpath=ancestor::*[.//input[@type="checkbox"]][1]//input[@type="checkbox"]').first();
    check(!(await toggle.isChecked()), "設定は既定でオフ");
    await main.screenshot({ path: path.join(OUT, "a6-setting.png") });
    await req("PUT", "/api/settings", { "viewer.priorAutoCompare": "true" });
    v = await open(M.A.current);
    await v.getByTestId("prior-synced").waitFor({ state: "visible", timeout: 120_000 }).catch(() => {});
    check((await v.getByTestId("prior-synced").count()) === 1 && (await v.getByTestId("series-viewer-root").count()) === 2, "押さずに並んで同期する");
    await v.close();
    await req("PUT", "/api/settings", { "viewer.priorAutoCompare": "false" });

    // ───────── B. 合わせられない組 ─────────
    console.log("\n[B] 合わせられないとき → 2 点の指定");
    v = await open(M.B.current);
    {
      await v.getByTestId("prior-compare").click({ timeout: 20_000 });
      const failed = v.getByTestId("prior-failed");
      await failed.waitFor({ state: "visible", timeout: 120_000 });
      await v.waitForTimeout(2000);
      const { now, old } = await tiles(v, M.B);
      check((await failed.getAttribute("data-reason")) !== "error", "失敗の理由が出る", await failed.getAttribute("data-reason"));
      check(!(await syncOn(now.wrap)) && !(await syncOn(old.wrap)), "同期は入らない");
      await setZ(v, now.root, 40);
      const before = await getZ(old.root);
      await setZ(v, now.root, M.nodules[0][2] / M.dz);
      check((await getZ(old.root)) === before, "今回を動かしても前回は動かない");
      await shot(v, "b1-failed");

      // 前回の結節の断面: z(前回) = 60 + 24
      await setZ(v, old.root, oldIndex(M.B.prior, M.nodules[0][2], 24));
      await v.getByTestId("prior-pick-tool").click();
      const a = (await blobCentroid(v, now.root))!;
      await v.mouse.click(a.x, a.y);
      await v.waitForTimeout(800);
      check((await textOf(v, "prior-pick-current")) === "今回: 指しました" && (await v.getByTestId("prior-synced").count()) === 0, "1 点だけでは同期しない");
      const b = (await blobCentroid(v, old.root))!;
      await v.mouse.click(b.x, b.y);
      await v.waitForTimeout(1500);
      await v.getByTestId("prior-synced").waitFor({ state: "visible", timeout: 10_000 });
      await v.waitForTimeout(1500);
      check((await v.getByTestId("prior-synced").getAttribute("data-kind")) === "manual", "平行移動で同期する");
      check((await textOf(v, "prior-manual-note")).includes("回転は直りません"), "回転は直らないと出る");
      const shift = await textOf(v, "prior-shift");
      const nums = [...shift.matchAll(/(右|左|前|後|頭|足) ([\d.]+)/g)].map((m) => ({ dir: m[1], mm: Number(m[2]) }));
      // 正解: 前回は今回より x +6（左）・z +24（頭）。重ねるには右へ 6・足へ 24。
      check(nums[0]?.dir === "右" && Math.abs(nums[0].mm - 6) < 3 && nums[2]?.dir === "足" && Math.abs(nums[2].mm - 24) < 3 && nums[1].mm < 3, "表示の量が正解と合う", shift);
      await setZ(v, now.root, M.nodules[1][2] / M.dz);
      await v.waitForTimeout(800);
      const got = await getZ(old.root);
      const want = oldIndex(M.B.prior, M.nodules[1][2], 24);
      check(got === want, `今回を動かすと前回が同じ体の位置へ（添字 ${want}）`, { got, want });
      await shot(v, "b2-manual");
    }
    await v.close();

    // ───────── C. 出してはいけない患者 ─────────
    console.log("\n[C] 一部だけ同じ患者 ID・空の患者 ID");
    for (const [label, study] of [["ID が前方一致する別の患者", M.A0.current], ["患者 ID が空", M.E.current]] as const) {
      v = await open(study);
      await v.waitForTimeout(4000);
      check((await v.getByTestId("series-viewer-root").count()) === 1, `${label}: ビューアは開いている`);
      check((await v.getByTestId("prior-banner").count()) === 0, `${label}: 帯を出さない`);
      await v.close();
    }
  } finally {
    check(errors.length === 0, "画面の例外が無い", errors);
    await d.stop();
  }
  if (summary() > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

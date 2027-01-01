/*
 * 3D ビューアの「切り抜きの箱を mm で決める」の実機検証スパイク。
 *
 * 合成 CT（96×96×80、0.5×0.5×1.0 mm、患者情報なし）を開き、描画に渡る範囲（添字）を、この中の式で出した値と比べる。
 *   全体 → 大きさ 24×24×20 mm → 中心を移す → 立方体 → ボリュームの外（反映しない）→ 全体に戻す → ハンドルのドラッグ →
 *   表示のリセット。画像は、箱の外が黒くなること（VR とシネマティック）を、画面の明るい所の幅で見る。
 *
 * 実行:  cd automator && npx tsx src/spike/viewer3dClipBoxCheck.ts
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "viewer3d-clip-box");
const DIMS = [96, 96, 80];
const SPACING = [0.5, 0.5, 1];
let passed = 0;
const failures: string[] = [];
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) {
    passed++;
    console.log(`  [ok  ] ${label}`);
  } else {
    console.log(`  [FAIL] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
    failures.push(label);
  }
}

/** 中心（添字）と大きさ（mm）から、中心が箱の中にあるボクセルの範囲。本体の関数は使わない。 */
function expectExtent(centerIndex: number[], sizeMm: number[]): number[] {
  return [0, 1, 2].flatMap((a) => {
    const half = sizeMm[a] / 2 / SPACING[a];
    // 面の上に中心があるボクセルは、上の面だけ含める。
    return [Math.max(0, Math.floor(centerIndex[a] - half + 1e-6) + 1), Math.min(DIMS[a] - 1, Math.floor(centerIndex[a] + half + 1e-6))];
  });
}
const MID = DIMS.map((n) => (n - 1) / 2);
/** 合成 CT は面内が原点を中心に置かれる（x・y の先頭のボクセル中心は −23.75 mm、z は 0）。 */
const ORIGIN_X = -23.75;

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clipbox-"));
  execFileSync(process.env.PYTHON ?? "python3", [
    path.join(AUTOMATOR_ROOT, "scripts", "make-ramp-ct-phantom.py"), dir, "--dims", DIMS.join(","), "--spacing", SPACING.join(","), "--patient-id", "PH-CLIPBOX",
  ]);
  const driver = new DesktopDriver();
  await driver.start();
  try {
    await resetDb(driver.ports.http);
    await importPaths(driver.ports.http, [dir]);
    const home = driver.page;
    await home.reload();
    await home.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await openFirstSeriesInViewer(home, createStepRecorder());
    const v: Page = await driver.waitForNewPage(() => home.locator('button[title="3D Viewer"]').click(), (u) => u.includes("viewer3d"));
    v.on("pageerror", (e) => console.log(`  [pageerror] ${String(e).slice(0, 200)}`));
    await v.locator('[data-testid="viewer3d-mode-slab"]').waitFor({ timeout: 180_000 });
    await v.waitForTimeout(6_000);
    await v.evaluate("globalThis.__name = (f) => f");

    const extent = () => v.evaluate(() => (window as unknown as { __graphyDebug: { getViewer3dCropExtent(): number[] | null } }).__graphyDebug.getViewer3dCropExtent());
    const same = async (want: number[], label: string) => {
      await v.waitForTimeout(500);
      const got = await extent();
      check(JSON.stringify(got) === JSON.stringify(want), label, { got, want });
    };
    const camera = () => v.evaluate(() => {
      (window as unknown as { __graphyDebug: { applyViewer3dCamera(r: unknown): unknown } }).__graphyDebug.applyViewer3dCamera({ direction: [0, 1, 0], up: [0, 0, 1], focalPoint: [0, 0, 39.5], projection: "parallel", parallelScaleMm: 60 });
    });
    const box = (id: string) => v.getByTestId(`viewer3d-clipbox-${id}`);
    const type = async (id: string, value: string) => {
      await box(id).fill(value);
      await box(id).press("Enter");
      await v.waitForTimeout(600);
    };
    /** 画面の中央の行で、背景より明るい画素が続く幅（px）。撮影した画像から読む。 */
    const litWidth = async () => {
      const r = (await v.locator("canvas").first().boundingBox())!;
      const png = await v.screenshot({ clip: { x: r.x, y: r.y + Math.floor(r.height / 2), width: r.width, height: 1 } });
      return v.evaluate(async (b64) => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
        const copy = document.createElement("canvas");
        copy.width = image.width; copy.height = 1;
        const g = copy.getContext("2d")!;
        g.drawImage(image, 0, 0);
        const data = g.getImageData(0, 0, image.width, 1).data;
        const at = (x: number) => data[4 * x] + data[4 * x + 1] + data[4 * x + 2];
        let lo = -1, hi = -1;
        for (let x = 0; x < image.width; x++) if (Math.abs(at(x) - at(0)) > 24) { if (lo < 0) lo = x; hi = x; }
        return lo < 0 ? 0 : hi - lo + 1;
      }, png.toString("base64"));
    };

    // ── ハンドルのドラッグが値を書いた後（マウスで掴めるかは自動では安定しないので、同じ所へ直接書く）──
    const handles = async (planes: number[]) => {
      await v.evaluate((p) => (window as unknown as { __graphyDebug: { setViewer3dHandlePlanes(x: number[]): void } }).__graphyDebug.setViewer3dHandlePlanes(p), planes);
      await v.waitForTimeout(600);
    };
    const sizes = async () => [await box("size-0").inputValue(), await box("size-1").inputValue(), await box("size-2").inputValue()].join(",");
    await v.getByTestId("viewer3d-clip-toggle").click();
    await box("size-0").waitFor({ timeout: 20_000 });
    await handles([20, 60, 0, 96, 0, 80]);
    check((await sizes()) === "20.5,48.0,80.0" && (await box("center-0").inputValue()) === "-3.7" /* -3.75 */, "★ 面を動かすと欄が追う", [await sizes(), await box("center-0").inputValue()]);
    await same([20, 60, 0, 95, 0, 79], "★ 描画の範囲も同じ");
    await handles([60, 20, 0, 96, 0, 80]);
    check((await sizes()) === "20.5,48.0,80.0", "面が反対側を越えても大きさは正のまま", await sizes());
    await handles([0, 242, 0, 96, 0, -605]); // 実機のドラッグで出た値（奥行きがつぶれる）
    check((await sizes()) === "20.5,48.0,80.0", "★ 辺がつぶれる値は採らない", await sizes());
    await same([20, 60, 0, 95, 0, 79], "★ そのとき描画の範囲も変わらない");
    await box("reset").click();
    await same([0, 95, 0, 95, 0, 79], "全体に戻す");
    await v.getByTestId("viewer3d-clip-toggle").click();

    // ── 実際のマウスでハンドルを掴んで引く ──
    // 当たり判定が終わると、描画ライブラリはカーソルをハンドル上では手の形、それ以外では矢印にする。
    // 初めの値は手の形なので、先に「ハンドルの無い所で矢印になる」ことを確かめてから使う。
    const cursor = () => v.locator("canvas").first().evaluate((c) => {
      for (let e: HTMLElement | null = c as HTMLElement; e; e = e.parentElement) if (e.style.cursor) return e.style.cursor;
      return "";
    });
    const rotation = async () => ((await v.locator("body").innerText()).match(/Az [^\n]*/) ?? ["?"])[0];
    const sizes3 = async () => [await box("size-0").inputValue(), await box("size-1").inputValue(), await box("size-2").inputValue()];
    await v.getByTestId("viewer3d-clip-toggle").click();
    await box("size-0").waitFor({ timeout: 20_000 });
    await v.waitForTimeout(3000);
    const area = (await v.locator("canvas").first().boundingBox())!;
    const cx0 = area.x + area.width / 2, cy0 = area.y + area.height / 2;
    // 斜めから見る（真上からだと、面の向きと視線が重なる）。
    await v.mouse.move(cx0 + 420, cy0 + 300);
    await v.mouse.down();
    await v.mouse.move(cx0 + 330, cy0 + 220, { steps: 6 });
    await v.mouse.up();
    await v.waitForTimeout(4000);
    /** 黄色い球（面のハンドル）の中心を、右にあるものから順に。 */
    const faceHandles = async () => {
      const png = await v.screenshot({ clip: area });
      return v.evaluate(async (b64) => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
        const copy = document.createElement("canvas"); copy.width = image.width; copy.height = image.height;
        const g = copy.getContext("2d")!; g.drawImage(image, 0, 0);
        const d = g.getImageData(0, 0, image.width, image.height).data;
        const blobs: Array<{ x: number; y: number; n: number }> = [];
        for (let y = 100; y < image.height - 120; y++) for (let x = 200; x < image.width - 150; x++) {
          const i = 4 * (y * image.width + x);
          if (!(d[i] > 180 && d[i + 1] > 180 && d[i + 2] < 60)) continue;
          const b = blobs.find((q) => Math.hypot(q.x / q.n - x, q.y / q.n - y) < 30);
          if (b) { b.x += x; b.y += y; b.n++; } else blobs.push({ x, y, n: 1 });
        }
        return blobs.filter((b) => b.n > 40).map((b) => [b.x / b.n, b.y / b.n]).sort((a, b) => b[0] - a[0]);
      }, png.toString("base64"));
    };
    /** その位置でハンドルに当たるまで、少し動かしては待つ。 */
    const hover = async (x: number, y: number, want = "pointer") => {
      for (let i = 0; i < 8; i++) {
        // 間の空いた後の最初の移動は「移動の開始」扱いで当たり判定をしないので、続けて何度か動かす。
        await v.mouse.move(x - 12, y);
        await v.mouse.move(x, y, { steps: 12 });
        await v.waitForTimeout(2500);
        if ((await cursor()) === want) return true;
      }
      return false;
    };
    const faces = await faceHandles();
    check(faces.length >= 2, "面のハンドルが画面に見える", faces);

    // 負例: ハンドルの無い所を引く → 視点は回るが、箱は変わらない
    const emptyAt = { x: cx0 - 450, y: cy0 + 320 };
    check(await hover(emptyAt.x, emptyAt.y, "default"), "【負例】ハンドルの無い所では当たらない（カーソルが矢印）", await cursor());
    const r0 = await rotation();
    await v.mouse.down(); await v.mouse.move(emptyAt.x + 60, emptyAt.y - 40, { steps: 6 }); await v.mouse.up();
    await v.waitForTimeout(4000);
    check((await rotation()) !== r0 && (await sizes3()).join(",") === "48.0,48.0,80.0", "【負例】ハンドル外のドラッグは視点が回るだけで、箱の値は変わらない", { rotation: [r0, await rotation()], sizes: await sizes3() });
    await same([0, 95, 0, 95, 0, 79], "【負例】描画の範囲も変わらない");

    // 正例: 面のハンドルを掴んで中心へ引く
    let grabbed: number[] | null = null;
    for (const [fx, fy] of await faceHandles()) {
      // 前の当たりが残っていないように、空いた所で矢印に戻してから近づく。
      await hover(emptyAt.x, emptyAt.y, "default");
      if (await hover(area.x + fx, area.y + fy)) { grabbed = [area.x + fx, area.y + fy]; break; }
    }
    check(grabbed !== null, "★ 面のハンドルに当たる（カーソルが手の形になる）");
    if (grabbed) {
      const [x, y] = grabbed;
      const before = await rotation();
      const volumeBefore = await box("volume").innerText();
      await v.mouse.down(); await v.waitForTimeout(800);
      await v.mouse.move(x + (cx0 - x) * 0.4, y + (cy0 - y) * 0.4, { steps: 10 }); await v.waitForTimeout(1500);
      await v.mouse.up(); await v.waitForTimeout(3000);
      const after = (await sizes3()).map(Number);
      const got = (await extent())!;
      const full = [48, 48, 80];
      const changed = [0, 1, 2].filter((a) => Math.abs(after[a] - full[a]) > 1);
      check((await rotation()) === before, "★ 掴んで引いている間、視点は回らない", [before, await rotation()]);
      check(changed.length === 1 && after[changed[0]] < full[changed[0]], "★ 面を引くと、その軸の大きさの欄だけが小さくなる", after);
      check([0, 1, 2].every((a) => Math.abs((got[2 * a + 1] - got[2 * a] + 1) * SPACING[a] - after[a]) <= SPACING[a] + 0.05), "★ 描画の範囲も欄の値と合う", { got, after });
      check((await box("volume").innerText()) !== volumeBefore, "★ 体積の表示も変わる", await box("volume").innerText());
      await v.screenshot({ path: path.join(OUT_DIR, "6-mouse-drag.png") });
    }
    await box("reset").click();
    await same([0, 95, 0, 95, 0, 79], "全体に戻す");
    await v.getByTestId("viewer3d-clip-toggle").click();

    await camera();
    await v.waitForTimeout(1500);
    const fullWidth = await litWidth();
    check(fullWidth > 100, "全体を描いている", fullWidth);
    await v.getByTestId("viewer3d-clip-toggle").click();
    await box("size-0").waitFor({ timeout: 20_000 });
    check((await box("size-0").inputValue()) === "48.0" && (await box("size-2").inputValue()) === "80.0", "★ 欄の初めの値は全体の大きさ（mm）", [await box("size-0").inputValue(), await box("size-2").inputValue()]);
    await same([0, 95, 0, 95, 0, 79], "箱を有効にしただけでは全体のまま");

    await type("size-0", "24"); await type("size-1", "24"); await type("size-2", "20");
    await same(expectExtent(MID, [24, 24, 20]), "★ 24×24×20 mm → 描画の範囲が式の値と一致");
    check((await box("volume").innerText()).includes("11.52"), "体積 11.52 cm³", await box("volume").innerText());
    const toggleHandles = async () => {
      await v.getByTestId("viewer3d-clip-toggle").click();
      await v.waitForTimeout(1500);
    };
    await camera();
    await toggleHandles(); // ハンドルは像の外へはみ出るので、隠して測る（範囲は残る）
    const boxWidth = await litWidth();
    check(boxWidth > 0 && Math.abs(boxWidth / fullWidth - 24 / 48) < 0.06, "★ 画面の像の幅が、箱の幅（全体の半分）になる", { boxWidth, fullWidth });
    await v.screenshot({ path: path.join(OUT_DIR, "1-box.png") });
    await toggleHandles();

    const cx = await box("center-0").inputValue();
    await type("center-0", "5");
    const moved = expectExtent([(5 - ORIGIN_X) / 0.5, MID[1], MID[2]], [24, 24, 20]);
    await same(moved, "★ 中心を移すと範囲が追う");
    check(cx === "0.0", "中心の欄は LPS mm", cx);
    await type("center-0", "500");
    check((await box("message").innerText()).length > 0, "ボリュームの外は理由を出す");
    await same(moved, "★ 外の箱は反映しない");
    await type("center-0", "0");

    await box("cube").check();
    await same(expectExtent(MID, [24, 24, 24]), "立方体は一番長い辺（24 mm）にそろう");
    await box("cube").uncheck();

    // シネマティックにも効く
    const startCine = async () => {
      await v.getByTestId("viewer3d-cinematic-toggle").click();
      // ソフトウェア描画では開始の確認が出る。
      const start = v.getByRole("button", { name: "開始", exact: true });
      await start.waitFor({ timeout: 15_000 }).then(() => start.click()).catch(() => undefined);
      await v.getByTestId("cine2-badge").waitFor({ timeout: 60_000 });
      await v.waitForTimeout(20_000);
    };
    const stopCine = async () => {
      await v.getByTestId("viewer3d-cinematic-toggle").click();
      await v.getByTestId("cine2-badge").waitFor({ state: "detached", timeout: 60_000 });
    };
    await toggleHandles();
    await startCine();
    const cineBox = await litWidth();
    await v.screenshot({ path: path.join(OUT_DIR, "2-cine-box.png") });
    await toggleHandles();
    await box("reset").click();
    await toggleHandles();
    await v.waitForTimeout(20_000);
    const cineFull = await litWidth();
    await v.screenshot({ path: path.join(OUT_DIR, "3-cine-full.png") });
    check(cineBox > 0 && cineFull > 0 && cineBox / cineFull < 0.65, "★ シネマティックも箱の範囲だけを描く", { cineBox, cineFull });
    await stopCine();
    await toggleHandles();
    await same([0, 95, 0, 95, 0, 79], "★ 全体に戻す");

    await type("size-0", "24"); await type("size-1", "24"); await type("size-2", "20");
    const kept = (await extent())!;
    // 箱を無効にして有効にし直しても、同じ範囲
    await v.getByTestId("viewer3d-clip-toggle").click();
    await v.getByTestId("viewer3d-clip-toggle").click();
    await same(kept, "★ 箱の表示を切り替えても範囲は変わらない");
  } finally {
    await driver.stop().catch(() => undefined);
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(`\n合格 ${passed} / 失敗 ${failures.length}`);
  for (const f of failures) console.log(` - ${f}`);
  console.log(`出力: ${OUT_DIR}`);
  if (failures.length > 0) process.exit(1);
}

await main();

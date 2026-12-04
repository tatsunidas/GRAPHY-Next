/*
 * 3D ポイントの実機検査（crossPointCheck.ts・crossPointRegistrationCheck.ts）の共通部品。
 * 画面から測る側は、アプリの座標計算を使わない（球の画面位置はスクリーンショットの白い塊の重心）。
 */
import type { Locator, Page } from "@playwright/test";
import type { DesktopDriver } from "../driver/desktopDriver.js";

export const getPoint = (p: Page): Promise<{ p: number[]; forUid: string; patientKey: string } | null> =>
  p.evaluate(`window.__graphyDebug.getCrossPoint()`) as Promise<{ p: number[]; forUid: string; patientKey: string } | null>;

export const dist = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** 説明の完全一致（"CP-COR" が "CP-COR-PART" に当たらない）。 */
export const descRe = (desc: string): RegExp => new RegExp(`${desc}(?![-\\w])`);

/** タイルのルート（series-viewer-root）から、見出しも含むタイル全体（Sync ボタンを持つ最も近い祖先）。 */
export const wrapperOf = (root: Locator): Locator => root.locator("xpath=ancestor::*[.//button[@data-testid='tile-sync-toggle']][1]");

export async function tileByDesc(v: Page, desc: string): Promise<{ root: Locator; wrap: Locator }> {
  const roots = v.locator('[data-testid="series-viewer-root"]');
  const n = await roots.count();
  for (let i = 0; i < n; i++) {
    const root = roots.nth(i);
    const wrap = wrapperOf(root);
    const text = (await wrap.innerText().catch(() => "")) ?? "";
    if (descRe(desc).test(text)) return { root, wrap };
  }
  throw new Error(`タイルが見つかりません: ${desc}`);
}

export async function ensureControls(root: Locator): Promise<void> {
  const slider = root.getByTestId("dim-slider-z");
  if (await slider.isVisible().catch(() => false)) return;
  await root.getByTestId("series-controls-toggle").click().catch(() => {});
  await slider.waitFor({ state: "visible", timeout: 5_000 });
}
export async function getZ(root: Locator): Promise<number> {
  await ensureControls(root);
  return Number(await root.getByTestId("dim-slider-z").inputValue());
}
export async function setZ(v: Page, root: Locator, z: number): Promise<void> {
  await ensureControls(root);
  await root.getByTestId("dim-slider-z").fill(String(z));
  await v.waitForTimeout(700);
}

export async function canvasBox(root: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const b = await root.locator("canvas").first().boundingBox();
  if (!b) throw new Error("canvas が見つかりません");
  return b;
}

/**
 * タイルのスクリーンショットから、白い塊（HU 900 の球）の重心を求める（ページ座標 px）。
 * アプリの座標計算は使わない。中央寄りだけを見る（四隅の文字を避ける）。印（水色）は白ではないので混ざらない。
 */
export async function blobCentroid(v: Page, root: Locator): Promise<{ x: number; y: number; n: number } | null> {
  const box = await canvasBox(root);
  const buf = await v.screenshot({ clip: box });
  const r = (await v.evaluate(
    async ({ b64, w, h }) => {
      const bin = atob(b64);
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      const bmp = await createImageBitmap(new Blob([arr], { type: "image/png" }));
      const c = document.createElement("canvas");
      c.width = bmp.width;
      c.height = bmp.height;
      const g = c.getContext("2d")!;
      g.drawImage(bmp, 0, 0);
      const d = g.getImageData(0, 0, c.width, c.height).data;
      const sx = bmp.width / w;
      const sy = bmp.height / h;
      let sumX = 0;
      let sumY = 0;
      let n = 0;
      for (let y = Math.floor(bmp.height * 0.12); y < Math.floor(bmp.height * 0.88); y++) {
        for (let x = Math.floor(bmp.width * 0.1); x < Math.floor(bmp.width * 0.9); x++) {
          const i = (y * bmp.width + x) * 4;
          if (d[i] > 235 && d[i + 1] > 235 && d[i + 2] > 235) {
            sumX += x;
            sumY += y;
            n++;
          }
        }
      }
      return n > 0 ? { x: sumX / n / sx, y: sumY / n / sy, n } : null;
    },
    { b64: buf.toString("base64"), w: box.width, h: box.height },
  )) as { x: number; y: number; n: number } | null;
  return r ? { x: box.x + r.x, y: box.y + r.y, n: r.n } : null;
}

/** 印（SVG）が示す画面位置（ページ座標 px）と状態。 */
export async function markerOf(root: Locator): Promise<{ status: string; x: number | null; y: number | null; text: string } | null> {
  const m = root.locator('[data-testid="cross-point-marker"]');
  if ((await m.count()) === 0) return null;
  const status = (await m.first().getAttribute("data-status")) ?? "";
  const text = ((await m.first().textContent()) ?? "").trim();
  if (status !== "on") return { status, x: null, y: null, text };
  const dx = Number(await m.first().getAttribute("data-x"));
  const dy = Number(await m.first().getAttribute("data-y"));
  const rect = (await m.first().boundingBox())!;
  return { status, x: rect.x + dx, y: rect.y + dy, text };
}

export async function openViewerWith(d: DesktopDriver, desc: string): Promise<Page> {
  const mainPage = d.page;
  const row = mainPage.locator('[data-testid^="series-row-"]').filter({ hasText: desc }).first();
  await row.waitFor({ state: "visible", timeout: 20_000 });
  await row.click();
  const viewer = await d.waitForNewPage(
    () => mainPage.getByTestId("viewer2d-toolbar-button").click(),
    (url) => url.includes("2dviewer"),
  );
  await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
  await viewer.waitForTimeout(2500);
  return viewer;
}

/** 左パネルの一覧から、説明に desc を含むシリーズをタイルへ足す。 */
export async function addTile(v: Page, desc: string): Promise<void> {
  const before = await v.locator('[data-testid="series-viewer-root"]').count();
  const panel = v.getByTestId("left-panel");
  const row = panel.locator("div").filter({ hasText: descRe(desc) }).filter({ has: v.getByTestId("series-toggle") }).last();
  await row.getByTestId("series-toggle").click();
  await v.waitForFunction((n) => document.querySelectorAll('[data-testid="series-viewer-root"]').length > n, before, { timeout: 30_000 });
  await v.waitForTimeout(1500);
}

export async function setSync(wrap: Locator, on: boolean): Promise<void> {
  const btn = wrap.getByTestId("tile-sync-toggle");
  const color = async () => await btn.evaluate((e) => getComputedStyle(e).color);
  const isOn = async () => (await color()) === "rgb(11, 92, 173)";
  if ((await isOn()) !== on) await btn.click();
  await btn.page().waitForTimeout(300);
}


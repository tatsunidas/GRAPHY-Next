/*
 * 仮想内視鏡ウィンドウの実アプリ検査の共通部品（合成 CT の幾何・画面の輝度の読み取り・マウス操作）。
 * 期待値はアプリの関数を使わず、合成の式から計算する。
 */
import type { Page } from "@playwright/test";

export type V3 = [number, number, number];
/** 合成 CT の立方体の 1 辺（ボクセル。1 mm 等方）。 */
export const N = 96;
export interface Case { name: string; extra: string[]; rot: number[][]; shift: V3 }
export function rotation(aDeg: number, bDeg: number): number[][] {
  const a = (aDeg * Math.PI) / 180;
  const b = (bDeg * Math.PI) / 180;
  const rz = [[Math.cos(a), -Math.sin(a), 0], [Math.sin(a), Math.cos(a), 0], [0, 0, 1]];
  const rx = [[1, 0, 0], [0, Math.cos(b), -Math.sin(b)], [0, Math.sin(b), Math.cos(b)]];
  return rz.map((r) => [0, 1, 2].map((j) => r[0] * rx[0][j] + r[1] * rx[1][j] + r[2] * rx[2][j]));
}
export const toWorld = (c: Case, p: V3): V3 => c.rot.map((r, i) => r[0] * p[0] + r[1] * p[1] + r[2] * p[2] + c.shift[i]) as V3;
export const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const dist = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** 3 面の向き（画面の右・下）。放射線の慣習: 軸位は右＝患者の左・下＝後ろ、冠状は下＝足側、矢状は右＝後ろ。 */
export const FRAMES = {
  axial: { row: [1, 0, 0], col: [0, 1, 0] },
  coronal: { row: [1, 0, 0], col: [0, 0, -1] },
  sagittal: { row: [0, 1, 0], col: [0, 0, -1] },
} as const;
export type Axis = keyof typeof FRAMES;
export const AXES = Object.keys(FRAMES) as Axis[];

/** 立方体の 8 隅（ボクセル中心）を面の 2 方向へ写した範囲。 */
export function span(c: Case, k: Axis): { u0: number; u1: number; v0: number; v1: number } {
  const us: number[] = [];
  const vs: number[] = [];
  const h = (N - 1) / 2;
  for (const i of [-h, h]) for (const j of [-h, h]) for (const l of [-h, h]) {
    const p = toWorld(c, [i, j, l]);
    us.push(dot(p, [...FRAMES[k].row]));
    vs.push(dot(p, [...FRAMES[k].col]));
  }
  return { u0: Math.min(...us), u1: Math.max(...us), v0: Math.min(...vs), v1: Math.max(...vs) };
}
export interface Box { x: number; y: number; width: number; height: number }
/** 患者座標の点が、全体表示の面（セル box）のどこに写るか（ページの座標）。1 mm 等方の合成なので 1 画素＝1 mm。 */
export function expectAt(c: Case, k: Axis, box: Box, world: V3, mirror?: "x" | "y"): { x: number; y: number; scale: number } {
  const s = span(c, k);
  const w = Math.round(s.u1 - s.u0) + 1;
  const h = Math.round(s.v1 - s.v0) + 1;
  const scale = Math.min(box.width / w, box.height / h);
  let px = dot(world, [...FRAMES[k].row]) - s.u0;
  let py = dot(world, [...FRAMES[k].col]) - s.v0;
  if (mirror === "x") px = w - 1 - px;
  if (mirror === "y") py = h - 1 - py;
  return { x: box.x + (box.width - w * scale) / 2 + px * scale, y: box.y + (box.height - h * scale) / 2 + py * scale, scale };
}

/** ページのスクリーンショットから、ページ座標の点の輝度（0〜255）を読む。 */
export async function greys(p: Page, pts: { x: number; y: number }[]): Promise<number[]> {
  const png = (await p.screenshot()).toString("base64");
  return (await p.evaluate(async ({ png, pts }) => {
    const bin = Uint8Array.from(atob(png), (ch) => ch.charCodeAt(0));
    const bmp = await createImageBitmap(new Blob([bin], { type: "image/png" }));
    const cv = document.createElement("canvas");
    cv.width = bmp.width;
    cv.height = bmp.height;
    const ctx = cv.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(bmp, 0, 0);
    const k = bmp.width / window.innerWidth;
    return pts.map((q) => {
      const d = ctx.getImageData(Math.round(q.x * k), Math.round(q.y * k), 1, 1).data;
      return (d[0] + d[1] + d[2]) / 3;
    });
  }, { png, pts })) as number[];
}
/** 矩形の中で、黒でない画素の割合（スクリーンショットから）。 */
export async function litFraction(p: Page, box: Box): Promise<number> {
  const png = (await p.screenshot()).toString("base64");
  return (await p.evaluate(async ({ png, box }) => {
    const bin = Uint8Array.from(atob(png), (ch) => ch.charCodeAt(0));
    const bmp = await createImageBitmap(new Blob([bin], { type: "image/png" }));
    const cv = document.createElement("canvas");
    cv.width = bmp.width;
    cv.height = bmp.height;
    const ctx = cv.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(bmp, 0, 0);
    const k = bmp.width / window.innerWidth;
    const d = ctx.getImageData(Math.round(box.x * k), Math.round(box.y * k), Math.max(1, Math.round(box.width * k)), Math.max(1, Math.round(box.height * k))).data;
    let lit = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 60) lit++;
    return lit / (d.length / 4);
  }, { png, box })) as number;
}

export const boxOf = async (p: Page, id: string): Promise<Box> => (await p.getByTestId(id).boundingBox())!;
export const position = async (p: Page): Promise<V3> => {
  const m = /L (-?[\d.]+)\s+P (-?[\d.]+)\s+S (-?[\d.]+)/.exec((await p.getByTestId("ve-position").textContent()) ?? "");
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [NaN, NaN, NaN];
};
export async function drag(p: Page, x: number, y: number, dx: number, dy: number, button: "left" | "middle" | "right") {
  await p.mouse.move(x, y);
  await p.mouse.down({ button });
  await p.mouse.move(x + dx, y + dy, { steps: 8 });
  await p.mouse.up({ button });
  await p.waitForTimeout(400);
}
export const ready = async (v: Page) => {
  await v.locator('[data-testid="ve-screen"][data-phase="ready"]').waitFor({ timeout: 300_000 });
  await v.waitForTimeout(2500);
  await v.evaluate("globalThis.__name = (f) => f");
};


// ── 経路・内視鏡の読み取りと、断面の送り ──
export const count = async (v: Page) => Number(await v.getByTestId("ve-path-count").getAttribute("data-n"));
export const endoAttr = async (v: Page, name: string) => Number(await v.getByTestId("ve-endo-pane").getAttribute(name));
/** 点の一覧の患者座標（mm）。 */
export async function rows(v: Page): Promise<V3[]> {
  const loc = v.locator('[data-testid^="ve-path-row-"]');
  const out: V3[] = [];
  for (let i = 0, n = await loc.count(); i < n; i++) out.push(((await loc.nth(i).getAttribute("data-pos")) ?? "").split(",").map(Number) as V3);
  return out;
}
/** 面の上の要素（印・点）の、ページの座標。 */
export async function at(v: Page, testId: string, k: Axis, nth = 0): Promise<{ x: number; y: number }> {
  const b = await boxOf(v, `ve-mpr-${k}`);
  const el = v.getByTestId(testId).nth(nth);
  return { x: b.x + Number(await el.getAttribute("data-x")), y: b.y + Number(await el.getAttribute("data-y")) };
}
/** 軸位の断面を、患者座標の z へ送る（1 mm ずつ）。 */
export async function axialTo(v: Page, ax: Box, z: number): Promise<void> {
  await v.mouse.move(ax.x + 14, ax.y + ax.height - 14);
  // 送った後に位置を読み直して合わせる（スライスの間にいるときの最初の 1 回は、1 枚ぶんより短い）
  for (let pass = 0; pass < 4; pass++) {
    const steps = Math.round(z - (await position(v))[2]);
    if (steps === 0) break;
    for (let i = 0; i < Math.abs(steps); i++) await v.mouse.wheel(0, steps > 0 ? 100 : -100);
    await v.waitForTimeout(250);
  }
}

/** ページのスクリーンショットから、ページ座標の点の色（0〜255 の r, g, b）を読む。 */
export async function rgbs(p: Page, pts: { x: number; y: number }[]): Promise<[number, number, number][]> {
  const png = (await p.screenshot()).toString("base64");
  return (await p.evaluate(async ({ png, pts }) => {
    const bin = Uint8Array.from(atob(png), (ch) => ch.charCodeAt(0));
    const bmp = await createImageBitmap(new Blob([bin], { type: "image/png" }));
    const cv = document.createElement("canvas");
    cv.width = bmp.width;
    cv.height = bmp.height;
    const ctx = cv.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(bmp, 0, 0);
    const k = bmp.width / window.innerWidth;
    return pts.map((q) => {
      const d = ctx.getImageData(Math.round(q.x * k), Math.round(q.y * k), 1, 1).data;
      return [d[0], d[1], d[2]];
    });
  }, { png, pts })) as [number, number, number][];
}

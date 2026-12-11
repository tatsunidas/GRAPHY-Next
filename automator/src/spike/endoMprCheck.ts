/*
 * 仮想内視鏡の断面（軸位・冠状・矢状）の実アプリ検査。
 *
 * 曲がった空気の管（-1000 HU、半径 5 mm。周りは +40 HU）の合成 CT に、管の中心を通る経路を置き、画面の「内視鏡」を押す。
 * 期待値は合成の式から独立に計算する（アプリの面の割り付けの関数は使わない）。
 *  - 3 面の印の位置が、カメラの位置（式の曲線の上）と一致し、印の下は空気（暗い）、管の外は明るい
 *  - 位置のスライダー・ホイール・再生・ドラッグの見回しに追従する。矢印の向きが視線の面内の成分と一致する
 *  - 断面をオフ・内視鏡を終えると欄が消え、3D の幅が戻る
 *  - 外部 AI クライアントの get_endoscopy_state が画面と一致し、内視鏡でないときは active: false
 *  - 斜位（IOP が斜め）の合成でも同じ
 *  - 断面の経路を実際にクリック・ドラッグすると、式の曲線のその位置へ移る（±1 mm）。経路の外では動かない
 *  - 矢印の先のハンドルをドラッグすると、面の中で視線が回る（±3°。面に垂直な成分は保つ）
 *  - 外部 AI クライアントの set_endoscopy_view（許可オフでは断る。適用前の値で戻せる）
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=19790 GRAPHY_AUTOMATOR_SCP_PORT=19791 GRAPHY_AUTOMATOR_VITE_PORT=19793 \
 *          timeout 900 xvfb-run -a -s "-screen 0 1920x1200x24" npx tsx src/spike/endoMprCheck.ts
 *        PERF=1 で 512×512×300 の合成の描画時間も測る。
 * 前提: backend jar、frontend で `npm run build:mcp` 済み。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { McpStdio } from "./mcpStdioClient.js";
import { createChecker } from "./computeSpikeShared.js";

type V3 = [number, number, number];
const OUT = path.join(AUTOMATOR_ROOT, ".results", "endo-mpr");
const { check, summary } = createChecker();
const N = 96;
const RADIUS = 5;
const SHIFT: V3 = [10, -20, 30];
const TILT = [20, 10];

/** 合成の中の座標（立方体の中心が原点）の曲線。 */
const local = (t: number): V3 => [-30 + 60 * t, 14 * Math.sin(2 * Math.PI * t), 14 * Math.sin(Math.PI * t) - 7];
const DENSE = Array.from({ length: 241 }, (_, i) => local(i / 240));

interface Case {
  name: string;
  extra: string[];
  rot: number[][];
  shift: V3;
}
function rotation(aDeg: number, bDeg: number): number[][] {
  const a = (aDeg * Math.PI) / 180;
  const b = (bDeg * Math.PI) / 180;
  const rz = [[Math.cos(a), -Math.sin(a), 0], [Math.sin(a), Math.cos(a), 0], [0, 0, 1]];
  const rx = [[1, 0, 0], [0, Math.cos(b), -Math.sin(b)], [0, Math.sin(b), Math.cos(b)]];
  return rz.map((r) => [0, 1, 2].map((j) => r[0] * rx[0][j] + r[1] * rx[1][j] + r[2] * rx[2][j]));
}
const toWorld = (c: Case, p: V3): V3 => c.rot.map((r, i) => r[0] * p[0] + r[1] * p[1] + r[2] * p[2] + c.shift[i]) as V3;
/** 式の曲線の始点からの長さ（DENSE の番号ごと）。 */
const ARC = DENSE.reduce<number[]>((acc, p, i) => (acc.push(i === 0 ? 0 : acc[i - 1] + Math.hypot(p[0] - DENSE[i - 1][0], p[1] - DENSE[i - 1][1], p[2] - DENSE[i - 1][2])), acc), []);
const dist = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** 3 面の向き（右・下・法線）。放射線の慣習の画面の置き方。 */
const FRAMES = {
  ax: { row: [1, 0, 0], col: [0, 1, 0], normal: [0, 0, 1] },
  cor: { row: [1, 0, 0], col: [0, 0, -1], normal: [0, 1, 0] },
  sag: { row: [0, 1, 0], col: [0, 0, -1], normal: [-1, 0, 0] },
} as const;
type Key = keyof typeof FRAMES;
const KEYS = Object.keys(FRAMES) as Key[];

/** 立方体の角を面へ射影した最小値（面の左上の患者座標の成分）。 */
function origin2d(c: Case, k: Key, n: number, nz: number): [number, number] {
  const corners: V3[] = [];
  for (const i of [-1, 1]) for (const j of [-1, 1]) for (const l of [-1, 1]) corners.push(toWorld(c, [(i * (n - 1)) / 2, (j * (n - 1)) / 2, (l * (nz - 1)) / 2]));
  return [Math.min(...corners.map((p) => dot(p, [...FRAMES[k].row]))), Math.min(...corners.map((p) => dot(p, [...FRAMES[k].col])))];
}

function gen(dir: string, spheres: unknown, n: number, extra: string[]): void {
  fs.rmSync(dir, { recursive: true, force: true });
  execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-sphere-ct-phantom.py"), dir, "--spheres", JSON.stringify(spheres), "--n", String(n), "--bg", "40", "--patient-id", "PH-ENDO", ...extra], { stdio: "pipe" });
}

async function loadCase(d: DesktopDriver, dir: string) {
  const page = d.page;
  await resetDb(d.ports.http);
  await page.evaluate("localStorage.setItem('graphy.update.skipVersion', '0.6.2'); localStorage.setItem('graphy.locale','ja')");
  await page.reload({ waitUntil: "domcontentloaded" });
  const imp = await importPaths(d.ports.http, [dir]);
  await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 120_000 });
  await openFirstSeriesInViewer(page, createStepRecorder());
  return imp;
}

async function openViewer3d(d: DesktopDriver): Promise<Page> {
  const v = await d.waitForNewPage(() => d.page.locator('button[title="3D Viewer"]').click(), (url) => url.includes("viewer3d"));
  v.on("pageerror", (e) => console.log(`  [3d pageerror] ${e.message.slice(0, 200)}`));
  await v.locator('[data-testid="viewer3d-mode-mip"]').waitFor({ timeout: 300_000 });
  await v.waitForTimeout(3000);
  await v.evaluate("globalThis.__name = (f) => f");
  return v;
}

const settle = (p: Page) => p.waitForTimeout(500);

/** 3D の描画先（断面の欄の外で一番大きい canvas）の位置と大きさ。 */
const view3dBox = (p: Page) =>
  p.evaluate(() => {
    const all = Array.from(document.querySelectorAll("canvas")).filter((c) => !c.closest('[data-testid="endo-mpr-panel"]'));
    const r = all.map((c) => c.getBoundingClientRect()).sort((a, b) => b.width * b.height - a.width * a.height)[0];
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  });

/** 面の印・矢印と、図の座標を指定した所の canvas の輝度。 */
const readSection = (p: Page, k: Key, probe?: [number, number]) =>
  p.evaluate(
    ([key, at]) => {
      const cell = document.querySelector(`[data-testid="endo-mpr-${key}"]`)!;
      const m = cell.querySelector(`[data-testid="endo-mpr-marker-${key}"]`)!;
      const a = cell.querySelector(`[data-testid="endo-mpr-arrow-${key}"]`)!;
      const n = (el: Element, name: string) => Number(el.getAttribute(name));
      const canvas = cell.querySelector("canvas")!;
      const xy = (at as [number, number] | undefined) ?? [n(m, "cx"), n(m, "cy")];
      const grey = canvas.getContext("2d")!.getImageData(Math.floor(xy[0]), Math.floor(xy[1]), 1, 1).data[0];
      return { cx: n(m, "cx"), cy: n(m, "cy"), adx: n(a, "x2") - n(a, "x1"), ady: n(a, "y2") - n(a, "y1"), grey, width: canvas.width, height: canvas.height };
    },
    [k, probe] as const,
  );

interface EndoState {
  active: boolean;
  arcMm: number;
  lengthMm: number;
  position: V3;
  forward: V3;
  playing: boolean;
  mprPanel: boolean;
}

/** 面の図の座標 → 画面の座標。 */
async function toScreen(v: Page, k: Key, fx: number, fy: number): Promise<{ x: number; y: number; scale: number }> {
  const cell = (await v.getByTestId(`endo-mpr-${k}`).boundingBox())!;
  const r = await readSection(v, k);
  const scale = Math.min(cell.width / r.width, cell.height / r.height);
  return { x: cell.x + (cell.width - r.width * scale) / 2 + fx * scale, y: cell.y + (cell.height - r.height * scale) / 2 + fy * scale, scale };
}

async function operate(v: Page, mcp: McpStdio, c: Case, state: () => Promise<EndoState>): Promise<void> {
  const world = DENSE.map((p) => toWorld(c, p));
  const total = ARC[ARC.length - 1];
  for (const k of KEYS) {
    const f = FRAMES[k];
    const [u0, v0] = origin2d(c, k, N, N);
    const fig = (p: V3): [number, number] => [dot(p, [...f.row]) - u0 + 0.5, dot(p, [...f.col]) - v0 + 0.5];
    const projected = world.map(fig);
    const gap2d = (i: number, q: [number, number]) => Math.hypot(projected[i][0] - q[0], projected[i][1] - q[1]);
    // 別の所と重ならずに見える経路上の点（重なりの選び方は単体テストで見る）。
    const alone = (i: number) => projected.every((_, j) => Math.abs(ARC[j] - ARC[i]) < 8 || gap2d(j, projected[i]) > 4);
    const targets = (frac: number) => {
      const order = world.map((_, i) => i).sort((a, b) => Math.abs(ARC[a] - frac * total) - Math.abs(ARC[b] - frac * total));
      return order.find(alone)!;
    };
    const a = targets(0.25);
    const b = targets(0.7);

    const click = async (i: number) => {
      const p = await toScreen(v, k, ...projected[i]);
      await v.mouse.click(p.x, p.y);
      await settle(v);
      return state();
    };
    // 再生中のクリックは、移って止まる。
    await v.locator('input[type="range"][max="1000"]').fill("500");
    await v.locator('button[title="再生"]').click();
    const sa = await click(a);
    check(!sa.playing && Math.abs(sa.arcMm - ARC[a]) <= 1, `${k}: 経路のクリックでその位置へ（±1 mm）。再生は止まる`, { got: sa.arcMm, want: ARC[a], playing: sa.playing });
    const sb = await click(b);
    check(Math.abs(sb.arcMm - ARC[b]) <= 1, `${k}: 別の位置のクリック`, { got: sb.arcMm, want: ARC[b] });

    const from = await toScreen(v, k, ...projected[b]);
    const to = await toScreen(v, k, ...projected[a]);
    await v.mouse.move(from.x, from.y);
    await v.mouse.down();
    await v.mouse.move(to.x, to.y, { steps: 10 });
    await v.mouse.up();
    await settle(v);
    const sd = await state();
    check(Math.abs(sd.arcMm - ARC[a]) <= 1.5, `${k}: 経路のドラッグで付いてくる`, { got: sd.arcMm, want: ARC[a] });

    // 経路から離れた所（図で 14 画素より遠い）のクリックは何もしない。
    const far = [[4, 4], [92, 4], [4, 92], [92, 92]].find((q) => projected.every((_, j) => gap2d(j, q as [number, number]) > 14)) as [number, number] | undefined;
    if (far) {
      const p = await toScreen(v, k, ...far);
      await v.mouse.click(p.x, p.y);
      await settle(v);
      const s = await state();
      check(Math.abs(s.arcMm - sd.arcMm) < 0.01, `${k}: 経路の外のクリックは動かない`, { before: sd.arcMm, after: s.arcMm, far });
    }

    // ハンドル: いまの矢印から 30° 回した所へドラッグする。
    const before = await state();
    const r = await readSection(v, k);
    const handle = (await v.getByTestId(`endo-mpr-handle-${k}`).boundingBox())!;
    const hx = handle.x + handle.width / 2;
    const hy = handle.y + handle.height / 2;
    const marker = await toScreen(v, k, r.cx, r.cy);
    const inPlane = Math.hypot(dot(before.forward, [...f.row]), dot(before.forward, [...f.col]));
    const want = Math.atan2(r.ady, r.adx) + Math.PI / 6;
    const radius = Math.max(30, Math.hypot(hx - marker.x, hy - marker.y));
    await v.mouse.move(hx, hy);
    await v.mouse.down();
    await v.mouse.move(marker.x + radius * Math.cos(want), marker.y + radius * Math.sin(want), { steps: 10 });
    await v.mouse.up();
    await settle(v);
    const after = await state();
    const got = Math.atan2(dot(after.forward, [...f.col]), dot(after.forward, [...f.row]));
    const err = (Math.abs(((got - want + 3 * Math.PI) % (2 * Math.PI)) - Math.PI) * 180) / Math.PI;
    check(err <= 3, `${k}: ハンドルのドラッグで面内の向きが変わる（±3°）`, { errDeg: err, inPlane });
    check(Math.abs(after.arcMm - before.arcMm) < 0.01, `${k}: ハンドルでは位置は変わらない`, { before: before.arcMm, after: after.arcMm });
    if (inPlane >= 0.35) {
      const change = Math.abs(dot(after.forward, [...f.normal]) - dot(before.forward, [...f.normal]));
      check(change < 0.05, `${k}: 面に垂直な成分は保つ`, { change });
    }
    if (k === "ax") await v.screenshot({ path: path.join(OUT, `${c.name}-handle.png`) });
    await v.getByRole("button", { name: "視線リセット" }).click();
    await settle(v);
  }

  // 外部 AI クライアント。
  const refused = await mcp.call("set_endoscopy_view", { arcMm: 10 });
  check(refused.isError && /control-disabled/.test(refused.text), "表示操作の許可がオフなら control-disabled", refused.text);
  setPrefs(true, true);
  const start = await state();
  const call = async (args: Record<string, unknown>) => {
    const r = await mcp.call("set_endoscopy_view", args);
    if (r.isError) throw new Error(r.text);
    await settle(v);
    return JSON.parse(r.text) as { arcMm: number; forward: V3; previousArcMm: number; previousForward: V3 };
  };
  const dir: V3 = [0, 1, 0];
  const r1 = await call({ arcMm: 30, forward: dir });
  const s1 = await state();
  check(Math.abs(s1.arcMm - 30) < 0.01 && Math.abs(r1.arcMm - 30) < 0.01 && Math.abs(r1.previousArcMm - start.arcMm) < 0.01, "MCP: 位置が変わり、適用前の値が返る", { r1, s1: s1.arcMm, start: start.arcMm });
  check(dot(s1.forward, dir) > Math.cos((6 * Math.PI) / 180), "MCP: 向きが指定どおり（上下の限界の内）", s1.forward);
  const shown = await readSection(v, "ax");
  const u = origin2d(c, "ax", N, N);
  check(Math.hypot(shown.cx - (s1.position[0] - u[0] + 0.5), shown.cy - (s1.position[1] - u[1] + 0.5)) <= 1, "MCP の操作に断面の印が追従する", shown);
  await call({ arcMm: r1.previousArcMm, forward: r1.previousForward });
  const back = await state();
  check(Math.abs(back.arcMm - start.arcMm) < 0.01 && dist(back.forward, start.forward) < 0.005, "MCP: 適用前の値で呼ぶと戻る", { back: back.forward, start: start.forward });
  const bad = await mcp.call("set_endoscopy_view", {});
  check(bad.isError, "MCP: 引数が無ければ断る", bad.text);
  setPrefs(true, false);
}

async function runCase(d: DesktopDriver, mcp: McpStdio, c: Case): Promise<void> {
  console.log(`\n=== ${c.name} ===`);
  const dir = path.join(OUT, c.name);
  gen(dir, DENSE.map((p) => ({ c: p, r: RADIUS, v: -1000 })), N, c.extra);
  const imp = await loadCase(d, dir);
  check(imp.imported === N && imp.failed === 0, `（前提）合成 CT（曲がった管）${N} 枚を取り込めた`, imp);
  const v = await openViewer3d(d);
  const state = async () => {
    const r = await mcp.call("get_endoscopy_state", {});
    if (r.isError) throw new Error(r.text);
    return JSON.parse(r.text) as EndoState;
  };
  check((await state()).active === false, "内視鏡の前は active: false");
  check((await v.getByTestId("endo-mpr-panel").count()) === 0, "内視鏡の前は断面の欄が無い");
  const widthBefore = (await view3dBox(v)).width;

  const control = Array.from({ length: 41 }, (_, i) => toWorld(c, local(i / 40)));
  const id = (await v.evaluate(`window.__graphyDebug.addViewer3dCenterline(${JSON.stringify(control)})`)) as string | null;
  check(!!id, "（前提）経路を置けた", id);
  await v.getByTestId(`scene3d-row-${id}`).click();
  const fly = v.getByRole("button", { name: /内視鏡（fly-through）/ }).first();
  if ((await fly.count()) === 0) await v.getByTestId(`scene3d-row-${id}`).click();
  await fly.click();
  await v.getByTestId("endo-mpr-panel").waitFor();
  await settle(v);
  const widthDuring = (await view3dBox(v)).width;
  const column = (await v.getByTestId("endo-mpr-panel").boundingBox())!;
  check(column.width >= 180 && Math.abs(widthBefore - widthDuring - column.width) < 4, "断面の欄の分だけ 3D が狭くなる", { widthBefore, widthDuring, column: column.width });
  const bar = (await v.getByTestId("endo-bar").boundingBox())!;
  const view = await view3dBox(v);
  check(bar.x >= view.x - 1 && bar.x + bar.width <= column.x + 1, "操作欄は 3D の表示の中に収まり、断面に重ならない", { bar, column: column.x });
  const barInside = await v.evaluate(() => {
    const el = document.querySelector('[data-testid="endo-bar"]')!;
    const r = el.getBoundingClientRect();
    return Array.from(el.querySelectorAll("button, input")).filter((c) => {
      const q = c.getBoundingClientRect();
      return q.right > r.right + 1 || q.left < r.left - 1;
    }).length;
  });
  check(barInside === 0, "操作欄の部品がはみ出さない", barInside);

  /** いまの位置で、3 面の印・矢印・画素を式と突き合わせる。 */
  const verify = async (label: string): Promise<EndoState> => {
    await settle(v);
    const s = await state();
    check(s.active && s.mprPanel, `${label}: 内視鏡中で、断面を出している`, s);
    const world = control.length ? DENSE.map((p) => toWorld(c, p)) : [];
    const off = Math.min(...world.map((p) => dist(p, s.position)));
    check(off < 0.8, `${label}: カメラの位置が式の曲線の上`, { off, position: s.position });
    for (const k of KEYS) {
      const f = FRAMES[k];
      const [u0, v0] = origin2d(c, k, N, N);
      const r = await readSection(v, k);
      const ex = dot(s.position, [...f.row]) - u0 + 0.5;
      const ey = dot(s.position, [...f.col]) - v0 + 0.5;
      check(Math.hypot(r.cx - ex, r.cy - ey) <= 1, `${label} ${k}: 印がカメラの位置（±1 画素）`, { got: [r.cx, r.cy], want: [ex, ey] });
      check(r.grey < 60, `${label} ${k}: 印の下は管の中の空気（暗い）`, r.grey);
      const want: [number, number] = [dot(s.forward, [...f.row]), dot(s.forward, [...f.col])];
      if (Math.hypot(...want) > 0.3) {
        const err = Math.abs(((Math.atan2(r.ady, r.adx) - Math.atan2(want[1], want[0]) + 3 * Math.PI) % (2 * Math.PI)) - Math.PI);
        check((err * 180) / Math.PI <= 2, `${label} ${k}: 矢印の向きが視線の面内の成分（±2°）`, { errDeg: (err * 180) / Math.PI });
      }
      // 負例: 同じ面で管から離れた点は明るい。
      const out = [[16, 0], [-16, 0], [0, 16], [0, -16]]
        .map(([dx, dy]) => ({ dx, dy, w: s.position.map((p, i) => p + f.row[i] * dx + f.col[i] * dy) as V3 }))
        .find((q) => world.every((p) => dist(p, q.w) > RADIUS + 3));
      if (out) {
        const far = await readSection(v, k, [ex + out.dx, ey + out.dy]);
        check(far.grey > 90, `${label} ${k}: 管から離れた点は軟部（明るい）`, far.grey);
      }
    }
    return s;
  };

  const scrub = v.locator('input[type="range"][max="1000"]');
  const s0 = await verify("開始");
  await v.screenshot({ path: path.join(OUT, `${c.name}-start.png`) });
  await scrub.fill("500");
  const s1 = await verify("中ほど（スライダー）");
  check(Math.abs(s1.arcMm - s1.lengthMm / 2) < 0.5 && s1.arcMm > s0.arcMm + 10, "スライダーの値の位置へ移る", { arc: s1.arcMm, length: s1.lengthMm });
  await v.screenshot({ path: path.join(OUT, `${c.name}-middle.png`) });

  const box = await view3dBox(v);
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 3;
  await v.mouse.move(cx, cy);
  await v.mouse.wheel(0, -120);
  const s2 = await verify("ホイール");
  check(Math.abs(s2.arcMm - s1.arcMm) > 0.1, "ホイールで位置が変わる", { before: s1.arcMm, after: s2.arcMm });

  const before = await readSection(v, "ax");
  await v.mouse.move(cx, cy);
  await v.mouse.down();
  await v.mouse.move(cx + 160, cy, { steps: 8 });
  await v.mouse.up();
  await settle(v);
  const looked = await state();
  const after = await readSection(v, "ax");
  const turn = Math.acos(Math.min(1, dot(looked.forward, s2.forward))) * (180 / Math.PI);
  check(turn > 10, "（前提）ドラッグで視線が回った", { turn });
  check(Math.hypot(after.adx - before.adx, after.ady - before.ady) > 1, "見回しで矢印が動く", { before: [before.adx, before.ady], after: [after.adx, after.ady] });
  await verify("見回し後");
  await v.screenshot({ path: path.join(OUT, `${c.name}-look.png`) });

  await v.locator('button[title="再生"]').click();
  await v.waitForTimeout(800);
  check((await state()).playing, "再生中になる");
  await v.locator('button[title="一時停止"]').click();
  const s3 = await verify("再生のあと");
  check(s3.arcMm > looked.arcMm + 1, "再生で前に進む", { before: looked.arcMm, after: s3.arcMm });

  // W/L: 右ドラッグ（右へ）で中心が上がり、画像が暗くなる。
  const k: Key = "ax";
  const [u0, v0] = origin2d(c, k, N, N);
  const probe: [number, number] = [toWorld(c, [0, -35, 0])[0] - u0, toWorld(c, [0, -35, 0])[1] - v0];
  const g0 = (await readSection(v, k, probe)).grey;
  const pb = (await v.getByTestId("endo-mpr-ax").boundingBox())!;
  await v.mouse.move(pb.x + pb.width / 2, pb.y + pb.height / 2);
  await v.mouse.down({ button: "right" });
  await v.mouse.move(pb.x + pb.width / 2 + 60, pb.y + pb.height / 2, { steps: 6 });
  await v.mouse.up({ button: "right" });
  await settle(v);
  const g1 = (await readSection(v, k, probe)).grey;
  check(g0 > 90 && g1 < g0 - 20, "断面の右ドラッグで W/L が変わる", { g0, g1 });

  await operate(v, mcp, c, state);

  await v.getByTestId("endo-mpr-toggle").uncheck();
  await settle(v);
  check((await v.getByTestId("endo-mpr-panel").count()) === 0, "断面をオフにすると欄が消える");
  check(Math.abs((await view3dBox(v)).width - widthBefore) < 2, "3D の幅が元に戻る", { width: (await view3dBox(v)).width, widthBefore });
  check((await state()).mprPanel === false, "状態の mprPanel も false");
  await v.getByTestId("endo-mpr-toggle").check();
  await v.getByTestId("endo-mpr-panel").waitFor();
  await v.getByRole("button", { name: "終了", exact: true }).click();
  await settle(v);
  check((await v.getByTestId("endo-mpr-panel").count()) === 0 && (await state()).active === false, "内視鏡を終えると欄が消え、active: false");
  setPrefs(true, true);
  const none = await mcp.call("set_endoscopy_view", { arcMm: 1 });
  setPrefs(true, false);
  check(none.isError && /no-endoscopy/.test(none.text), "内視鏡でないときの操作は no-endoscopy", none.text);
  await v.close();
}

async function perf(d: DesktopDriver): Promise<void> {
  console.log("\n=== 512×512×300 の描画時間 ===");
  const dir = path.join(OUT, "perf");
  const pts = Array.from({ length: 12 }, (_, i) => local(i / 11));
  gen(dir, pts.map((p) => ({ c: p, r: 20, v: -1000 })), 512, ["--nz", "300"]);
  await loadCase(d, dir);
  const v = await openViewer3d(d);
  const control = Array.from({ length: 21 }, (_, i) => local(i / 20));
  const id = (await v.evaluate(`window.__graphyDebug.addViewer3dCenterline(${JSON.stringify(control)})`)) as string;
  await v.getByTestId(`scene3d-row-${id}`).click();
  await v.getByRole("button", { name: /内視鏡（fly-through）/ }).first().click();
  await v.getByTestId("endo-mpr-panel").waitFor();
  await v.waitForTimeout(3000);
  const measure = () =>
    v.evaluate(async () => {
      const input = document.querySelector('input[type="range"][max="1000"]') as HTMLInputElement;
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      const frame = () => new Promise((r) => requestAnimationFrame(() => r(null)));
      const times: number[] = [];
      for (let i = 1; i <= 20; i++) {
        const t0 = performance.now();
        set.call(input, String(i * 45));
        input.dispatchEvent(new Event("input", { bubbles: true }));
        await frame();
        await frame();
        await new Promise((r) => setTimeout(r, 0));
        times.push(performance.now() - t0);
      }
      times.sort((a, b) => a - b);
      return times[10];
    });
  const on = await measure();
  await v.getByTestId("endo-mpr-toggle").uncheck();
  const off = await measure();
  console.log(`  1 回の移動（中央値）: 断面あり ${on.toFixed(0)} ms / なし ${off.toFixed(0)} ms`);
  check(on - off <= 50, "断面の描画の上乗せが 50 ms 以下（512×512×300）", { on, off });
  await v.close();
}

let setPrefs: (enabled: boolean, control: boolean) => void = () => undefined;

async function main(): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  const userData = path.join(OUT, "userdata");
  fs.rmSync(userData, { recursive: true, force: true });
  fs.mkdirSync(userData, { recursive: true });
  setPrefs = (enabled, control) => fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ enabled, includePhi: false, allowAnalysis: false, allowViewerControl: control }));
  setPrefs(true, false);
  const d = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${userData}`] });
  await d.start();
  let mcp: McpStdio | null = null;
  try {
    const endpoint = path.join(userData, "mcp-endpoint.json");
    for (let i = 0; i < 300 && !fs.existsSync(endpoint); i++) await new Promise((r) => setTimeout(r, 200));
    // 接続の同意の窓は、検査では「許可」で閉じる。
    await d.app.evaluate(({ dialog }) => {
      (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async () => ({ response: 0, checkboxChecked: false });
    });
    mcp = McpStdio.fromRepo(endpoint, "endo-check");
    await mcp.init();
    await runCase(d, mcp, { name: "straight", extra: [], rot: rotation(0, 0), shift: [0, 0, 0] });
    await runCase(d, mcp, { name: "oblique", extra: ["--shift", SHIFT.join(","), "--tilt-deg", TILT.join(",")], rot: rotation(TILT[0], TILT[1]), shift: SHIFT });
    setPrefs(false, false);
    const refused = await mcp.call("get_endoscopy_state", {});
    check(refused.isError, "MCP をオフにすると呼べない", refused.text);
    if (process.env.PERF === "1") await perf(d);
  } finally {
    mcp?.close();
    await d.stop();
  }
  process.exitCode = summary() ? 1 : 0;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

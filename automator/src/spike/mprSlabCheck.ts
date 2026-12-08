/*
 * MPR のスラブ（MIP / MinIP / AvgIP）と、VR スラブ（COMPOSITE＋厚み＋VR プリセット＋陰影）の可否を、描画された画素で測る（実アプリ）。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=19690 GRAPHY_AUTOMATOR_SCP_PORT=19691 GRAPHY_AUTOMATOR_VITE_PORT=19693 \
 *          timeout 900 npx tsx src/spike/mprSlabCheck.ts
 *   MPR_SLAB_DRIVER  desktop（Electron、既定）| web
 *   MPR_SLAB_NEG=1   負例: 3 面へ「スラブ厚を掛けない」検査口（UI 経由の MIP が効かない状態）に差し替えて、検査が落ちることを見る
 *   出力  automator/.results/mpr-slab-check/（状態ごとのスクリーンショット・results.json）
 *
 * 真値: scripts/make-sphere-ct-phantom.py（背景 0 HU・121³・1 mm 等方・中心が LPS 原点）。各断面に専用の球（半径 3 mm）を 2 つずつ置く。
 *   明るい球（+1000 HU）: 面内 (−30, −30)、法線方向 +6 mm ／ 暗い球（−1000 HU）: 面内 (+30, +30)、法線方向 +6 mm
 *   中心面から球の面まで 3 mm 離れているので、スラブ厚 T の投影に球が入るのは T/2 > 3 のとき。
 *   投影された円の半径 = √(9 − (6 − T/2)²)（T=8: 2.24、T=10: 2.83、T≥18: 3 mm）→ 面積比 T=8 : 10 : 20 = 5 : 8 : 9。
 * 画素は、要素のスクリーンショットを復号して**同じカメラの状態どうしの差**で見る（十字線・文字は差で消える）。
 * 結果は 合格 / 失敗 / 未達。
 *
 * 経路: ui = 画面の select で選ぶ（製品の操作）／ fix = cornerstone へ「全幅の半分」を直接渡す（正しい意味）／
 *       dir = cornerstone へ「全幅」を直接渡す（**修正前の本体の挙動の再現**。スラブが約 2 倍で描かれる＝既知の不一致）。
 * ui と fix は全項目が合格するべき。dir の失敗は「既知の不一致」として別に数える（合格に書き換えない）。
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { WebDriver } from "../driver/webDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { exitWithSummary, exitWithGeomError } from "./computeSpikeShared.js";

const DRIVER = (process.env.MPR_SLAB_DRIVER ?? "desktop") as "desktop" | "web";
const NEG = process.env.MPR_SLAB_NEG === "1";
const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "mpr-slab-check");
const PLANES = ["axial", "sagittal", "coronal"] as const; // MprScreen のセルの順
type Plane = (typeof PLANES)[number];

// ───────── 検査の記録 ─────────
interface Res { id: string; status: "合格" | "失敗" | "未達"; label: string; measured?: unknown }
const items: Res[] = [];
const fmt = (x: unknown): unknown => (typeof x === "number" ? Math.round(x * 100) / 100 : Array.isArray(x) ? x.map(fmt) : x);
function ok(cond: boolean, id: string, label: string, measured?: unknown): void {
  items.push({ id, status: cond ? "合格" : "失敗", label, measured: fmt(measured) });
  console.log(`  [${cond ? "ok  " : "FAIL"}] ${label}${cond ? "" : ` — 実測 ${JSON.stringify(fmt(measured))}`}`);
}
const info = (s: string) => console.log(`  ${s}`);

// ───────── ファントム ─────────
function makePhantom(modality = "CT"): string {
  const dir = path.join(OUT_DIR, modality === "CT" ? "phantom" : `phantom-${modality}`);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  // 面内 (−30,−30) に明るい球、(+30,+30) に暗い球。法線方向 +6 mm。軸位は z、冠状は y、矢状は x が法線。
  const spheres = [
    { c: [-30, -30, 6], r: 3, v: 1000 }, { c: [30, 30, 6], r: 3, v: -1000 }, // 軸位
    { c: [-30, 6, -30], r: 3, v: 1000 }, { c: [30, 6, 30], r: 3, v: -1000 }, // 冠状
    { c: [6, -30, -30], r: 3, v: 1000 }, { c: [6, 30, 30], r: 3, v: -1000 }, // 矢状
    // 対照: 中心面の上に置いた球（OFF でも最大のコントラストで見える）。MIP・MinIP の厚みの応答を調べる
    { c: [-40, 40, 0], r: 14, v: 1000 }, { c: [40, -40, 0], r: 14, v: -1000 }, // 軸位（半径 14 mm。スラブ厚の実効の幅を測る）
    { c: [-30, 0, 30], r: 3, v: 1000 }, { c: [30, 0, -30], r: 3, v: -1000 }, // 冠状
    { c: [0, 30, -30], r: 3, v: 1000 }, { c: [0, -30, 30], r: 3, v: -1000 }, // 矢状
  ];
  const r = spawnSync(process.env.GRAPHY_TEST_PYTHON ?? "python3", ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-sphere-ct-phantom.py"), dir, "--spheres", JSON.stringify(spheres), "--n", "121", "--bg", "0", "--patient-id", `PH-SLAB-${Date.now() % 100000}`, "--modality", modality], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`ファントム生成に失敗: ${r.stderr}`);
  return dir;
}

// ───────── 画面から読む ─────────
const VP = `document.querySelectorAll('[data-testid="mpr-viewport"]')`;

/** 3 面のスクリーンショットを撮って復号し、ページ内に name で保存する（輝度と有彩の印）。 */
let styleAdded = false;
const settleLog: Record<string, number> = {};
async function snap(page: Page, name: string): Promise<void> {
  // 十字線の SVG（スラブ厚の点線を含む）は状態で変わるので隠し、canvas の描画だけを比べる。
  if (!styleAdded) {
    await page.addStyleTag({ content: '[data-testid="mpr-viewport"] svg{visibility:hidden !important}' });
    styleAdded = true;
  }
  // ボリュームレンダリングは、変更の直後は粗く描き、止まってから細かく描き直すことがある。同じ画像が 2 回続くまで待つ。
  let prev: Buffer[] | null = null;
  let cur: Buffer[] = [];
  let rounds = 0;
  for (; rounds < 10; rounds++) {
    cur = [];
    for (let i = 0; i < 3; i++) cur.push(await page.getByTestId("mpr-viewport").nth(i).screenshot());
    if (prev && cur.every((b, i) => b.equals(prev![i]))) break;
    prev = cur;
    await page.waitForTimeout(600);
  }
  settleLog[name] = rounds;
  if (rounds >= 10) console.log(`  [注意] ${name}: 画像が安定しなかった（10 回）`);
  for (let i = 0; i < 3; i++) {
    const png = cur[i];
    fs.writeFileSync(path.join(OUT_DIR, `${name}-${PLANES[i]}.png`), png);
    const b64 = png.toString("base64");
    await page.evaluate(`(async function(){
      var img=new Image(); img.src="data:image/png;base64,${b64}"; await img.decode();
      var c=document.createElement("canvas"); c.width=img.width; c.height=img.height;
      var ctx=c.getContext("2d"); ctx.drawImage(img,0,0);
      var d=ctx.getImageData(0,0,c.width,c.height).data, W=c.width, H=c.height;
      var lum=new Float32Array(W*H), chroma=new Uint8Array(W*H), rgb=new Uint8Array(W*H*3);
      for(var p=0;p<W*H;p++){var r=d[p*4],g=d[p*4+1],b=d[p*4+2];
        lum[p]=0.299*r+0.587*g+0.114*b; chroma[p]=(Math.max(r,g,b)-Math.min(r,g,b))>30?1:0;
        rgb[p*3]=r;rgb[p*3+1]=g;rgb[p*3+2]=b;}
      window.__snaps=window.__snaps||{}; window.__snaps[${JSON.stringify(name)}+":"+${i}]={W:W,H:H,lum:lum,chroma:chroma,rgb:rgb};
    })()`);
  }
}

/** OFF の画像から、中心面上の球（明＝輝度>200、暗＝輝度<55）の位置を検出する。画像の矩形（背景の灰色）の内側だけを見る。 */
async function findCenterSpheres(page: Page, idx: number, snapName = "off"): Promise<{ bright: [number, number] | null; dark: [number, number] | null; rect: number[] }> {
  return (await page.evaluate(`(function(){
    var A=window.__snaps[${JSON.stringify(snapName)}+":"+${idx}]; var W=A.W,H=A.H;
    var rc=new Float32Array(H), cc=new Float32Array(W);
    for(var p=0;p<W*H;p++){ if(A.lum[p]>=120&&A.lum[p]<=136){var x=p%W,y=(p-x)/W; rc[y]++; cc[x]++;} }
    var mr=0,mc=0; for(var y=0;y<H;y++) if(rc[y]>mr)mr=rc[y]; for(var x=0;x<W;x++) if(cc[x]>mc)mc=cc[x];
    var x0=-1,x1=-1,y0=-1,y1=-1;
    for(var y=0;y<H;y++) if(rc[y]>=0.5*mr){ if(y0<0)y0=y; y1=y+1; }
    for(var x=0;x<W;x++) if(cc[x]>=0.5*mc){ if(x0<0)x0=x; x1=x+1; }
    function blob(test){var n=0,sx=0,sy=0;for(var y=y0+6;y<y1-6;y++)for(var x=x0+6;x<x1-6;x++){if(test(A.lum[y*W+x])){n++;sx+=x;sy+=y;}} return n>=20?[sx/n,sy/n]:null;}
    return {bright:blob(function(v){return v>200}),dark:blob(function(v){return v<55}),rect:[x0,y0,x1,y1]};
  })()`)) as { bright: [number, number] | null; dark: [number, number] | null; rect: number[] };
}
async function lumAt(page: Page, name: string, idx: number, x: number, y: number): Promise<number> {
  return (await page.evaluate(`(function(){var A=window.__snaps[${JSON.stringify(name)}+":"+${idx}];var s=0,n=0;
    for(var dy=-1;dy<=1;dy++)for(var dx=-1;dx<=1;dx++){s+=A.lum[(Math.round(${y})+dy)*A.W+Math.round(${x})+dx];n++;} return s/n;})()`)) as number;
}

interface Diff {
  /** 輝度が 10 以上（約 80 HU 以上）増えた／減った画素数 */
  brighter: number; darker: number;
  /** 輝度の最大の増分・減分 */
  maxUp: number; maxDown: number;
  /** a では有彩でなく b で有彩の画素数と、その重心（無ければ null） */
  newChroma: number; chromaCx: number | null; chromaCy: number | null;
  brightCx: number | null; brightCy: number | null; darkCx: number | null; darkCy: number | null;
  /** b の非黒の画素の割合（何も描かれていないか） */
  nonBlack: number;
  /** 色が（r,g,b のいずれかで）10 以上違う画素数 */
  changed: number;
}
async function diff(page: Page, a: string, b: string, idx: number): Promise<Diff> {
  const r = (await page.evaluate(`(function(){
    var A=window.__snaps[${JSON.stringify(a)}+":"+${idx}], B=window.__snaps[${JSON.stringify(b)}+":"+${idx}];
    if(!A||!B||A.W!==B.W||A.H!==B.H) return null;
    var W=A.W,H=A.H,n=W*H, br=0,dk=0,up=0,dn=0,nc=0,ncx=0,ncy=0,bx=0,by=0,dx=0,dy=0,nb=0,ch=0;
    var mk=(window.__mask&&window.__mask[${idx}])||[];
    for(var p=0;p<n;p++){
      var t=B.lum[p]-A.lum[p], x=p%W, y=(p-x)/W;
      var skip=false; for(var q=0;q<mk.length;q++){ if(Math.hypot(x-mk[q][0],y-mk[q][1])<mk[q][2]) {skip=true;break;} }
      if(skip) continue;
      if(t>up)up=t; if(t<dn)dn=t;
      if(t>10){br++;bx+=x;by+=y;} if(t<-10){dk++;dx+=x;dy+=y;}
      if(B.chroma[p]&&!A.chroma[p]){nc++;ncx+=x;ncy+=y;}
      if(B.lum[p]>2)nb++;
      if(Math.abs(B.rgb[p*3]-A.rgb[p*3])>10||Math.abs(B.rgb[p*3+1]-A.rgb[p*3+1])>10||Math.abs(B.rgb[p*3+2]-A.rgb[p*3+2])>10)ch++;
    }
    return {brighter:br,darker:dk,maxUp:up,maxDown:-dn,newChroma:nc,chromaCx:nc?ncx/nc:null,chromaCy:nc?ncy/nc:null,
      brightCx:br?bx/br:null,brightCy:br?by/br:null,darkCx:dk?dx/dk:null,darkCy:dk?dy/dk:null,nonBlack:nb/n,changed:ch};
  })()`)) as Diff | null;
  if (!r) throw new Error(`diff: ${a} と ${b} の ${idx} 番の画像の大きさが違う、または撮れていない`);
  return r;
}

/** 2 枚の輝度の差の絶対値の平均（全画素）。W/L のような小さな一様の変化を、画素数のしきい値では見落とさないために使う。 */
async function meanAbs(page: Page, a: string, b: string, idx: number): Promise<number> {
  return (await page.evaluate(`(function(){var A=window.__snaps[${JSON.stringify(a)}+":"+${idx}],B=window.__snaps[${JSON.stringify(b)}+":"+${idx}];
    var s=0;for(var p=0;p<A.lum.length;p++)s+=Math.abs(B.lum[p]-A.lum[p]);return s/A.lum.length;})()`)) as number;
}

// ───────── 操作 ─────────
let drv: DesktopDriver | WebDriver;

async function openMpr(main: Page): Promise<Page> {
  const mpr = await drv.waitForNewPage(() => main.locator('button[title="MPR Viewer"]').click(), (url) => url.includes("mpr"));
  mpr.on("dialog", (dlg) => void dlg.accept().catch(() => {}));
  mpr.on("pageerror", (e) => console.log(`  [page error] ${String(e).slice(0, 160)}`));
  await mpr.getByTestId("mpr-slab-projection").waitFor({ state: "visible", timeout: 120_000 });
  await mpr.waitForTimeout(4000);
  return mpr;
}

/** UI（ヘッダの select）でスラブを選ぶ。製品の操作経路。 */
async function uiSlab(page: Page, proj: "OFF" | "MIP" | "MINIP" | "AVG", mm?: number): Promise<void> {
  await page.getByTestId("mpr-slab-projection").selectOption(proj);
  if (mm !== undefined) await page.getByTestId("mpr-slab-thickness").selectOption(String(mm));
  await page.waitForTimeout(1200);
}

async function debugSlab(page: Page, req: { blend: "COMPOSITE" | "MIP" | "MINIP" | "AVG"; thicknessMm: number; preset?: string; shade?: boolean }): Promise<{ ok: boolean; reason?: string; viewports?: number; shade?: boolean[] }> {
  const r = (await page.evaluate(`window.__graphyDebug?.setMprSlabForTest(${JSON.stringify(req)}) ?? {ok:false,reason:"no-debug-api"}`)) as { ok: boolean; reason?: string; viewports?: number; shade?: boolean[] };
  await page.waitForTimeout(1500);
  return r;
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const dir = makePhantom();
  drv = DRIVER === "web" ? new WebDriver({}, { viewport: { width: 1280, height: 720 }, locale: "en-US" }) : new DesktopDriver();
  await drv.start();
  try {
    await resetDb(drv.ports.http);
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".dcm")).sort().map((f) => path.join(dir, f));
    const imp = await importPaths(drv.ports.http, files);
    ok(imp.imported === files.length && imp.failed === 0, "import", `ファントム ${files.length} 枚を取り込めた`, imp);
    const mainPage = drv.page;
    for (let n = 1; n <= 3; n++) {
      await mainPage.reload().catch(() => {});
      try { await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 40_000 }); break; } catch (e) { if (n === 3) throw e; }
    }
    await openFirstSeriesInViewer(mainPage, createStepRecorder());
    const mpr = await openMpr(mainPage);

    // ── 土台: 同じ状態を 2 回撮って差が無い（検査が空振りしない前提）
    console.log("\n[0] 土台（OFF を 2 回）");
    await uiSlab(mpr, "OFF");
    await snap(mpr, "off");
    await snap(mpr, "off2");
    // 制御用の球（中心面上）は、スラブで見え方が変わる別の検査対象。オフセット球の差の分析から外す（半径 5 mm 相当 = 28 px）。
    const masks: number[][][] = [];
    for (let i = 0; i < 3; i++) {
      const c = await findCenterSpheres(mpr, i);
      masks.push([c.bright, c.dark].filter((q): q is [number, number] => q !== null).map((q) => [q[0], q[1], i === 0 ? 100 : 28]));
    }
    await mpr.evaluate(`window.__mask=${JSON.stringify(masks)}`);
    for (let i = 0; i < 3; i++) {
      const d = await diff(mpr, "off", "off2", i);
      ok(d.changed <= 5, `base:${PLANES[i]}`, `${PLANES[i]}: OFF を 2 回撮って変わらない（変化 ${d.changed} 画素）`, d);
      ok(d.nonBlack > 0.2, `nonblack:${PLANES[i]}`, `${PLANES[i]}: 画像が描かれている（非黒 ${(d.nonBlack * 100).toFixed(0)}%）`, d.nonBlack);
    }

    // ── 状態の掃引。画面操作（ヘッダの select）と、検査口（cornerstone へ直接）の両方で撮る
    type St = { name: string; via: "ui" | "direct" | "fix"; proj: "MIP" | "MINIP" | "AVG"; mm: number };
    const states: St[] = [];
    for (const mm of [3, 5, 8, 10, 20]) states.push({ name: `ui-mip${mm}`, via: "ui", proj: "MIP", mm });
    for (const mm of [3, 10, 20]) states.push({ name: `ui-minip${mm}`, via: "ui", proj: "MINIP", mm });
    states.push({ name: "ui-avg10", via: "ui", proj: "AVG", mm: 10 });
    for (const mm of [3, 5, 8, 10, 20]) states.push({ name: `dir-mip${mm}`, via: "direct", proj: "MIP", mm });
    for (const mm of [3, 10, 20]) states.push({ name: `dir-minip${mm}`, via: "direct", proj: "MINIP", mm });
    for (const mm of [40, 100]) states.push({ name: `dir-mip${mm}`, via: "direct", proj: "MIP", mm });
    states.push({ name: "dir-minip40", via: "direct", proj: "MINIP", mm: 40 });
    // fix: cornerstone へ「全幅の半分」を渡す（修正案。cornerstone の slabThickness は片側の幅として扱われる）
    for (const mm of [3, 5, 8, 10, 20, 40, 100]) states.push({ name: `fix-mip${mm}`, via: "fix", proj: "MIP", mm });
    for (const mm of [3, 10, 20, 40]) states.push({ name: `fix-minip${mm}`, via: "fix", proj: "MINIP", mm });
    states.push({ name: "fix-avg10", via: "fix", proj: "AVG", mm: 10 });
    states.push({ name: "dir-avg10", via: "direct", proj: "AVG", mm: 10 });
    const readback: Record<string, unknown> = {};
    for (const s of states) {
      if (s.via === "ui") await uiSlab(mpr, s.proj, s.mm);
      else if (s.via === "fix") await debugSlab(mpr, { blend: s.proj, thicknessMm: s.mm / 2 });
      else await debugSlab(mpr, { blend: s.proj, thicknessMm: s.mm });
      if (NEG) await debugSlab(mpr, { blend: "COMPOSITE", thicknessMm: 1 }); // 負例: スラブを掛けない状態に差し替える
      readback[s.name] = await mpr.evaluate(`window.__graphyDebug?.getMprSlabStateForTest()`);
      await snap(mpr, s.name);
    }
    fs.writeFileSync(path.join(OUT_DIR, "readback.json"), JSON.stringify(readback, null, 1));
    info(`画像が安定するまでの撮り直し回数（0=最初の 2 枚が同じ）: ${JSON.stringify(settleLog)}`);

    console.log("\n[1] cornerstone が持っているスラブ厚（読み戻し）");
    for (const s of states) {
      const rb = readback[s.name] as { blend: number; thicknessMm: number | null }[] | null;
      const got = rb?.map((x) => x.thicknessMm) ?? [];
      info(`${s.name}: 厚み ${JSON.stringify(got.map((v) => (v === null ? null : Math.round(v * 100) / 100)))} ブレンド ${JSON.stringify(rb?.map((x) => x.blend))}`);
      // cornerstone は片側の幅として持つので、全幅 T の選択は T/2 で届くのが正しい
      if (s.via === "ui") ok(got.length === 3 && got.every((v) => v !== null && Math.abs(v - s.mm / 2) < 0.05), `rb:${s.name}`, `${s.name}: 画面で選んだ全幅 ${s.mm} mm が、片側 ${s.mm / 2} mm として 3 面に届いている`, got);
    }

    const D: Record<string, Diff[]> = {};
    for (const s of states) D[s.name] = await Promise.all([0, 1, 2].map((i) => diff(mpr, "off", s.name, i)));
    const hu = (lum: number) => Math.round((lum / 255) * 2000); // WW 2000 の輝度差 → HU 差

    for (const via of ["ui", "dir", "fix"] as const) {
      console.log(`\n[2:${via}] MIP: 厚みを変えたときの明球の中心（予測: 3mm=変化なし／5mm=部分（≤500 HU）／8 mm 以上=ほぼ 1000 HU）`);
      for (let i = 0; i < 3; i++) {
        const p: Plane = PLANES[i];
        const up = [3, 5, 8, 10, 20].map((mm) => D[`${via}-mip${mm}`][i].maxUp);
        info(`${p}: 最大の増分(輝度) T=3,5,8,10,20 → ${up.map((v) => v.toFixed(0)).join(", ")}（≈ ${up.map(hu).join(", ")} HU）`);
        ok(up[0] <= 2, `${via}-mip3:${p}`, `${p}: MIP 3 mm では球は入らない（増分 ${up[0].toFixed(1)}）`, up[0]);
        ok(up[2] >= 100 && up[3] >= 100 && up[4] >= 100, `${via}-mip-reach:${p}`, `${p}: MIP 8・10・20 mm で明球の中心が +800 HU 以上に届く（輝度の増分 ${up[2].toFixed(0)}・${up[3].toFixed(0)}・${up[4].toFixed(0)}）`, up);
        const a = [8, 10, 20].map((mm) => D[`${via}-mip${mm}`][i].brighter);
        ok(a[0] >= 20 && a[0] < a[2] && a[1] <= a[2] * 1.05, `${via}-mip-area:${p}`, `${p}: 面積が厚みとともに増える（8・10・20 mm = ${a.join("・")} 画素。予測比 5:8:9）`, a);
        ok(D[`${via}-mip10`][i].darker <= 5, `${via}-mip-nodark:${p}`, `${p}: MIP では暗い円は出ない（${D[`${via}-mip10`][i].darker} 画素）`, D[`${via}-mip10`][i].darker);
      }
      console.log(`\n[3:${via}] MinIP 10・20 mm: 暗い円が出る ／ AvgIP 10 mm: 球の中心の柱の 3 ボクセル／約 11 サンプル → 約 +270 HU`);
      for (let i = 0; i < 3; i++) {
        const p: Plane = PLANES[i];
        const m10 = D[`${via}-minip10`][i], m20 = D[`${via}-minip20`][i], a = D[`${via}-avg10`][i];
        info(`${p}: MinIP 最大の減分(輝度) 10mm=${m10.maxDown.toFixed(0)}・20mm=${m20.maxDown.toFixed(0)}、AvgIP 最大の増分 ${a.maxUp.toFixed(1)}（≈ ${hu(a.maxUp)} HU）`);
        ok(m10.maxDown >= 100 && m20.maxDown >= 100 && m10.brighter <= 5, `${via}-minip:${p}`, `${p}: MinIP 10・20 mm で暗球の中心が −800 HU 以下に届き、明るい円は出ない`, { m10: m10.maxDown, m20: m20.maxDown, bright: m10.brighter });
        // 中心の柱の球は z=3,4,5 の 3 ボクセル／±5 mm の約 11 サンプル → 約 270 HU → WW 2000 で輝度が約 +34
        ok(a.maxUp >= 26 && a.maxUp <= 40, `${via}-avg:${p}`, `${p}: AvgIP 10 mm の増分が、全幅 10 mm の予測（約 +34）の付近（実測 +${a.maxUp.toFixed(1)}）`, a.maxUp);
      }
    }

    console.log("\n[4] 対照: 中心面の上の球（OFF で最大コントラスト）が、厚みを変えると残る／隠れる");
    console.log("    スラブの片側の幅 = T/2（正しい意味）なら、球の半径 R より T/2 が大きいときだけ、MinIP は明球を・MIP は暗球を背景に隠す");
    const tbl: Record<string, unknown> = {};
    for (let i = 0; i < 3; i++) {
      const p: Plane = PLANES[i];
      const R = i === 0 ? 14 : 3; // 軸位の制御球は半径 14 mm、他は 3 mm
      const c = await findCenterSpheres(mpr, i);
      ok(c.bright !== null && c.dark !== null, `ctl-found:${p}`, `${p}: OFF の画像から中心面上の明球・暗球（半径 ${R} mm）が見つかる`, c);
      if (!c.bright || !c.dark) continue;
      const offB = await lumAt(mpr, "off", i, c.bright[0], c.bright[1]), offD = await lumAt(mpr, "off", i, c.dark[0], c.dark[1]);
      ok(offB >= 240 && offD <= 15, `ctl-off:${p}`, `${p}: OFF では中心面上の球が最大のコントラスト（明 ${offB.toFixed(0)}・暗 ${offD.toFixed(0)}）`, { offB, offD });
      for (const via of ["ui", "dir", "fix"] as const) {
        const Ts = via !== "ui" ? [3, 5, 8, 10, 20, 40, 100] : [3, 5, 8, 10, 20];
        const rowMip: string[] = [], rowMin: string[] = [];
        const hiddenMip: Record<number, boolean> = {}, hiddenMin: Record<number, boolean> = {};
        for (const T of Ts) {
          const dk = await lumAt(mpr, `${via}-mip${T}`, i, c.dark[0], c.dark[1]); // MIP: 暗球は背景(128)に隠れる／残れば 0 付近
          hiddenMip[T] = dk >= 90; rowMip.push(`${T}=${dk.toFixed(0)}`);
        }
        for (const T of via !== "ui" ? [3, 10, 20, 40] : [3, 10, 20]) {
          const br = await lumAt(mpr, `${via}-minip${T}`, i, c.bright[0], c.bright[1]); // MinIP: 明球は背景(128)に隠れる／残れば 255 付近
          hiddenMin[T] = br <= 190; rowMin.push(`${T}=${br.toFixed(0)}`);
        }
        info(`${p}/${via} (R=${R}): MIP の暗球の輝度（隠れると 128）T=${rowMip.join(" ")} ／ MinIP の明球の輝度（隠れると 128）T=${rowMin.join(" ")}`);
        // 期待: T/2 > R + 0.6 なら隠れる、T/2 < R − 0.6 なら残る（境界の近くは判定しない）
        const exp = (T: number): boolean | null => (T / 2 > R + 0.6 ? true : T / 2 < R - 0.6 ? false : null);
        const bad = (h: Record<number, boolean>): string[] => Object.entries(h).filter(([T, v]) => { const e = exp(Number(T)); return e !== null && e !== v; }).map(([T, v]) => `T=${T}:${v ? "隠れた" : "残った"}(期待 ${exp(Number(T)) ? "隠れる" : "残る"})`);
        const bm = bad(hiddenMip), bn = bad(hiddenMin);
        ok(bm.length === 0, `ctl-mip-dark:${p}:${via}`, `${p}[${via}]: MIP の暗球（半径 ${R}）の隠れ方が、片側 T/2 の予測どおり${bm.length ? `。食い違い: ${bm.join(" ")}` : ""}`, hiddenMip);
        ok(bn.length === 0, `ctl-minip-bright:${p}:${via}`, `${p}[${via}]: MinIP の明球（半径 ${R}）の隠れ方が、片側 T/2 の予測どおり${bn.length ? `。食い違い: ${bn.join(" ")}` : ""}`, hiddenMin);
        tbl[`${p}:${via}`] = { R, mipDark: rowMip, minipBright: rowMin };
      }
    }
    fs.writeFileSync(path.join(OUT_DIR, "control-table.json"), JSON.stringify(tbl, null, 1));

    // ── VR スラブ（検査口）
    console.log("\n[3] VR スラブ（COMPOSITE＋厚み＋CT-Bone＋陰影）の可否");
    const r10 = await debugSlab(mpr, { blend: "COMPOSITE", thicknessMm: 10, preset: "CT-Bone", shade: false });
    ok(r10.ok === true && r10.viewports === 3, "vr:apply", "検査口で 3 面へ VR スラブを掛けられた", r10);
    await snap(mpr, "vr10");
    const r10s = await debugSlab(mpr, { blend: "COMPOSITE", thicknessMm: 10, shade: true });
    ok(r10s.ok === true && (r10s.shade ?? []).every((x) => x === true), "vr:shade-flag", "陰影を ON にできた（アクタの shade が真）", r10s);
    await snap(mpr, "vr10s");
    await debugSlab(mpr, { blend: "COMPOSITE", thicknessMm: 20, shade: false });
    await snap(mpr, "vr20");
    for (let i = 0; i < 3; i++) {
      const p: Plane = PLANES[i];
      const vr = await diff(mpr, "off", "vr10", i);
      ok(vr.nonBlack > 0.001, `vr-drawn:${p}`, `${p}: VR スラブが何か描いている（非黒 ${(vr.nonBlack * 100).toFixed(1)}%）`, vr.nonBlack);
      ok(vr.newChroma >= 20, `vr-chroma:${p}`, `${p}: VR で有彩色の画素が出る（${vr.newChroma} 画素＝プリセットの色が効いている）`, vr.newChroma);
      // 球が VR で見えるか: 明球（オフセット）の位置と、画像の隅の背景との輝度差。位置は dir-mip10 の明るい円の重心。
      const mipD = D["dir-mip10"][i];
      const c = await findCenterSpheres(mpr, i);
      if (mipD.brightCx !== null && c.rect[0] >= 0) {
        const bgx = c.rect[0] + 15, bgy = c.rect[1] + 15;
        for (const nm of ["vr10", "vr20"]) {
          const sphere = await lumAt(mpr, nm, i, mipD.brightCx, mipD.brightCy ?? 0);
          const bg = await lumAt(mpr, nm, i, bgx, bgy);
          ok(Math.abs(sphere - bg) >= 20, `vr-sphere:${nm}:${p}`, `${p}: ${nm} で明球の位置が背景と区別できる（球 ${sphere.toFixed(0)}・背景 ${bg.toFixed(0)}）`, { sphere, bg });
        }
      } else ok(false, `vr-sphere:${p}`, `${p}: 明球の位置を MIP の差から得られた`, mipD);
      const sh = await diff(mpr, "vr10", "vr10s", i);
      ok(sh.changed >= 20, `vr-shade:${p}`, `${p}: 陰影 ON/OFF で画素が変わる（${sh.changed} 画素）`, sh.changed);
      const th = await diff(mpr, "vr10", "vr20", i);
      ok(th.changed >= 20, `vr-thick:${p}`, `${p}: 厚み 10→20 mm で画素が変わる（${th.changed} 画素）`, th.changed);
    }

    // ── 画面の操作だけで VR を通す（新しいページ。検査口で触った状態を持ち込まない）
    await mpr.close().catch(() => {});
    styleAdded = false;
    const u = await openMpr(mainPage);
    console.log("\n[5] 画面の操作だけで VR（既定のプリセット・陰影のまま）");
    const setMask = async (name: string) => {
      const m: number[][][] = [];
      for (let i = 0; i < 3; i++) {
        const c = await findCenterSpheres(u, i, name);
        m.push([c.bright, c.dark].filter((q): q is [number, number] => q !== null).map((q) => [q[0], q[1], i === 0 ? 100 : 28]));
      }
      await u.evaluate(`window.__mask=${JSON.stringify(m)}`);
      info(`マスク（${name}）: ${JSON.stringify(m)}`);
    };
    const proj = u.getByTestId("mpr-slab-projection");
    await uiSlab(u, "OFF");
    await snap(u, "u-off");
    await setMask("u-off");
    await uiSlab(u, "MIP", 20);
    await snap(u, "u-mip20");
    await uiSlab(u, "MIP", 10);
    await snap(u, "u-mip10");
    await uiSlab(u, "OFF");
    await snap(u, "u-off-b");
    for (let i = 0; i < 3; i++) {
      const d = await diff(u, "u-off", "u-off-b", i);
      ok(d.changed <= 5, `u-base:${PLANES[i]}`, `${PLANES[i]}: OFF→MIP→OFF で元の画像に戻る（変化 ${d.changed} 画素）`, d);
    }
    const box = (await u.getByTestId("mpr-viewport").nth(0).boundingBox())!;
    const drag = async () => {
      await u.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await u.mouse.down({ button: "right" });
      await u.mouse.move(box.x + box.width / 2 + 120, box.y + box.height / 2 - 80, { steps: 12 });
      await u.mouse.up({ button: "right" });
      await u.waitForTimeout(1200);
    };
    // 正例: VR を使う前の OFF で、右ドラッグの W/L が効く（以降の「効かない」「効く」の前提）
    const voi0 = await (async () => (await u.evaluate(`window.__graphyDebug?.getMprSlabStateForTest()`)) as { voiLower: number | null }[])();
    await drag();
    const voi1 = (await u.evaluate(`window.__graphyDebug?.getMprSlabStateForTest()`)) as { voiLower: number | null }[];
    ok(voi0[0].voiLower !== null && voi0[0].voiLower !== voi1[0].voiLower, "u-voi-moves-before", "OFF の右ドラッグで窓（voiRange）が動く（VR 中に動かないことの前提）", { voi0, voi1 });
    await snap(u, "u-off-wl0");
    const pw0 = await meanAbs(u, "u-off", "u-off-wl0", 0);
    ok(pw0 >= 0.5, "u-wl-works-before", `OFF で右ドラッグの W/L が効く（軸位面の輝度の平均変化 ${pw0.toFixed(2)}）`, pw0);
    await u.locator('select:has(option[value="default"])').first().selectOption("default");
    await u.waitForTimeout(1500);
    await snap(u, "u-off-wlreset");
    for (let i = 0; i < 3; i++) {
      const r = await diff(u, "u-off", "u-off-wlreset", i);
      ok(r.changed <= 5, `u-wl-reset:${PLANES[i]}`, `${PLANES[i]}: W/L プリセット「既定」で OFF の画像へ戻る（変化 ${r.changed} 画素）`, r.changed);
    }
    const vrOpt = u.getByTestId("mpr-slab-vr-option");
    ok(await vrOpt.isEnabled(), "u-vr-enabled", "CT では VR の項目が選べる", null);
    ok((await u.getByTestId("mpr-slab-vr-preset").count()) === 0, "u-vr-hidden", "VR 以外ではプリセット・陰影が出ていない", null);
    await proj.selectOption("VR");
    await u.waitForTimeout(1500);
    ok(await u.getByTestId("mpr-slab-vr-preset").isVisible(), "u-vr-preset-visible", "VR を選ぶとプリセット select が出る", null);
    ok((await u.getByTestId("mpr-slab-vr-preset").inputValue()) === "CT-Bone", "u-vr-default-preset", "既定のプリセットが骨（CT-Bone）", await u.getByTestId("mpr-slab-vr-preset").inputValue());
    ok(await u.getByTestId("mpr-slab-vr-shade").isVisible(), "u-vr-shade-visible", "陰影のチェックが出る", null);
    ok(await u.getByTestId("mpr-slab-vr-wl-locked").isVisible(), "u-vr-lock-note", "W/L ロックの理由が出る", null);
    ok(await u.locator('select:has(option[value="default"])').first().isDisabled(), "u-vr-wlpreset-disabled", "VR 中は W/L プリセットの select が無効", null);
    await snap(u, "u-vr");
    for (let i = 0; i < 3; i++) {
      const p: Plane = PLANES[i];
      const vr = await diff(u, "u-off", "u-vr", i);
      ok(vr.nonBlack > 0.001, `u-vr-drawn:${p}`, `${p}: VR が描かれている（非黒 ${(vr.nonBlack * 100).toFixed(1)}%）`, vr.nonBlack);
      const mp = await diff(u, "u-mip10", "u-vr", i);
      ok(mp.changed >= 20, `u-vr-vs-mip:${p}`, `${p}: VR の画素が MIP と違う（${mp.changed} 画素）`, mp.changed);
    }
    // 陰影・厚み・プリセット
    await u.getByTestId("mpr-slab-vr-shade").click();
    await u.waitForTimeout(1200);
    await snap(u, "u-vr-shadeflip");
    await u.getByTestId("mpr-slab-vr-shade").click();
    await u.waitForTimeout(1200);
    await snap(u, "u-vr-shadeback");
    await u.getByTestId("mpr-slab-thickness").selectOption("20");
    await u.waitForTimeout(1500);
    await snap(u, "u-vr20");
    await u.getByTestId("mpr-slab-vr-preset").selectOption("CT-Soft-Tissue");
    await u.waitForTimeout(1500);
    await snap(u, "u-vr20-soft");
    for (let i = 0; i < 3; i++) {
      const p: Plane = PLANES[i];
      const sh = await diff(u, "u-vr", "u-vr-shadeflip", i);
      ok(sh.changed >= 20, `u-vr-shade:${p}`, `${p}: 陰影の ON/OFF で画素が変わる（${sh.changed} 画素）`, sh.changed);
      const sb = await diff(u, "u-vr", "u-vr-shadeback", i);
      ok(sb.changed <= 5, `u-vr-shade-back:${p}`, `${p}: 陰影を戻すと元の画素に戻る（変化 ${sb.changed} 画素）`, sb.changed);
      const th = await diff(u, "u-vr", "u-vr20", i);
      ok(th.changed >= 20, `u-vr-thick:${p}`, `${p}: 厚み 5→20 mm で画素が変わる（${th.changed} 画素）`, th.changed);
      const ps = await diff(u, "u-vr20", "u-vr20-soft", i);
      ok(ps.changed >= 20, `u-vr-preset:${p}`, `${p}: プリセット変更で画素が変わる（${ps.changed} 画素）`, ps.changed);
    }
    await u.getByTestId("mpr-slab-vr-preset").selectOption("CT-Bone");
    await u.waitForTimeout(1500);
    await snap(u, "u-vr20-bone");
    // 色と球の位置（厚み 20 mm の骨プリセット。球は中心面から 6 mm なので 5 mm の VR には入らない）
    for (let i = 0; i < 3; i++) {
      const p: Plane = PLANES[i];
      const vr = await diff(u, "u-off", "u-vr20-bone", i);
      ok(vr.newChroma >= 20, `u-vr-chroma:${p}`, `${p}: VR で有彩色の画素が出る（${vr.newChroma} 画素）`, vr.newChroma);
      const dm = await diff(u, "u-off", "u-mip20", i);
      const c = await findCenterSpheres(u, i, "u-off");
      if (dm.brightCx !== null && c.rect[0] >= 0) {
        const sphere = await lumAt(u, "u-vr20-bone", i, dm.brightCx, dm.brightCy ?? 0);
        const bg = await lumAt(u, "u-vr20-bone", i, c.rect[0] + 15, c.rect[1] + 15);
        ok(Math.abs(sphere - bg) >= 20, `u-vr-sphere:${p}`, `${p}: VR で明球の位置が背景と区別できる（球 ${sphere.toFixed(0)}・背景 ${bg.toFixed(0)}）`, { sphere, bg });
      } else ok(false, `u-vr-sphere:${p}`, `${p}: 明球の位置を MIP の差から得られた`, dm);
    }
    // W/L ロック（負例）: VR 中の右ドラッグで画素が変わらない
    const voiOf = async () => (await u.evaluate(`window.__graphyDebug?.getMprSlabStateForTest()`)) as { voiLower: number | null; voiUpper: number | null }[];
    const voiBefore = await voiOf();
    await drag();
    const voiAfter = await voiOf();
    ok(voiBefore.length === 3 && voiBefore.every((v, i) => v.voiLower !== null && v.voiLower === voiAfter[i].voiLower && v.voiUpper === voiAfter[i].voiUpper), "u-vr-voi-locked", "VR 中の右ドラッグで、3 面の窓（voiRange）が変わらない", { voiBefore, voiAfter });
    await snap(u, "u-vr20-wl");
    for (let i = 0; i < 3; i++) {
      const w = await meanAbs(u, "u-vr20-bone", "u-vr20-wl", i);
      ok(w < 0.05, `u-vr-wl-lock:${PLANES[i]}`, `${PLANES[i]}: VR 中の右ドラッグ（W/L）で画素が変わらない（輝度の平均変化 ${w.toFixed(3)}）`, w);
    }
    // スライス送り（VR 中も効く）: 軸位面でホイール
    await u.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let k = 0; k < 15; k++) await u.mouse.wheel(0, 100);
    await u.waitForTimeout(1500);
    await snap(u, "u-vr20-scroll");
    const sc = await diff(u, "u-vr20-wl", "u-vr20-scroll", 0);
    ok(sc.changed >= 20, "u-vr-scroll", `VR 中もホイールでスライスが送れる（軸位面の画素 ${sc.changed} 変化）`, sc.changed);
    for (let k = 0; k < 15; k++) await u.mouse.wheel(0, -100);
    await u.waitForTimeout(1500);
    // VR → MIP / OFF の戻し
    await uiSlab(u, "MIP", 10);
    await snap(u, "u-back-mip10");
    ok(!(await u.locator('select:has(option[value="default"])').first().isDisabled()), "u-wl-reenabled", "VR を抜けると W/L プリセットの select が有効に戻る", null);
    for (let i = 0; i < 3; i++) {
      const r = await diff(u, "u-mip10", "u-back-mip10", i);
      ok(r.changed <= 5, `u-vr-to-mip:${PLANES[i]}`, `${PLANES[i]}: VR→MIP で、VR の前の MIP と同じ画素（変化 ${r.changed} 画素）`, r.changed);
    }
    await uiSlab(u, "OFF");
    await snap(u, "u-back-off");
    for (let i = 0; i < 3; i++) {
      const r = await diff(u, "u-off", "u-back-off", i);
      ok(r.changed <= 5, `u-vr-to-off:${PLANES[i]}`, `${PLANES[i]}: VR→OFF で、VR の前の OFF と同じ画素（変化 ${r.changed} 画素）`, r.changed);
    }
    // W/L が VR を抜けた後に効く（正例）
    await drag();
    await snap(u, "u-off-wl");
    const pw = await meanAbs(u, "u-back-off", "u-off-wl", 0);
    ok(pw >= 0.5, "u-wl-works-after", `VR を抜けると右ドラッグの W/L が効く（軸位面の輝度の平均変化 ${pw.toFixed(2)}）`, pw);
    await u.close().catch(() => {});

    // ── CT 以外では VR が選べない
    console.log("\n[6] MR では VR が選べない");
    await resetDb(drv.ports.http);
    const mrDir = makePhantom("MR");
    const mrFiles = fs.readdirSync(mrDir).filter((f) => f.endsWith(".dcm")).sort().map((f) => path.join(mrDir, f));
    const imp2 = await importPaths(drv.ports.http, mrFiles);
    ok(imp2.imported === mrFiles.length && imp2.failed === 0, "mr-import", `MR ファントム ${mrFiles.length} 枚を取り込めた`, imp2);
    for (let n = 1; n <= 3; n++) {
      await mainPage.reload().catch(() => {});
      try { await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 40_000 }); break; } catch (e) { if (n === 3) throw e; }
    }
    await openFirstSeriesInViewer(mainPage, createStepRecorder());
    const mr = await openMpr(mainPage);
    const mrInfo = await mr.evaluate(`(function(){var o=document.querySelector('[data-testid="mpr-slab-vr-option"]');return o?{disabled:o.disabled,title:o.title}:null})()`);
    ok((mrInfo as { disabled?: boolean } | null)?.disabled === true, "mr-vr-disabled", "MR では VR の項目が無効", mrInfo);
    await mr.close().catch(() => {});
  } finally {
    await drv.stop().catch(() => {});
    fs.writeFileSync(path.join(OUT_DIR, NEG ? "results-neg.json" : "results.json"), JSON.stringify(items, null, 1));
  }
  const n = (s: string) => items.filter((i) => i.status === s).length;
  // dir 経路（修正前の挙動の再現）の失敗は「既知の不一致」。負例の実行では区別せず、すべて失敗として数える。
  const known = (x: Res) => !NEG && x.status === "失敗" && /^dir-|:dir$/.test(x.id);
  const failures = items.filter((x) => x.status === "失敗" && !known(x));
  const knownMis = items.filter(known);
  console.log(`\n合格 ${n("合格")} / 失敗 ${failures.length} / 未達 ${n("未達")} / 既知の不一致（dir＝修正前の挙動の再現） ${knownMis.length}`);
  for (const i of failures) console.log(`  失敗: ${i.label} — 実測 ${JSON.stringify(i.measured)}`);
  exitWithSummary({
    name: NEG ? "MprSlabNeg" : "MprSlab",
    passed: n("合格"),
    failures: failures.map((x) => x.id),
    info: knownMis.length,
    unreached: items.filter((x) => x.status === "未達").map((x) => x.id),
    neg: NEG,
  });
}

main().catch((e) => exitWithGeomError("MprSlab", e));

/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 2D ビューアのタイルを、画面に見えているとおりの 1 枚の画像にする（SC 保存用）。
// 画面の要素（重ねの canvas・SVG・四隅の文字・方位文字・スケールバー）の実際の位置・書体・色を読んで
// canvas に写す。Viewer2D 本体の描画ロジックを複製しない（複製するとずれる）。
import { drawAiStamp, isAiStampedTile } from "./aiStamp";
import { getEnabledElement, metaData } from "@cornerstonejs/core";

/** 画面の要素の種類。ダイアログのチェックに対応する（`always` は選ばせない）。 */
export type CaptureGroup = "always" | "roi" | "text" | "orient";

export interface CaptureOptions {
  roi: boolean;
  text: boolean;
  orient: boolean;
  colorbar: boolean;
}

export interface TileSnapshot {
  /** 画面にその種類の要素がある（無い種類は選べない）。 */
  available: CaptureOptions;
  /** 表示中の画像に描かれている ROI・計測の数。 */
  roiCount: number;
  /** 画像の上に別の描画（Fusion・プラグインの値マップなどの重ね合わせ）が出ている。原寸の画素はこの合成を含まない。 */
  overlay?: boolean;
  /** DICOM の PixelSpacing（[縦, 横] mm/画素）。書いてよいときだけ。 */
  pixelSpacing: [number, number] | null;
  /** 選択どおりの PNG（dataURL）。作れなければ null。 */
  render(opts: CaptureOptions): Promise<string | null>;
}

/** PixelSpacing を書いてよい検査種別。投影像・反射法・デジタル撮影の画素間隔は面の実寸ではない。 */
const SPACING_MODALITIES = new Set(["CT", "MR", "PT", "NM"]);
/** 縦横の実寸が同じとみなす相対差。これを超えたら（異方的）書かない。 */
const SPACING_TOLERANCE = 0.001;

/**
 * 保存画像の PixelSpacing（[縦, 横] mm/画素）。次のどれかを欠くと null。
 * 断層の種別・画像に向きと位置と画素間隔がある・縦横の実寸が 0.1% 以内で一致。
 * `worldPerCssPx*` は画面の横・縦 1 CSS px あたりの患者座標（mm）、`k` は 保存画素 / CSS px。
 */
export function screenCapturePixelSpacing(a: {
  modality?: string | null;
  hasGeometry: boolean;
  worldPerCssPxX: number;
  worldPerCssPxY: number;
  k: number;
}): [number, number] | null {
  if (!a.modality || !SPACING_MODALITIES.has(a.modality.toUpperCase()) || !a.hasGeometry) return null;
  const x = a.worldPerCssPxX / a.k;
  const y = a.worldPerCssPxY / a.k;
  if (![x, y].every((v) => Number.isFinite(v) && v > 0)) return null;
  if (Math.abs(x - y) / Math.max(x, y) > SPACING_TOLERANCE) return null;
  return [y, x];
}

// ── 要素の描き写し ──────────────────────────────────────────────

type Paint = (ctx: CanvasRenderingContext2D) => Promise<void>;
interface Layer { group: CaptureGroup; paint: Paint }

const px = (v: string): number => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : 0;
};

function isShown(el: Element): boolean {
  const cs = getComputedStyle(el);
  return cs.display !== "none" && cs.visibility !== "hidden";
}

/** `stop` までの祖先の opacity の積。 */
function effectiveOpacity(el: Element, stop: Element): number {
  let o = 1;
  for (let e: Element | null = el; e && e !== stop; e = e.parentElement) o *= parseFloat(getComputedStyle(e).opacity || "1");
  return o;
}

interface Box { x: number; y: number; w: number; h: number }
const boxOf = (r: DOMRect, origin: DOMRect): Box => ({ x: r.left - origin.left, y: r.top - origin.top, w: r.width, h: r.height });

/** 文字を 1 字ずつ、画面の実際の位置に描く（折り返し・字詰め・等幅数字もそのまま）。 */
function textOps(el: Element, origin: DOMRect, stop: Element): Paint[] {
  const ops: Paint[] = [];
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const text = n as Text;
    const parent = text.parentElement;
    if (!parent || !isShown(parent) || !text.data.trim()) continue;
    const cs = getComputedStyle(parent);
    const font = cs.font || `${cs.fontSize} sans-serif`;
    const color = cs.color;
    const alpha = effectiveOpacity(parent, stop);
    const shadow = cs.textShadow && cs.textShadow !== "none";
    const glyphs: { ch: string; b: Box }[] = [];
    const range = document.createRange();
    let off = 0;
    for (const ch of text.data) {
      range.setStart(text, off);
      range.setEnd(text, off + ch.length);
      off += ch.length;
      const r = range.getClientRects()[0];
      if (r && r.width > 0 && ch.trim()) glyphs.push({ ch, b: boxOf(r, origin) });
    }
    if (!glyphs.length) continue;
    ops.push(async (ctx) => {
      ctx.save();
      ctx.globalAlpha *= alpha;
      ctx.font = font;
      ctx.fillStyle = color;
      ctx.textBaseline = "middle";
      if (shadow) { ctx.shadowColor = "#000"; ctx.shadowBlur = 3; }
      for (const g of glyphs) ctx.fillText(g.ch, g.b.x, g.b.y + g.b.h / 2);
      ctx.restore();
    });
  }
  return ops;
}

/** 要素とその子孫の背景・罫線・文字（スケールバーの線や目盛りもここで描く）。 */
function paintTree(root: Element, origin: DOMRect, stop: Element): Paint[] {
  const ops: Paint[] = [];
  const els = [root, ...Array.from(root.querySelectorAll("*"))];
  for (const el of els) {
    if (!isShown(el) || el instanceof SVGElement) continue;
    const cs = getComputedStyle(el);
    const b = boxOf(el.getBoundingClientRect(), origin);
    const alpha = effectiveOpacity(el, stop);
    if (b.w > 0 && b.h > 0) {
      const bg = cs.backgroundColor;
      if (bg && bg !== "transparent" && !/rgba\([^)]*,\s*0\)$/.test(bg)) {
        ops.push(async (ctx) => { ctx.save(); ctx.globalAlpha *= alpha; ctx.fillStyle = bg; ctx.fillRect(b.x, b.y, b.w, b.h); ctx.restore(); });
      }
      const sides: [number, string, Box][] = [
        [px(cs.borderTopWidth), cs.borderTopColor, { x: b.x, y: b.y, w: b.w, h: px(cs.borderTopWidth) }],
        [px(cs.borderBottomWidth), cs.borderBottomColor, { x: b.x, y: b.y + b.h - px(cs.borderBottomWidth), w: b.w, h: px(cs.borderBottomWidth) }],
        [px(cs.borderLeftWidth), cs.borderLeftColor, { x: b.x, y: b.y, w: px(cs.borderLeftWidth), h: b.h }],
        [px(cs.borderRightWidth), cs.borderRightColor, { x: b.x + b.w - px(cs.borderRightWidth), y: b.y, w: px(cs.borderRightWidth), h: b.h }],
      ];
      for (const [w, color, r] of sides) {
        if (w > 0 && cs.borderStyle !== "none") ops.push(async (ctx) => { ctx.save(); ctx.globalAlpha *= alpha; ctx.fillStyle = color; ctx.fillRect(r.x, r.y, r.w, r.h); ctx.restore(); });
      }
    }
  }
  ops.push(...textOps(root, origin, stop));
  return ops;
}

/** 位置決めされた重ね（canvas・SVG）の配置。left/top・大きさ・CSS の transform（原点を含む）をそのまま使う。 */
function placement(el: Element, origin: DOMRect, parent: Element) {
  const cs = getComputedStyle(el);
  const [ox, oy] = cs.transformOrigin.split(" ").map(px);
  const pr = parent.getBoundingClientRect();
  return {
    left: pr.left - origin.left + px(cs.left),
    top: pr.top - origin.top + px(cs.top),
    w: px(cs.width),
    h: px(cs.height),
    m: new DOMMatrix(cs.transform === "none" ? undefined : cs.transform),
    ox: ox || 0,
    oy: oy || 0,
    opacity: parseFloat(cs.opacity || "1"),
    blend: cs.mixBlendMode,
    pixelated: cs.imageRendering === "pixelated" || cs.imageRendering === "crisp-edges",
  };
}

function withPlacement(p: ReturnType<typeof placement>, ctx: CanvasRenderingContext2D, draw: () => void): void {
  ctx.save();
  ctx.translate(p.left, p.top);
  ctx.translate(p.ox, p.oy);
  ctx.transform(p.m.a, p.m.b, p.m.c, p.m.d, p.m.e, p.m.f);
  ctx.translate(-p.ox, -p.oy);
  ctx.globalAlpha *= p.opacity;
  if (p.blend && p.blend !== "normal") ctx.globalCompositeOperation = p.blend as GlobalCompositeOperation;
  ctx.imageSmoothingEnabled = !p.pixelated;
  draw();
  ctx.restore();
}

function frozenCopy(src: HTMLCanvasElement): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = src.width;
  c.height = src.height;
  c.getContext("2d")?.drawImage(src, 0, 0);
  return c;
}

/** SVG を（その時点の中身で）画像にする準備。デコードは描くときに 1 度だけ。 */
function svgImage(svg: SVGSVGElement, w: number, h: number): () => Promise<HTMLImageElement | null> {
  const clone = svg.cloneNode(true) as SVGSVGElement;
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute("width", String(w));
  clone.setAttribute("height", String(h));
  if (!clone.getAttribute("viewBox")) clone.setAttribute("viewBox", `0 0 ${w} ${h}`);
  const href = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(clone))}`;
  let cached: Promise<HTMLImageElement | null> | null = null;
  return () => (cached ??= (async () => {
    const img = new Image();
    img.src = href;
    try { await img.decode(); return img; } catch { return null; }
  })());
}

function classifySvg(svg: Element): CaptureGroup {
  if (svg.getAttribute("data-testid") === "fusion-isoline-svg") return "always";
  const texts = Array.from(svg.querySelectorAll("text"));
  return texts.length > 0 && texts.every((t) => (t.textContent ?? "").trim().startsWith("#")) ? "roi" : "orient";
}

/**
 * タイルの現在の見えを撮る。canvas の写しと SVG・文字の読み取りは**この呼び出しの中で同期に**済ませる
 * （シネ再生中でも、プレビューと保存が同じ 1 枚になる）。
 * `host` は Cornerstone の描画先（`viewer2d-canvas-host`）。
 */
export function captureTileSnapshot(host: HTMLDivElement, opts: { modality?: string | null; roiCount: number }): TileSnapshot | null {
  const base = host.querySelector("canvas") as HTMLCanvasElement | null;
  const inner = host.parentElement;
  if (!base || !inner || !base.width || !base.height) return null;
  const origin = host.getBoundingClientRect();
  if (origin.width <= 0 || origin.height <= 0) return null;
  const k = base.width / origin.width;

  const layers: Layer[] = [];
  const baseCopy = frozenCopy(base);
  layers.push({ group: "always", paint: async (ctx) => { ctx.drawImage(baseCopy, 0, 0, origin.width, origin.height); } });

  // Cornerstone の注釈（ROI の線・計測の文字）。ホストの内側の SVG。
  const csSvg = host.querySelector(".svg-layer") as SVGSVGElement | null;
  if (csSvg) {
    const r = csSvg.getBoundingClientRect();
    const get = svgImage(csSvg, r.width, r.height);
    const b = boxOf(r, origin);
    layers.push({ group: "roi", paint: async (ctx) => { const img = await get(); if (img) ctx.drawImage(img, b.x, b.y, b.w, b.h); } });
  }

  // 画面の重ね。DOM の順＝重なりの順。
  const sel = ":scope > canvas, :scope > svg, [data-testid^='orientation-'], [data-testid='scale-bar'], [data-testid^='corner-text-'], [data-testid='roi-stats-corner'], [data-testid='plugin-overlay-label']";
  for (const el of Array.from(inner.querySelectorAll(sel))) {
    if (host.contains(el) || !isShown(el)) continue;
    const id = el.getAttribute("data-testid") ?? "";
    if (el instanceof HTMLCanvasElement) {
      const p = placement(el, origin, inner);
      const copy = frozenCopy(el);
      layers.push({ group: "always", paint: async (ctx) => withPlacement(p, ctx, () => ctx.drawImage(copy, 0, 0, p.w, p.h)) });
    } else if (el instanceof SVGSVGElement) {
      const p = placement(el, origin, inner);
      const get = svgImage(el, p.w, p.h);
      layers.push({ group: classifySvg(el), paint: async (ctx) => { const img = await get(); if (img) withPlacement(p, ctx, () => ctx.drawImage(img, 0, 0, p.w, p.h)); } });
    } else {
      const group: CaptureGroup = id.startsWith("corner-text-") ? "text" : id === "roi-stats-corner" ? "roi" : id === "plugin-overlay-label" ? "always" : "orient";
      const ops = paintTree(el, origin, inner);
      layers.push({ group, paint: async (ctx) => { for (const op of ops) await op(ctx); } });
    }
  }

  // カラーバー（画像の右の固定幅の列）。画面で出しているときだけ。
  let colorbar: { width: number; paint: Paint } | null = null;
  const column = inner.parentElement?.querySelector("[data-testid='scalebar']") as HTMLElement | null;
  if (column && isShown(column)) {
    const cr = column.getBoundingClientRect();
    const bar = column.querySelector("canvas") as HTMLCanvasElement | null;
    const barCopy = bar ? frozenCopy(bar) : null;
    const barBox = bar ? boxOf(bar.getBoundingClientRect(), origin) : null;
    const ops = paintTree(column, origin, column);
    colorbar = {
      width: cr.right - origin.left - origin.width,
      paint: async (ctx) => {
        ctx.save();
        ctx.fillStyle = "#000";
        ctx.fillRect(origin.width, 0, cr.right - origin.left - origin.width, origin.height);
        if (barCopy && barBox) { ctx.imageSmoothingEnabled = true; ctx.drawImage(barCopy, barBox.x, barBox.y, barBox.w, barBox.h); }
        ctx.restore();
        for (const op of ops) await op(ctx);
      },
    };
  }

  // PixelSpacing: 画面の横・縦 100 CSS px の患者座標の距離から。
  const vp = getEnabledElement(host)?.viewport as unknown as {
    getCurrentImageId?: () => string;
    canvasToWorld?: (p: [number, number]) => number[];
  } | undefined;
  let pixelSpacing: [number, number] | null = null;
  const imageId = vp?.getCurrentImageId?.();
  if (vp?.canvasToWorld && imageId) {
    const plane = metaData.get("imagePlaneModule", imageId) as {
      imageOrientationPatient?: ArrayLike<number>; imagePositionPatient?: ArrayLike<number>;
      rowPixelSpacing?: number; columnPixelSpacing?: number;
    } | undefined;
    const hasGeometry = !!plane && plane.imageOrientationPatient?.length === 6 && plane.imagePositionPatient?.length === 3
      && (plane.rowPixelSpacing ?? 0) > 0 && (plane.columnPixelSpacing ?? 0) > 0;
    const span = 100;
    const cx = host.clientWidth / 2;
    const cy = host.clientHeight / 2;
    const d = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    try {
      pixelSpacing = screenCapturePixelSpacing({
        modality: opts.modality,
        hasGeometry,
        worldPerCssPxX: d(vp.canvasToWorld([cx - span / 2, cy]), vp.canvasToWorld([cx + span / 2, cy])) / span,
        worldPerCssPxY: d(vp.canvasToWorld([cx, cy - span / 2]), vp.canvasToWorld([cx, cy + span / 2])) / span,
        k,
      });
    } catch { pixelSpacing = null; }
  }

  // AI が生成した画像の帯は、選んだ要素に依らず一番上に入れる（重ね合わせの有無の判定には数えない）
  const stamp = isAiStampedTile(host);
  const has = (g: CaptureGroup) => layers.some((l) => l.group === g);
  return {
    available: { roi: opts.roiCount > 0 && has("roi"), text: has("text"), orient: has("orient"), colorbar: !!colorbar },
    roiCount: opts.roiCount,
    overlay: layers.some((l) => l.group === "always" && l !== layers[0]),
    pixelSpacing,
    async render(o) {
      const extra = o.colorbar && colorbar ? colorbar.width : 0;
      const out = document.createElement("canvas");
      out.width = Math.round((origin.width + extra) * k);
      out.height = base.height;
      const ctx = out.getContext("2d");
      if (!ctx) return null;
      ctx.scale(k, k);
      for (const l of layers) {
        if (l.group === "roi" && !o.roi) continue;
        if (l.group === "text" && !o.text) continue;
        if (l.group === "orient" && !o.orient) continue;
        await l.paint(ctx);
      }
      if (extra && colorbar) await colorbar.paint(ctx);
      if (stamp) drawAiStamp(ctx, origin.width);
      return out.toDataURL("image/png");
    },
  };
}

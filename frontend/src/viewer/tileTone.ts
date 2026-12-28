/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 2D のタイル 1 枚の階調を、選択と画像（当てた表示状態があればその指定）どおりに保つ。
 *
 * <ul>
 *   <li>SIGMOID は描画部品の階調関数を使う。画像を替えると描画部品が画像の値へ戻すので、当て直す。</li>
 *   <li>VOI LUT は表を灰色の色関数にして当てる。表示中に窓を変えたら線形にする。</li>
 *   <li>線形で足りる画像には何もしない。</li>
 * </ul>
 */
import { utilities } from "@cornerstonejs/core";
import vtkColorTransferFunction from "@kitware/vtk.js/Rendering/Core/ColorTransferFunction";

import type { LookupTable } from "./lutTable";
import { convertRange, dicomTone, resolveTone, voiLutDomain, voiLutNodes, type Tone, type ToneChoice, type ToneFacts, type ToneRender } from "./toneCurve";
import { voiFunctionOf, type VoiFunction, type VoiRange } from "./voiFunction";

export interface ToneViewport {
  getProperties(): unknown;
  setProperties(p: Record<string, unknown>, suppressEvents?: boolean): void;
  setVOI?: (range: VoiRange, options?: Record<string, unknown>) => void;
  getDefaultActor?: () => unknown;
  render(): void;
}

export interface ToneImage extends ToneFacts {
  readonly lut: LookupTable | null;
}

/** 画像の指定の代わりに当てる階調（表示状態ファイル）。 */
export interface PresentedTone {
  /** 窓の指定があるか。あれば fn の式で出し、表は手で選べるだけ。無ければ表で出す。 */
  readonly hasWindow: boolean;
  readonly fn: VoiFunction;
  readonly lut: LookupTable | null;
}

export interface ToneState {
  readonly choice: ToneChoice;
  /** いま当たっている階調。 */
  readonly tone: Tone;
  /** 画像の指定による階調（選択欄の「DICOM の指定」の中身）。 */
  readonly dicom: Tone;
  readonly hasLut: boolean;
  readonly locked: boolean;
  /** 当たっている VOI LUT の表（W/L 調整のグラフ用）。 */
  readonly lut?: LookupTable | null;
}

export interface ToneSnapshot {
  readonly choice: ToneChoice;
  readonly tone: Tone;
  readonly presented: PresentedTone | null;
}

interface Props {
  voiRange?: VoiRange;
  VOILUTFunction?: unknown;
  colormap?: unknown;
  invert?: boolean;
}

export interface TileToneDeps {
  viewport: () => ToneViewport | null;
  /** 表示中の画像。読めなければ null。 */
  image: () => ToneImage | null;
  onChange: () => void;
  invertFunction?: (tf: unknown) => void;
  createFunction?: (nodes: number[]) => unknown;
}

function createGrayFunction(nodes: number[]): unknown {
  const cfun = vtkColorTransferFunction.newInstance();
  for (let i = 0; i < nodes.length; i += 4) cfun.addRGBPoint(nodes[i], nodes[i + 1], nodes[i + 2], nodes[i + 3]);
  return cfun;
}

const sameRange = (a: VoiRange, b: VoiRange) => Math.abs(a.lower - b.lower) <= 1e-9 && Math.abs(a.upper - b.upper) <= 1e-9;

export class TileTone {
  choice: ToneChoice = "dicom";
  /** いま当たっている階調。範囲の約束もこれに従う。 */
  private applied: Tone = "linear";
  private lutRange: VoiRange | null = null;
  private beforeLut: VoiRange | null = null;
  private busy = false;
  private presented: PresentedTone | null = null;

  constructor(private readonly deps: TileToneDeps) {}

  /** 表示中の画像の階調の事実。表示状態の指定があれば、画像の指定の代わりにする。 */
  private image(): ToneImage | null {
    const img = this.deps.image();
    const p = this.presented;
    if (!img || !p) return img;
    const lut = p.lut ?? img.lut;
    return { ...img, fn: p.hasWindow ? p.fn : img.fn, hasWindow: p.hasWindow, lut, hasLut: !!lut };
  }

  /** 表示状態の階調の指定を当てる（null で画像の指定に戻す）。選択は「DICOM の指定」になる。窓は呼び出し側が当てる。 */
  present(presented: PresentedTone | null): void {
    this.presented = presented;
    this.choice = "dicom";
    this.apply();
  }

  private props(vp: ToneViewport): Props {
    return (vp.getProperties() ?? {}) as Props;
  }

  get tone(): Tone {
    return this.applied;
  }

  state(): ToneState {
    const img = this.image();
    return {
      choice: this.choice,
      tone: this.applied,
      dicom: img ? dicomTone(img) : "linear",
      hasLut: !!img?.hasLut,
      locked: !!img?.locked,
      lut: this.applied === "voilut" ? img?.lut : null,
    };
  }

  /** 画素に焼き込むときの階調。線形なら null。 */
  render(): ToneRender | null {
    if (this.applied === "sigmoid") return { kind: "sigmoid" };
    const lut = this.applied === "voilut" ? this.image()?.lut : null;
    return lut ? { kind: "voilut", lut } : null;
  }

  /** 読み込み直しの後、いまの範囲がどちらの約束で当たっているかを引き取る。 */
  adopt(tone: Tone): void {
    this.applied = tone === "sigmoid" ? "sigmoid" : "linear";
    this.lutRange = null;
    this.beforeLut = null;
  }

  private guarded(fn: () => void): void {
    if (this.busy) return;
    this.busy = true;
    try {
      fn();
    } finally {
      this.busy = false;
    }
  }

  /** 色関数を線形に作り直し、LUT（色）と反転を当て直す。 */
  private linearAt(vp: ToneViewport, range: VoiRange): void {
    const before = this.props(vp);
    if (voiFunctionOf(before.VOILUTFunction) === "SIGMOID") vp.setProperties({ VOILUTFunction: "LINEAR" }, true);
    vp.setProperties({ voiRange: range }, true);
    vp.setVOI?.(range, { forceRecreateLUTFunction: true });
    if (before.colormap) {
      vp.setProperties({ colormap: before.colormap }, true);
      if (before.invert) (this.deps.invertFunction ?? ((tf) => utilities.invertRgbTransferFunction(tf as never)))(this.transferFunction(vp));
    }
  }

  private actorProperty(vp: ToneViewport): { getRGBTransferFunction(i: number): unknown; setRGBTransferFunction(i: number, f: unknown): void; setUseLookupTableScalarRange(v: boolean): void } | null {
    const entry = vp.getDefaultActor?.() as { actor?: { getProperty?: () => unknown } } | undefined;
    return (entry?.actor?.getProperty?.() as ReturnType<TileTone["actorProperty"]>) ?? null;
  }

  private transferFunction(vp: ToneViewport): unknown {
    return this.actorProperty(vp)?.getRGBTransferFunction(0);
  }

  /** 選択と画像の指定に合わせる。 */
  apply(): void {
    this.guarded(() => {
      const vp = this.deps.viewport();
      const img = this.image();
      if (!vp || !img) return;
      const props = this.props(vp);
      const range = props.voiRange;
      if (!range || !Number.isFinite(range.lower) || !Number.isFinite(range.upper)) return;
      const tone = resolveTone(this.choice, img);
      const viewportSigmoid = voiFunctionOf(props.VOILUTFunction) === "SIGMOID";
      // 線形で足りる画像には触らない。
      if (tone === "linear" && this.applied === "linear" && !viewportSigmoid) return;
      const current = this.applied === "voilut" ? (this.beforeLut ?? range) : range;
      const from: Tone = this.applied === "sigmoid" ? "sigmoid" : "linear";
      if (tone === "voilut" && img.lut) {
        if (this.applied !== "voilut") this.beforeLut = convertRange(range, from, "linear");
        const domain = voiLutDomain(img.lut);
        this.lutRange = domain;
        this.applied = "voilut";
        this.linearAt(vp, domain);
        const prop = this.actorProperty(vp);
        if (prop) {
          const cfun = (this.deps.createFunction ?? createGrayFunction)(voiLutNodes(img.lut));
          if (this.props(vp).invert) (this.deps.invertFunction ?? ((tf) => utilities.invertRgbTransferFunction(tf as never)))(cfun);
          prop.setRGBTransferFunction(0, cfun);
          prop.setUseLookupTableScalarRange(true);
        }
      } else if (tone === "sigmoid") {
        const next = convertRange(current, from, "sigmoid");
        this.applied = "sigmoid";
        vp.setProperties({ VOILUTFunction: "SIGMOID", voiRange: next }, true);
        vp.setVOI?.(next, { forceRecreateLUTFunction: true });
      } else {
        const next = convertRange(current, from, "linear");
        this.applied = "linear";
        this.linearAt(vp, next);
      }
      vp.render();
    });
    this.deps.onChange();
  }

  /** 窓が変わった知らせ。表の表示中に変えられたら、その窓で線形にする。 */
  onVoiModified(): void {
    if (this.busy || this.applied !== "voilut") return;
    const vp = this.deps.viewport();
    const range = vp ? this.props(vp).voiRange : undefined;
    if (!vp || !range || !this.lutRange || sameRange(range, this.lutRange)) return;
    this.leaveLut(range);
  }

  /** 表の表示をやめて線形にする（窓を操作する前に呼ぶ）。 */
  leaveLut(range?: VoiRange): void {
    if (this.applied !== "voilut") return;
    this.choice = "linear";
    this.guarded(() => {
      const vp = this.deps.viewport();
      if (!vp) return;
      const next = range ?? this.beforeLut ?? this.props(vp).voiRange;
      this.applied = "linear";
      if (next) this.linearAt(vp, next);
      vp.render();
    });
    this.deps.onChange();
  }

  setChoice(choice: ToneChoice): void {
    this.choice = choice;
    this.apply();
  }

  snapshot(): ToneSnapshot {
    return { choice: this.choice, tone: this.applied, presented: this.presented };
  }

  /** 控えた状態に戻す。`range` は控えたときの範囲。 */
  restore(s: ToneSnapshot, range: VoiRange): void {
    this.choice = s.choice;
    this.presented = s.presented;
    this.guarded(() => {
      const vp = this.deps.viewport();
      if (!vp) return;
      if (this.applied === "voilut") this.linearAt(vp, range);
      else vp.setProperties({ voiRange: range }, true);
      this.adopt(s.tone);
    });
    this.apply();
  }
}

const listeners = new Set<() => void>();

/** どれかのタイルの階調が変わった知らせ（W/L 調整の表示の更新用）。 */
export function subscribeTone(fn: () => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

export function notifyTone(): void {
  listeners.forEach((l) => l());
}

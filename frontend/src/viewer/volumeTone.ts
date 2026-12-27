/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * ボリュームのビューポート（MPR の 3 面）に SIGMOID・VOI LUT を当てる。
 *
 * <p>描画部品のボリューム側の SIGMOID は、色関数から窓を逆算するときに整数へ丸めるので使わない。
 * ビューポートの `setVOI`・`getProperties` を差し替え、窓が変わるたびに色関数を作り直して、範囲はここで持つ。
 * VOI LUT の表示中に窓が変わったら、差し替えを外して線形に戻す。
 */
import { Enums, triggerEvent, utilities } from "@cornerstonejs/core";
import vtkColorTransferFunction from "@kitware/vtk.js/Rendering/Core/ColorTransferFunction";

import type { LookupTable } from "./lutTable";
import { voiLutDomain, voiLutNodes } from "./toneCurve";
import type { VoiRange } from "./voiFunction";

export type VolumeTone = { readonly kind: "sigmoid" } | { readonly kind: "voilut"; readonly lut: LookupTable };

/* eslint-disable @typescript-eslint/no-explicit-any */
interface Installed {
  tone: VolumeTone;
  range: VoiRange | null;
  getProperties: any;
  getDetail: any;
}

const installed = new WeakMap<object, Installed>();

/** 当たっている階調。線形なら null。 */
export function volumeToneOf(vp: object): VolumeTone["kind"] | null {
  return installed.get(vp)?.tone.kind ?? null;
}

function colorFunction(tone: VolumeTone, range: VoiRange): any {
  if (tone.kind === "sigmoid") return utilities.createSigmoidRGBTransferFunction(range as any);
  const cfun = vtkColorTransferFunction.newInstance();
  const nodes = voiLutNodes(tone.lut);
  for (let i = 0; i < nodes.length; i += 4) cfun.addRGBPoint(nodes[i], nodes[i + 1], nodes[i + 2], nodes[i + 3]);
  return cfun;
}

const sameRange = (a: VoiRange, b: VoiRange) => Math.abs(a.lower - b.lower) <= 1e-9 && Math.abs(a.upper - b.upper) <= 1e-9;

function uninstall(vp: any): void {
  const s = installed.get(vp);
  if (!s) return;
  installed.delete(vp);
  delete vp.setVOI; // 元はプロトタイプのメソッド
  vp.getProperties = s.getProperties;
  delete vp.getVOIModifiedEventDetail;
  if (s.getDetail) vp.getVOIModifiedEventDetail = s.getDetail;
}

function setColorFunction(vp: any, cfun: unknown): void {
  vp.getDefaultActor()?.actor?.getProperty()?.setRGBTransferFunction(0, cfun);
}

/** 階調を当てる（null で線形に戻す）。窓はこの後の `setProperties({ voiRange })` で当てる。 */
export function setVolumeTone(viewport: object, tone: VolumeTone | null): void {
  const vp = viewport as any;
  const before = installed.get(vp);
  if (!tone) {
    if (!before) return;
    const range = before.range;
    uninstall(vp);
    if (range) {
      const cfun = utilities.createLinearRGBTransferFunction(range as any);
      if (vp.viewportProperties?.invert) utilities.invertRgbTransferFunction(cfun as never);
      setColorFunction(vp, cfun);
    }
    return;
  }
  if (before) {
    before.tone = tone;
    return;
  }
  const state: Installed = {
    tone,
    range: null,
    getProperties: vp.getProperties,
    getDetail: Object.prototype.hasOwnProperty.call(vp, "getVOIModifiedEventDetail") ? vp.getVOIModifiedEventDetail : null,
  };
  installed.set(vp, state);
  const detail = () => ({ viewportId: vp.id, volumeId: vp.getVolumeId?.(), range: state.range, invert: vp.viewportProperties?.invert });
  vp.getVOIModifiedEventDetail = detail;
  vp.getProperties = (volumeId?: string) => {
    const p = state.getProperties.call(vp, volumeId) ?? {};
    return {
      ...p,
      voiRange: state.range ?? p.voiRange,
      // 範囲 ⇄ 窓の約束（W/L のドラッグ・同期・表示が使う）。表は線形の約束。
      VOILUTFunction: state.tone.kind === "sigmoid" ? Enums.VOILUTFunctionType.SAMPLED_SIGMOID : p.VOILUTFunction,
    };
  };
  vp.setVOI = (range: VoiRange, volumeId?: string, suppressEvents = false) => {
    if (!range) return;
    if (state.tone.kind === "voilut" && !sameRange(range, voiLutDomain(state.tone.lut))) {
      // 表の表示中に窓が変わった。線形にしてから当てる。
      state.range = range;
      setVolumeTone(vp, null);
      vp.setVOI(range, volumeId, suppressEvents);
      return;
    }
    const cfun = colorFunction(state.tone, range);
    if (vp.viewportProperties?.invert) utilities.invertRgbTransferFunction(cfun as never);
    setColorFunction(vp, cfun);
    state.range = range;
    vp.viewportProperties.voiRange = range;
    if (!suppressEvents) triggerEvent(vp.element, Enums.Events.VOI_MODIFIED, detail());
  };
}

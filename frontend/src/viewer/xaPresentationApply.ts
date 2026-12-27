/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * GSPS（表示状態）を「今開いている画像へ何をどう当てるか」に翻訳する純ロジック。
 * 設計 `fw/angio-design.md` §14.1（A10 の読み込み側）。
 *
 * <h3>🚨 当てられないものを黙って捨てない</h3>
 * 読み込みの価値は**他社が書いた GSPS を適用できること**にあるが、他社のものには
 * こちらが解釈しない項目が普通に入っている。適用結果を「効いたもの」と「効かなかったもの」に
 * 分けて返し、UI が後者を必ず出す。**「適用しました」とだけ出すのが一番悪い**
 * （利用者は元と違う絵を、元どおりだと思って読む）。
 *
 * <h3>🔴 フレーム番号は 1 origin</h3>
 * DICOM の Referenced/Mask Frame Numbers は 1 origin、内部のフレーム添字は 0 origin。
 * ここで一度だけ変換する（呼び出し側でもう一度足さない）。
 */

import type { XaPresentationState } from "../api";
import { parseLut, type LookupTable } from "./lutTable";
import { voiFunctionOf, type VoiFunction } from "./voiFunction";

/** 当てられなかった理由（i18n キーの語尾に使う）。 */
export type UnappliedReason =
  | "voiLutData"
  | "presentationLutSequence"
  | "displayShutter"
  | "modalityLut"
  | "notXaGsps"
  | "multipleReferencedImages"
  | "multipleVoiItems"
  | "graphicUnits"
  | "graphics"
  | "maskNotApplicable"
  | "toneDsa"
  | "toneColor";

/** 表示状態が指定する階調。窓と表の両方があるときは、画像と同じく窓が既定。 */
export interface PresentationVoi {
  window: { center: number; width: number } | null;
  fn: VoiFunction;
  lut: LookupTable | null;
}

/** 当てる先のタイルの事情。 */
export interface PresentationTileFacts {
  /** 表の入力（画像の値）が負になりうるか。表示状態の VR が implicit のときだけ使う。 */
  signedInput: boolean;
  /** 階調が線形に固定されている理由。 */
  toneLock: "dsa" | "color" | null;
}

/** タイルに当てる表示の指定。 */
export interface PresentationDisplay {
  voi: PresentationVoi | null;
  invert: boolean;
  rotation: number;
  flipHorizontal: boolean;
}

export interface PresentationPlan {
  /** この GSPS が今の画像を参照しているか。false なら適用してはいけない。 */
  matchesImage: boolean;
  /** 参照フレーム（**0 origin**）。空なら全フレーム。 */
  frameIndices: number[];
  voi: PresentationVoi | null;
  invert: boolean;
  rotation: number;
  flipHorizontal: boolean;
  /** DSA。`maskFrameIndices` は **0 origin**、`dx` は横・`dy` は縦（DICOM の [row, column] から入れ替え済み）。 */
  dsa: { maskFrameIndices: number[]; dx: number; dy: number } | null;
  /** 空間校正 [mm/px]。行と列が違う値なら**当てない**（本アプリは等方の 1 値しか持たない）。 */
  mmPerPx: number | null;
  /** 当てられなかったもの。**UI に必ず出す**。 */
  unapplied: UnappliedReason[];
}

/**
 * @param state    backend が読んだ GSPS
 * @param sopUid   いま開いているインスタンスの SOP Instance UID
 * @param frameCnt いま開いている画像のフレーム数（マスク指定が範囲外なら当てない）
 * @param tile     当てる先のタイルの事情
 */
export function planPresentation(
  state: XaPresentationState,
  sopUid: string,
  frameCnt: number,
  tile: PresentationTileFacts = { signedInput: false, toneLock: null },
): PresentationPlan {
  const ref = state.referencedImages.find((r) => r.sopInstanceUid === sopUid);
  const unapplied: UnappliedReason[] = [];
  for (const w of state.warnings) {
    // backend は "graphicUnits:DISPLAY" のように値付きで返す。UI では種別だけ出す。
    const key = w.split(":")[0] as UnappliedReason;
    if (!unapplied.includes(key)) unapplied.push(key);
  }
  if (state.polylines.length > 0 || state.texts.length > 0) {
    // 図形は「読めた」が、当てる先（計測レイヤ）はまだ無い。読めたのに出ないことを言う。
    unapplied.push("graphics");
  }

  if (!ref) {
    return {
      matchesImage: false,
      frameIndices: [],
      voi: null,
      invert: false,
      rotation: 0,
      flipHorizontal: false,
      dsa: null,
      mmPerPx: null,
      unapplied,
    };
  }

  const frameIndices = ref.frameNumbers.filter((n) => n >= 1 && n <= frameCnt).map((n) => n - 1);

  let dsa: PresentationPlan["dsa"] = null;
  if (state.mask) {
    const maskFrameIndices = state.mask.maskFrameNumbers
      .filter((n) => n >= 1 && n <= frameCnt)
      .map((n) => n - 1);
    if (maskFrameIndices.length === 0) {
      // 🚨 範囲外のマスク指定を 0 番フレームへ丸めない（別の絵になる）。
      unapplied.push("maskNotApplicable");
    } else {
      dsa = {
        maskFrameIndices,
        // DICOM の MaskSubPixelShift は [row, column]。内部は {dx=横, dy=縦}。
        dx: state.mask.subPixelShiftCol,
        dy: state.mask.subPixelShiftRow,
      };
    }
  }

  // 本アプリの XA 校正は等方の 1 値（mm/px）しか持たない。行と列が違うなら当てられない。
  let mmPerPx: number | null = null;
  if (state.calibration) {
    const { mmPerPxRow, mmPerPxCol } = state.calibration;
    mmPerPx = Math.abs(mmPerPxRow - mmPerPxCol) < 1e-6 ? mmPerPxRow : null;
  }

  let voi: PresentationVoi | null = null;
  if (state.voi) {
    const { windowCenter: center, windowWidth: width, lut: raw } = state.voi;
    const window = center != null && width != null && width > 0 ? { center, width } : null;
    let lut: LookupTable | null = null;
    if (raw) {
      const parsed = parseLut(raw.descriptor, base64Bytes(raw.data), raw.signed ?? tile.signedInput);
      if (parsed.ok) lut = parsed.lut;
      else if (!unapplied.includes("voiLutData")) unapplied.push("voiLutData");
    }
    if (window || lut) voi = { window, fn: voiFunctionOf(state.voi.function), lut };
  }
  // DSA の表示（この指定で DSA になる場合を含む）とカラーの表示では、階調は線形のまま。
  const lock = dsa ? "dsa" : tile.toneLock;
  if (lock && voi && (voi.window ? voi.fn === "SIGMOID" : voi.lut !== null)) {
    unapplied.push(lock === "dsa" ? "toneDsa" : "toneColor");
  }

  return {
    matchesImage: true,
    frameIndices,
    voi,
    invert: state.invert,
    rotation: state.rotation,
    flipHorizontal: state.flipHorizontal,
    dsa,
    mmPerPx,
    unapplied,
  };
}

/**
 * GSPS の向き（時計回りに回してから左右反転。PS3.3 C.10.6）を、描画部品の回転角にする。
 * 描画部品は画像を左右反転してから回すので、反転があるときは角度の向きが逆になる。
 */
export function viewportRotation(rotation: number, flipHorizontal: boolean): number {
  return flipHorizontal ? (360 - rotation) % 360 : rotation;
}

/** 「何を当てたか」を人に見せる並び（i18n キーの語尾）。 */
export function appliedItems(plan: PresentationPlan): string[] {
  const out: string[] = [];
  // 表だけの指定は、階調が固定されているあいだは当たらない。
  const toneOnly = plan.voi && !plan.voi.window;
  if (plan.voi && !(toneOnly && plan.unapplied.some((r) => r === "toneDsa" || r === "toneColor"))) out.push("voi");
  if (plan.invert) out.push("invert");
  if (plan.rotation !== 0 || plan.flipHorizontal) out.push("orientation");
  if (plan.dsa) out.push("dsa");
  if (plan.mmPerPx != null) out.push("calibration");
  return out;
}

function base64Bytes(text: string): Uint8Array {
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

import type { Plugin } from "vite";

/**
 * cornerstone の dicom-image-loader（3.33.5）の preScale が、小数を含む値を整数型の配列に入れて切り捨てる問題の修正。
 *
 * 切り捨ては**2 か所**で起きる。どちらも「スケール後の最小値と最大値だけ」が整数かで配列の型を選ぶ
 * （`getPixelDataTypeFromMinMax`）ため、最小・最大がたまたま整数だと、間の値が 694.5 のようでも Uint16Array になり
 * 694 に切り捨てられる（RescaleSlope 0.5 の PET で再現。ビューアの読み値・ROI 統計・リサンプル・Fusion のすべてに効く）。
 *
 * 1. `decodeImageFrameWorker.js`（ワーカー）の `_handlePreScaleSetup`: スケール前に型を決める。
 *    修正: スケールの係数（rescaleSlope / rescaleIntercept / suvbw / doseGridScaling）に小数が 1 つでもあれば Float32Array。
 *    **入力の画素がすでに Float32Array のとき**（Float Pixel Data の Parametric Map など。係数は slope 1・intercept 0 の整数）も
 *    Float32Array（最小・最大が整数だと、間の小数が Uint8/Uint16 へのコピーで切り捨てられる。例: 0〜1 の確率マップが 2 値になる）。
 * 2. `imageLoader/setPixelDataType.js`（メインスレッド、`createImage` がデコード後に呼ぶ）: 最小・最大から型を決め直し、
 *    ワーカーが返した Float32Array を `new Uint16Array(float32)` で**もう一度**切り捨てる。
 *    修正: すでに Float32Array なら作り直さない。
 *
 * 係数がすべて整数（CT の slope 1・intercept −1024 など）なら従来どおり（Int16 などのまま）。
 *
 * 別に、`_calculateScaledMinMax` が格納値の最小・最大をそのままの順で変換するため、**負の slope では min > max** になり、
 * 型の選び方が狂って画素が回り込む（slope −1 の 1000 が 232 になる）問題も直す（順を並べ直す）。
 *
 * 置換対象がちょうど 1 か所見つからなければ**ビルドを落とす**（cornerstone の版が変わって、黙って効かなくなるのを防ぐ）。
 * 版を上げるときは、upstream で直っていないか確かめ、直っていればこのプラグインごと外す。
 */
interface Patch {
  readonly name: string;
  readonly file: RegExp;
  readonly target: string;
  readonly replacement: string;
}

const WORKER_TARGET = "    return _getDefaultPixelDataArray(scaledValues.min, scaledValues.max, imageFrame);";
const MINMAX_TARGET = "function _calculateScaledMinMax(minValue, maxValue, scalingParameters) {";
const SET_TYPE_TARGET = "function setPixelDataType(imageFrame) {";

export const PATCHES: readonly Patch[] = [
  {
    name: "decodeImageFrameWorker.js",
    file: /@cornerstonejs[\\/]dicom-image-loader[\\/]dist[\\/]esm[\\/]decodeImageFrameWorker\.js$/,
    target: WORKER_TARGET,
    replacement: `    // GRAPHY patch (vite.cornerstonePreScaleFix.ts): 係数に小数がある、または入力がすでに float なら、最小・最大が整数でも Float32Array にする。
    const hasFloatScaling = Object.values(scalingParameters).some((v) => typeof v === 'number' && !Number.isInteger(v));
    if (hasFloatScaling || imageFrame.pixelData instanceof Float32Array) {
        const floatArray = new Float32Array(imageFrame.pixelData.length);
        floatArray.set(imageFrame.pixelData, 0);
        return floatArray;
    }
${WORKER_TARGET}`,
  },
  {
    name: "decodeImageFrameWorker.js（最小・最大の順）",
    file: /@cornerstonejs[\\/]dicom-image-loader[\\/]dist[\\/]esm[\\/]decodeImageFrameWorker\.js$/,
    target: MINMAX_TARGET,
    replacement: `function _calculateScaledMinMax(minValue, maxValue, scalingParameters) {
    // GRAPHY patch (vite.cornerstonePreScaleFix.ts): 負の slope では最小と最大が入れ替わるので、並べ直す。
    // 入れ替わったままだと、値が収まらない型（Uint8Array など）が選ばれて画素が回り込む。
    const scaled = _graphyScaledEnds(minValue, maxValue, scalingParameters);
    return scaled.min > scaled.max ? { min: scaled.max, max: scaled.min } : scaled;
}
function _graphyScaledEnds(minValue, maxValue, scalingParameters) {`,
  },
  {
    name: "setPixelDataType.js",
    file: /@cornerstonejs[\\/]dicom-image-loader[\\/]dist[\\/]esm[\\/]imageLoader[\\/]setPixelDataType\.js$/,
    target: SET_TYPE_TARGET,
    replacement: `${SET_TYPE_TARGET}
    // GRAPHY patch (vite.cornerstonePreScaleFix.ts): ワーカーが小数を保つために返した Float32Array を、整数型へ作り直して切り捨てない。
    if (imageFrame.pixelData instanceof Float32Array) {
        return;
    }`,
  },
];

/** 1 つのファイルのソースへ修正を当てる。対象がちょうど 1 か所でなければ throw。 */
export function applyPatch(patch: Patch, code: string): string {
  const n = code.split(patch.target).length - 1;
  if (n !== 1) {
    throw new Error(
      `cornerstonePreScaleFix: ${patch.name} の置換対象が ${n} 個です（1 個のはず）。` +
        "dicom-image-loader の版が変わった可能性があります。upstream で直っていないか確かめ、" +
        "直っていれば vite.cornerstonePreScaleFix.ts を外し、そうでなければ置換対象を合わせてください。",
    );
  }
  return code.replace(patch.target, () => patch.replacement);
}

/** ワーカー（`decodeImageFrameWorker.js`）のソースへ、小数を保つ修正を当てる。 */
export function applyPreScaleFloatFix(code: string): string {
  return applyPatch(PATCHES[0], code);
}

/** ワーカーのソースへ、スケール後の最小・最大を並べ直す修正を当てる。 */
export function applyScaledMinMaxFix(code: string): string {
  return applyPatch(PATCHES[1], code);
}

/** `setPixelDataType.js` のソースへ修正を当てる。 */
export function applySetPixelDataTypeFix(code: string): string {
  return applyPatch(PATCHES[2], code);
}

export function cornerstonePreScaleFix(): Plugin {
  return {
    name: "graphy-cs-prescale-float-fix",
    // enforce: pre … 他のプラグイン（esbuild など）が書き換える前の原文に当てる。
    enforce: "pre",
    transform(code, id) {
      const clean = id.split("?")[0];
      const patches = PATCHES.filter((p) => p.file.test(clean));
      return patches.length ? { code: patches.reduce((c, p) => applyPatch(p, c), code), map: null } : null;
    },
  };
}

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
 * 同じ仕組みで、画素の**符号**の読み方も直す（符号はデータセットの Pixel Representation が決める）。
 *
 * - 非圧縮と RLE の 8 bit は、Pixel Representation が 1 でも Uint8Array で返り、−1 が 255 になる。
 *   符号拡張の結果を同じ配列へ書き戻すので、後段の `postProcessDecodedPixels` でも直らない。
 * - JPEG 2000 / HTJ2K は、圧縮データ内の符号の印（SIZ）で型が決まる。データセットと食い違うと −2000 が 63536 になる。
 *   → 復号の直後に、同じバッファを Pixel Representation の型で読み替える（1 標本／画素のときだけ）。
 * - 8 bit 以下で符号付きの印が付いた JPEG 2000 / HTJ2K は、復号部品が負の値を 0 に切り上げて返すので、読み替えでは戻らない。
 *   符号なしの標本には復号の最後に 2^(精度−1) が足される（符号付きには足されない）ことを使い、印を外した写しを
 *   復号してから、足された分を引く。
 *
 * - JPEG Lossless の 8 bit 以下は、復号部品が 1 標本を 1 バイトで返すのに、符号付きだと Int16Array で読まれ、
 *   2 画素が 1 つの値になる（画素数が奇数なら例外になる）。→ `decodeJPEGLossless.js` で Int8Array で読む。
 *   BitsStored が 8 未満の符号拡張は、後段の `postProcessDecodedPixels` がこの配列の中で行う。
 *
 * JPEG（非可逆）と JPEG-LS は、ここでは何もしない。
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
const HELPERS_TARGET = "function _isRequiredScaling(scalingParameters) {";
const BEFORE_DECODE_TARGET = "    let decodePromise = null;";
const AFTER_DECODE_TARGET = "    const decodedFrame = await decodePromise;";
const JPEG_LOSSLESS_TARGET = "    imageFrame.pixelData = new Int16Array(decompressedData.buffer);";
const WORKER_FILE = /@cornerstonejs[\\/]dicom-image-loader[\\/]dist[\\/]esm[\\/]decodeImageFrameWorker\.js$/;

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
  {
    name: "decodeImageFrameWorker.js（画素の符号の関数）",
    file: WORKER_FILE,
    target: HELPERS_TARGET,
    replacement: `// GRAPHY patch (vite.cornerstonePreScaleFix.ts): 画素の符号。
// 8 bit 以下で符号付きの印が付いた JPEG 2000 / HTJ2K なら、印を外した写しと、復号後に引く値を返す。それ以外は null。
function _graphyUnsignedCodestream(imageFrame, transferSyntax, pixelData) {
    if (imageFrame.samplesPerPixel !== 1 || !/^(1\\.2|3\\.2)\\.840\\.10008\\.1\\.2\\.4\\.(9[016]|20[123])$/.test(transferSyntax)) {
        return null;
    }
    // SOC + SIZ のマーカ。Ssiz（最上位ビットが符号、残りが精度 − 1）はマーカの先頭から 42 バイト目。
    for (let i = 0; i + 42 < pixelData.length; i++) {
        if (pixelData[i] === 0xff && pixelData[i + 1] === 0x4f && pixelData[i + 2] === 0xff && pixelData[i + 3] === 0x51) {
            const ssiz = pixelData[i + 42];
            const precision = (ssiz & 0x7f) + 1;
            if (!(ssiz & 0x80) || precision > 8) {
                return null;
            }
            const data = new Uint8Array(pixelData);
            data[i + 42] = ssiz & 0x7f;
            return { data, dcShift: 1 << (precision - 1) };
        }
    }
    return null;
}
// 復号の結果を、データセットの Pixel Representation の符号の型で読み替える。
function _graphyPixelRepresentation(frame, transferSyntax, dcShift) {
    let data = frame.pixelData;
    const pr = frame.pixelRepresentation;
    if (!data || frame.samplesPerPixel !== 1 || (pr !== 0 && pr !== 1) ||
        !/^(1\\.2|3\\.2)\\.840\\.10008\\.1\\.2(|\\.1|\\.2|\\.1\\.99|\\.5|\\.4\\.(9[016]|20[123]))$/.test(transferSyntax)) {
        return;
    }
    if (dcShift) {
        data = Int8Array.from(data, (v) => v - dcShift);
        frame.pixelData = data;
    }
    const View = pr === 1
        ? (data instanceof Uint8Array ? Int8Array : data instanceof Uint16Array ? Int16Array : null)
        : (data instanceof Int8Array ? Uint8Array : data instanceof Int16Array ? Uint16Array : null);
    if (View) {
        frame.pixelData = new View(data.buffer, data.byteOffset, data.length);
    }
}
${HELPERS_TARGET}`,
  },
  {
    name: "decodeImageFrameWorker.js（復号の前）",
    file: WORKER_FILE,
    target: BEFORE_DECODE_TARGET,
    replacement: `    // GRAPHY patch (vite.cornerstonePreScaleFix.ts): 画素の符号。
    const graphySigned = _graphyUnsignedCodestream(imageFrame, transferSyntax, pixelData);
    if (graphySigned) {
        pixelData = graphySigned.data;
    }
${BEFORE_DECODE_TARGET}`,
  },
  {
    name: "decodeImageFrameWorker.js（復号の後）",
    file: WORKER_FILE,
    target: AFTER_DECODE_TARGET,
    replacement: `${AFTER_DECODE_TARGET}
    // GRAPHY patch (vite.cornerstonePreScaleFix.ts): 画素の符号。
    _graphyPixelRepresentation(decodedFrame, transferSyntax, graphySigned?.dcShift);`,
  },
  {
    name: "decodeJPEGLossless.js",
    file: /@cornerstonejs[\\/]dicom-image-loader[\\/]dist[\\/]esm[\\/]shared[\\/]decoders[\\/]decodeJPEGLossless\.js$/,
    target: JPEG_LOSSLESS_TARGET,
    replacement: `    // GRAPHY patch (vite.cornerstonePreScaleFix.ts): 8 bit 以下は 1 標本 1 バイトで返るので、Int8Array で読む。
    imageFrame.pixelData = imageFrame.bitsAllocated <= 8
        ? new Int8Array(decompressedData.buffer)
        : new Int16Array(decompressedData.buffer);`,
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

/** ワーカーのソースへ、画素の符号の読み方の修正（関数・復号の前・復号の後）を当てる。 */
export function applyPixelRepresentationFix(code: string): string {
  return PATCHES.slice(3, 6).reduce((c, p) => applyPatch(p, c), code);
}

/** `decodeJPEGLossless.js` のソースへ、符号付き 8 bit を 1 バイトずつ読む修正を当てる。 */
export function applyJpegLosslessSignedFix(code: string): string {
  return applyPatch(PATCHES[6], code);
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

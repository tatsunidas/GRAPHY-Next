import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";
import { applyPatch } from "./vite.cornerstonePreScaleFix";

/**
 * cornerstone の dicom-image-loader（3.33.5）の色の変換の修正。当てる先はすべてメインスレッドのファイル。
 *
 * 1. `isColorConversionRequired.js`: 4:2:0 と 4:2:2 の大きさの式が入れ替わっていて、非圧縮の `YBR_FULL_422`
 *    （1 画素 2 バイト）が RGB に変換されず、生のバイトを 3 成分の画像として描く。
 * 2. `getImagePixelModule.js`: PALETTE COLOR の表の 1 エントリの幅の見分け。上流は「長さがエントリ数と同じなら
 *    8 bit」だけなので、(a) エントリ数が奇数の 8 bit 詰め（偶数への詰めがある）を 16 bit と読み、
 *    (b) 16 bit の枠に 8 bit の値を入れた表は 8 bit 右シフトされて全部 0 になる。
 * 3. `getPixelData.js` と `createImage.js`: 正しく色に直せないもの（長さが合わない・扱わない形式・表が足りない）は、
 *    画素を出さずに読み込みを失敗させ、理由を画面へ渡す（`src/viewer/colorPixelGate.ts`）。
 *
 * 置換対象がちょうど 1 か所でなければビルドを落とす（`vite.cornerstonePreScaleFix.ts` と同じ）。
 */
const GATE = fileURLToPath(new URL("./src/viewer/colorPixelGate.ts", import.meta.url)).replace(/\\/g, "/");
const LOADER = "@cornerstonejs[\\\\/]dicom-image-loader[\\\\/]dist[\\\\/]esm[\\\\/]imageLoader[\\\\/]";
const file = (name: string) => new RegExp(`${LOADER}${name}$`);
const importGate = (names: string) => `// GRAPHY patch (vite.cornerstoneColorFix.ts)\nimport { ${names} } from ${JSON.stringify(GATE)};\n`;

const CONVERT_TARGET = "    if (photometricInterpretation.endsWith('420')) {";
const DESCRIPTOR_TARGET = "    if (imagePixelModule.redPaletteColorLookupTableDescriptor[0] === 0) {";
const WIDTH_TARGET = "    const lutBitsAllocated = lutData.length === numLutEntries ? 8 : 16;";
const DATA_TARGET = "    imagePixelModule.bluePaletteColorLookupTableData = getLutData(dataSet, 'x00281203', imagePixelModule.bluePaletteColorLookupTableDescriptor);";
const LUT_HEAD_TARGET = "function getLutDescriptor(dataSet, tag) {";
const GET_HEAD_TARGET = "function getPixelData(dataSet, frameIndex = 0) {";
const GET_TARGET = "    if (pixelDataElement.encapsulatedPixelData) {";
const CREATE_HEAD_TARGET = "function createImage(imageId, pixelData, transferSyntax, options = {}) {";
const CREATE_TARGET = "    if (!pixelData?.length) {";

export const COLOR_PATCHES = [
  {
    name: "isColorConversionRequired.js（4:2:2）",
    file: file("isColorConversionRequired\\.js"),
    target: CONVERT_TARGET,
    replacement: `    // GRAPHY patch (vite.cornerstoneColorFix.ts): 非圧縮の 4:2:2 は 1 画素 2 バイト。圧縮から復号したものは 3 バイト以上で、変換しない。
    if (photometricInterpretation === 'YBR_FULL_422') {
        return pixelDataLength === 2 * columns * rows;
    }
${CONVERT_TARGET}`,
  },
  {
    name: "getImagePixelModule.js（読み込み）",
    file: file("wadouri[\\\\/]metaData[\\\\/]getImagePixelModule\\.js"),
    target: LUT_HEAD_TARGET,
    replacement: `${importGate("graphyPaletteEntryBytes, graphyIsEightBitTable")}${LUT_HEAD_TARGET}`,
  },
  {
    name: "getImagePixelModule.js（表が足りない）",
    file: file("wadouri[\\\\/]metaData[\\\\/]getImagePixelModule\\.js"),
    target: DESCRIPTOR_TARGET,
    replacement: `    // GRAPHY patch (vite.cornerstoneColorFix.ts): 表が足りない画像の属性を読むだけで例外にしない（理由は読み込みで出す）。
    if (!imagePixelModule.redPaletteColorLookupTableDescriptor || !imagePixelModule.greenPaletteColorLookupTableDescriptor ||
        !imagePixelModule.bluePaletteColorLookupTableDescriptor || !dataSet.elements.x00281201 ||
        !dataSet.elements.x00281202 || !dataSet.elements.x00281203) {
        return;
    }
${DESCRIPTOR_TARGET}`,
  },
  {
    name: "getImagePixelModule.js（エントリの幅）",
    file: file("wadouri[\\\\/]metaData[\\\\/]getImagePixelModule\\.js"),
    target: WIDTH_TARGET,
    replacement: `    // GRAPHY patch (vite.cornerstoneColorFix.ts): 奇数エントリの 8 bit 詰めも長さで見分ける。
    const lutBitsAllocated = graphyPaletteEntryBytes(numLutEntries, lutData.length) === 1 ? 8 : 16;`,
  },
  {
    name: "getImagePixelModule.js（16 bit の枠の 8 bit の値）",
    file: file("wadouri[\\\\/]metaData[\\\\/]getImagePixelModule\\.js"),
    target: DATA_TARGET,
    replacement: `${DATA_TARGET}
    // GRAPHY patch (vite.cornerstoneColorFix.ts): 3 色とも 255 以下なら、変換で 8 bit 右シフトさせない。
    if (lutBitsAllocated === 16 && graphyIsEightBitTable([imagePixelModule.redPaletteColorLookupTableData,
        imagePixelModule.greenPaletteColorLookupTableData, imagePixelModule.bluePaletteColorLookupTableData])) {
        imagePixelModule.redPaletteColorLookupTableDescriptor[2] = 8;
        imagePixelModule.greenPaletteColorLookupTableDescriptor[2] = 8;
        imagePixelModule.bluePaletteColorLookupTableDescriptor[2] = 8;
    }`,
  },
  {
    name: "getPixelData.js（読み込み）",
    file: file("wadouri[\\\\/]getPixelData\\.js"),
    target: GET_HEAD_TARGET,
    replacement: `${importGate("graphyColorGate")}${GET_HEAD_TARGET}`,
  },
  {
    name: "getPixelData.js（判定）",
    file: file("wadouri[\\\\/]getPixelData\\.js"),
    target: GET_TARGET,
    replacement: `    // GRAPHY patch (vite.cornerstoneColorFix.ts): 色に直せないものは、画素の代わりに理由を返す。
    const graphyProblem = graphyColorGate(dataSet);
    if (graphyProblem) {
        return graphyProblem;
    }
${GET_TARGET}`,
  },
  {
    name: "createImage.js（読み込み）",
    file: file("createImage\\.js"),
    target: CREATE_HEAD_TARGET,
    replacement: `${importGate("graphyReportColorProblem")}${CREATE_HEAD_TARGET}`,
  },
  {
    name: "createImage.js（拒否）",
    file: file("createImage\\.js"),
    target: CREATE_TARGET,
    replacement: `    // GRAPHY patch (vite.cornerstoneColorFix.ts): 例外ではなく拒否を返す（例外だと読み込み中のまま止まる）。
    if (pixelData?.graphyColorProblem) {
        return Promise.reject(graphyReportColorProblem(imageId, pixelData.graphyColorProblem));
    }
${CREATE_TARGET}`,
  },
] as const;

export function cornerstoneColorFix(): Plugin {
  return {
    name: "graphy-cs-color-fix",
    enforce: "pre",
    transform(code, id) {
      const clean = id.split("?")[0];
      const patches = COLOR_PATCHES.filter((p) => p.file.test(clean));
      return patches.length ? { code: patches.reduce((c, p) => applyPatch(p, c), code), map: null } : null;
    },
  };
}

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { violations, type Allowed } from "./pixelValueGuard";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");

/** コメントを除いたソース（文字列の中の記号に惑わされないよう、構文を解析して書き戻す）。 */
function stripComments(path: string, text: string): string {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, false, path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  return ts.createPrinter({ removeComments: true }).printFile(source);
}

function sources(dir = SRC): Array<{ path: string; code: string }> {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = join(dir, e.name);
    if (e.isDirectory()) return sources(full);
    if (!/\.tsx?$/.test(e.name) || /\.(test|d)\.tsx?$|testutil/i.test(e.name)) return [];
    const path = relative(SRC, full).split("\\").join("/");
    if (path === "viewer/pixelValueGuard.ts") return [];
    return [{ path, code: stripComments(path, readFileSync(full, "utf8")) }];
  });
}

/** 例外。足すときは、値が欠けない・二重に校正しない理由を 1 行で書く。 */
const ALLOWED: Allowed = {
  // 16bit の配列（画像の値ではないもの、または値の範囲を確かめたもの）
  "viewer/derivedSeriesEncode.ts": { int16Array: [1, "保存の係数化そのもの（encodeForSave が使う）"] },
  "viewer/modalityLut.ts": { int16Array: [1, "Modality LUT の出力（表の範囲は 0..65535）"], calibrationRead: [9, "Modality LUT を当てて、以後の係数を 1・0 にする側"] },
  "viewer/lutTable.ts": { int16Array: [1, "DICOM の表（LUT Data）そのもの"] },
  "viewer/maskEditRecord.ts": { int16Array: [2, "マスクのラベル番号（画素値ではない）"] },
  "viewer/mprMaskGeometry.ts": { int16Array: [2, "マスクのラベル番号（画素値ではない）"] },
  "viewer/priorSnapshots.ts": { int16Array: [1, "マスクのラベル番号の控え（画素値ではない）"] },
  "viewer/gpuResample/canary.ts": { int16Array: [1, "GPU の自己検査用の合成パターン"] },
  "viewer/slicer.ts": { int16Array: [1, "Slicer の表示専用の体積（係数化した符号値。値の読み出しはしない）"] },
  // 校正の情報を読む
  "viewer/pixelCalibration.ts": { calibrationRead: [8, "校正の共通の入口"] },
  "viewer/pixelQuantitySource.ts": { calibrationRead: [1, "単位（Rescale Type）だけを読む"] },
  "viewer/suv.ts": { calibrationRead: [1, "単位（Rescale Type）だけを読む"] },
  "viewer/imageInfo.ts": { calibrationRead: [1, "タグの値の表示（値の読み出しは共通の入口）"] },
  "viewer/voiLut.ts": { calibrationRead: [1, "符号の有無の判定（値の計算には使わない）"] },
  "viewer/Viewer2D.tsx": { calibrationRead: [1, "DICOM の窓が潰れるかの判定（値の計算には使わない）"] },
  "viewer/mpr.ts": { calibrationRead: [1, "DICOM の窓が潰れるかの判定（値の計算には使わない）"] },
  "viewer/FusionOverlayViewer.tsx": { calibrationRead: [4, "手がかりを控えて渡すだけ。校正は fusionSlice が共通の入口で行う"] },
  "viewer/fusionSlice.ts": { calibrationRead: [1, "受け取る手がかりの型の宣言"] },
  "viewer/dsaLoader.ts": { calibrationRead: [1, "合成画像のメタデータを返す側"] },
  "viewer/reformat.ts": { calibrationRead: [2, "合成画像のメタデータを返す側"] },
  "viewer/thickSlab.ts": { calibrationRead: [2, "合成画像のメタデータを返す側"] },
  "plugins/pluginVolumeScheme.ts": { calibrationRead: [1, "合成画像のメタデータを返す側"] },
  "viewer/enhancedFunctionalGroups.ts": { calibrationRead: [9, "機能グループの係数と窓をメタデータとして返す側（適用は読み込み側の 1 回だけ）"] },
  // 係数化・保存
  "viewer/pixelQuantity.ts": { rawEncode: [1, "保存の入口そのもの"] },
  "slicer/SlicerScreen.tsx": { rawEncode: [1, "表示専用の体積の係数化（保存は encodeForSave）"] },
  "plugins/pluginSaveGridApi.ts": { derivedSave: [1, "要求の本体は pluginSaveGridCore が encodeForSave で作る"] },
  "viewer/maskReplaceSource.ts": { derivedSave: [1, "要求の本体は maskReplace が encodeForSave で作る"] },
};

describe("画素値の扱いを迂回していない", () => {
  it("全ソースが、理由を書いた例外の一覧と一致する", () => {
    const files = sources();
    expect(files.length).toBeGreaterThan(300);
    expect(violations(files, ALLOWED)).toEqual([]);
  }, 60_000);

  const check = (code: string) => violations([{ path: "x.ts", code: stripComments("x.ts", code) }], {});

  it.each([
    ["int16Array", "const a = new Int16Array(n);"],
    ["int16Array", "const a = Uint16Array.from(v);"],
    ["calibrationRead", 'metaData.get("modalityLutModule", id);'],
    ["calibrationRead", "const v = px[0] * image.slope;"],
    ["rawEncode", 'import { encodeFrames } from "./derivedSeriesEncode";'],
    ["derivedSave", 'httpSend("/api/series/derived", "POST", body);'],
  ])("違反を見つける: %s", (rule, code) => {
    expect(check(code).join()).toContain(rule);
  });

  it("コメントは数えず、保存の入口を通る保存は通す", () => {
    expect(check('// new Int16Array(1)\n/* preScale */\nconst accept = "image/*";')).toEqual([]);
    expect(check('encodeForSave(f, q); httpSend("/api/series/derived", "POST", b);')).toEqual([]);
  });

  it("例外は件数まで一致していること（増えても減っても落ちる）", () => {
    const allowed: Allowed = { "x.ts": { int16Array: [1, "理由"] } };
    const run = (code: string) => violations([{ path: "x.ts", code }], allowed);
    expect(run("new Int16Array(1)")).toEqual([]);
    expect(run("new Int16Array(1); new Int16Array(1)")).toHaveLength(1);
    expect(run("")).toHaveLength(1);
    expect(violations([], allowed)).toHaveLength(1);
  });
});

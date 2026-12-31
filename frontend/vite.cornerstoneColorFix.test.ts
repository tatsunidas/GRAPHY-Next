import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { applyPatch } from "./vite.cornerstonePreScaleFix";
import { COLOR_PATCHES } from "./vite.cornerstoneColorFix";

const DIR = path.resolve(__dirname, "node_modules/@cornerstonejs/dicom-image-loader/dist/esm/imageLoader");
const FILES = [
  "isColorConversionRequired.js",
  "wadouri/metaData/getImagePixelModule.js",
  "wadouri/getPixelData.js",
  "createImage.js",
];
const patched = (file: string) => {
  const full = path.join(DIR, file);
  const patches = COLOR_PATCHES.filter((p) => p.file.test(full));
  return { patches, code: patches.reduce((c, p) => applyPatch(p, c), fs.readFileSync(full, "utf8")) };
};

describe("cornerstoneColorFix", () => {
  it("すべての修正が、固定版の 4 ファイルのどれかに 1 回ずつ当たる", () => {
    expect(FILES.flatMap((f) => patched(f).patches.map((p) => p.name))).toHaveLength(COLOR_PATCHES.length);
  });

  it("Windows の区切りの id にも当たり、似た名前のファイルには当たらない", () => {
    const base = "C:\\x\\node_modules\\@cornerstonejs\\dicom-image-loader\\dist\\esm\\imageLoader\\";
    expect(COLOR_PATCHES.some((p) => p.file.test(`${base}wadouri\\getPixelData.js`))).toBe(true);
    expect(COLOR_PATCHES.some((p) => p.file.test(`${base}wadors\\getPixelData.js`))).toBe(false);
  });

  const required = (code: string) =>
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    new Function(`${code.replace("export default function", "return function")}`)() as (f: object) => boolean;
  const frame = (bytes: number) => ({ rows: 64, columns: 64, photometricInterpretation: "YBR_FULL_422", pixelDataLength: bytes });

  it("【再現】修正前は非圧縮の 4:2:2（1 画素 2 バイト）を変換しない。修正後は変換し、復号済みの 3 バイトは変換しない", () => {
    const original = fs.readFileSync(path.join(DIR, "isColorConversionRequired.js"), "utf8");
    expect(required(original)(frame(64 * 64 * 2))).toBe(false);
    const fixed = required(patched("isColorConversionRequired.js").code);
    expect(fixed(frame(64 * 64 * 2))).toBe(true);
    expect(fixed(frame(64 * 64 * 3))).toBe(false);
    expect(fixed(frame(64 * 64 * 4))).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { bytesToBase64, invalidPdfDocument, MAX_PDF_BYTES, studyMismatch } from "./pdfDocument";

const bytes = (s: string) => new TextEncoder().encode(s);

describe("PDF の文書の検査", () => {
  it("PDF は通り、空・PDF でない・大きすぎるものは落とす", () => {
    const studyInstanceUid = "1.2";
    expect(invalidPdfDocument({ studyInstanceUid, pdf: bytes("%PDF-1.7\n%%EOF") })).toBeNull();
    expect(invalidPdfDocument({ studyInstanceUid: "", pdf: bytes("%PDF-1.7") })).not.toBeNull();
    expect(invalidPdfDocument({ studyInstanceUid, pdf: new Uint8Array(0) })).not.toBeNull();
    expect(invalidPdfDocument({ studyInstanceUid, pdf: bytes("<html></html>") })).not.toBeNull();
    expect(invalidPdfDocument(undefined)).not.toBeNull();
    const big = new Uint8Array(MAX_PDF_BYTES + 1);
    big.set(bytes("%PDF-"));
    expect(invalidPdfDocument({ studyInstanceUid, pdf: big })).not.toBeNull();
  });

  it("別の検査のタイルには保存しない。指定が無ければ調べない", () => {
    expect(studyMismatch("1.2", "1.2")).toBeNull();
    expect(studyMismatch(undefined, "1.2")).toBeNull();
    expect(studyMismatch("1.2", "9.9")).not.toBeNull();
  });

  it("大きなバイト列を Base64 にして戻せる", () => {
    const src = Uint8Array.from({ length: 100_000 }, (_, i) => (i * 7) % 256);
    expect(Uint8Array.from(atob(bytesToBase64(src)), (c) => c.charCodeAt(0))).toEqual(src);
  });
});

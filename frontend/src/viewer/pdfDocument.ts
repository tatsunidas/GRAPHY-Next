/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** PDF の文書を保存する前の検査と変換（Encapsulated PDF）。 */
import type { ViewerPdfDocumentRequest } from "./viewerCommands";

/** backend の上限（`EncapsulatedPdfService.MAX_BYTES`）と同じ値。 */
export const MAX_PDF_BYTES = 32 * 1024 * 1024;

/** 保存できない要求の理由。通るなら null。同意を求める前に調べる。 */
export function invalidPdfDocument(req: ViewerPdfDocumentRequest | undefined): string | null {
  if (!req?.studyInstanceUid) return "studyInstanceUid が必要です";
  const pdf = req.pdf;
  if (!(pdf instanceof Uint8Array) || pdf.byteLength === 0) return "pdf が必要です";
  if (pdf.byteLength > MAX_PDF_BYTES) return "pdf が大きすぎます";
  if (String.fromCharCode(...pdf.subarray(0, 5)) !== "%PDF-") return "PDF ではありません";
  return null;
}

/** 中身を作った検査と、保存先の検査が違うときの理由。指定が無ければ調べない。 */
export function studyMismatch(expected: string | undefined, actual: string): string | null {
  return expected && expected !== actual ? "タイルの検査が、内容を作った検査と違います" : null;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

// 送る画像から付帯情報（EXIF・XMP・コメント・PNG のテキスト chunk など）を落とす。画素は変えない（再圧縮しない）。
// 対応は PNG と JPEG だけ。ほかの形式は null（呼び出し側は送らずに断る。画面側が先に PNG へ描き直す）。
// `electron` を import しない（desktop/ のテストは npm install 無しで走る）。
"use strict";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** 画素の復元と色の解釈に要る chunk だけを残す。 */
const PNG_KEEP = new Set(["IHDR", "PLTE", "IDAT", "IEND", "tRNS", "gAMA", "cHRM", "sRGB", "iCCP", "sBIT"]);

function stripPng(buf) {
  if (buf.length < 20 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  const out = [PNG_SIGNATURE];
  let pos = 8;
  while (pos + 12 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const end = pos + 12 + len;
    if (end > buf.length) return null;
    const type = buf.toString("latin1", pos + 4, pos + 8);
    if (PNG_KEEP.has(type)) out.push(buf.subarray(pos, end));
    pos = end;
    if (type === "IEND") return Buffer.concat(out); // IEND より後ろのデータは捨てる
  }
  return null;
}

/** JPEG の残す区画。APP0（JFIF）と APP14（色変換の指定）以外の APPn と COM を落とす。 */
function keepJpegSegment(marker) {
  if (marker === 0xfe) return false;
  if (marker >= 0xe1 && marker <= 0xef) return marker === 0xee;
  return true;
}

function stripJpeg(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  const out = [buf.subarray(0, 2)];
  let pos = 2;
  while (pos + 1 < buf.length) {
    if (buf[pos] !== 0xff) return null;
    const marker = buf[pos + 1];
    if (marker === 0xff) { pos += 1; continue; } // 詰め物
    if (marker === 0xd9) { out.push(buf.subarray(pos, pos + 2)); return Buffer.concat(out); } // EOI より後ろは捨てる
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { out.push(buf.subarray(pos, pos + 2)); pos += 2; continue; }
    if (pos + 4 > buf.length) return null;
    const len = buf.readUInt16BE(pos + 2);
    let end = pos + 2 + len;
    if (len < 2 || end > buf.length) return null;
    if (marker === 0xda) {
      // SOS の後ろの圧縮データを、次のマーカ（FF00 と RSTn を除く）の手前まで含める
      while (end + 1 < buf.length && !(buf[end] === 0xff && buf[end + 1] !== 0x00 && !(buf[end + 1] >= 0xd0 && buf[end + 1] <= 0xd7))) end += 1;
      if (end + 1 >= buf.length) return null;
    }
    if (keepJpegSegment(marker)) out.push(buf.subarray(pos, end));
    pos = end;
  }
  return null;
}

/**
 * @param {string} base64
 * @returns {{base64: string, mimeType: "image/png"|"image/jpeg"} | null} 形式は中身の先頭で決める（申告の MIME は使わない）。
 */
function stripImage(base64) {
  if (typeof base64 !== "string" || base64.length === 0) return null;
  const buf = Buffer.from(base64, "base64");
  const png = stripPng(buf);
  if (png) return { base64: png.toString("base64"), mimeType: "image/png" };
  const jpg = stripJpeg(buf);
  if (jpg) return { base64: jpg.toString("base64"), mimeType: "image/jpeg" };
  return null;
}

module.exports = { stripImage, stripPng, stripJpeg };

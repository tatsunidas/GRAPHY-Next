/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 8bit のグレー・RGB の TIFF（無圧縮・リトルエンディアン・1 ページ 1 ストリップ）を書く。
 * 32-bit float は `tiffFloat32.ts`。患者の項目は一切書かない。
 *
 * <p>画素間隔が分かるときだけ、解像度タグ（画素 / mm）と ImageJ 形式の `unit=mm` を付ける。
 * 分からないときは解像度の組みごと書かない（嘘の寸法を書かない）。
 */

const SHORT = 3;
const LONG = 4;
const ASCII = 2;
const RATIONAL = 5;
/** 解像度の分母。画素 / mm を 1e-6 の精度で表す。 */
const RES_DEN = 1_000_000;

export interface Tiff8Input {
  /** グレー（channels=1）は width*height、RGB（channels=3）は width*height*3。行優先。 */
  data: Uint8Array | Uint8ClampedArray;
  width: number;
  height: number;
  channels: 1 | 3;
  /** [縦, 横] mm/画素。書いてよいと分かっているときだけ。 */
  pixelSpacing?: [number, number] | null;
}

export function encode8bitTiff(a: Tiff8Input): Uint8Array {
  const { data, width, height, channels } = a;
  if (!(width > 0) || !(height > 0)) throw new Error("empty image");
  if (data.length !== width * height * channels) throw new Error("data.length !== width * height * channels");
  const sp = a.pixelSpacing;
  const hasSpacing = !!sp && sp.every((v) => Number.isFinite(v) && v > 0);

  const text = hasSpacing ? "ImageJ=1.54p\nunit=mm\n" : "";
  const desc = new Uint8Array(text ? text.length + 1 : 0);
  for (let i = 0; i < text.length; i++) desc[i] = text.charCodeAt(i);

  const tagCount = 10 + (hasSpacing ? 4 : 0); // 基本 10 ＋（ImageDescription・X/Y 解像度・単位）
  const ifdOffset = 8;
  const ifdSize = 2 + tagCount * 12 + 4;
  let p = ifdOffset + ifdSize;
  const bpsOffset = p; // RGB の BitsPerSample（SHORT×3）
  if (channels === 3) p += 6;
  const descOffset = p;
  p += desc.length;
  if (p % 2) p++;
  const xresOffset = p;
  if (hasSpacing) p += 16;
  const dataOffset = p;
  const bytes = width * height * channels;
  const out = new Uint8Array(dataOffset + bytes);
  const dv = new DataView(out.buffer);
  out[0] = 0x49;
  out[1] = 0x49;
  dv.setUint16(2, 42, true);
  dv.setUint32(4, ifdOffset, true);

  const tags: [number, number, number, number][] = [
    [256, LONG, 1, width],
    [257, LONG, 1, height],
    [258, SHORT, channels, channels === 3 ? bpsOffset : 8],
    [259, SHORT, 1, 1],
    [262, SHORT, 1, channels === 3 ? 2 : 1], // RGB / BlackIsZero
  ];
  if (text) tags.push([270, ASCII, desc.length, descOffset]);
  tags.push(
    [273, LONG, 1, dataOffset],
    [277, SHORT, 1, channels],
    [278, LONG, 1, height],
    [279, LONG, 1, bytes],
  );
  if (hasSpacing) {
    tags.push([282, RATIONAL, 1, xresOffset], [283, RATIONAL, 1, xresOffset + 8]);
  }
  tags.push([284, SHORT, 1, 1]);
  if (hasSpacing) tags.push([296, SHORT, 1, 1]); // ResolutionUnit = none（単位は ImageJ の unit=mm）
  if (tags.length !== tagCount) throw new Error("tag count");

  let q = ifdOffset;
  dv.setUint16(q, tags.length, true);
  q += 2;
  for (const [tag, type, count, value] of tags) {
    dv.setUint16(q, tag, true);
    dv.setUint16(q + 2, type, true);
    dv.setUint32(q + 4, count, true);
    if (type === SHORT && count === 1) dv.setUint16(q + 8, value, true);
    else dv.setUint32(q + 8, value, true);
    q += 12;
  }
  dv.setUint32(q, 0, true);
  if (channels === 3) for (let i = 0; i < 3; i++) dv.setUint16(bpsOffset + i * 2, 8, true);
  out.set(desc, descOffset);
  if (hasSpacing) {
    // ヘッダの x は横（列）、y は縦（行）。画素 / mm。
    dv.setUint32(xresOffset, Math.round(RES_DEN / sp![1]), true);
    dv.setUint32(xresOffset + 4, RES_DEN, true);
    dv.setUint32(xresOffset + 8, Math.round(RES_DEN / sp![0]), true);
    dv.setUint32(xresOffset + 12, RES_DEN, true);
  }
  out.set(data, dataOffset);
  return out;
}

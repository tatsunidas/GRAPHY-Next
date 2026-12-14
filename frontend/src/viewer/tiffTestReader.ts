import { expect } from "vitest";

/** 試験用の最小の読み取り器（リトルエンディアン・1 ページ・非圧縮）。 */
export function readTiff(b: Uint8Array) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  expect(String.fromCharCode(b[0], b[1])).toBe("II");
  expect(dv.getUint16(2, true)).toBe(42);
  const ifd = dv.getUint32(4, true);
  const n = dv.getUint16(ifd, true);
  const tags = new Map<number, { type: number; count: number; value: number }>();
  let prev = 0;
  for (let i = 0; i < n; i++) {
    const o = ifd + 2 + i * 12;
    const tag = dv.getUint16(o, true);
    expect(tag).toBeGreaterThan(prev); // 昇順
    prev = tag;
    const type = dv.getUint16(o + 2, true);
    const count = dv.getUint32(o + 4, true);
    tags.set(tag, { type, count, value: type === 3 && count === 1 ? dv.getUint16(o + 8, true) : dv.getUint32(o + 8, true) });
  }
  const get = (t: number) => tags.get(t)!;
  const width = get(256).value;
  const height = get(257).value;
  const spp = get(277).value;
  const off = get(273).value;
  const data = b.slice(off, off + get(279).value);
  const ascii = tags.has(270) ? String.fromCharCode(...b.slice(get(270).value, get(270).value + get(270).count - 1)) : null;
  const rational = (t: number) => (tags.has(t) ? dv.getUint32(get(t).value, true) / dv.getUint32(get(t).value + 4, true) : null);
  const bps = spp === 3 ? [0, 1, 2].map((i) => dv.getUint16(get(258).value + i * 2, true)) : [get(258).value];
  return { width, height, spp, data, ascii, xres: rational(282), yres: rational(283), tags, bps, photometric: get(262).value, compression: get(259).value };
}

/*
 * 実アプリ検査で使う合成 CT（64×48・8 枚・2.5 mm 間隔・球 1 つ）。
 */
import fs from "node:fs";
import path from "node:path";

// ── 合成 CT（64×48・8 枚・2.5 mm 間隔・球 1 つ）────────────────

export interface SyntheticCtOptions {
  /** 同じ検査に足すとき、先に書いた検査の UID の根を渡す。 */
  root?: string;
  description?: string;
  /** DERIVED にして、この名前と版の AI の来歴（ContributingEquipmentSequence）を付ける。 */
  ai?: { name: string; version: string };
  /** 画像の向き（ImageOrientationPatient）。既定は 1\\0\\0\\0\\1\\0。 */
  orientation?: number[];
}

/** 書いた検査の UID の根を返す（SOP は `<根>.3.<1..8>`。`root` を渡した場合は `<根>.5.3.<1..8>`）。 */
export function writeSyntheticCt(dir: string, options: SyntheticCtOptions = {}): string {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const root = options.root ?? `1.2.826.0.1.3680043.8.498.78.${Date.now()}`; // UID は実行ごとに変える
  const own = options.root ? `${root}.5` : root;
  const el = (g: number, e: number, vr: string, v: Buffer) => {
    if (v.length % 2) v = Buffer.concat([v, Buffer.from([vr === "UI" ? 0 : 0x20])]);
    const long = vr === "OW" || vr === "OB" || vr === "SQ";
    const h = Buffer.alloc(long ? 12 : 8);
    h.writeUInt16LE(g, 0);
    h.writeUInt16LE(e, 2);
    h.write(vr, 4);
    if (long) h.writeUInt32LE(v.length, 8);
    else h.writeUInt16LE(v.length, 6);
    return Buffer.concat([h, v]);
  };
  const str = (g: number, e: number, vr: string, v: string) => el(g, e, vr, Buffer.from(v, "ascii"));
  const item = (v: Buffer) => {
    const h = Buffer.alloc(8);
    h.writeUInt16LE(0xfffe, 0);
    h.writeUInt16LE(0xe000, 2);
    h.writeUInt32LE(v.length, 4);
    return Buffer.concat([h, v]);
  };
  const aiEquipment = (ai: { name: string; version: string }) =>
    el(0x18, 0xa001, "SQ", item(Buffer.concat([str(8, 0x70, "LO", "AI algorithm"), str(8, 0x1090, "LO", ai.name), str(0x18, 0x1020, "LO", ai.version)])));
  const us = (g: number, e: number, v: number) => el(g, e, "US", Buffer.from([v & 0xff, v >> 8]));
  const CT = "1.2.840.10008.5.1.4.1.1.2";
  const [cols, rows] = [64, 48];
  for (let k = 0; k < 8; k++) {
    const sop = `${own}.3.${k + 1}`;
    const px = Buffer.alloc(cols * rows * 2);
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const inside = Math.hypot((x - 32) * 0.8, (y - 24) * 0.8, (k - 4) * 2.5) < 10;
        px.writeInt16LE(inside ? 1064 : 24 + x, (y * cols + x) * 2);
      }
    }
    const meta = Buffer.concat([str(2, 2, "UI", CT), str(2, 3, "UI", sop), str(2, 0x10, "UI", "1.2.840.10008.1.2.1")]);
    const len = Buffer.alloc(4);
    len.writeUInt32LE(meta.length);
    const body = Buffer.concat([
      str(8, 0x16, "UI", CT), str(8, 0x18, "UI", sop), str(8, 0x20, "DA", "20260101"), str(8, 0x60, "CS", "CT"),
      ...(options.description ? [str(8, 0x103e, "LO", options.description)] : []),
      str(0x10, 0x10, "PN", "SYNTH^INFERENCE"), str(0x10, 0x20, "LO", "SYNTH-INF-01"),
      ...(options.ai ? [aiEquipment(options.ai)] : []),
      str(0x20, 0x0d, "UI", `${root}.1`), str(0x20, 0x0e, "UI", `${own}.2`), str(0x20, 0x13, "IS", String(k + 1)),
      str(0x20, 0x32, "DS", `-25.6\\-19.2\\${k * 2.5}`), str(0x20, 0x37, "DS", (options.orientation ?? [1, 0, 0, 0, 1, 0]).map((v) => String(Number(v.toFixed(8)))).join("\\")),
      str(0x20, 0x52, "UI", `${root}.4`),
      us(0x28, 2, 1), str(0x28, 4, "CS", "MONOCHROME2"), us(0x28, 0x10, rows), us(0x28, 0x11, cols),
      str(0x28, 0x30, "DS", "0.8\\0.8"), us(0x28, 0x100, 16), us(0x28, 0x101, 16), us(0x28, 0x102, 15), us(0x28, 0x103, 1),
      str(0x28, 0x1052, "DS", "-1024"), str(0x28, 0x1053, "DS", "1"),
      el(0x7fe0, 0x10, "OW", px),
    ]);
    fs.writeFileSync(path.join(dir, `ct${k}.dcm`),
      Buffer.concat([Buffer.alloc(128), Buffer.from("DICM"), el(2, 0, "UL", len), meta, body]));
  }
  return root;
}

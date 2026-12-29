/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/*
 * 実アプリ検査で使う偽の推論サーバー（nnInteractive の口の形を真似る）。点は半径 5 の円、箱と線はそのまま塗る。
 */
import http from "node:http";

// ── 偽の推論サーバー ──────────────────────────────────────

export const calls: string[] = [];
export const fake = { disconnect: false };
export let shape = [0, 0, 0]; // z, y, x
export let mask: Uint8Array = new Uint8Array(0);
const history: Uint8Array[] = [];
export const points: number[][] = [];
export let lastBox: number[][] = [];
export let lastScribble: { box: number[][]; count: number } | null = null;

function nnia(dtype: string, dims: number[], data: Buffer): Buffer {
  const head = Buffer.alloc(8 + dtype.length + dims.length * 8 + 4);
  head.write("NNIA", 0);
  head[4] = 1;
  head[5] = 1;
  head[6] = dims.length;
  head[7] = dtype.length;
  head.write(dtype, 8);
  dims.forEach((s, i) => head.writeBigInt64LE(BigInt(s), 8 + dtype.length + i * 8));
  head.writeInt32LE(1, head.length - 4);
  const chunk = Buffer.alloc(16 + 32);
  chunk.writeBigInt64LE(BigInt(data.length), 0);
  chunk.writeBigInt64LE(BigInt(data.length + 32), 8);
  chunk.set([5, 1, 0x17, 1], 16);
  chunk.writeInt32LE(data.length, 20);
  chunk.writeInt32LE(data.length, 24);
  chunk.writeInt32LE(data.length + 32, 28);
  return Buffer.concat([head, chunk, data]);
}

const at = (z: number, y: number, x: number) => (z * shape[1] + y) * shape[2] + x;

/** 前の状態との差がある範囲を、今の値で返す。 */
function reply(res: http.ServerResponse, before: Uint8Array): void {
  const lo = [...shape];
  const hi = [0, 0, 0];
  for (let z = 0; z < shape[0]; z++) {
    for (let y = 0; y < shape[1]; y++) {
      for (let x = 0; x < shape[2]; x++) {
        if (before[at(z, y, x)] === mask[at(z, y, x)]) continue;
        [z, y, x].forEach((v, i) => {
          lo[i] = Math.min(lo[i], v);
          hi[i] = Math.max(hi[i], v + 1);
        });
      }
    }
  }
  if (!hi[0]) {
    res.setHeader("X-Meta", JSON.stringify({ ran_prediction: false, bbox: null }));
    res.end();
    return;
  }
  const dims = hi.map((h, i) => h - lo[i]);
  const data = Buffer.alloc(dims[0] * dims[1] * dims[2]);
  let n = 0;
  for (let z = lo[0]; z < hi[0]; z++) {
    for (let y = lo[1]; y < hi[1]; y++) for (let x = lo[2]; x < hi[2]; x++) data[n++] = mask[at(z, y, x)];
  }
  res.setHeader("X-Meta", JSON.stringify({ ran_prediction: true, bbox: lo.map((l, i) => [l, hi[i]]) }));
  res.end(nnia("uint8", dims, data));
}

function prompt(res: http.ServerResponse, paint: () => void): void {
  const before = mask.slice();
  history.push(before);
  paint();
  reply(res, before);
}

export function fakeServer(): http.Server {
  return http.createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on("data", (d) => parts.push(d as Buffer));
    req.on("end", () => {
      const body = Buffer.concat(parts);
      const route = (req.url ?? "").replace(/^\//, "").split("?")[0];
      calls.push(route);
      const json = (o: unknown) => {
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify(o));
      };
      if (fake.disconnect) return void req.socket.destroy();
      if (route === "capabilities") {
        return json({
          supported_interactions: { points: true, bbox2d: true, scribble: true }, supports_undo: true, undo_levels: 10,
          preferred_scribble_thickness: [1, 1, 1], license: "CC BY-NC-SA 4.0", inference_session_version: "fake-1",
        });
      }
      if (route === "healthz") return json({ ok: true });
      if (route === "claim") return json({ lease_token: "abc123", liveness_timeout_seconds: 600 });
      if (route === "set_image") {
        const nd = body[6];
        const nameLen = body[7];
        const dims = Array.from({ length: nd }, (_, i) => Number(body.readBigInt64LE(8 + nameLen + i * 8)));
        shape = dims.slice(1);
        mask = new Uint8Array(shape[0] * shape[1] * shape[2]);
        history.length = 0;
        return json({ original_image_shape: dims });
      }
      if (route === "set_target_buffer" || route === "release" || route === "heartbeat") return json({});
      if (route === "reset_interactions") {
        mask.fill(0);
        history.length = 0;
        return json({});
      }
      if (route === "add_point_interaction") {
        const [z, y, x] = (JSON.parse(body.toString()) as { coordinates: number[] }).coordinates;
        points.push([z, y, x]);
        return prompt(res, () => {
          for (let j = 0; j < shape[1]; j++) {
            for (let i = 0; i < shape[2]; i++) if (Math.hypot(i - x, j - y) <= 5) mask[at(z, j, i)] = 1;
          }
        });
      }
      if (route === "add_bbox_interaction") {
        lastBox = (JSON.parse(body.toString()) as { bbox_coords: number[][] }).bbox_coords;
        const [[z0, z1], [y0, y1], [x0, x1]] = lastBox;
        return prompt(res, () => {
          for (let z = z0; z < z1; z++) for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) mask[at(z, y, x)] = 1;
        });
      }
      if (route === "add_scribble_interaction") {
        const meta = JSON.parse(String(req.headers["x-meta"])) as { interaction_bbox: number[][] };
        const [[z0, z1], [y0, y1], [x0, x1]] = meta.interaction_bbox;
        const data = body.subarray(body.length - (z1 - z0) * (y1 - y0) * (x1 - x0));
        lastScribble = { box: meta.interaction_bbox, count: data.reduce((a, b) => a + b, 0) };
        return prompt(res, () => {
          let n = 0;
          for (let z = z0; z < z1; z++) {
            for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (data[n++]) mask[at(z, y, x)] = 1;
          }
        });
      }
      if (route === "undo") {
        const before = mask.slice();
        mask = history.pop() ?? mask;
        return reply(res, before);
      }
      res.statusCode = 404;
      res.end();
    });
  });
}

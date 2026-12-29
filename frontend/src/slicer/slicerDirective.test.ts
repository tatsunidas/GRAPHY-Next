/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import { directiveFromCtx, directiveGeometry } from "./slicerDirective";
import { followFrames } from "../viewer/orthoMpr";
import type { Vec3 } from "../viewer/reslice";

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const close = (a: Vec3, b: Vec3) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 12));

describe("followFrames", () => {
  it("軸位の断面では、冠状・矢状の固定の向きと一致する", () => {
    const f = followFrames(directiveGeometry([0, 0, 0], [0, 0, 1], [1, 0, 0]));
    close(f.coronal.rowDir, [1, 0, 0]);
    close(f.coronal.colDir, [0, 0, -1]);
    close(f.coronal.normal, [0, 1, 0]);
    close(f.sagittal.rowDir, [0, 1, 0]);
    close(f.sagittal.colDir, [0, 0, -1]);
    close(f.sagittal.normal, [-1, 0, 0]);
  });

  it("斜めの断面でも 3 枠は互いに直交し、normal = rowDir×colDir", () => {
    const f = followFrames(directiveGeometry([1, 2, 3], [0.48, 0.6, 0.64], [0.8, 0, -0.6]));
    for (const frame of Object.values(f)) {
      close(cross(frame.rowDir, frame.colDir), frame.normal);
      expect(dot(frame.rowDir, frame.colDir)).toBeCloseTo(0, 12);
    }
    expect(dot(f.axial.normal, f.coronal.normal)).toBeCloseTo(0, 12);
    expect(dot(f.axial.normal, f.sagittal.normal)).toBeCloseTo(0, 12);
    expect(dot(f.coronal.normal, f.sagittal.normal)).toBeCloseTo(0, 12);
  });
});

describe("directiveFromCtx", () => {
  const ctx = JSON.stringify({ series: { seriesInstanceUid: "1.2" }, directive: { geometry: { center: [0, 0, 0] } } });
  it("同じシリーズの指定だけ受ける", () => {
    expect(directiveFromCtx(ctx, "1.2")).not.toBeNull();
    expect(directiveFromCtx(ctx, "9.9")).toBeNull();
    expect(directiveFromCtx(JSON.stringify({ series: { seriesInstanceUid: "1.2" } }), "1.2")).toBeNull();
    expect(directiveFromCtx("{", "1.2")).toBeNull();
    expect(directiveFromCtx(null, "1.2")).toBeNull();
  });
});

/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import {
  canWithdraw, planProposal, proposalMeta, provenanceOf, reviewOf, reviewPatch, shapeSignature, wasEdited, withoutProposalMeta,
  type ProposalSlicePlane, type RoiProposal,
} from "./roiProposal";
import type { LpsPoint } from "./patientGeometry";

const planes: ProposalSlicePlane[] = [0, 2, 4].map((z) => ({ ipp: [0, 0, z], normal: [0, 0, 1], rowCos: [1, 0, 0], colCos: [0, 1, 0], halfSpacingMm: 1 }));
const square = (z: number): LpsPoint[] => [[0, 0, z], [10, 0, z], [10, 10, z], [0, 10, z]];
const by = { pluginId: "a.b", pluginName: "例", version: "1.2.0" };

describe("roiProposal", () => {
  it("スライスを選び、面へ射影する", () => {
    const r = planProposal({ kind: "closedPolygon", pointsLps: square(2.4) }, planes);
    expect(r).toMatchObject({ ok: true, sliceIndex: 1 });
    if (r.ok) expect(r.points.every((p) => p[2] === 2)).toBe(true);
  });

  it("理由つきで拒否する", () => {
    const no = (p: unknown, reason: string) => expect(planProposal(p as RoiProposal, planes)).toEqual({ ok: false, reason });
    no({ kind: "circle", pointsLps: square(0) }, "bad-request");
    no({ kind: "closedPolygon", pointsLps: square(0).slice(0, 2) }, "too-few-points");
    no({ kind: "point", pointsLps: square(0) }, "too-many-points");
    no({ kind: "closedPolygon", pointsLps: [[0, 0, 0], [NaN, 0, 0], [1, 1, 0]] }, "not-finite");
    no({ kind: "closedPolygon", pointsLps: square(6) }, "off-slice");
    no({ kind: "closedPolygon", pointsLps: [[0, 0, 0], [10, 10, 0], [10, 0, 0], [0, 10, 0]] }, "self-intersecting");
  });

  it("出所・採否を持ち、形が変わったら修正とみなし、取り下げは未採用の自分の分だけ", () => {
    const meta = proposalMeta(by, shapeSignature(square(0)));
    expect(reviewOf(meta)).toBe("proposed");
    expect(provenanceOf(meta)).toEqual({ source: "plugin", pluginId: "a.b", pluginVersion: "1.2.0" });
    expect(wasEdited(meta, shapeSignature(square(0)))).toBe(false);
    expect(wasEdited(meta, shapeSignature(square(0.02)))).toBe(true);
    expect(canWithdraw(meta, "a.b")).toBe(true);
    expect(canWithdraw(meta, "other")).toBe(false);
    for (const review of ["accepted", "edited"] as const) expect(canWithdraw({ ...meta, ...reviewPatch(review) }, "a.b")).toBe(false);
    expect(reviewOf(undefined)).toBe("user");
    expect(provenanceOf({})).toEqual({ source: "user" });
    expect(withoutProposalMeta({ ...meta, "plugin.a.b.k": "v" })).toEqual({ "plugin.a.b.k": "v" });
  });
});

// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { RtPlanPanel } from "./RtPlanPanel";
import { cumulativeMeterset, jawField, totalMeterset, type RtBeam } from "./rtPlanView";

const beam = (meterset: number | null): RtBeam => ({
  number: 1, name: "G000", type: "STATIC", radiationType: "PHOTON", dosimeterUnit: "MU", meterset, finalMetersetWeight: 2,
  controlPoints: [
    { index: 0, metersetWeight: 0, gantryAngle: 0, gantryRotation: "NONE", collimatorAngle: 0, couchAngle: null, energy: 6, positions: { ASYMX: [-30, 40], ASYMY: [-20, 20] } },
    { index: 1, metersetWeight: 1, gantryAngle: 0, gantryRotation: "NONE", collimatorAngle: 0, couchAngle: null, energy: 6, positions: null },
  ],
});

vi.mock("../i18n/i18n", () => ({ useI18n: () => ({ t: (k: string, p?: object) => (p ? `${k} ${JSON.stringify(p)}` : k) }) }));
vi.mock("./rtPlanView", async (original) => ({
  ...(await original<typeof import("./rtPlanView")>()),
  fetchRtPlans: async () => [{ sopInstanceUid: "1", label: "P", targetPrescriptionDoses: [], fractionGroups: [{ number: 1, fractions: 30 }], beams: [beam(100), beam(null)] }],
}));

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

it("never sums missing monitor units and never turns a missing value into zero", () => {
  expect(totalMeterset([beam(100), beam(98.5)])).toBe(198.5);
  expect(totalMeterset([beam(100), beam(null)])).toBeNull();
  expect(cumulativeMeterset(beam(100), beam(100).controlPoints[1])).toBe(50);
  expect(cumulativeMeterset(beam(null), beam(null).controlPoints[1])).toBeNull();
  expect(jawField(beam(1))).toEqual([70, 40]);
});

it("lists the beams and opens the control points", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () => root.render(<RtPlanPanel studyUid="s" seriesUid="r" />));
  const summary = host.querySelector('[data-testid="rtplan-summary"]')!.textContent!;
  expect(summary).toContain('"mu":"rtplan.absent"');
  expect(summary).toContain('"dose":"rtplan.absent"');
  expect(host.querySelectorAll('[data-testid="rtplan-beam"]').length).toBe(2);
  expect(host.querySelector('[data-testid="rtplan-control-points"]')).toBeNull();
  act(() => host.querySelector<HTMLButtonElement>('[data-testid="rtplan-open-0"]')!.click());
  expect(host.querySelector('[data-testid="rtplan-control-points"]')!.textContent).toContain("50.0");
  act(() => root.unmount());
});

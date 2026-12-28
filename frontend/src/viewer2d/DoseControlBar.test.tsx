// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { DoseControlBar } from "./DoseControlBar";
import { DEFAULT_DOSE_VIEW, type DoseViewSettings } from "../viewer/doseOverlay";

vi.mock("../i18n/i18n", () => ({ useI18n: () => ({ t: (k: string) => k }) }));

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

it("edits the reference and cutoff, toggles and adds isodose lines", () => {
  let latest: DoseViewSettings = DEFAULT_DOSE_VIEW;
  function Harness() {
    const [view, setView] = useState(DEFAULT_DOSE_VIEW);
    latest = view;
    return (
      <DoseControlBar label="d" state={{ status: "ready", unit: "Gy", maxDose: 60 }} opacity={0.5} view={view}
        onOpacityChange={() => {}} onViewChange={setView} onRemove={() => {}} />
    );
  }
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => root.render(<Harness />));
  const el = <T extends HTMLElement>(id: string) => host.querySelector<T>(`[data-testid="${id}"]`)!;
  const type = (id: string, value: string) => {
    const input = el<HTMLInputElement>(id);
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  };

  expect(el<HTMLInputElement>("dose-reference").placeholder).toBe("60.0");
  type("dose-reference", "50");
  expect(latest.reference).toBe(50);
  type("dose-reference", "");
  expect(latest.reference).toBeNull();
  type("dose-cutoff", "20");
  expect(latest.cutoffPercent).toBe(20);
  act(() => el("dose-level-90").click());
  expect(latest.hidden).toEqual([90]);
  type("dose-level-add", "70");
  expect(latest.levels).toEqual([95, 90, 70, 50]);
  act(() => el("dose-wash-toggle").click());
  expect(latest.wash).toBe(false);
  act(() => root.unmount());
});

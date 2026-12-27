import { describe, expect, it, vi } from "vitest";

import { wlChoices } from "./wlChoices";
import { DEFAULT_PRESETS } from "./wlPresets";

const t = (k: string, v?: Record<string, string | number>) => (v ? `${k}|${Object.values(v).join("|")}` : k);
const actions = () => ({ applyDicomWindow: vi.fn(), applyWlPreset: vi.fn() });
const windows = { windows: [{ center: 40, width: 400 }, { center: -600, width: 1500 }], scale: 2 };

describe("wlChoices", () => {
  it("DICOM の窓は 2 組以上のときだけ。表示は係数を掛け、番号で当てる", () => {
    const a = actions();
    const got = wlChoices(DEFAULT_PRESETS, { modality: "CT", windows }, a, t);
    expect(got[0].label).toBe("viewer2d.wl.dicomN|1|80|800");
    got[1].run();
    expect(a.applyDicomWindow).toHaveBeenCalledWith(1);
    expect(wlChoices(DEFAULT_PRESETS, { modality: "CT", windows: { windows: windows.windows.slice(0, 1), scale: 1 } }, a, t)[0].id).toBe("brain");
    expect(wlChoices(DEFAULT_PRESETS, { modality: "CT", windows: null }, a, t)[0].id).toBe("brain");
  });
  it("モダリティで絞り、未設定の枠はその旨を添える", () => {
    const a = actions();
    expect(wlChoices(DEFAULT_PRESETS, { modality: "MR", windows: null }, a, t)).toEqual([]);
    const tumor = wlChoices(DEFAULT_PRESETS, { modality: "CT", windows: null }, a, t).at(-1)!;
    expect(tumor.label).toBe("viewer2d.wl.unsetName|viewer2d.wl.tumor");
    tumor.run();
    expect(a.applyWlPreset).toHaveBeenCalledWith(DEFAULT_PRESETS[6]);
  });
});

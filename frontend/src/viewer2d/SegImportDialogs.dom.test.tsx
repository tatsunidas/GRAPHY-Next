// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/i18n";
import { SegPickDialog, SegResultDialog, segDateTime } from "./SegImportDialogs";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const candidate = (sop: string, name: string) => ({ seriesUid: "S", sopInstanceUid: sop, name, date: "20261230", time: "100500.12", segmentCount: 2 });
const all = (id: string) => [...host.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
const click = (el: HTMLElement) => act(() => el.click());

describe("SEG の取り込みの一覧", () => {
  it("最初は全部選ばれ、外した件を除いて返す。0 件では取り込めない", () => {
    const done = vi.fn();
    act(() => root.render(<I18nProvider><SegPickDialog candidates={[candidate("1", "a"), candidate("2", "b")]} onDone={done} /></I18nProvider>));
    const boxes = all("seg-pick-item").map((i) => i.querySelector("input")!);
    expect(boxes.map((b) => b.checked)).toEqual([true, true]);
    expect(all("seg-pick-item")[0]!.textContent).toContain("2026-12-30 10:05");
    click(boxes[0]!);
    click(all("seg-pick-ok")[0]!);
    expect(done.mock.calls[0]![0].map((c: { name: string }) => c.name)).toEqual(["b"]);
    click(boxes[1]!);
    expect((all("seg-pick-ok")[0] as HTMLButtonElement).disabled).toBe(true);
    click(all("seg-pick-cancel")[0]!);
    expect(done.mock.calls[1]![0]).toBeNull();
  });

  it("結果は、取り込み・一部・取り込まないを分けて理由を出す", () => {
    act(() => root.render(
      <I18nProvider>
        <SegResultDialog
          outcomes={[
            { name: "a", segments: 1, reasons: [] },
            { name: "b", segments: 1, reasons: [{ kind: "otherSeries", frames: 3 }] },
            { name: "c", segments: 0, reasons: [{ kind: "pixelLength", expected: 327680, actual: 204800 }] },
          ]}
          onClose={() => {}}
        />
      </I18nProvider>,
    ));
    expect(all("seg-result-row").map((r) => r.dataset.state)).toEqual(["imported", "partial", "notImported"]);
    expect(all("seg-result-row")[2]!.textContent).toContain("327,680");
  });

  it("そろえ直して取り込んだ SEG は、結果の欄にその内容を出す", () => {
    act(() => root.render(
      <I18nProvider>
        <SegResultDialog
          outcomes={[{ name: "a", segments: 1, reasons: [{ kind: "oblique", frames: 1 }], regrids: [{ from: [256, 256], to: [512, 512], turn: "right90" }] }]}
          onClose={() => {}}
        />
      </I18nProvider>,
    ));
    const text = all("seg-result-row")[0]!.textContent!;
    expect(text).toContain("256×256 → 512×512");
    expect(text).toMatch(/右に 90 度回転|rotated 90° right/);
  });

  it("日付が無いときは何も出さない", () => {
    expect(segDateTime(null, "101010")).toBe("");
    expect(segDateTime("20261231", null)).toBe("2026-12-31");
  });
});

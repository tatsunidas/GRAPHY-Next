// @vitest-environment jsdom
/* ROI マネージャの一括操作の帯: 件数の表示・無効化・押したときの呼び出しを、実際に描いて見る。 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

const mount = async (props: { selectedCount: number; canSelectSameName: boolean; onSelectSameName: () => void; onDeleteSelected: () => void; onRenameSelected: () => void }) => {
  const { I18nProvider } = await import("../i18n/i18n");
  const { RoiBulkBar } = await import("./RoiBulkBar");
  await act(async () => {
    root.render(createElement(I18nProvider, null, createElement(RoiBulkBar, props)));
  });
};
const q = (id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLButtonElement;

beforeEach(() => {
  vi.resetModules();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("RoiBulkBar", () => {
  it("選択 0 件・同名不可では両方とも押せない（押しても呼ばれない）", async () => {
    const a = vi.fn(), b = vi.fn(), c = vi.fn();
    await mount({ selectedCount: 0, canSelectSameName: false, onSelectSameName: a, onDeleteSelected: b, onRenameSelected: c });
    expect(q("roi-bulk-delete-selected").disabled).toBe(true);
    expect(q("roi-bulk-rename").disabled).toBe(true);
    expect(q("roi-bulk-select-same-name").disabled).toBe(true);
    await act(async () => { q("roi-bulk-delete-selected").click(); q("roi-bulk-select-same-name").click(); q("roi-bulk-rename").click(); });
    expect(a).not.toHaveBeenCalled();
    expect(b).not.toHaveBeenCalled();
    expect(c).not.toHaveBeenCalled();
  });
  it("選択があれば件数が出て、押すと親のコールバックが呼ばれる", async () => {
    const a = vi.fn(), b = vi.fn(), c = vi.fn();
    await mount({ selectedCount: 3, canSelectSameName: true, onSelectSameName: a, onDeleteSelected: b, onRenameSelected: c });
    expect(q("roi-bulk-delete-selected").textContent).toContain("(3)");
    expect(q("roi-bulk-rename").textContent).toContain("(3)");
    await act(async () => { q("roi-bulk-delete-selected").click(); q("roi-bulk-select-same-name").click(); q("roi-bulk-rename").click(); });
    expect(c).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
    expect(a).toHaveBeenCalledTimes(1);
  });
});

// @vitest-environment jsdom
/*
 * 動画の書き出し窓の DOM 煙テスト: 既定のまま書き出せる／中止／ffmpeg なしで ZIP 保存／選べない理由／コマ数の上限。
 * 画素の読み出し・符号化・保存は偽物。
 */
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/i18n";
import { MovieExportDialog, type MovieRunResult } from "./MovieExportDialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
type Props = ComponentProps<typeof MovieExportDialog>;
const renderPreview = vi.fn<Props["renderPreview"]>();
const run = vi.fn<Props["run"]>();
const saveZip = vi.fn<Props["saveZip"]>();
const onClose = vi.fn();
const q = <T extends Element>(id: string) => document.querySelector(`[data-testid="${id}"]`) as T | null;
const click = async (id: string) => { await act(async () => { q<HTMLElement>(id)!.click(); }); };
const setNumber = async (id: string, v: number) => act(async () => {
  const el = q<HTMLInputElement>(id)!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, String(v));
  el.dispatchEvent(new Event("input", { bubbles: true }));
});
async function open(over: Partial<Props> = {}) {
  await act(async () => {
    root.render(createElement(I18nProvider, null, createElement(MovieExportDialog, {
      count: 5, excluded: 0, defaultFps: 10, block: null, fileName: (d) => (d === "phase" ? "GRAPHY_CT_S3_T.mp4" : "GRAPHY_CT_S3.mp4"), renderPreview, run, saveZip, onClose, ...over,
    })));
  });
}

beforeEach(() => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  renderPreview.mockReset().mockResolvedValue({ url: "data:image/png;base64,AA==", width: 64, height: 48 });
  run.mockReset().mockResolvedValue({ ok: true });
  saveZip.mockReset().mockResolvedValue({ ok: true });
  onClose.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("MovieExportDialog", () => {
  it("既定のまま書き出す: 全コマ・設定の fps・切り出しあり・等倍で 1 回だけ実行される", async () => {
    await open();
    expect(q("movie-export-preview")).not.toBeNull();
    expect(q("movie-export-summary")!.getAttribute("data-frames")).toBe("5");
    expect(q("movie-export-summary")!.textContent).toContain("0.5");
    expect(q("movie-export-size")!.textContent).toBe("64 × 48");
    expect(renderPreview).toHaveBeenLastCalledWith({ direction: "slice", index: 0, crop: true, scale: 1 });
    await click("movie-export-save");
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0][0]).toEqual({ direction: "slice", indices: [0, 1, 2, 3, 4], fps: 10, crop: true, scale: 1 });
    expect(q("movie-export-done")).not.toBeNull();
    expect(q("movie-export-dialog")!.getAttribute("data-result")).toBe("saved");
  });

  it("範囲と間隔を変えると、コマ数とプレビューの開始のコマが変わる", async () => {
    await open({ count: 10 });
    await setNumber("movie-export-start", 2);
    await setNumber("movie-export-end", 9);
    await setNumber("movie-export-step", 3);
    expect(q("movie-export-summary")!.getAttribute("data-frames")).toBe("3");
    expect(renderPreview).toHaveBeenLastCalledWith({ direction: "slice", index: 1, crop: true, scale: 1 });
    await click("movie-export-save");
    expect(run.mock.calls[0][0].indices).toEqual([1, 4, 7]);
  });

  it("中止: 実行側が中止を見て終わると、保存済みにならない", async () => {
    let finish: (r: MovieRunResult) => void = () => undefined;
    run.mockImplementation((_o, ctl) => new Promise<MovieRunResult>((res) => {
      ctl.onProgress(1, 5);
      finish = () => res(ctl.isCancelled() ? { ok: false, canceled: true } : { ok: true });
    }));
    await open();
    await click("movie-export-save");
    expect(q("movie-export-progress-row")).not.toBeNull();
    expect(q<HTMLButtonElement>("movie-export-close")!.disabled).toBe(true);
    await click("movie-export-abort");
    await act(async () => { finish({ ok: true }); });
    expect(q("movie-export-canceled")).not.toBeNull();
    expect(q("movie-export-done")).toBeNull();
  });

  it("ffmpeg が無いときは理由を出し、連番 PNG の ZIP を 1 回保存できる", async () => {
    const zip = Uint8Array.from([0x50, 0x4b]);
    run.mockResolvedValue({ ok: false, needsFfmpeg: true, zip });
    await open();
    await click("movie-export-save");
    expect(q("movie-export-needs-ffmpeg")).not.toBeNull();
    expect(q("movie-export-done")).toBeNull();
    await click("movie-export-save-zip");
    expect(saveZip).toHaveBeenCalledTimes(1);
    expect(saveZip).toHaveBeenCalledWith(zip, "slice");
    expect(q("movie-export-zip-done")).not.toBeNull();
    expect(q("movie-export-needs-ffmpeg")).toBeNull();
  });

  it("失敗は文で出す。差し込み漏れが無い", async () => {
    run.mockResolvedValue({ ok: false, error: "unreadable image 3/5" });
    await open();
    await click("movie-export-save");
    const text = q("movie-export-error")!.textContent!;
    expect(text).toContain("unreadable image 3/5");
    expect(text).not.toContain("{{");
    expect(text).not.toContain("movieExport.");
  });

  it("選べない理由があると、プレビューを作らず、書き出しを押せない", async () => {
    await open({ block: "overlay" });
    expect(q("movie-export-block")!.textContent).not.toContain("movieExport.");
    expect(q<HTMLButtonElement>("movie-export-save")!.disabled).toBe(true);
    expect(renderPreview).not.toHaveBeenCalled();
  });

  it("プレビューを作れないと書き出しを押せない", async () => {
    renderPreview.mockResolvedValue(null);
    await open();
    expect(q("movie-export-preview-empty")).not.toBeNull();
    expect(q<HTMLButtonElement>("movie-export-save")!.disabled).toBe(true);
  });

  const phase = (blocked: "one-phase" | "synthetic" | null = null, count = 3) => ({ count, excluded: 1, labels: ["#2 A", "#3 B", "#1 C"].slice(0, count), blocked });

  it("時相の軸が無い表示では、方向の欄を出さない", async () => {
    await open();
    expect(q("movie-export-direction")).toBeNull();
  });

  it("方向を時相にすると、範囲・プレビュー・名前が時相の並びに付け替わり、その並びで書き出す", async () => {
    await open({ count: 10, phase: phase() });
    expect(q("movie-export-direction")!.getAttribute("data-direction")).toBe("slice");
    expect(q("movie-export-phase-names")).toBeNull();
    await setNumber("movie-export-start", 4);
    await setNumber("movie-export-fps", 5);
    await click("movie-export-direction-phase");
    expect(q("movie-export-direction")!.getAttribute("data-direction")).toBe("phase");
    expect(q<HTMLInputElement>("movie-export-start")!.value).toBe("1");
    expect(q<HTMLInputElement>("movie-export-end")!.value).toBe("3");
    expect(q("movie-export-summary")!.getAttribute("data-frames")).toBe("3");
    expect(q("movie-export-filename")!.textContent).toBe("GRAPHY_CT_S3_T.mp4");
    expect(q("movie-export-excluded")!.textContent).toContain("1");
    const names = q("movie-export-phase-names")!.textContent!;
    expect(names).toContain("#2 A");
    expect(names).toContain("#1 C");
    expect(renderPreview).toHaveBeenLastCalledWith({ direction: "phase", index: 0, crop: true, scale: 1 });
    await click("movie-export-save");
    expect(run.mock.calls[0][0]).toEqual({ direction: "phase", indices: [0, 1, 2], fps: 5, crop: true, scale: 1 });
    // スライスへ戻すと、範囲はスライスの並びの全体に戻る。
    await click("movie-export-direction-slice");
    expect(q<HTMLInputElement>("movie-export-end")!.value).toBe("10");
    expect(q("movie-export-filename")!.textContent).toBe("GRAPHY_CT_S3.mp4");
    expect(q("movie-export-done")).toBeNull();
  });

  it("時相が 1 つ・合成表示では、時相を選べず理由が出る。スライス方向は書き出せる", async () => {
    await open({ phase: phase("one-phase", 1) });
    expect(q<HTMLInputElement>("movie-export-direction-phase")!.disabled).toBe(true);
    expect(q("movie-export-phase-blocked")!.textContent).not.toContain("movieExport.");
    expect(q<HTMLButtonElement>("movie-export-save")!.disabled).toBe(false);
    act(() => root.unmount());
    root = createRoot(host);
    await open({ phase: phase("synthetic") });
    expect(q<HTMLInputElement>("movie-export-direction-phase")!.disabled).toBe(true);
    expect(q("movie-export-phase-blocked")!.textContent).toContain("ThickSlab");
  });

  it("2000 コマを超えると始める前に止め、間隔を広げると押せる。欠けた枚数を示す", async () => {
    await open({ count: 3000, excluded: 2 });
    expect(q("movie-export-too-many")).not.toBeNull();
    expect(q<HTMLButtonElement>("movie-export-save")!.disabled).toBe(true);
    expect(q("movie-export-excluded")!.textContent).toContain("2");
    await setNumber("movie-export-step", 2);
    expect(q("movie-export-too-many")).toBeNull();
    expect(q<HTMLButtonElement>("movie-export-save")!.disabled).toBe(false);
  });
});

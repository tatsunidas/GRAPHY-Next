// @vitest-environment jsdom
/*
 * 画像の書き出し窓の DOM 煙テスト: 既定のまま書き出せる（画面のまま・PNG）／無効にする規則／JPEG 品質の既定 90／保存の取り消し。
 * canvas・保存は偽物。
 */
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/i18n";
import { ImageExportDialog } from "./ImageExportDialog";
import type { CaptureOptions, TileSnapshot } from "../viewer/screenCaptureCompose";
import type { PixelSource, RasterCodec } from "../viewer/imageExport";

vi.mock("../viewer/tileCapture", async (orig) => ({ ...(await orig<typeof import("../viewer/tileCapture")>()), cropDataUrl: vi.fn(async (u: string) => `${u}#crop`) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const save = vi.fn();
const onSaved = vi.fn();
const onClose = vi.fn();
const onChoice = vi.fn();
const q = <T extends Element>(id: string) => document.querySelector(`[data-testid="${id}"]`) as T | null;
const PNG_BYTES = "\x89PNG-fake";
const pngUrl = `data:image/png;base64,${btoa(PNG_BYTES)}`;

const codec: RasterCodec = {
  encodeRaster: vi.fn(async (r, mime, qual) => Uint8Array.from([r.width, r.height, mime === "image/png" ? 1 : 2, Math.round(qual * 100)])),
  dataUrlToJpeg: vi.fn(async () => Uint8Array.from([0xff, 0xd8])),
  dataUrlToRgb: vi.fn(async () => ({ data: new Uint8Array(3), width: 1, height: 1, channels: 3 as const })),
};
const source: PixelSource = { kind: "gray", values: Float32Array.from([-160, 240]), width: 2, height: 1, unit: "HU", window: { center: 40, width: 400 }, invert: false, lut: null, pixelSpacing: null };
const readSource = vi.fn(async () => source);

function fakeSnapshot(over: Partial<TileSnapshot> = {}): TileSnapshot {
  const render = vi.fn(async (_o: CaptureOptions) => pngUrl);
  return { available: { roi: true, text: true, orient: true, colorbar: false }, roiCount: 2, pixelSpacing: null, render, ...over };
}
type Props = ComponentProps<typeof ImageExportDialog>;
async function open(over: Partial<Props> = {}, snapshot = fakeSnapshot()) {
  await act(async () => {
    root.render(createElement(I18nProvider, null, createElement(ImageExportDialog, {
      snapshot, meta: { modality: "CT", seriesNumber: 3, instanceNumber: 7 }, blocks: { pixels: null, values: null }, readSource, cropRect: { x: 1, y: 2, w: 3, h: 4 },
      save, onSaved, onClose, onChoice, codec, ...over,
    })));
  });
  return snapshot;
}
const click = async (id: string) => { await act(async () => { q<HTMLElement>(id)!.click(); }); };
const dis = (id: string) => q<HTMLInputElement>(id)!.disabled;

beforeEach(() => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  for (const m of [save, onSaved, onClose, onChoice, readSource]) m.mockClear();
  save.mockReset().mockResolvedValue({ ok: true });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("ImageExportDialog", () => {
  it("既定のまま書き出すと、プレビューと同じ PNG を、患者情報のないファイル名で渡す", async () => {
    const snap = await open();
    expect(q<HTMLImageElement>("image-export-preview")!.getAttribute("src")).toBe(pngUrl);
    // 四隅の文字は既定オフ・ROI と方位は入る
    expect(snap.render).toHaveBeenLastCalledWith({ roi: true, text: false, orient: true, colorbar: false });
    expect(q<HTMLInputElement>("image-export-content-screen")!.checked).toBe(true);
    expect(q<HTMLInputElement>("image-export-format-png")!.checked).toBe(true);
    expect(q("image-export-filename")!.textContent).toBe("GRAPHY_CT_S3_I0007.png");
    expect(q("image-export-text-warn")).toBeNull();
    expect(readSource).not.toHaveBeenCalled();
    await click("image-export-save");
    expect(save).toHaveBeenCalledTimes(1);
    const [bytes, name, format] = save.mock.calls[0];
    expect(String.fromCharCode(...bytes)).toBe(PNG_BYTES);
    expect([name, format]).toEqual(["GRAPHY_CT_S3_I0007.png", "png"]);
    expect(onChoice).toHaveBeenCalledTimes(1);
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it("JPEG の品質の既定は 90。PNG のあいだは動かせず、JPEG にすると動かせる。保存は拡張子 jpg", async () => {
    await open();
    expect(q<HTMLInputElement>("image-export-quality")!.value).toBe("90");
    expect(dis("image-export-quality")).toBe(true);
    await click("image-export-format-jpeg");
    expect(dis("image-export-quality")).toBe(false);
    expect(q("image-export-filename")!.textContent).toBe("GRAPHY_CT_S3_I0007.jpg");
    expect(q("image-export-lossy-note")).not.toBeNull();
    await click("image-export-save");
    expect(codec.dataUrlToJpeg).toHaveBeenLastCalledWith(pngUrl, 0.9);
    expect(save.mock.calls[0][2]).toBe("jpeg");
  });

  it("無効にする規則: 画面のままは倍率が無効／原寸は要素が無効で倍率が有効／数値のままは PNG・JPEG・倍率が無効", async () => {
    await open();
    expect(dis("image-export-scale")).toBe(true);
    expect(dis("image-export-opt-roi")).toBe(false);
    expect(dis("image-export-opt-colorbar")).toBe(true); // 画面にカラーバーが無い
    await click("image-export-content-pixels");
    expect(readSource).toHaveBeenCalledTimes(1);
    expect(dis("image-export-scale")).toBe(false);
    expect(dis("image-export-opt-roi")).toBe(true);
    expect(dis("image-export-crop")).toBe(true);
    await click("image-export-content-values");
    expect(dis("image-export-format-png")).toBe(true);
    expect(dis("image-export-format-jpeg")).toBe(true);
    expect(q<HTMLInputElement>("image-export-format-tiff")!.checked).toBe(true);
    expect(dis("image-export-scale")).toBe(true);
    expect(readSource).toHaveBeenCalledTimes(1); // 読み直さない
  });

  it("重ね合わせ中・カラーで選べない内容は、無効のまま（押しても画面のまま）", async () => {
    await open({ blocks: { pixels: "overlay", values: "color" } });
    expect(dis("image-export-content-pixels")).toBe(true);
    expect(dis("image-export-content-values")).toBe(true);
    expect(q<HTMLInputElement>("image-export-content-screen")!.checked).toBe(true);
    expect(document.body.textContent).toContain("not available with an overlay");
  });

  it("原寸・倍率 2 の PNG を書き出す（符号器に 2 倍の大きさ）", async () => {
    await open();
    await click("image-export-content-pixels");
    await act(async () => {
      const el = q<HTMLSelectElement>("image-export-scale")!;
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(el, "2");
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(q("image-export-preview")).not.toBeNull();
    await click("image-export-save");
    expect(Array.from(save.mock.calls[0][0])).toEqual([4, 2, 1, 90]);
    expect(save.mock.calls[0][1]).toBe("GRAPHY_CT_S3_I0007.png");
  });

  it("数値のまま: 32-bit float の TIFF（tif）として書き出す", async () => {
    await open();
    await click("image-export-content-values");
    expect(q("image-export-filename")!.textContent).toBe("GRAPHY_CT_S3_I0007.tif");
    await click("image-export-save");
    const bytes = save.mock.calls[0][0] as Uint8Array;
    expect(String.fromCharCode(bytes[0], bytes[1])).toBe("II");
    expect(save.mock.calls[0][2]).toBe("tiff");
  });

  it("四隅の文字を入れると警告し、その選択で作り直す。ROI の切り出しは切り出した画像を渡す", async () => {
    const snap = await open();
    await click("image-export-opt-text");
    expect(q("image-export-text-warn")).not.toBeNull();
    expect(snap.render).toHaveBeenLastCalledWith({ roi: true, text: true, orient: true, colorbar: false });
    await click("image-export-crop");
    expect(q<HTMLImageElement>("image-export-preview")!.getAttribute("src")).toBe(`${pngUrl}#crop`);
  });

  it("保存を取り消しても窓は閉じず、成功扱いにならない。失敗は表示して再試行できる", async () => {
    save.mockResolvedValueOnce({ ok: false, canceled: true });
    await open();
    await click("image-export-save");
    expect(onSaved).not.toHaveBeenCalled();
    expect(q("image-export-error")).toBeNull();
    save.mockResolvedValueOnce({ ok: false, error: "disk" });
    await click("image-export-save");
    expect(q("image-export-error")!.textContent).toContain("disk");
    await click("image-export-save");
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it("前回の選択（initial）を引き継ぐ。ただし選べない内容は画面のままに戻る", async () => {
    await open({ initial: { content: "pixels", format: "jpeg", quality: 60 }, blocks: { pixels: "synthetic", values: null } });
    expect(q<HTMLInputElement>("image-export-content-screen")!.checked).toBe(true);
    expect(q<HTMLInputElement>("image-export-quality")!.value).toBe("60");
  });

  it("閉じる", async () => {
    await open();
    await click("image-export-cancel");
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("ImageExportDialog: シリーズ全体", () => {
  const saveSeries = vi.fn();
  const series = { count: 12, blocked: null };
  const pick = (id: string) => q<HTMLInputElement>(id)!.checked;
  beforeEach(() => { saveSeries.mockReset().mockResolvedValue({ ok: true, count: 12, location: "/out/GRAPHY_CT_S3" }); });

  it("範囲は既定で「表示中の 1 枚」。画面のままでも「シリーズ全体」は選べる（無効にしない）", async () => {
    await open({ series, saveSeries, sink: "folder" });
    expect(pick("image-export-range-current")).toBe(true);
    expect(pick("image-export-content-screen")).toBe(true);
    expect(dis("image-export-range-series")).toBe(false);
    expect(q("image-export-series-blocked")).toBeNull();
    expect(q("image-export-auto-note")).toBeNull();
  });

  it("画面のままで「シリーズ全体」を選ぶと、内容が原寸に切り替わり注記が出る。次の操作で注記は消える", async () => {
    await open({ series, saveSeries, sink: "folder" });
    await click("image-export-range-series");
    expect(pick("image-export-range-series")).toBe(true);
    expect(pick("image-export-content-pixels")).toBe(true);
    expect(q("image-export-auto-note")!.textContent).toContain("native size");
    await click("image-export-save");
    expect(save).not.toHaveBeenCalled();
    expect(saveSeries.mock.calls[0][0]).toMatchObject({ content: "pixels", format: "png" });
  });

  it("注記は次の操作（倍率の変更）で消える", async () => {
    await open({ series, saveSeries, sink: "folder" });
    await click("image-export-range-series");
    expect(q("image-export-auto-note")).not.toBeNull();
    await act(async () => {
      const el = q<HTMLSelectElement>("image-export-scale")!;
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(el, "2");
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(q("image-export-auto-note")).toBeNull();
  });

  it("範囲がシリーズ全体のとき内容を「画面のまま」にすると、範囲が 1 枚へ戻り注記が出る", async () => {
    await open({ series, saveSeries, sink: "folder" });
    await click("image-export-range-series");
    await click("image-export-content-screen");
    expect(pick("image-export-range-current")).toBe(true);
    expect(pick("image-export-content-screen")).toBe(true);
    expect(q("image-export-auto-note")!.textContent).toContain("one image");
  });

  it("画面のままでも、原寸が選べない（重ね合わせ）ときは「シリーズ全体」を無効にし、理由を出す", async () => {
    await open({ series, saveSeries, blocks: { pixels: "overlay", values: "overlay" } });
    expect(dis("image-export-range-series")).toBe(true);
    expect(q("image-export-series-blocked")).not.toBeNull();
  });

  it("原寸にして「シリーズ全体」を選ぶと、既定のまま書き出せる（選択は固定して渡す）。1 枚用の save は呼ばない", async () => {
    await open({ series, saveSeries, sink: "folder" });
    await click("image-export-content-pixels");
    expect(dis("image-export-range-series")).toBe(false);
    await click("image-export-range-series");
    expect(q("image-export-filename")!.textContent).toContain("GRAPHY_CT_S3_I####.png");
    await click("image-export-save");
    expect(save).not.toHaveBeenCalled();
    expect(saveSeries).toHaveBeenCalledTimes(1);
    expect(saveSeries.mock.calls[0][0]).toMatchObject({ content: "pixels", format: "png", quality: 90, scale: 1 });
    expect(onSaved).toHaveBeenCalledWith({ count: 12, location: "/out/GRAPHY_CT_S3" });
  });

  it("合成表示を含むシリーズ（blocked）では選べない", async () => {
    await open({ series: { count: 12, blocked: "synthetic" }, saveSeries });
    await click("image-export-content-pixels");
    expect(dis("image-export-range-series")).toBe(true);
    expect(q("image-export-series-blocked")!.textContent).toContain("synthesized");
  });

  it("合成表示を含むシリーズ（blocked）は、画面のままのままでも選べない（理由つき）", async () => {
    await open({ series: { count: 12, blocked: "synthetic" }, saveSeries });
    expect(pick("image-export-content-screen")).toBe(true);
    expect(dis("image-export-range-series")).toBe(true);
    expect(q("image-export-series-blocked")!.textContent).toContain("synthesized");
  });

  it("画面のままに戻すと、選んでいた「シリーズ全体」は 1 枚に戻り、1 枚用の save を使う", async () => {
    await open({ series, saveSeries });
    await click("image-export-content-pixels");
    await click("image-export-range-series");
    await click("image-export-content-screen");
    expect(pick("image-export-range-current")).toBe(true);
    await click("image-export-save");
    expect(save).toHaveBeenCalledTimes(1);
    expect(saveSeries).not.toHaveBeenCalled();
  });

  it("web の見積もりが上限を超えると、開始前に拒否して理由を出し、書き出しを押せない（desktop のフォルダは止めない）", async () => {
    const big: PixelSource = { ...source, width: 2000, height: 2000, values: new Float32Array(1) };
    await open({ series: { count: 500, blocked: null }, saveSeries, sink: "zip", readSource: vi.fn(async () => big) });
    await click("image-export-content-values");
    await click("image-export-range-series");
    expect(q("image-export-series-blocked")!.textContent).toContain("1 GB");
    expect(dis("image-export-save")).toBe(true);
    await click("image-export-save");
    expect(saveSeries).not.toHaveBeenCalled();
    act(() => root.unmount());
    root = createRoot(host);
    await open({ series: { count: 500, blocked: null }, saveSeries, sink: "folder", readSource: vi.fn(async () => big) });
    await click("image-export-content-values");
    await click("image-export-range-series");
    expect(q("image-export-series-blocked")).toBeNull();
    expect(dis("image-export-save")).toBe(false);
  });

  it("進捗バーと［中止］が出る。中止すると窓は残り、成功扱いにならない", async () => {
    let finish!: (v: unknown) => void;
    saveSeries.mockImplementationOnce((_sel, ctl) => new Promise((res) => {
      ctl.onProgress(3, 12);
      finish = () => res({ ok: false, canceled: ctl.isCancelled() });
    }));
    await open({ series, saveSeries });
    await click("image-export-content-pixels");
    await click("image-export-range-series");
    await click("image-export-save");
    expect(q("image-export-progress")!.getAttribute("aria-valuenow")).toBe("25");
    expect(q("image-export-progress-row")!.textContent).toContain("3 / 12");
    await click("image-export-abort");
    await act(async () => { finish(null); });
    expect(onSaved).not.toHaveBeenCalled();
    expect(q("image-export-aborted")).not.toBeNull();
    expect(q("image-export-progress")).toBeNull();
    expect(dis("image-export-save")).toBe(false);
  });

  it("失敗は理由を表示し、成功扱いにしない", async () => {
    saveSeries.mockResolvedValueOnce({ ok: false, error: "disk full" });
    await open({ series, saveSeries });
    await click("image-export-content-values");
    await click("image-export-range-series");
    await click("image-export-save");
    expect(q("image-export-error")!.textContent).toContain("disk full");
    expect(onSaved).not.toHaveBeenCalled();
  });
});


describe("ImageExportDialog: 外部 AI クライアントの依頼", () => {
  const onResult = vi.fn();
  const saveSeries = vi.fn();
  const series = { count: 12, blocked: null };
  const req = (init: NonNullable<Props["request"]>["init"] = {}) => ({ client: "tester", init, onResult });
  const pngHeader = (w: number, h: number) => {
    const b = new Uint8Array(24);
    b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    const v = new DataView(b.buffer);
    v.setUint32(16, w); v.setUint32(20, h);
    return `data:image/png;base64,${btoa(String.fromCharCode(...b))}`;
  };
  beforeEach(() => {
    onResult.mockReset();
    saveSeries.mockReset().mockResolvedValue({ ok: true, count: 12, location: "/secret/out/GRAPHY_CT_S3", width: 512, height: 512, pixelSpacingWritten: true });
  });
  afterEach(() => { vi.useRealTimers(); });

  it("依頼元を表示し、AI の指定を前回の選択に重ねる（指定の無い項目は前回のまま）", async () => {
    await open({ request: req({ content: "pixels", format: "tiff" }), initial: { quality: 70, scale: 3 } });
    expect(q("image-export-requester")!.textContent).toContain("tester");
    expect(q<HTMLInputElement>("image-export-content-pixels")!.checked).toBe(true);
    expect(q<HTMLInputElement>("image-export-format-tiff")!.checked).toBe(true);
    expect(q<HTMLSelectElement>("image-export-scale")!.value).toBe("3");
  });

  it("依頼の無い窓には依頼元の行が無い", async () => {
    await open();
    expect(q("image-export-requester")).toBeNull();
  });

  it("保存すると使った値を 1 度だけ返す。場所・ファイル名を含まない（画面のまま・PNG の大きさ）", async () => {
    const snap = fakeSnapshot({ render: vi.fn(async () => pngHeader(640, 480)) });
    await open({ request: req({ text: true }) }, snap);
    await click("image-export-save");
    expect(onResult).toHaveBeenCalledTimes(1);
    expect(onResult.mock.calls[0][0]).toEqual({ ok: true, data: { saved: true, format: "png", content: "screen", range: "current", count: 1, width: 640, height: 480, containsPatientText: true, pixelSpacingWritten: false, containsPatientHeader: false, dicomDisplay: null } });
    const json = JSON.stringify(onResult.mock.calls[0][0]);
    expect(json).not.toMatch(/location|GRAPHY_CT|\.png|\/out/);
  });

  it("選べない指定は既存の規則で落ち、結果には実際に使った値を返す（数値のまま TIFF・倍率 1）", async () => {
    await open({ request: req({ content: "values", format: "jpeg", range: "series" }), series, saveSeries, sink: "folder" });
    await click("image-export-save");
    expect(saveSeries).toHaveBeenCalledTimes(1);
    expect(saveSeries.mock.calls[0][0]).toMatchObject({ content: "values", format: "tiff", scale: 1 });
    expect(onResult.mock.calls[0][0]).toEqual({ ok: true, data: { saved: true, format: "tiff", content: "values", range: "series", count: 12, width: 512, height: 512, containsPatientText: false, pixelSpacingWritten: true, containsPatientHeader: false, dicomDisplay: null } });
    expect(JSON.stringify(onResult.mock.calls[0][0])).not.toContain("secret");
  });

  it("画面のまま＋シリーズ全体の依頼は、原寸＋シリーズ全体へ正規化される", async () => {
    await open({ request: req({ range: "series" }), series, saveSeries, sink: "folder" });
    expect(q<HTMLInputElement>("image-export-content-pixels")!.checked).toBe(true);
    expect(q<HTMLInputElement>("image-export-range-series")!.checked).toBe(true);
    await click("image-export-save");
    expect(saveSeries).toHaveBeenCalledTimes(1);
    expect(onResult.mock.calls[0][0].data).toMatchObject({ content: "pixels", range: "series", count: 12 });
  });

  it("シリーズが無い窓では、画面のまま＋シリーズ全体の依頼は 1 枚のまま（内容を変えない）", async () => {
    await open({ request: req({ range: "series" }) });
    expect(q<HTMLInputElement>("image-export-content-screen")!.checked).toBe(true);
    await click("image-export-save");
    expect(onResult.mock.calls[0][0].data).toMatchObject({ content: "screen", range: "current", count: 1 });
  });

  it("原寸 TIFF は画素間隔を書いたときだけ pixelSpacingWritten が true（倍率で大きさも増える）", async () => {
    const withSpacing: PixelSource = { ...source, pixelSpacing: [0.5, 0.5] };
    await open({ request: req({ content: "pixels", format: "tiff" }), readSource: vi.fn(async () => withSpacing), initial: { scale: 2 } });
    await click("image-export-save");
    expect(onResult.mock.calls[0][0].data).toMatchObject({ format: "tiff", width: 4, height: 2, pixelSpacingWritten: true });
  });

  it("［キャンセル］は declined を 1 度だけ返して閉じ、その後の unmount で重ねて返さない", async () => {
    await open({ request: req() });
    await click("image-export-cancel");
    expect(onResult).toHaveBeenCalledTimes(1);
    expect(onResult).toHaveBeenCalledWith({ ok: false, error: "declined" });
    expect(onClose).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
    root = createRoot(host);
    expect(onResult).toHaveBeenCalledTimes(1);
  });

  it("Esc は declined を 1 度だけ返して閉じる", async () => {
    await open({ request: req() });
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    expect(onResult).toHaveBeenCalledTimes(1);
    expect(onResult).toHaveBeenCalledWith({ ok: false, error: "declined" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("親が窓を外した（unmount）だけでも declined を返す。保存済みなら重ねて返さない", async () => {
    await open({ request: req() });
    act(() => root.unmount());
    root = createRoot(host);
    expect(onResult).toHaveBeenCalledTimes(1);
    expect(onResult).toHaveBeenCalledWith({ ok: false, error: "declined" });
    onResult.mockReset();
    await open({ request: req() });
    await click("image-export-save");
    act(() => root.unmount());
    root = createRoot(host);
    expect(onResult).toHaveBeenCalledTimes(1);
    expect(onResult.mock.calls[0][0].ok).toBe(true);
  });

  it("開いたまま 120 秒たつと declined で閉じる（119 秒では閉じない）", async () => {
    vi.useFakeTimers();
    await open({ request: req() });
    await act(async () => { vi.advanceTimersByTime(119_000); });
    expect(onResult).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(1_500); });
    expect(onResult).toHaveBeenCalledTimes(1);
    expect(onResult).toHaveBeenCalledWith({ ok: false, error: "declined" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("操作があれば 120 秒を数え直す", async () => {
    vi.useFakeTimers();
    await open({ request: req() });
    await act(async () => { vi.advanceTimersByTime(100_000); });
    await act(async () => { q<HTMLElement>("image-export-content-screen")!.dispatchEvent(new Event("pointerdown", { bubbles: true })); });
    await act(async () => { vi.advanceTimersByTime(100_000); });
    expect(onResult).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(21_000); });
    expect(onResult).toHaveBeenCalledTimes(1);
    expect(onResult).toHaveBeenCalledWith({ ok: false, error: "declined" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("保存中に 120 秒が過ぎても declined にしない（保存の結果を返す）", async () => {
    vi.useFakeTimers();
    let finish!: (v: unknown) => void;
    saveSeries.mockImplementationOnce(() => new Promise((res) => { finish = res; }));
    await open({ request: req({ content: "pixels", range: "series" }), series, saveSeries, sink: "folder" });
    await click("image-export-save");
    await act(async () => { vi.advanceTimersByTime(130_000); });
    expect(onResult).not.toHaveBeenCalled();
    await act(async () => { finish({ ok: true, count: 12, width: 8, height: 8 }); });
    expect(onResult).toHaveBeenCalledTimes(1);
    expect(onResult.mock.calls[0][0].data).toMatchObject({ count: 12, range: "series" });
  });
});

describe("ImageExportDialog: DICOM", () => {
  const readDicom = vi.fn();
  const saveSeries = vi.fn();
  const onResult = vi.fn();
  const series = { count: 12, blocked: null, dicomBlocked: null };
  const dicomBlocks = { pixels: null, values: null, dicom: null, dicomTags: null } as const;
  const DCM = Uint8Array.from([0x44, 0x49, 0x43, 0x4d]);
  const req = (init: NonNullable<Props["request"]>["init"] = {}) => ({ client: "tester", init, onResult });
  beforeEach(() => {
    readDicom.mockReset().mockResolvedValue(DCM);
    saveSeries.mockReset().mockResolvedValue({ ok: true, count: 12, location: "/out/GRAPHY_CT_S3" });
    onResult.mockReset();
  });

  it("DICOM を選ぶと内容・含める要素・倍率・品質・切り出しが隠れ、表示状態（既定 tags）・患者情報の警告・注記が出る", async () => {
    await open({ blocks: dicomBlocks, readDicom });
    expect(q("image-export-dicom-group")).toBeNull();
    await click("image-export-format-dicom");
    for (const id of ["image-export-content-screen", "image-export-opt-roi", "image-export-crop", "image-export-quality", "image-export-scale", "image-export-lossy-note"]) expect(q(id), id).toBeNull();
    expect(q<HTMLInputElement>("image-export-dicom-display-tags")!.checked).toBe(true);
    expect(q("image-export-dicom-warn")!.textContent).toMatch(/patient name/i);
    expect(q("image-export-dicom-tags-note")!.textContent).toMatch(/Presentation LUT Shape/);
    expect(q("image-export-filename")!.textContent).toBe("GRAPHY_CT_S3_I0007.dcm");
    await click("image-export-dicom-display-keep");
    expect(q("image-export-dicom-keep-note")).not.toBeNull();
    expect(q("image-export-dicom-tags-note")).toBeNull();
  });

  it("既定のまま（tags）書き出す: backend から取った DICOM を .dcm で渡し、結果は患者ヘッダあり・表示状態 tags", async () => {
    await open({ blocks: dicomBlocks, readDicom, request: req({ format: "dicom" }) });
    expect(q<HTMLInputElement>("image-export-format-dicom")!.checked).toBe(true);
    await click("image-export-save");
    expect(readDicom).toHaveBeenCalledWith("tags");
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0]).toBe(DCM);
    expect([save.mock.calls[0][1], save.mock.calls[0][2]]).toEqual(["GRAPHY_CT_S3_I0007.dcm", "dicom"]);
    expect(onChoice.mock.calls[0][0]).toMatchObject({ format: "dicom", dicomDisplay: "tags" });
    expect(onResult.mock.calls[0][0]).toEqual({ ok: true, data: { saved: true, format: "dicom", content: null, range: "current", count: 1, width: 0, height: 0, containsPatientText: false, pixelSpacingWritten: false, containsPatientHeader: true, dicomDisplay: "tags" } });
    expect(JSON.stringify(onResult.mock.calls[0][0])).not.toMatch(/GRAPHY_CT|\.dcm/);
  });

  it("keep を選ぶと readDicom に keep を渡す", async () => {
    await open({ blocks: dicomBlocks, readDicom });
    await click("image-export-format-dicom");
    await click("image-export-dicom-display-keep");
    await click("image-export-save");
    expect(readDicom).toHaveBeenCalledWith("keep");
  });

  it("SUV 校正済み PET・カラー・窓なしは tags が無効で理由が出て、keep で書き出せる", async () => {
    for (const tag of ["suv", "color", "window"] as const) {
      act(() => root.unmount());
      root = createRoot(host);
      readDicom.mockClear();
      await open({ blocks: { ...dicomBlocks, dicomTags: tag }, readDicom, initial: { format: "dicom" } });
      expect(dis("image-export-dicom-display-tags"), tag).toBe(true);
      expect(q<HTMLInputElement>("image-export-dicom-display-keep")!.checked).toBe(true);
      expect(q("image-export-dicom-tags-block")!.textContent, tag).not.toBe("");
      await click("image-export-save");
      expect(readDicom).toHaveBeenCalledWith("keep");
    }
  });

  it("【負例】合成表示・web では DICOM を選べず、理由が出る。選ぼうとしても PNG のまま", async () => {
    await open({ blocks: { ...dicomBlocks, dicom: "synthetic" }, readDicom, initial: { format: "dicom" } });
    expect(dis("image-export-format-dicom")).toBe(true);
    expect(q("image-export-dicom-block")!.textContent).toMatch(/synthesized/);
    expect(q<HTMLInputElement>("image-export-format-png")!.checked).toBe(true);
    expect(q("image-export-dicom-group")).toBeNull();
    await click("image-export-save");
    expect(readDicom).not.toHaveBeenCalled();
  });

  it("DICOM から PNG へ戻すと、DICOM を選ぶ前の内容（原寸）に戻る", async () => {
    await open({ blocks: dicomBlocks, readDicom });
    await click("image-export-content-pixels");
    await click("image-export-format-dicom");
    await click("image-export-format-png");
    expect(q<HTMLInputElement>("image-export-content-pixels")!.checked).toBe(true);
  });

  it("シリーズ全体: 画面のままでも選べ、saveSeries に dicom の選択を固定して渡す。結果は患者ヘッダあり", async () => {
    await open({ blocks: dicomBlocks, readDicom, series, saveSeries, sink: "folder", request: req({ format: "dicom", dicomDisplay: "keep", range: "series" }) });
    expect(dis("image-export-range-series")).toBe(false);
    expect(q<HTMLInputElement>("image-export-range-series")!.checked).toBe(true);
    await click("image-export-save");
    expect(readDicom).not.toHaveBeenCalled();
    expect(saveSeries.mock.calls[0][0]).toMatchObject({ format: "dicom", dicomDisplay: "keep" });
    expect(onResult.mock.calls[0][0].data).toMatchObject({ format: "dicom", content: null, range: "series", count: 12, containsPatientHeader: true, dicomDisplay: "keep" });
    expect(JSON.stringify(onResult.mock.calls[0][0])).not.toContain("/out");
  });

  it("【負例】合成表示が混じるシリーズでは「シリーズ全体」を選べない", async () => {
    await open({ blocks: dicomBlocks, readDicom, series: { count: 12, blocked: null, dicomBlocked: "synthetic" }, saveSeries, sink: "folder", initial: { format: "dicom" } });
    expect(dis("image-export-range-series")).toBe(true);
    expect(q("image-export-series-blocked")!.textContent).toMatch(/synthesized/);
  });

  it("取得の失敗は表示して、成功扱いにしない", async () => {
    readDicom.mockRejectedValueOnce(new Error("not-found"));
    await open({ blocks: dicomBlocks, readDicom, initial: { format: "dicom" } });
    await click("image-export-save");
    expect(q("image-export-error")!.textContent).toContain("not-found");
    expect(save).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  });
});

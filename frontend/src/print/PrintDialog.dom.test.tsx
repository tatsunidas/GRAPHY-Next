// @vitest-environment jsdom
/*
 * 印刷の窓の DOM 煙テスト: 既定のまま PDF 保存まで通る／患者欄と四隅の文字の既定／撮れないタイル／対象の切り替え／取り消し・失敗で閉じない。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/i18n";
import type { CaptureOptions, TileSnapshot } from "../viewer/screenCaptureCompose";
import { PrintDialog, type PrintJob, type PrintKeySource } from "./PrintDialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const png = (w: number, h: number, tag: number) => {
  const head = [0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, w >> 8, w & 255, 0, 0, h >> 8, h & 255, tag];
  return `data:image/png;base64,${btoa(String.fromCharCode(...head))}`;
};
const calls: CaptureOptions[] = [];
const snapshot = (tag: number): TileSnapshot => ({
  available: { roi: true, text: true, orient: true, colorbar: false },
  roiCount: 1,
  pixelSpacing: null,
  render: async (o) => { calls.push(o); return png(800, 600, tag); },
});
const PATIENT = "YAMADA TARO <script>x</script>　ID: PID-7";
const job = (over: Partial<PrintJob> = {}): PrintJob => ({
  tiles: [1, 2, 3].map((n) => ({ id: `t${n}`, caption: `2026-12-01  CT  series ${n}`, patient: PATIENT, snapshot: n === 3 ? null : snapshot(n) })),
  rows: 2, cols: 2, currentId: "t2",
  ...over,
});

let host: HTMLDivElement;
let root: Root;
const renderPdf = vi.fn();
const saveFile = vi.fn();
const onSaved = vi.fn();
const onClose = vi.fn();
const onPrinted = vi.fn();
let host_: "desktop" | "browser" = "desktop";
let keySource: PrintKeySource | null = null;
const q = <T extends Element>(id: string) => document.querySelector(`[data-testid="${id}"]`) as T | null;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const open = async (j = job()) => {
  await act(async () => { root.render(createElement(I18nProvider, null, createElement(PrintDialog, { job: j, keySource, host: host_ === "desktop" ? { renderPrint: renderPdf, saveFile } : null, onSaved, onPrinted, onClose }))); });
  await flush();
};
const click = async (id: string) => { await act(async () => { q<HTMLElement>(id)!.click(); }); await flush(); };
const html = () => renderPdf.mock.calls.at(-1)![0].html as string;
const count = (s: string, part: string) => s.split(part).length - 1;

beforeEach(() => {
  localStorage.clear();
  calls.length = 0;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  renderPdf.mockReset().mockResolvedValue({ ok: true, bytes: new Uint8Array([1]) });
  saveFile.mockReset().mockResolvedValue({ ok: true, filePath: "/tmp/a.pdf" });
  onSaved.mockReset();
  onClose.mockReset();
  onPrinted.mockReset();
  host_ = "desktop";
  keySource = null;
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe("PrintDialog", () => {
  it("既定のまま PDF に保存まで通る（A4 横・欄あり・四隅の文字なし・撮れないタイルは理由）", async () => {
    await open();
    await click("print-save-pdf");
    expect(renderPdf.mock.calls[0][0]).toMatchObject({ paper: "A4", landscape: true });
    const h = html();
    expect(h).toContain("@page{size:297mm 210mm;margin:0}");
    expect(h).toContain('<html lang="ja">');
    expect(count(h, "<img ")).toBe(2);
    expect(h).toMatch(/この表示は印刷できません|This view cannot be printed/);
    expect(h).toContain("PID-7");
    expect(h).toContain("&lt;script&gt;");
    expect(h).not.toContain("<script>");
    expect(calls.every((c) => c.roi && c.orient && !c.text && !c.colorbar)).toBe(true);
    expect(q("print-text-warn")).toBeNull();
    expect(saveFile.mock.calls[0][0].defaultName).toMatch(/^GRAPHY-print-\d{8}-\d{4}\.pdf$/);
    expect(onSaved).toHaveBeenCalledWith("/tmp/a.pdf");
  });

  it("患者欄を外すと氏名と ID が HTML に残らない。設定は次に開いたときも保たれる", async () => {
    await open();
    await click("print-header");
    await click("print-save-pdf");
    expect(html()).not.toContain("PID-7");
    expect(html()).not.toContain("YAMADA");
    act(() => root.unmount());
    root = createRoot(host);
    await open();
    expect(q<HTMLInputElement>("print-header")!.checked).toBe(false);
  });

  it("画面の文に差し込みの書式が残らない", async () => {
    await open();
    await click("print-save-pdf");
    expect(document.body.textContent).not.toMatch(/\{|\}/);
    expect(html().replace(/<style>.*?<\/style>/s, "")).not.toMatch(/\{|\}/);
  });

  it("患者が混ざるときはページの上に名前を出さず、各画像の見出しに書く", async () => {
    const j = job();
    j.tiles[1] = { ...j.tiles[1], patient: "SATO HANAKO　ID: PID-9" };
    await open(j);
    await click("print-save-pdf");
    expect(count(html(), "ID: PID-9")).toBe(1);
    expect(count(html(), "ID: PID-7")).toBe(2);
    expect(html()).toMatch(/PID-9　2026-12-01 {2}CT {2}series 2/);
  });

  it("デスクトップの印刷: プリンタへの要求を出す。取り消しでは閉じず、失敗は理由を出す", async () => {
    await open();
    renderPdf.mockResolvedValue({ ok: false, canceled: true });
    await click("print-print");
    expect(renderPdf.mock.calls[0][0]).toMatchObject({ mode: "print", paper: "A4", landscape: true });
    expect(q("print-error")).toBeNull();
    expect(onPrinted).not.toHaveBeenCalled();
    renderPdf.mockResolvedValue({ ok: false, error: "print-failed" });
    await click("print-print");
    expect(q("print-error")!.textContent).toContain("print-failed");
    renderPdf.mockResolvedValue({ ok: true });
    await click("print-print");
    expect(onPrinted).toHaveBeenCalledTimes(1);
    expect(saveFile).not.toHaveBeenCalled();
  });

  it("ブラウザ: PDF のボタンは無く、全ページを出した状態で window.print を呼び、終わったら取り除く", async () => {
    host_ = "browser";
    const seen: { pages: number; images: number; css: string }[] = [];
    window.print = vi.fn(() => {
      const box = document.querySelector("body > .graphy-print-root")!;
      seen.push({ pages: box.querySelectorAll(".print-page").length, images: box.querySelectorAll("img").length, css: Array.from(document.head.querySelectorAll("style"), (e) => e.textContent).join("") });
      window.dispatchEvent(new Event("afterprint"));
    });
    await open(job({ rows: 1, cols: 2 }));
    expect(q("print-save-pdf")).toBeNull();
    expect(q("print-browser-note")).not.toBeNull();
    await click("print-print");
    expect(window.print).toHaveBeenCalledTimes(1);
    expect(seen[0]).toMatchObject({ pages: 2, images: 2 });
    expect(seen[0].css).toContain("@page{size:297mm 210mm");
    expect(document.querySelector(".graphy-print-root")).toBeNull();
    expect(document.head.textContent).not.toContain("graphy-print-root");
    expect(q("print-dialog")).not.toBeNull();
  });

  it("四隅の文字を入れると注意が出て、撮り直す", async () => {
    await open();
    await click("print-include-text");
    expect(q("print-text-warn")).not.toBeNull();
    expect(calls.at(-1)!.text).toBe(true);
    expect(q<HTMLInputElement>("print-include-colorbar")!.disabled).toBe(true);
  });

  it("表示中の 1 枚は 1 セル。対象が決まらないと選べない", async () => {
    await open();
    await click("print-target-current");
    await click("print-save-pdf");
    expect(count(html(), "<img ")).toBe(1);
    act(() => root.unmount());
    root = createRoot(host);
    await open(job({ currentId: null }));
    expect(q<HTMLInputElement>("print-target-current")!.disabled).toBe(true);
  });

  it("割り付けを超える分は次のページへ", async () => {
    await open(job({ rows: 1, cols: 2 }));
    expect(q("print-page-count")!.textContent).toBe("1 / 2");
    await click("print-save-pdf");
    expect(count(html(), 'class="print-page"')).toBe(2);
  });

  it("保存の取り消し・作成の失敗では閉じない。全部撮れないときは押せない", async () => {
    saveFile.mockResolvedValue({ ok: false, canceled: true });
    await open();
    await click("print-save-pdf");
    expect(onSaved).not.toHaveBeenCalled();
    expect(q("print-error")).toBeNull();
    renderPdf.mockResolvedValue({ ok: false, error: "too-large" });
    await click("print-save-pdf");
    expect(q("print-error")).not.toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    act(() => root.unmount());
    root = createRoot(host);
    await open(job({ tiles: [{ id: "v", caption: "video", patient: PATIENT, snapshot: null }], rows: 1, cols: 1, currentId: "v" }));
    expect(q<HTMLButtonElement>("print-save-pdf")!.disabled).toBe(true);
  });

  const item = (n: number, over: Record<string, unknown> = {}) => ({ sopInstanceUid: `sop${n}`, seriesInstanceUid: "se", frameNumber: null, label: `画像 #${n}`, annotation: `所見 ${n}`, seriesDescription: "AX", ...over });
  const source = (items: ReturnType<typeof item>[], render = vi.fn(async (i: { sopInstanceUid: string }) => ({ src: png(512, 400, 1), width: 512, height: 400, frames: i.sopInstanceUid === "sop2" ? 8 : 1 }))): PrintKeySource =>
    ({ patient: "KEY PATIENT　ID: K-1", load: async () => items, render });

  it("プリンタが無いときは理由と代わりの方法を出し、窓は開いたまま", async () => {
    renderPdf.mockResolvedValue({ ok: false, error: "no-printer" });
    await open();
    await click("print-print");
    expect(q("print-error")!.textContent).toMatch(/プリンタが登録されていません|No printer is set up/);
    expect(q("print-error")!.textContent).not.toContain("no-printer");
    expect(onPrinted).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("キー画像のみ: 件数を出し、既定の 2×2 で見出し・患者欄・既定の窓の注記。撮影の選択は出ない", async () => {
    keySource = source([item(1), item(2), item(3, { frameNumber: 5 })]);
    await open();
    expect(q("print-key-reason")).toBeNull();
    expect(document.body.textContent).toMatch(/この検査 3 枚|3 in this study/);
    await click("print-target-key");
    expect(q("print-key-window-note")).not.toBeNull();
    expect(q("print-include-text")).toBeNull();
    expect(q("print-page-count")!.textContent).toBe("1 / 1");
    await click("print-save-pdf");
    const h = html();
    expect(count(h, "<img ")).toBe(3);
    expect(h).toContain("KEY PATIENT");
    expect(h).not.toContain("PID-7");
    expect(h).toContain("所見 1");
    expect(h).toMatch(/1 \/ 8 フレーム|Frame 1 \/ 8/);
    expect(h).toMatch(/フレーム 5|Frame 5/);
    expect(h).not.toContain("{{");
  });

  it("キー画像のみ: 割り付けを選ぶとページが分かれ、次に開いたときも保つ。読めない画像は理由", async () => {
    const render = vi.fn(async (i: { sopInstanceUid: string }) => {
      if (i.sopInstanceUid === "sop3") throw new Error("gone");
      return { src: png(512, 400, 1), width: 512, height: 400, frames: 1 };
    });
    keySource = source([item(1), item(2), item(3)], render);
    await open();
    expect(render).not.toHaveBeenCalled();
    await click("print-target-key");
    const select = q<HTMLSelectElement>("print-grid")!;
    await act(async () => { select.value = "1x2"; select.dispatchEvent(new Event("change", { bubbles: true })); });
    await flush();
    expect(q("print-page-count")!.textContent).toBe("1 / 2");
    await click("print-save-pdf");
    expect(count(html(), "<img ")).toBe(2);
    expect(html()).toMatch(/この表示は印刷できません|This view cannot be printed/);
    act(() => root.unmount());
    root = createRoot(host);
    await open();
    await click("print-target-key");
    expect(q("print-page-count")!.textContent).toBe("1 / 2");
  });

  it("キー画像が無い・読み込めない・使えない表示では選べず、理由が出る", async () => {
    for (const [src, reason] of [
      [source([]), /キー画像がありません|no key images/],
      [{ patient: "p", load: async () => { throw new Error("x"); }, render: vi.fn() } as PrintKeySource, /読み込めません|Could not load/],
      [null, /印刷できません|cannot be printed/],
    ] as const) {
      keySource = src;
      await open();
      expect(q<HTMLInputElement>("print-target-key")!.disabled).toBe(true);
      expect(q("print-key-reason")!.textContent).toMatch(reason);
      act(() => root.unmount());
      root = createRoot(host);
    }
  });
});

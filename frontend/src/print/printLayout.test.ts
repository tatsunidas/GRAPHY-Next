import { describe, expect, it } from "vitest";
import { containImage, layoutPrint, pageSizeMm, pngSize, FOOTER_MM, HEADER_MM, CAPTION_MM, PAPERS, type PaperName } from "./printLayout";

const base = { paper: "A4" as PaperName, landscape: true, marginMm: 10, rows: 2, cols: 2, count: 4, header: true };

describe("layoutPrint", () => {
  it("用紙・向きの大きさ（mm）", () => {
    expect(pageSizeMm("A4", false)).toEqual([210, 297]);
    expect(pageSizeMm("A4", true)).toEqual([297, 210]);
    expect(pageSizeMm("B4", false)).toEqual([257, 364]);
  });

  it("どの用紙でもセルが余白と上下の欄の内側に収まり、重ならない", () => {
    for (const paper of Object.keys(PAPERS) as PaperName[]) {
      for (const landscape of [true, false]) {
        const l = layoutPrint({ ...base, paper, landscape })!;
        const cells = l.pages[0];
        for (const c of cells) {
          expect(c.x).toBeGreaterThanOrEqual(10 - 1e-9);
          expect(c.y).toBeGreaterThanOrEqual(10 + HEADER_MM - 1e-9);
          expect(c.x + c.w).toBeLessThanOrEqual(l.pageW - 10 + 1e-9);
          expect(c.y + c.h).toBeLessThanOrEqual(l.pageH - 10 - FOOTER_MM + 1e-9);
        }
        expect(cells[1].x).toBeGreaterThan(cells[0].x + cells[0].w);
        expect(cells[2].y).toBeGreaterThan(cells[0].y + cells[0].h);
        expect(l.imageH).toBeCloseTo(cells[0].h - CAPTION_MM);
      }
    }
  });

  it("ページ数は ceil(枚数 / (行×列))、欄なしは上が詰まる", () => {
    const l = layoutPrint({ ...base, count: 9 })!;
    expect(l.pages.map((p) => p.length)).toEqual([4, 4, 1]);
    expect(l.pages[2][0]).toMatchObject({ index: 8, x: 10 });
    expect(layoutPrint({ ...base, header: false })!.pages[0][0].y).toBe(10);
  });

  it("割り付けられない指定は null", () => {
    for (const bad of [{ rows: 0 }, { cols: 1.5 }, { count: 0 }, { marginMm: -1 }, { marginMm: 41 }, { marginMm: NaN }, { rows: 60 }]) {
      expect(layoutPrint({ ...base, ...bad })).toBeNull();
    }
  });

  it("画像は縦横比を保って収め、画素/インチは紙の上の幅から出す", () => {
    expect(containImage(100, 50, 512, 512)).toEqual({ w: 50, h: 50, ppi: 512 / (50 / 25.4) });
    const wide = containImage(100, 100, 1000, 500);
    expect([wide.w, wide.h]).toEqual([100, 50]);
    expect(wide.ppi).toBeCloseTo(254);
  });

  it("PNG の画素数を読む。PNG でなければ null", () => {
    const head = [0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 3, 0x20, 0, 0, 2, 0x58];
    expect(pngSize(`data:image/png;base64,${btoa(String.fromCharCode(...head))}`)).toEqual([800, 600]);
    expect(pngSize("data:image/jpeg;base64,AAAA")).toBeNull();
    expect(pngSize(`data:image/png;base64,${"A".repeat(32)}`)).toBeNull();
  });
});

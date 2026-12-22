/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 印刷するページの描画。プレビューと PDF で同じ部品を使う（長さは mm、文字は pt）。
import { CAPTION_MM, containImage, type PrintLayout } from "./printLayout";

export interface PrintCell {
  caption: string;
  /** 撮れない表示は null（セルに理由を出す）。 */
  image: { src: string; width: number; height: number } | null;
}

export interface PrintModel {
  layout: PrintLayout;
  /** ページ上部の患者欄。出さないときは null。 */
  header: string | null;
  footer: string;
  unprintable: string;
  cells: PrintCell[];
}

// 日本語の字形を先に指定する（指定が無いと中国語の字形が選ばれることがある）。
export const PRINT_FONT = '"Noto Sans CJK JP", "Noto Sans JP", "Hiragino Sans", "Yu Gothic", "Meiryo", sans-serif';

const mm = (v: number) => `${Math.round(v * 1000) / 1000}mm`;
const oneLine: React.CSSProperties = { whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" };

export function PrintPages({ model, only }: { model: PrintModel; only?: number }) {
  const { layout } = model;
  const textW = layout.pageW - 2 * layout.margin;
  return (
    <>
      {layout.pages.map((cells, p) => (only !== undefined && only !== p ? null : (
        <div key={p} className="print-page" lang="ja" style={{ position: "relative", width: mm(layout.pageW), height: mm(layout.pageH), overflow: "hidden", background: "#fff", color: "#000", fontFamily: PRINT_FONT }}>
          {model.header !== null && (
            <div style={{ ...oneLine, position: "absolute", left: mm(layout.margin), top: mm(layout.margin), width: mm(textW), height: mm(layout.headerH), fontSize: "11pt", fontWeight: 600 }}>
              {model.header}
            </div>
          )}
          {cells.map((c) => {
            const cell = model.cells[c.index];
            const img = cell.image;
            const fit = img ? containImage(layout.imageW, layout.imageH, img.width, img.height) : null;
            return (
              <div key={c.index} style={{ position: "absolute", left: mm(c.x), top: mm(c.y), width: mm(c.w), height: mm(c.h) }}>
                {img && fit ? (
                  <img src={img.src} alt="" style={{ position: "absolute", left: mm((layout.imageW - fit.w) / 2), top: mm((layout.imageH - fit.h) / 2), width: mm(fit.w), height: mm(fit.h) }} />
                ) : (
                  <div style={{ position: "absolute", left: 0, top: 0, width: mm(c.w), height: mm(layout.imageH), display: "flex", alignItems: "center", justifyContent: "center", border: "0.2mm solid #999", boxSizing: "border-box", fontSize: "9pt", color: "#555" }}>
                    {model.unprintable}
                  </div>
                )}
                <div style={{ ...oneLine, position: "absolute", left: 0, top: mm(fit ? (layout.imageH + fit.h) / 2 : layout.imageH), width: mm(c.w), height: mm(CAPTION_MM), fontSize: "8pt", lineHeight: mm(CAPTION_MM), textAlign: "center" }}>
                  {cell.caption}
                </div>
              </div>
            );
          })}
          <div style={{ ...oneLine, position: "absolute", left: mm(layout.margin), top: mm(layout.pageH - layout.margin - layout.footerH), width: mm(textW), height: mm(layout.footerH), fontSize: "7pt", lineHeight: mm(layout.footerH), color: "#444", textAlign: "right" }}>
            {`${model.footer}　${p + 1} / ${layout.pages.length}`}
          </div>
        </div>
      )))}
    </>
  );
}

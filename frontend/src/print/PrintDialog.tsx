/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 通常の紙の大きさに組んで、PDF に保存するかプリンタへ出す窓。撮影は窓を開いた時点のもの（シネ中でもプレビューと出力が一致する）。
import { useEffect, useMemo, useRef, useState } from "react";
import { formatDateTime } from "../i18n/dateFormat";
import { useI18n } from "../i18n/i18n";
import type { CaptureOptions, TileSnapshot } from "../viewer/screenCaptureCompose";
import { printInBrowser } from "./browserPrint";
import { buildPrintHtml } from "./printHtml";
import type { PrintKeyImage, PrintKeyItem } from "./printKeyImages";
import { containImage, layoutPrint, MAX_MARGIN_MM, PAPERS, pngSize, type PaperName } from "./printLayout";
import { PrintPages, type PrintCell, type PrintModel } from "./PrintPages";
import { loadPrintSetup, MAX_GRID, savePrintSetup, type PrintSetup, type PrintTarget } from "./printSetupStore";

export interface PrintTile {
  id: string;
  caption: string;
  /** 氏名と ID（患者欄に出す文字）。 */
  patient: string;
  /** 撮れない表示（動画など）は null。 */
  snapshot: TileSnapshot | null;
}

export interface PrintJob {
  /** 画面の割り付けに並ぶタイル（単独表示中は 1 枚）。 */
  tiles: PrintTile[];
  rows: number;
  cols: number;
  /** 「表示中の 1 枚」の対象。決まらないときは null。 */
  currentId: string | null;
  /** 「キー画像のみ」で使う検査。保管庫に無い表示では null。 */
  keyStudy?: { studyInstanceUid: string; patient: string } | null;
}

/** デスクトップの口。`mode: "print"` はプリンタへ（OS の印刷ダイアログが出る）、それ以外は PDF のバイト列。 */
export type RenderPrint = (req: { html: string; paper: PaperName; landscape: boolean; mode: "pdf" | "print" }) => Promise<{ ok: boolean; bytes?: Uint8Array; error?: string; canceled?: boolean }>;
export type SaveFile = (payload: { defaultName: string; bytes: Uint8Array; filters: { name: string; extensions: string[] }[] }) => Promise<{ ok: boolean; canceled?: boolean; error?: string; filePath?: string }>;

/** 「キー画像のみ」の対象（1 つの検査）。 */
export interface PrintKeySource {
  patient: string;
  load: () => Promise<PrintKeyItem[]>;
  render: (item: PrintKeyItem) => Promise<PrintKeyImage>;
}

const GRID_PRESETS = ["1x1", "1x2", "2x2", "2x3", "3x3", "3x4"];
const PREVIEW_PX = 460;
const PX_PER_MM = 96 / 25.4;
const KEYS = ["roi", "text", "orient", "colorbar"] as const;


export function PrintDialog({ job, keySource = null, host, onSaved, onPrinted, onClose }: {
  job: PrintJob;
  /** キー画像を印刷できない表示では null。 */
  keySource?: PrintKeySource | null;
  /** デスクトップ版の口。無い（ブラウザ）ときはブラウザの印刷を使う。 */
  host: { renderPrint: RenderPrint; saveFile: SaveFile } | null;
  onSaved: (filePath: string) => void;
  onPrinted: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [target, setTarget] = useState<PrintTarget>("layout");
  const [setup, setSetup] = useState<PrintSetup>(() => loadPrintSetup("layout"));
  const [images, setImages] = useState<{ key: string; list: (PrintCell["image"] | PrintKeyImage)[] } | null>(null);
  // undefined は読み込み中。
  const [keys, setKeys] = useState<PrintKeyItem[] | "error" | undefined>(undefined);
  const [page, setPage] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);
  const [openedAt] = useState(() => new Date());

  const tiles = useMemo(
    () => (target === "current" ? job.tiles.filter((x) => x.id === job.currentId) : job.tiles),
    [target, job],
  );
  const keyItems = Array.isArray(keys) ? keys : [];
  const rows = target === "key" ? setup.rows : target === "current" ? 1 : job.rows;
  const cols = target === "key" ? setup.cols : target === "current" ? 1 : job.cols;
  const count = target === "key" ? keyItems.length : tiles.length;
  const available = (k: keyof CaptureOptions) => tiles.some((x) => x.snapshot?.available[k]);
  const include = setup.include;
  // 患者が混ざるときは、1 人の名前をページの上に出さず、各画像の見出しに書く。
  const patients = new Set(target === "key" ? [keySource?.patient ?? ""] : tiles.map((x) => x.patient));
  const pageHeader = setup.header && patients.size === 1;
  const renderKey = target === "key" ? `key:${keyItems.length}` : `${target}:${KEYS.map((k) => (include[k] ? 1 : 0)).join("")}`;

  useEffect(() => {
    let alive = true;
    // 件数を出すために、一覧は窓を開いたときに読む（描くのは対象に選んでから）。
    keySource?.load().then((list) => { if (alive) setKeys(list); }, () => { if (alive) setKeys("error"); });
    return () => { alive = false; };
    // 窓を開いた時点の検査を使い続ける。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let alive = true;
    const one = async (tile: PrintTile): Promise<PrintCell["image"]> => {
      const s = tile.snapshot;
      if (!s) return null;
      const src = await s.render({ roi: include.roi && s.available.roi, text: include.text && s.available.text, orient: include.orient && s.available.orient, colorbar: include.colorbar && s.available.colorbar }).catch(() => null);
      const size = src ? pngSize(src) : null;
      return src && size ? { src, width: size[0], height: size[1] } : null;
    };
    // キー画像は 1 枚ずつ描く（同じ画像を同時に描くと、一時の描画先が衝突する）。
    const keyList = async () => {
      const list: (PrintKeyImage | null)[] = [];
      for (const item of keyItems) {
        if (!alive) break;
        list.push(await keySource!.render(item).catch(() => null));
      }
      return list;
    };
    void (target === "key" ? keyList() : Promise.all(tiles.map(one))).then((list) => { if (alive) setImages({ key: renderKey, list }); });
    return () => { alive = false; };
    // renderKey が対象と選択をまとめて表す。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tiles, renderKey]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busyRef.current) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const ready = images !== null && images.key === renderKey;
  const layout = layoutPrint({ paper: setup.paper, landscape: setup.landscape, marginMm: setup.marginMm, rows, cols, count, header: pageHeader });
  const keyCaption = (item: PrintKeyItem, image: PrintKeyImage | null) => {
    const frames = image?.frames ?? 1;
    const frame = item.frameNumber != null ? t("print.key.frame", { frame: item.frameNumber }) : frames > 1 ? t("print.key.firstFrame", { n: frames }) : "";
    return [item.label, frame, item.seriesDescription, item.annotation].filter(Boolean).join("  ");
  };
  const cells = (): PrintCell[] => (target === "key"
    ? keyItems.map((item, i) => {
      const image = (images!.list[i] ?? null) as PrintKeyImage | null;
      return { caption: keyCaption(item, image), image };
    })
    : tiles.map((x, i) => ({ caption: setup.header && patients.size > 1 ? `${x.patient}　${x.caption}` : x.caption, image: images!.list[i] ?? null })));
  const model: PrintModel | null = ready && layout ? {
    layout,
    header: pageHeader ? [...patients][0] : null,
    footer: t("print.footer", { date: formatDateTime(openedAt) }),
    unprintable: t("print.unprintable"),
    cells: cells(),
  } : null;
  const shownPage = layout ? Math.min(page, layout.pages.length - 1) : 0;

  const change = (patch: Partial<PrintSetup>) => {
    const next = { ...setup, ...patch };
    setSetup(next);
    savePrintSetup(target, next);
  };
  const changeTarget = (next: PrintTarget) => {
    setTarget(next);
    setSetup(loadPrintSetup(next));
    setPage(0);
  };

  const nothing = model !== null && model.cells.every((c) => c.image === null);
  const run = async (work: (m: PrintModel) => Promise<void>) => {
    if (busyRef.current || !model || nothing) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      await work(model);
    } catch (e) {
      setError(t("print.failed", { msg: e instanceof Error ? e.message : String(e) }));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };
  const failure = (error: string | undefined) =>
    error === "too-large" ? t("print.tooLarge") : error === "no-printer" ? t("print.noPrinter") : t("print.failed", { msg: error ?? "" });

  const savePdf = () => run(async (m) => {
    if (!host) return;
    const pdf = await host.renderPrint({ html: buildPrintHtml(m), paper: setup.paper, landscape: setup.landscape, mode: "pdf" });
    if (!pdf.ok || !pdf.bytes) {
      setError(failure(pdf.error));
      return;
    }
    // ファイル名に患者情報を入れない。表示の書式の設定によらず YYYYMMDD-HHMM。
    const stamp = formatDateTime(openedAt, {}, "YYYY-MM-DD", "24h").replace(/[-:]/g, "").replace(" ", "-");
    const saved = await host.saveFile({ defaultName: `GRAPHY-print-${stamp}.pdf`, bytes: pdf.bytes, filters: [{ name: "PDF", extensions: ["pdf"] }] });
    if (saved.ok) onSaved(saved.filePath ?? "");
    else if (!saved.canceled) setError(failure(saved.error ?? "save"));
  });

  const printOut = () => run(async (m) => {
    if (!host) {
      await printInBrowser(m);
      return;
    }
    const r = await host.renderPrint({ html: buildPrintHtml(m), paper: setup.paper, landscape: setup.landscape, mode: "print" });
    if (r.ok) onPrinted();
    else if (!r.canceled) setError(failure(r.error));
  });

  const info = (() => {
    if (!model) return null;
    const ppi = model.layout.pages[shownPage]
      .map((c) => model.cells[c.index].image)
      .filter((im): im is NonNullable<PrintCell["image"]> => im !== null)
      .map((im) => Math.round(containImage(model.layout.imageW, model.layout.imageH, im.width, im.height).ppi));
    const range = ppi.length === 0 ? "—" : Math.min(...ppi) === Math.max(...ppi) ? String(ppi[0]) : `${Math.min(...ppi)}–${Math.max(...ppi)}`;
    return t("print.cellInfo", { w: Math.round(model.layout.imageW), h: Math.round(model.layout.imageH), ppi: range });
  })();

  const scale = layout ? Math.min(PREVIEW_PX / (layout.pageW * PX_PER_MM), PREVIEW_PX / (layout.pageH * PX_PER_MM)) : 1;
  const check = (k: keyof CaptureOptions, label: string) => (
    <label style={row}>
      <input type="checkbox" checked={include[k] && available(k)} disabled={!available(k) || busy}
        onChange={(e) => change({ include: { ...include, [k]: e.target.checked } })} data-testid={`print-include-${k}`} />
      {label}
    </label>
  );

  return (
    <div style={backdrop} data-testid="print-dialog">
      <div style={card} role="dialog" aria-label={t("print.title")}>
        <div style={titleBar}>{t("print.title")}</div>
        <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 8, width: 280 }}>
            <label style={row}>
              <input type="radio" name="print-target" checked={target === "layout"} disabled={busy} onChange={() => changeTarget("layout")} data-testid="print-target-layout" />
              {t("print.target.layout", { rows: job.rows, cols: job.cols, n: job.tiles.length })}
            </label>
            <label style={row}>
              <input type="radio" name="print-target" checked={target === "current"} disabled={busy || job.currentId === null} onChange={() => changeTarget("current")} data-testid="print-target-current" />
              {t("print.target.current")}
            </label>
            <label style={row}>
              <input type="radio" name="print-target" checked={target === "key"} disabled={busy || keyItems.length === 0} onChange={() => changeTarget("key")} data-testid="print-target-key" />
              {keyItems.length > 0 ? t("print.target.key", { n: keyItems.length }) : t("print.target.keyOnly")}
            </label>
            {keyItems.length === 0 && (
              <div style={note} data-testid="print-key-reason">
                {t(!keySource ? "print.key.unavailable" : keys === undefined ? "print.key.loading" : keys === "error" ? "print.key.loadFailed" : "print.key.none")}
              </div>
            )}
            {target === "key" && (
              <label style={row}>
                {t("print.grid")}
                <select value={GRID_PRESETS.includes(`${setup.rows}x${setup.cols}`) ? `${setup.rows}x${setup.cols}` : "custom"} disabled={busy} data-testid="print-grid"
                  onChange={(e) => { const [r, c] = e.target.value.split("x").map(Number); if (r && c) change({ rows: r, cols: c }); }}>
                  {GRID_PRESETS.map((g) => <option key={g} value={g}>{g.replace("x", "×")}</option>)}
                  <option value="custom" disabled>{t("print.gridCustom")}</option>
                </select>
                {(["rows", "cols"] as const).map((k) => (
                  <span key={k} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                    {t(`print.grid.${k}`)}
                    <input type="number" min={1} max={MAX_GRID} step={1} value={setup[k]} disabled={busy} style={{ width: 40 }} aria-label={t(`print.grid.${k}`)}
                      onChange={(e) => change({ [k]: Math.min(MAX_GRID, Math.max(1, Math.round(Number(e.target.value) || 1))) })} data-testid={`print-grid-${k}`} />
                  </span>
                ))}
              </label>
            )}
            <label style={row}>
              {t("print.paper")}
              <select value={setup.paper} disabled={busy} onChange={(e) => change({ paper: e.target.value as PaperName })} data-testid="print-paper">
                {Object.keys(PAPERS).map((p) => <option key={p} value={p}>{p}</option>)}
              </select>
              <select value={setup.landscape ? "l" : "p"} disabled={busy} onChange={(e) => change({ landscape: e.target.value === "l" })} data-testid="print-orientation">
                <option value="l">{t("print.landscape")}</option>
                <option value="p">{t("print.portrait")}</option>
              </select>
            </label>
            <label style={row}>
              {t("print.margin")}
              <input type="number" min={0} max={MAX_MARGIN_MM} step={1} value={setup.marginMm} disabled={busy} style={{ width: 60 }}
                onChange={(e) => change({ marginMm: Math.min(MAX_MARGIN_MM, Math.max(0, Number(e.target.value) || 0)) })} data-testid="print-margin" />
              mm
            </label>
            <label style={row}>
              <input type="checkbox" checked={setup.header} disabled={busy} onChange={(e) => change({ header: e.target.checked })} data-testid="print-header" />
              {t("print.header")}
            </label>
            {target === "key" ? (
              <div style={warn} data-testid="print-key-window-note">{t("print.key.windowNote")}</div>
            ) : (
              <>
                {check("text", t("saveSc.includeText"))}
                {check("roi", t("print.includeRoi"))}
                {check("orient", t("saveSc.includeOrient"))}
                {check("colorbar", t("saveSc.includeColorbar"))}
                {include.text && available("text") && <div style={warn} data-testid="print-text-warn">{t("print.textWarn")}</div>}
              </>
            )}
            <div style={note}>{t("print.burnedNote")}</div>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6, alignItems: "center", minWidth: PREVIEW_PX }}>
            <div style={previewBox}>
              {model ? (
                <div style={{ width: model.layout.pageW * PX_PER_MM * scale, height: model.layout.pageH * PX_PER_MM * scale, overflow: "hidden" }} data-testid="print-preview">
                  <div style={{ transform: `scale(${scale})`, transformOrigin: "top left", width: `${model.layout.pageW}mm` }}>
                    <PrintPages model={model} only={shownPage} />
                  </div>
                </div>
              ) : (
                <div style={{ color: "#ddd" }}>{layout ? t("saveSc.rendering") : t("print.noRoom")}</div>
              )}
            </div>
            {layout && (
              <div style={row}>
                <button type="button" disabled={shownPage === 0} onClick={() => setPage(shownPage - 1)} data-testid="print-prev">◀</button>
                <span data-testid="print-page-count">{`${shownPage + 1} / ${layout.pages.length}`}</span>
                <button type="button" disabled={shownPage >= layout.pages.length - 1} onClick={() => setPage(shownPage + 1)} data-testid="print-next">▶</button>
              </div>
            )}
            {info && <div style={note} data-testid="print-cell-info">{info}</div>}
          </div>
        </div>
        {!host && <div style={note} data-testid="print-browser-note">{t("print.browserNote")}</div>}
        {nothing && <div style={warn} data-testid="print-nothing">{t("print.nothing")}</div>}
        {error && <div style={errorBox} data-testid="print-error">{error}</div>}
        <div style={buttons}>
          <button type="button" onClick={onClose} disabled={busy} data-testid="print-cancel">{t("common.cancel")}</button>
          {host && (
            <button type="button" onClick={() => void savePdf()} disabled={busy || !model || nothing} data-testid="print-save-pdf">
              {t("print.savePdf")}
            </button>
          )}
          <button type="button" style={primary} onClick={() => void printOut()} disabled={busy || !model || nothing} data-testid="print-print">
            {busy ? t("print.saving") : t("print.print")}
          </button>
        </div>
      </div>
    </div>
  );
}

const backdrop: React.CSSProperties = {
  position: "fixed", inset: 0, background: "rgba(0,0,0,0.35)",
  display: "flex", alignItems: "center", justifyContent: "center", zIndex: 3000,
};
const card: React.CSSProperties = {
  maxWidth: "96vw", maxHeight: "94vh", overflow: "auto", background: "#fff", borderRadius: 10,
  boxShadow: "0 10px 40px rgba(0,0,0,0.3)", padding: 16, fontSize: 13, color: "#222",
  display: "flex", flexDirection: "column", gap: 10,
};
const titleBar: React.CSSProperties = { fontSize: 15, fontWeight: 600 };
const previewBox: React.CSSProperties = { width: PREVIEW_PX + 16, height: PREVIEW_PX + 16, background: "#667", display: "flex", alignItems: "center", justifyContent: "center" };
const row: React.CSSProperties = { display: "flex", alignItems: "center", gap: 8 };
const note: React.CSSProperties = { color: "#667", fontSize: 12 };
const warn: React.CSSProperties = { color: "#7a4b00", background: "#fdecc8", borderRadius: 4, padding: "6px 8px" };
const errorBox: React.CSSProperties = { color: "#a40000", background: "#fdecec", borderRadius: 4, padding: "6px 8px" };
const buttons: React.CSSProperties = { display: "flex", justifyContent: "flex-end", gap: 8 };
const primary: React.CSSProperties = { background: "#1a5fb4", color: "#fff", border: "1px solid #1a5fb4", borderRadius: 4, padding: "4px 12px" };

/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { Fragment, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  instanceDocumentUrl,
  ENCAPSULATED_PDF_SOP_CLASS,
  isVideoInstance,
  type Study,
  type Series,
  type StudyFilters,
  type StudyReportCount,
} from "./api";
import { useStudies } from "./hooks/useStudies";
import { useSeries } from "./hooks/useSeries";
import { useInstances } from "./hooks/useInstances";
import { useI18n } from "./i18n/i18n";
import { SeriesViewer } from "./viewer/SeriesViewer";
import { useToolPanelDefault } from "./viewer/toolPanelDefault";
import { seriesHeadingName } from "./seriesHeading";
import { LIST_LAYOUTS, isTreeOpen, pickFirstImageSeries, type ListLayout } from "./mainscreen/listLayout";
import { imageCount } from "./imageCount";
import { RtPlanPanel } from "./mainscreen/RtPlanPanel";
import { classifySeriesRenderability, type SeriesRenderability } from "./viewer/seriesRenderable";
import { VideoViewer } from "./viewer/VideoViewer";
import { type ViewerMode } from "./viewer/imageId";
import { useTableSort, applySort, sortIndicator, type SortState, type Accessor } from "./tableSort";
import { AiStudyCells, useFindingSummaries } from "./aifinding/AiStudyCells";
import { isAiSortKey, sortByAi } from "./aifinding/findingsLogic";
import { useStudyColumnCells, useSeriesColumnCells } from "./hooks/useListColumnCells";
import { ListColumnsDialog } from "./mainscreen/ListColumnsDialog";
import { cellView, seriesColumns, studyColumns, useListColumns, type ListColumn } from "./mainscreen/listColumns";
import type { ColumnCell } from "./api";
import { DicomDate } from "./i18n/dateFormat";
import { AlbumMissing, AlbumSelectionBar } from "./albums/AlbumSelectionBar";
import { missingUids, type AlbumView } from "./albums/albumView";
import { StudyActionsBar } from "./mainscreen/StudyActionsBar";
import { emptyConditions } from "./mainscreen/emptyConditions";
import { ymd } from "./mainscreen/savedSearch";
import { fetchHiddenStudies } from "./dbadmin/hiddenApi";

const PAGE_SIZE = 50;

// スタディ表の列ソート用アクセサ（numberOfInstances は数値=自然な数値順）。
/** スタディが持つモダリティの列挙（無ければ従来の単一値へフォールバック）。 */
const studyModalities = (s: Study): string =>
  s.modalities && s.modalities.length > 0 ? s.modalities.join(" / ") : (s.modality ?? "");

const STUDY_SORT: Record<string, Accessor<Study>> = {
  patientId: (s) => s.patientId,
  patientName: (s) => s.patientName,
  studyDate: (s) => s.studyDate,
  studyDescription: (s) => s.studyDescription,
  modality: (s) => studyModalities(s),
  numberOfInstances: (s) => imageCount(s),
};

// シリーズ表の列ソート用アクセサ（番号・枚数は数値順）。枚数は実際に数えたフレーム数があればそれ。
const SERIES_SORT: Record<string, Accessor<Series>> = {
  number: (s) => s.seriesNumber,
  modality: (s) => s.modality,
  description: (s) => s.seriesDescription,
  instanceCount: (s) => imageCount(s),
};

export function StudyList({
  filters,
  reloadKey,
  connecting = false,
  mode,
  onSelectStudy,
  onSelectSeries,
  onCheckedSeriesChange,
  previewHost,
  layout,
  onLayoutChange,
  seriesHost,
  albumView,
  albumVersion = 0,
  onAlbumChanged,
  onBusyChange,
  showHidden = false,
  onShowHiddenChange,
  onStudiesChanged,
  onCheckedChange,
  onClearPeriod,
}: {
  filters?: StudyFilters | null;
  reloadKey?: number;
  /** backend にまだつながっていない（起動の待ち）。検索せず「接続中…」を出す。 */
  connecting?: boolean;
  mode: ViewerMode;
  onSelectStudy?: (s: Study | null) => void;
  onSelectSeries?: (s: Series | null) => void;
  /** 行頭チェックで選んだシリーズ（選択中のスタディの中。2 本以上なら 3D を時相として開く入口に使う）。 */
  onCheckedSeriesChange?: (series: Series[]) => void;
  /**
   * シリーズプレビューの描画先（メイン画面下部のドック）。undefined なら一覧の末尾に置く（従来どおり）。
   * null はドックが閉じている状態で、プレビューは描かない（読み込まない）。
   */
  previewHost?: HTMLElement | null;
  /** 一覧の表示形式。undefined なら切り替えを出さず従来の表（table）。 */
  layout?: ListLayout;
  onLayoutChange?: (l: ListLayout) => void;
  /**
   * シリーズ一覧の描画先（上下 2 ペインのときの下のペイン）。undefined なら一覧の末尾に置く（従来どおり）。
   * null はペインがまだ無い間で、シリーズ一覧は描かない。
   */
  seriesHost?: HTMLElement | null;
  /** アルバムを表示中のとき。取得できなかった UID を「見つかりません」で出し、チェックしたスタディを外せる。 */
  albumView?: AlbumView | null;
  /** アルバムの一覧の取り直しの合図（追加・作成・削除のあとに親が増やす）。 */
  albumVersion?: number;
  /** アルバムの中身・一覧が変わった（追加・外した・作成）。親がアルバムの表示を取り直す。 */
  onAlbumChanged?: () => void;
  /**
   * 一覧の読み込み直しで失われる操作（2 ページ目以降を見ている・アルバム用にチェックしている）の最中か。
   * 親が、新しい検査が届いたときに自動で読み直してよいかを決めるために使う。
   */
  onBusyChange?: (busy: boolean) => void;
  /** 検索の一覧に、非表示にした検査も出す（standalone のみ）。 */
  showHidden?: boolean;
  onShowHiddenChange?: (show: boolean) => void;
  /** 一覧から削除・非表示などをした。親が一覧を読み直す。これが無ければ削除・非表示の操作を出さない。 */
  onStudiesChanged?: () => void;
  /**
   * 行頭のチェックが変わった（検索条件・再読込で捨てられたときは空）。親が、匿名化など
   * 「チェックしたスタディ」を対象にする操作へ渡すために使う。行の選択（クリック）とは別。
   */
  onCheckedChange?: (checkedStudies: Study[]) => void;
  /** 0 件の案内の「期間の条件を外す」。無ければボタンを出さない。 */
  onClearPeriod?: () => void;
}) {
  const { t } = useI18n();
  // 取得は hooks/useStudies に集約（モバイルシェルと共有。fw/mobile-ui-design.md §3.5）。
  // UID を名指しした一覧（アルバム・取り込み直後）は、非表示の検査も出して印を付ける。
  const manageable = mode === "standalone" && !!onStudiesChanged;
  const namedList = !!filters?.studyInstanceUid;
  const listFilters =
    manageable && filters && !namedList && !showHidden ? { ...filters, excludeHidden: true } : filters;
  const { studies, reportCounts, error } = useStudies(connecting ? null : listFilters, { reloadKey, withReportCounts: true });
  const [selectedStudy, setSelectedStudy] = useState<Study | null>(null);
  const [page, setPage] = useState(0);
  // アルバムに入れるためにチェックしたスタディ（行の選択とは別。検索条件・再読込で捨てる）。
  const [checked, setChecked] = useState<Set<string>>(new Set());
  // 非表示の検査の UID。null は未取得か取得できない。
  const [hiddenUids, setHiddenUids] = useState<Set<string> | null>(null);
  useEffect(() => {
    if (!manageable || connecting) {
      setHiddenUids(null);
      return;
    }
    let alive = true;
    fetchHiddenStudies()
      .then((u) => alive && setHiddenUids(new Set(u)))
      .catch(() => alive && setHiddenUids(null));
    return () => {
      alive = false;
    };
  }, [manageable, connecting, reloadKey, showHidden, filters?.studyInstanceUid]);
  // 利用者が足したタグ列（PC・ブラウザごとの設定）。値は表示中のページのスタディのぶんだけ取り寄せる。
  const listColumns = useListColumns();
  const stColumns = studyColumns(listColumns);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const { sort, toggleSort } = useTableSort();
  // ソート変更時は先頭ページへ（並び替え後の上位が見えるように）。
  const onSort = (key: string) => {
    // 件数の列は、多い順から
    toggleSort(key, isAiSortKey(key) ? "desc" : "asc");
    setPage(0);
  };

  const handleSelectStudy = (s: Study | null) => {
    setSelectedStudy(s);
    onSelectStudy?.(s);
    onSelectSeries?.(null); // スタディ変更時はシリーズ選択をリセット
  };

  const listBusy = page > 0 || checked.size > 0;
  useEffect(() => {
    onBusyChange?.(listBusy);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listBusy]);
  useEffect(() => {
    onCheckedChange?.((studies ?? []).filter((s) => checked.has(s.studyInstanceUid)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checked, studies]);

  // 検索条件・再読込キーが変わったら選択とページを初期化する（取得自体は useStudies が行う）。
  const filterKey = JSON.stringify(listFilters ?? null);
  useEffect(() => {
    setSelectedStudy(null);
    setPage(0);
    setChecked(new Set());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterKey, reloadKey]);

  // ページ分割の前に全件ソートする（ページ内だけの並び替えにならないように）。
  const ai = useFindingSummaries(mode === "standalone" && !connecting, reloadKey);
  // AI の実行の記録が 1 件も無い環境では、列を出さない
  const aiColumns = ai.byStudy.size > 0;
  const sortedStudies = aiColumns && sort && isAiSortKey(sort.key)
    ? sortByAi(studies ?? [], sort, ai.byStudy)
    : applySort(studies ?? [], sort, STUDY_SORT);
  const total = sortedStudies.length;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const current = Math.min(page, pageCount - 1);
  const pageStudies = studies ? sortedStudies.slice(current * PAGE_SIZE, current * PAGE_SIZE + PAGE_SIZE) : [];
  // ツリー: 選んだ検査の行の直下にシリーズを開く。選んだ検査が別のページにあるときは行が無いので、末尾に出す。
  const treeOpen = isTreeOpen(layout ?? "table", selectedStudy?.studyInstanceUid, pageStudies.map((s) => s.studyInstanceUid));
  const { cells: colCells } = useStudyColumnCells(pageStudies.map((s) => s.studyInstanceUid), stColumns, reloadKey);
  const toggleChecked = (uid: string) =>
    setChecked((prev) => {
      const next = new Set(prev);
      if (!next.delete(uid)) next.add(uid);
      return next;
    });
  const pageAllChecked = pageStudies.length > 0 && pageStudies.every((s) => checked.has(s.studyInstanceUid));
  const togglePage = () =>
    setChecked((prev) => {
      const next = new Set(prev);
      for (const s of pageStudies) {
        if (pageAllChecked) next.delete(s.studyInstanceUid);
        else next.add(s.studyInstanceUid);
      }
      return next;
    });
  // アルバムにあるのに一覧に出てこなかった（削除された）UID。取得が済んだ一覧に対してだけ数える。
  const missing = albumView && studies && !error ? missingUids(albumView.uids, studies) : [];
  const empty = studies && studies.length === 0 && filters ? emptyConditions(filters, ymd(new Date()), t) : null;

  return (
    <section style={{ marginTop: 28 }}>
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", marginBottom: 8 }}>
        <h2 style={{ fontSize: 18, margin: 0 }}>{t("study.list.title")}</h2>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          {layout && onLayoutChange && (
            <div role="group" aria-label={t("main.layout.label")} style={{ display: "flex" }}>
              {LIST_LAYOUTS.map((l, i) => (
                <button
                  key={l}
                  type="button"
                  data-testid={`list-layout-${l}`}
                  aria-pressed={layout === l}
                  onClick={() => onLayoutChange(l)}
                  style={{
                    ...pageBtn,
                    borderRadius: i === 0 ? "6px 0 0 6px" : i === LIST_LAYOUTS.length - 1 ? "0 6px 6px 0" : 0,
                    marginLeft: i === 0 ? 0 : -1,
                    background: layout === l ? "#e1ecf6" : "#fff",
                    fontWeight: layout === l ? 600 : 400,
                  }}
                >
                  {t(`main.layout.${l}`)}
                </button>
              ))}
            </div>
          )}
          {studies && <span style={{ fontSize: 13, color: "#5a6672" }}>{t("study.list.total", { n: total })}</span>}
          {manageable && onShowHiddenChange && !namedList && hiddenUids && (hiddenUids.size > 0 || showHidden) && (
            <label style={{ fontSize: 13, color: "#5a6672", display: "flex", alignItems: "center", gap: 4 }}>
              <input
                type="checkbox"
                data-testid="study-show-hidden"
                checked={showHidden}
                onChange={(e) => onShowHiddenChange(e.target.checked)}
              />
              {t("study.hidden.show", { n: hiddenUids.size })}
            </label>
          )}
          <button type="button" data-testid="list-columns-button" style={pageBtn} onClick={() => setColumnsOpen(true)}>
            {t("listCol.button")}
          </button>
        </div>
      </div>

      {connecting && <div style={{ color: "#888" }}>{t("app.connecting")}</div>}
      {!connecting && filters == null && <div style={{ color: "#888" }}>{t("study.prompt")}</div>}
      {error && <div style={{ color: "#b00020" }}>{t("common.fetchError", { error })}</div>}
      {!connecting && filters != null && !error && !studies && <div>{t("common.loading")}</div>}
      {studies && studies.length === 0 && !empty && <div style={{ color: "#666" }}>{t("study.empty")}</div>}
      {empty && (
        <div data-testid="study-empty-conditions" style={emptyBox}>
          <div style={{ fontWeight: 600 }}>{t("study.empty.filtered")}</div>
          <div>{t("study.empty.conditions")}</div>
          {empty.lines.map((line) => (
            <div key={line}>・{line}</div>
          ))}
          {manageable && !showHidden && !!hiddenUids?.size && <div>・{t("study.empty.hidden")}</div>}
          {empty.hasPeriod && onClearPeriod && (
            <button type="button" data-testid="study-empty-clear-period" style={emptyButton} onClick={onClearPeriod}>
              {t("study.empty.clearPeriod")}
            </button>
          )}
        </div>
      )}

      <AlbumSelectionBar
        selected={Array.from(checked)}
        view={albumView ?? null}
        version={albumVersion}
        onChanged={() => {
          setChecked(new Set());
          onAlbumChanged?.();
        }}
      />

      {manageable && (
        <StudyActionsBar
          selected={sortedStudies.filter((s) => checked.has(s.studyInstanceUid))}
          hiddenUids={hiddenUids}
          onDone={() => {
            setChecked(new Set());
            handleSelectStudy(null); // 消えた・隠れた検査を選んだままにしない
            onStudiesChanged?.();
          }}
        />
      )}

      {ai.failed && <div data-testid="ai-summary-error" style={{ color: "#8a4b00", fontSize: 12 }}>{t("findings.col.error")}</div>}

      {studies && studies.length > 0 && (
        <table style={{ borderCollapse: "collapse", width: "100%", fontSize: 13 }}>
          <thead>
            <tr style={{ textAlign: "left", borderBottom: "2px solid #ddd" }}>
              <th style={{ padding: "6px 10px", width: 28 }}>
                <input
                  type="checkbox"
                  data-testid="study-check-all"
                  aria-label={t("album.col.select")}
                  checked={pageAllChecked}
                  onChange={togglePage}
                />
              </th>
              <Th sortKey="patientId" sort={sort} onSort={onSort}>{t("field.patientId")}</Th>
              <Th sortKey="patientName" sort={sort} onSort={onSort}>{t("field.patientName")}</Th>
              <Th sortKey="studyDate" sort={sort} onSort={onSort}>{t("field.studyDate")}</Th>
              <Th sortKey="studyDescription" sort={sort} onSort={onSort}>{t("field.description")}</Th>
              <Th sortKey="modality" sort={sort} onSort={onSort}>{t("field.modality")}</Th>
              <Th sortKey="numberOfInstances" sort={sort} onSort={onSort}>{t("field.instanceCount")}</Th>
              <Th>{t("field.report")}</Th>
              {aiColumns && (
                <>
                  <Th sortKey="aiNeedsReview" sort={sort} onSort={onSort} title={t("findings.col.hint")} testId="ai-col-needs-review">{t("findings.col.needsReview")}</Th>
                  <Th sortKey="aiUnreviewed" sort={sort} onSort={onSort} title={t("findings.col.hint")} testId="ai-col-unreviewed">{t("findings.col.unreviewed")}</Th>
                  <Th title={t("findings.col.hint")} testId="ai-col-top">{t("findings.col.top")}</Th>
                </>
              )}
              {stColumns.map((c) => (
                <Th key={c.id} title={t("listCol.noSort")} testId={`list-col-head-${c.id}`}>{c.label || c.id}</Th>
              ))}
            </tr>
          </thead>
          <tbody>
            {pageStudies.map((s) => {
              const selected = s.studyInstanceUid === selectedStudy?.studyInstanceUid;
              const isHidden = !!hiddenUids?.has(s.studyInstanceUid);
              return (
                <Fragment key={s.studyInstanceUid}>
                <tr
                  data-testid={`study-row-${s.studyInstanceUid}`}
                  data-hidden={isHidden || undefined}
                  onClick={() => handleSelectStudy(selected ? null : s)}
                  style={{
                    color: isHidden ? "#8a949e" : undefined,
                    borderBottom: "1px solid #eee",
                    cursor: "pointer",
                    background: selected ? "#eaf3fb" : "transparent",
                  }}
                >
                  <td style={{ padding: "6px 10px" }} onClick={(e) => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      data-testid={`study-check-${s.studyInstanceUid}`}
                      aria-label={t("album.col.select")}
                      checked={checked.has(s.studyInstanceUid)}
                      onChange={() => toggleChecked(s.studyInstanceUid)}
                    />
                  </td>
                  <Td>
                    {isHidden && <span data-testid="study-hidden-badge" style={hiddenBadge}>{t("study.hidden.badge")}</span>}
                    {s.patientId || "—"}
                  </Td>
                  <Td>{s.patientName || "—"}</Td>
                  <Td>{s.studyDate ? <DicomDate value={s.studyDate} /> : "—"}</Td>
                  <Td>{s.studyDescription || "—"}</Td>
                  <Td>{studyModalities(s) || "—"}</Td>
                  <Td>{imageCount(s)}</Td>
                  <Td><ReportBadge count={reportCounts[s.studyInstanceUid]} /></Td>
                  {aiColumns && <AiStudyCells summary={ai.byStudy.get(s.studyInstanceUid)} />}
                  {stColumns.map((c) => (
                    <ColumnTd key={c.id} column={c} cell={colCells?.[s.studyInstanceUid]?.[c.id]} />
                  ))}
                </tr>
                {selected && treeOpen && (
                  <tr data-testid="series-tree-row">
                    <td colSpan={8 + (aiColumns ? 3 : 0) + stColumns.length} style={{ padding: 0 }}>
                      <SeriesNavigator
                        key={s.studyInstanceUid}
                        study={s}
                        mode={mode}
                        onSelectSeries={onSelectSeries}
                        onCheckedSeriesChange={onCheckedSeriesChange}
                        previewHost={previewHost}
                        tree
                      />
                    </td>
                  </tr>
                )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      )}

      {total > PAGE_SIZE && (
        <div style={{ display: "flex", alignItems: "center", gap: 12, marginTop: 10, fontSize: 13 }}>
          <button onClick={() => setPage((p) => Math.max(0, p - 1))} disabled={current === 0} style={pageBtn}>
            ‹ {t("page.prev")}
          </button>
          <span style={{ color: "#5a6672" }}>
            {t("page.indicator", {
              from: current * PAGE_SIZE + 1,
              to: Math.min(total, current * PAGE_SIZE + PAGE_SIZE),
              total,
              page: current + 1,
              pages: pageCount,
            })}
          </span>
          <button
            onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
            disabled={current >= pageCount - 1}
            style={pageBtn}
          >
            {t("page.next")} ›
          </button>
        </div>
      )}

      {albumView && <AlbumMissing view={albumView} missing={missing} onChanged={() => onAlbumChanged?.()} />}

      <ListColumnsDialog open={columnsOpen} onClose={() => setColumnsOpen(false)} />

      {selectedStudy && !treeOpen && (
        <SeriesNavigator
          key={selectedStudy.studyInstanceUid}
          study={selectedStudy}
          mode={mode}
          onSelectSeries={onSelectSeries}
          onCheckedSeriesChange={onCheckedSeriesChange}
          previewHost={previewHost}
          seriesHost={seriesHost}
        />
      )}
    </section>
  );
}

const hiddenBadge: React.CSSProperties = {
  display: "inline-block",
  marginRight: 6,
  padding: "0 5px",
  border: "1px solid #b8c0c9",
  borderRadius: 4,
  fontSize: 11,
  color: "#5a6672",
  background: "#f1f3f5",
};

const pageBtn: React.CSSProperties = {
  padding: "4px 12px",
  border: "1px solid #cdd5de",
  borderRadius: 6,
  background: "#fff",
  cursor: "pointer",
  fontSize: 13,
};

function SeriesNavigator({
  study,
  mode,
  onSelectSeries,
  onCheckedSeriesChange,
  previewHost,
  seriesHost,
  tree = false,
}: {
  study: Study;
  /** ツリー形式: 検査の行の直下に子ノードとして描く。 */
  tree?: boolean;
  mode: ViewerMode;
  onSelectSeries?: (s: Series | null) => void;
  /** 行頭チェックで選んだシリーズ（選択中のスタディの中。2 本以上なら 3D を時相として開く入口に使う）。 */
  onCheckedSeriesChange?: (series: Series[]) => void;
  /** シリーズ一覧の描画先。要素のとき（上下 2 ペイン）は、検査を選んだら最初の画像シリーズを自動で選ぶ。 */
  seriesHost?: HTMLElement | null;
  /**
   * シリーズプレビューの描画先（メイン画面下部のドック）。undefined なら一覧の末尾に置く（従来どおり）。
   * null はドックが閉じている状態で、プレビューは描かない（読み込まない）。
   */
  previewHost?: HTMLElement | null;
}) {
  const { t } = useI18n();
  const { series, error } = useSeries(study.studyInstanceUid);
  const [selectedSeries, setSelectedSeries] = useState<Series | null>(null);
  // 行頭チェック（親へは一覧の順で渡す）。行の選択（クリック）とは独立。
  const [checkedUids, setCheckedUids] = useState<Set<string>>(() => new Set());
  const toggleCheckedSeries = (uid: string) => setCheckedUids((prev) => {
    const next = new Set(prev);
    if (next.has(uid)) next.delete(uid); else next.add(uid);
    return next;
  });
  useEffect(() => {
    onCheckedSeriesChange?.((series ?? []).filter((se) => checkedUids.has(se.seriesInstanceUid)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checkedUids, series]);
  const seColumns = seriesColumns(useListColumns());
  const { sort: seSort, toggleSort: toggleSeSort } = useTableSort();
  const sortedSeries = applySort(series ?? [], seSort, SERIES_SORT);
  const { cells: seCells } = useSeriesColumnCells(study.studyInstanceUid, seColumns);

  const headingName = seriesHeadingName(selectedSeries);

  const handleSelectSeries = (se: Series | null) => {
    setSelectedSeries(se);
    onSelectSeries?.(se);
  };

  // スタディが変わったらシリーズ選択を捨てる（取得自体は useSeries が行う）。
  useEffect(() => {
    setSelectedSeries(null);
    setCheckedUids(new Set());
  }, [study.studyInstanceUid]);

  // 上下 2 ペインのときは、検査を選んだら最初の画像シリーズを開く（スクロールもクリックも要らない）。
  // 1 検査につき 1 回だけ（利用者が選択を外したあとに勝手に選び直さない）。親が key で検査ごとに作り直す。
  const autoPicked = useRef(false);
  useEffect(() => {
    if (!(seriesHost || tree) || !series || autoPicked.current) return;
    autoPicked.current = true;
    const first = pickFirstImageSeries(series);
    if (first) handleSelectSeries(first);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seriesHost, tree, series]);

  // 上下 2 ペイン: ペインが出来るまで（null）は描かない。ペインがあれば portal で描く。undefined は従来どおり一覧の末尾。
  if (seriesHost === null) return null;
  const panelStyle: React.CSSProperties = tree
    ? { margin: "2px 0 8px 22px", padding: "6px 12px", background: "#f7f9fb", borderLeft: "3px solid #9fbfdc" }
    : seriesHost
      ? { padding: "8px 14px", background: "#f7f9fb" }
      : { marginTop: 16, padding: "12px 14px", background: "#f7f9fb", borderRadius: 6 };
  const panel = (
    <div data-testid="series-panel" style={panelStyle}>
      <h3 style={{ fontSize: 15, margin: "0 0 8px" }}>
        {headingName ? t("series.title", { name: headingName }) : t("series.titleNone")}
      </h3>
      {error && <div style={{ color: "#b00020" }}>{error}</div>}
      {!error && !series && <div>{t("common.loading")}</div>}
      {series && series.length === 0 && <div style={{ color: "#666" }}>{t("series.empty")}</div>}

      {series && series.length > 0 && (
        <table style={{ borderCollapse: "collapse", width: "100%", fontSize: 13 }}>
          <thead>
            <tr style={{ textAlign: "left", borderBottom: "1px solid #dde3ea" }}>
              <Th>
                <input
                  type="checkbox" data-testid="series-check-all"
                  title={t("series.check.all")}
                  checked={series.length > 0 && series.every((se) => checkedUids.has(se.seriesInstanceUid))}
                  onChange={(e) => setCheckedUids(e.target.checked ? new Set(series.map((se) => se.seriesInstanceUid)) : new Set())}
                />
              </Th>
              <Th sortKey="number" sort={seSort} onSort={toggleSeSort} testId="series-sort-number">{t("field.number")}</Th>
              <Th sortKey="modality" sort={seSort} onSort={toggleSeSort} testId="series-sort-modality">{t("field.modality")}</Th>
              <Th sortKey="description" sort={seSort} onSort={toggleSeSort} testId="series-sort-description">{t("field.description")}</Th>
              <Th sortKey="instanceCount" sort={seSort} onSort={toggleSeSort} testId="series-sort-instanceCount">{t("field.instanceCount")}</Th>
              {seColumns.map((c) => (
                <Th key={c.id} title={t("listCol.noSort")}>{c.label || c.id}</Th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sortedSeries.map((se) => {
              const selected = se.seriesInstanceUid === selectedSeries?.seriesInstanceUid;
              return (
                <tr
                  key={se.seriesInstanceUid}
                  data-testid={`series-row-${se.seriesInstanceUid}`}
                  onClick={() => handleSelectSeries(selected ? null : se)}
                  style={{
                    borderBottom: "1px solid #eef1f4",
                    cursor: "pointer",
                    background: selected ? "#e1ecf6" : "transparent",
                  }}
                >
                  <Td>
                    <input
                      type="checkbox" data-testid={`series-check-${se.seriesInstanceUid}`}
                      title={t("series.check.one")}
                      checked={checkedUids.has(se.seriesInstanceUid)}
                      onClick={(e) => e.stopPropagation()}
                      onChange={() => toggleCheckedSeries(se.seriesInstanceUid)}
                    />
                  </Td>
                  <Td>{se.seriesNumber ?? "—"}</Td>
                  <Td>{se.modality || "—"}</Td>
                  <Td>{se.seriesDescription || "—"}</Td>
                  <Td>{imageCount(se)}</Td>
                  {seColumns.map((c) => (
                    <ColumnTd key={c.id} column={c} cell={seCells?.[se.seriesInstanceUid]?.[c.id]} />
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      )}

      {selectedSeries && (
        <InstanceList study={study} series={selectedSeries} mode={mode} previewHost={previewHost} />
      )}
    </div>
  );
  return seriesHost ? createPortal(panel, seriesHost) : panel;
}

/** instances 未取得の間は「開ける」として扱い、ビューア表示は hasImages 側で抑える。 */
const RENDERABLE_UNKNOWN: SeriesRenderability = { renderable: true, kind: null, by: null };

function InstanceList({
  study,
  series,
  mode,
  previewHost,
}: {
  study: Study;
  series: Series;
  mode: ViewerMode;
  previewHost?: HTMLElement | null;
}) {
  const { t } = useI18n();
  const { instances, error } = useInstances(study.studyInstanceUid, series.seriesInstanceUid);

  const hasImages = !!instances && instances.length > 0;
  // Encapsulated PDF はピクセルが無く 2D 画像ビューアで表示できないため、文書パネルで開く。
  const isPdf = hasImages && instances![0].sopClassUid === ENCAPSULATED_PDF_SOP_CLASS;
  // ピクセルを持たない SOP クラス（RTSTRUCT / SR / PR …）は画像ビューアで開けない。
  // 判定は代表インスタンスの SOP クラスで行う（シリーズ一覧の値より確実）。
  const nonImage = hasImages
    ? classifySeriesRenderability({ sopClassUid: instances![0].sopClassUid, modality: series.modality })
    : RENDERABLE_UNKNOWN;
  // 動画(Video Photographic/Endoscopic/Microscopic、および H.264 等で包まれたシリーズ)は
  // wadouri の画像ビューアでは表示できず、専用の VideoViewer（/rendered の video/mp4 を
  // <video> 再生）で表示する。
  const isVideo = hasImages && isVideoInstance(instances![0]);
  const toolPanelDefault = useToolPanelDefault();
  // web はピクセルを BFF(WADO-RS)経由で取得して表示（standalone と同一の StackViewport 経路）。
  const viewer =
    hasImages && instances ? (
      <SeriesViewer
        instances={instances}
        mode={mode}
        studyUid={study.studyInstanceUid}
        seriesUid={series.seriesInstanceUid}
        fillHeight
        showControls={toolPanelDefault ?? false}
      />
    ) : null;

  return (
    <div style={{ marginTop: 10, color: "#445" }}>
      {error && <div style={{ color: "#b00020" }}>{error}</div>}
      {!error && !instances && <div>{t("common.loading")}</div>}
      {instances && (
        <div style={{ fontSize: 12 }}>
          {t("instance.count", { n: instances.length })}
          {instances.length > 0 &&
            " " +
              t("instance.range", {
                from: instances[0].instanceNumber ?? "?",
                to: instances[instances.length - 1].instanceNumber ?? "?",
              })}
        </div>
      )}

      {/* PDF（Encapsulated PDF）: 画像ビューアではなく文書として開く/保存する。 */}
      {isPdf && instances && (
        <div style={{ marginTop: 10 }}>
          {instances.map((inst) => (
            <div
              key={inst.sopInstanceUid}
              style={{ display: "flex", alignItems: "center", gap: 10, padding: "6px 0" }}
            >
              <span style={{ fontSize: 13 }}>📄 PDF #{inst.instanceNumber ?? "?"}</span>
              <button onClick={() => window.open(instanceDocumentUrl(inst.sopInstanceUid), "_blank")} style={docBtn}>
                {t("doc.open")}
              </button>
              <a href={instanceDocumentUrl(inst.sopInstanceUid, true)} download style={docLink}>
                {t("doc.download")}
              </a>
            </div>
          ))}
        </div>
      )}

      {/* 動画（Video Photographic/Endoscopic/Microscopic）: standalone は VideoViewer で再生。
          web は /rendered（索引ローカルファイル前提）が使えないため今後対応の案内。 */}
      {isVideo && instances && mode === "standalone" &&
        instances.map((inst) => (
          <div key={inst.sopInstanceUid} style={{ marginTop: 10 }}>
            {instances.length > 1 && (
              <div style={{ fontSize: 13, color: "#445" }}>🎞 #{inst.instanceNumber ?? "?"}</div>
            )}
            <VideoViewer sopInstanceUid={inst.sopInstanceUid} />
          </div>
        ))}
      {isVideo && mode !== "standalone" && (
        <div style={{ marginTop: 10, fontSize: 13, color: "#8a6d3b" }}>
          🎞 {t("video.webUnsupported")}
        </div>
      )}

      {/* ピクセルを持たないシリーズ: 画像ビューアを出さず、何であるかを説明する。
          （以前は開こうとして Cornerstone が "The pixel data is missing" で reject し、
            コンソールに未処理例外が出るだけでユーザーには無反応に見えていた。） */}
      {!nonImage.renderable && series.modality !== "RTPLAN" && (
        <div data-testid="series-non-image-notice" style={nonImageNotice}>
          {t("series.nonImage", { kind: nonImage.kind ?? "" })}
        </div>
      )}

      {/* RT Plan は画像ではないので、ビームの一覧を画像の代わりに出す。 */}
      {series.modality === "RTPLAN" && hasImages &&
        (previewHost === undefined ? (
          <RtPlanPanel studyUid={study.studyInstanceUid} seriesUid={series.seriesInstanceUid} />
        ) : previewHost &&
          createPortal(<RtPlanPanel studyUid={study.studyInstanceUid} seriesUid={series.seriesInstanceUid} />, previewHost))}

      {/* シリーズビューア（スライス送り・シネ・5D・オーバーレイ On/Off のコントローラ）。 */}
      {previewHost === undefined && hasImages && !isPdf && !isVideo && nonImage.renderable && instances && (
        <div style={previewBox}>{viewer}</div>
      )}
      {/* ドック（メイン画面下部）に描く。閉じている（null）間は描かない＝読み込まない。 */}
      {previewHost && hasImages && !isPdf && !isVideo && nonImage.renderable && instances &&
        createPortal(<div style={dockBox}>{viewer}</div>, previewHost)}
    </div>
  );
}

// シリーズプレビュー: 幅いっぱい、高さはウィンドウ高に追従（画像はこの枠の中央に Fit 表示。ツールは既定で畳む）。
// 240px の根拠（実測）: スクロール領域の高さは 100vh − 137px（メニュー・ツールバー・ステータスバー）で、
// その上に表・見出しが 103px 分ある。末尾までスクロールすると窓高 600/900/1200 のいずれでも
// プレビュー全体が領域内に収まる。小さい窓でも 320px は確保する。
const previewBox: React.CSSProperties = {
  marginTop: 10,
  display: "flex",
  flexDirection: "column",
  height: "max(320px, calc(100vh - 240px))",
};

// ドックの本体いっぱいに広げる（高さはドック側で決める）。
const dockBox: React.CSSProperties = { flex: 1, minHeight: 0, display: "flex", flexDirection: "column" };

/** ピクセルを持たないシリーズの説明ボックス（PDF / 動画の案内と同じ調子）。 */
const nonImageNotice: React.CSSProperties = {
  marginTop: 10,
  fontSize: 13,
  color: "#8a6d3b",
};

const docBtn: React.CSSProperties = {
  padding: "4px 12px",
  border: "1px solid #cdd5de",
  borderRadius: 6,
  background: "#0b5cad",
  color: "#fff",
  cursor: "pointer",
  fontSize: 13,
};
const docLink: React.CSSProperties = { fontSize: 13, color: "#0b5cad" };

/** レポート有無セル（旧 GRAPHY `ReportCellRenderer` 相当）: 確定=青●、下書きのみ=橙○、件数併記。 */
function ReportBadge({ count }: { count: StudyReportCount | undefined }) {
  const { t } = useI18n();
  if (!count || count.reportState === "none") return <span style={{ color: "#ccc" }}>—</span>;
  const isFinal = count.reportState === "report";
  const n = isFinal ? count.reportCount : count.draftCount;
  return (
    <span
      title={t(isFinal ? "study.report.final" : "study.report.draft", { count: n })}
      style={{ display: "inline-flex", alignItems: "center", gap: 5, color: isFinal ? "#0b5cad" : "#c67c00" }}
    >
      <span style={{ fontSize: 14, lineHeight: 1 }}>{isFinal ? "●" : "○"}</span>
      <span style={{ fontSize: 12 }}>{n}</span>
    </span>
  );
}

function Th({
  children,
  sortKey,
  sort,
  onSort,
  title,
  testId,
}: {
  children?: React.ReactNode;
  sortKey?: string;
  sort?: SortState | null;
  onSort?: (key: string) => void;
  /** 吹き出し。並び替えできない列で、押しても何も起きない理由を伝える。 */
  title?: string;
  testId?: string;
}) {
  const clickable = !!sortKey && !!onSort;
  return (
    <th
      title={title}
      data-testid={testId}
      onClick={clickable ? () => onSort!(sortKey!) : undefined}
      style={{
        padding: "6px 10px",
        color: "#666",
        fontWeight: 600,
        whiteSpace: "nowrap",
        cursor: clickable ? "pointer" : undefined,
        userSelect: clickable ? "none" : undefined,
      }}
    >
      {children}
      {sortKey ? sortIndicator(sort ?? null, sortKey) : ""}
    </th>
  );
}

function Td({ children }: { children: React.ReactNode }) {
  return <td style={{ padding: "6px 10px" }}>{children}</td>;
}

/**
 * 足したタグ列のセル。タグが無い（—）と値が空（空欄）を区別し、読めないときは理由の印（☁ / ⚠）と吹き出し。
 * 長い値は省略記号で切り、全文は吹き出し。
 */
function ColumnTd({ column, cell }: { column: ListColumn; cell: ColumnCell | undefined }) {
  const { t } = useI18n();
  const v = cellView(cell);
  const title = v.titleKey ? t(v.titleKey) : v.kind === "value" ? v.text : undefined;
  return (
    <td
      data-testid={`list-col-${column.id}`}
      data-kind={v.kind}
      title={title}
      style={{ padding: "6px 10px", maxWidth: 260, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
    >
      {v.text}
    </td>
  );
}

const emptyBox: React.CSSProperties = {
  border: "1px solid #cfd8e3",
  borderRadius: 8,
  padding: "14px 16px",
  background: "#fff",
  fontSize: 14,
  lineHeight: 1.7,
};
const emptyButton: React.CSSProperties = {
  marginTop: 10,
  padding: "7px 16px",
  border: "none",
  borderRadius: 6,
  background: "#0b5cad",
  color: "#fff",
  cursor: "pointer",
  fontSize: 14,
};

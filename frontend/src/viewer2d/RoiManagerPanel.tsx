/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * ROI マネージャ（右サイドパネル, M1）。
 *
 * 2 つの区画に分ける。
 *  - ROI: 保存形式によらず 1 件 1 行。形の ROI（annotation の面積・線・点）、塗りの ROI
 *    （labelmap の segment 1 つにつき 1 行）、パラメトリック球。行モデルは `viewer/roiRows.ts`。
 *  - 計測: 長さ・角度・プローブなど（ROI ではない）。
 * 設計: `fw/roi-manager-design.md` / `fw/roi-mask-model.md` §10。
 */
import { proposerName, reviewOf } from "../viewer/roiProposal";
import { acceptProposal, isUnacceptedRoi } from "../viewer/roiProposalWatch";
import { formatPadding } from "../viewer/roiStatsText";
import { selectRois, toggleRoiSelection } from "../viewer/roiInteriorGrab";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { eventTarget, getRenderingEngine, Enums as csEnums } from "@cornerstonejs/core";
import {
  annotation as csAnnotation,
  segmentation as csSeg,
  Enums as csToolsEnums,
  utilities as csToolsUtilities,
} from "@cornerstonejs/tools";
import { ENGINE_ID } from "../viewer/Viewer2D";
import { formatScope, getRoiMaskMeta, setRoiMaskMeta, subscribeRoiMaskStore, getSegEditTarget, getMaskSegments, isEditOff, setEditOff } from "../viewer/roiMaskStore";
import { spansPatients } from "../viewer/roiInteriorGrab";
import { removeRois } from "../viewer/roiDelete";
import { activateMask, getSegmentVisible, setSegmentVisible, removeMaskSegment } from "../viewer/segmentation";
import { fetchSettings } from "../settings/settingsApi";
import { exportMaskAsSeg, segExportRefusal, segOverlapOf, type SegOverlap } from "../viewer/segExport";
import { SegExportDialog, type SegExportChoice } from "./SegExportDialog";
import { canConvertMeasureToRoi } from "../viewer/measureToRoi";
import { exportRoisAsRtStruct } from "../viewer/rtstructExport";
import { hasRtProblem, importRtStructForCurrentView, type RtStructOutcome } from "../viewer/rtstructImport";
import { hasSegProblem, importSegForCurrentView, type SegCandidate, type SegImportOutcome } from "../viewer/segImport";
import { regridText, RtStructResultDialog, SegPickDialog, SegResultDialog } from "./SegImportDialogs";
import { LoadingSpinner } from "../viewer/LoadingSpinner";
import { emitToast } from "../viewer/toast";
import { isRoiLocked, setRoiLocked } from "../viewer/roiLock";
import { planDelete, sameNameRows } from "../viewer/roiBulkDelete";
import { RoiBulkBar } from "./RoiBulkBar";
import { RoiRenameDialog } from "./RoiRenameDialog";
import { PhaseScopeSelect, PhaseSplitButton } from "./MaskPhaseControls";
import { phaseInfo } from "../viewer/maskPhases";
import { subscribePhaseView } from "../viewer/phaseStacks";
import { showsPhaseSeries } from "../viewer/viewerContext";
import { planRename } from "../viewer/roiRename";
import { ToolIcon } from "../icons/ToolIcon";
import { TOOL_IDS } from "../viewer/toolIds";
import { emitSeriesRefresh } from "../viewer/viewerRefresh";
import { exportRoisAsGsps } from "../viewer/gspsExport";
import { emitDbChanged } from "../dbEvents";
import { combineRois, splitMask, roiToMask, withTempMask, isAreaRoi, resolveRoiStack, type BoolOp, type RoiOperand, type SplitConnectivity } from "../viewer/roiBooleanOps";
import { MorphologyDialog } from "./MorphologyDialog";
import { MaskReplaceDialog } from "./MaskReplaceDialog";
import { MaskRangeDialog } from "./MaskRangeDialog";
import type { MaskReplaceContext, ReplaceRoi } from "../viewer/maskReplaceSource";
import { loadMorphSource, type MorphOperand } from "../viewer/roiMorphology";
import { nextGroupNumber, planGroup, unresolvedMembers } from "../viewer/roiGroups";
import { buildRoiPanelModel, type MeasureRow, type PaintedRoiRow, type RoiPanelModel, type RoiRow, type RoiRowEnv, type RowOwner, type ShapeRoiRow, phaseOfSeries, uniqueSeries, isShown } from "../viewer/roiRows";
import { sphereFromCircleRoi, createSphere3DFromCircleRoi, bakeSolid3D, solidRefImageId, splitMaskToSlices, maskVolumeStats, maskSliceSummary, type MaskVolumeStats, type MaskSliceSummary } from "../viewer/roi3d";
import { revealNearestPainted, stepToPainted } from "../viewer/maskReveal";
import { getRoi3d, listRoi3d, updateRoi3d, removeRoi3d, subscribeRoi3d, selectRoi3d, selectedRoi3dId, listMeasure3d, removeMeasure3d, subscribeMeasure3d, updateMeasure3d } from "../viewer/roiLedger";
import { RoiItemHeader, SolidRoiInfo } from "../viewer/solidRoiRows";
import { measureDistanceMm, type Measure3d } from "../viewer/roiMeasure3d";
import { solidRadius, withSize, type Roi3dBox } from "../viewer/roi3dBox";
import { annotationsToImageJDtos } from "../viewer/imagejExport";
import { importImageJDtos } from "../viewer/imagejImport";
import { exportImageJRoiSet, importImageJRoiSet } from "../api";
import { saveRoiNow, subscribeRoiSave } from "../viewer/roiSaveStore";
import { RoiMetaEditDialog } from "./RoiMetaEditDialog";
import { SyncedNameInput } from "./SyncedNameInput";
import { RoiStatsDialog, type RoiStatsTarget } from "./RoiStatsDialog";
import { DvhDialog } from "./DvhDialog";
import { RoiSeriesTableDialog } from "./RoiSeriesTableDialog";
import type { Study } from "../api";
import { useI18n } from "../i18n/i18n";
import { groupEdits } from "../viewer/editHistory";
import { EditUndoBar } from "./EditUndoBar";
import { getRoiRowSelection, setRoiRowSelection, subscribeRoiRowSelection } from "../viewer/roiRowSelection";
import { useDateFormat, formatClockTime } from "../i18n/dateFormat";
import { useFusionMeasure } from "../viewer/fusionMeasureContext";
import { NumField } from "./WandDialog";
import { formatNumber, valueUnitLabel } from "../viewer/roiStatsText";
import { meanTimesVolumeLabelKey } from "../viewer/maskStatsCore";
import { EyeIcon } from "./EyeIcon";
import { MaskToContourButton } from "./MaskToContourButton";
import type { MaskReplaceContextResult, MaskToContoursResult } from "../viewer/viewerCommands";
import { FillToggle } from "./FillToggle";
import { installRoiFill, roiFillOpacity } from "../viewer/roiFill";
import { foldKey, toggleFold, type FoldList } from "./roiFold";
import EditRulesBox from "./EditRulesBox";
import PaintedRowMenu from "./PaintedRowMenu";
import SubtractDialog, { type SubtractChoice } from "./SubtractDialog";
import { setRuleAreas } from "../viewer/editRules";
import { isSegmentLocked, setSegmentLocked } from "../viewer/writeGuard";

const LABELMAP = csToolsEnums.SegmentationRepresentations.Labelmap;

/**
 * 全ビューポートを再描画（スタイル変更の即時反映）。画像の再描画だけでは、図形 ROI（SVG の層）と塗り ROI の見た目は
 * 変わらない（スタイルの書き込みは再描画を起こさない）ので、注釈と塗りの再描画も指示する。
 */
function renderAll(): void {
  try {
    const engine = getRenderingEngine(ENGINE_ID);
    if (!engine) return;
    engine.render();
    const ids = engine.getViewports().map((v) => v.id);
    csToolsUtilities.triggerAnnotationRenderForViewportIds(ids);
    for (const id of ids) csToolsUtilities.segmentation.triggerSegmentationRender(id);
  } catch {
    /* ignore */
  }
}

/** #rrggbb → "rgb(r,g,b)"。 */
function hexToRgb(hex: string): string {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return "rgb(255,255,0)";
  return `rgb(${parseInt(m[1], 16)},${parseInt(m[2], 16)},${parseInt(m[3], 16)})`;
}

/** 塗りの ROI の統計・演算が対象にする segment。segment が 1 つだけなら行＝マスク全体（従来どおり非ゼロすべて）。 */
function segFilterOf(r: Pick<PaintedRoiRow, "single" | "segIndex">): number | undefined {
  return r.single ? undefined : r.segIndex;
}

/** ROI マネージャが一覧に出す、画面上のシリーズ（タイル）。 */
export interface PanelSeries {
  patientKey: string;
  patientName: string;
  seriesUid: string;
  /** 見出しに出すシリーズの名前。 */
  label: string;
  /** 時間連結の時相なら、その番号。 */
  phase?: { index: number; total: number };
  /** このシリーズの検査（複数シリーズの表で、患者の検査を引く）。 */
  study?: Study;
}

const SOLID_COLOR = "#00e5ff";

/** 台帳の最新値に変更を当てる（行が持つ値は描画時点のもの。他の窓が先に直した項目を巻き戻さない）。 */
function updateSolid(id: string, patch: Partial<Roi3dBox>): void {
  const current = getRoi3d(id);
  if (current) updateRoi3d({ ...current, ...patch });
}

/** 一覧の見出しの鍵。患者 `p:<患者>`、シリーズ `s:<患者>|<シリーズ>`。 */
const patientSec = (pk: string) => `p:${pk}`;
const groupSec = (groupId: string) => `g:${groupId}`;
const seriesSec = (pk: string, uid: string) => `s:${pk}|${uid}`;

function inSection(o: RowOwner, sec: string): boolean {
  if (sec.startsWith("g:")) return !!o.groupId && o.groupId === sec.slice(2);
  if (sec.startsWith("p:")) return o.patientKey === sec.slice(2);
  return !!o.patientKey && !!o.seriesUid && seriesSec(o.patientKey, o.seriesUid) === sec;
}

export function RoiManagerPanel({
  activePatientKey,
  shownSeries,
  isDemo,
  mode,
  onRevealRoi,
  onDuplicateRoi,
  onTransferRoi,
  onMaskToContour,
  onMaskReplaceContext,
  onCopyRoi,
  onConvertToRoi,
  onClose,
}: {
  activePatientKey: string;
  /**
   * 画面に出ているシリーズ。あれば、このシリーズに属する ROI だけを患者→シリーズの見出しで並べる
   * （全患者表示）。無ければ `activePatientKey` の患者だけを、見出し無しで出す。
   */
  shownSeries?: ReadonlyArray<PanelSeries>;
  /** 公開デモ（backendが該当APIを403にする）。IJインポート/IJ・RTエクスポートを隠す。 */
  isDemo: boolean;
  /** `AppStatus.mode`（"standalone"/"web"）。SEG 再書き出し時の旧シリーズ自動削除の可否判定に使う。 */
  mode?: string;
  /** 行を選んだとき: その ROI をハイライトし、乗っているスライスへ表示を移す。 */
  onRevealRoi?: (roiUid: string) => void;
  /** ROI を複製する（貼り付け先は現在表示中のスライス）。 */
  onDuplicateRoi?: (roiUid: string) => void;
  /** ROI を別シリーズへ（患者座標で）写す。 */
  onTransferRoi?: (roiUid: string) => void;
  /** 塗りの ROI を輪郭にする。その塗りを表示しているタイルが無ければ null。 */
  onMaskToContour?: (maskId: string, segIndex: number, name: string) => MaskToContoursResult | null;
  /** 画素置換の対象になる表示中のスタックを、ROI を持つタイルに問い合わせる。 */
  onMaskReplaceContext?: (operands: RoiOperand[]) => MaskReplaceContextResult;
  /** ROI をコピーする（貼り付けは対象タイルを選んでから）。 */
  onCopyRoi?: (roiUid: string) => void;
  /** 計測（Length / Probe）を ROI に変える。 */
  onConvertToRoi?: (roiUid: string) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  useDateFormat(); // 書式の設定が変わったら再描画する
  const fusionMeasure = useFusionMeasure();
  const [model, setModel] = useState<RoiPanelModel>({ rois: [], measures: [] });
  const [editId, setEditId] = useState<string | null>(null);
  const [renameOpen, setRenameOpen] = useState(false);
  // 計測結果ダイアログ。null=閉。{focus} は開いた直後に詳細を出す ROI（ヘッダから開くと未指定）。
  // section は一覧の見出し（患者 `p:<患者>` / シリーズ `s:<患者>|<シリーズ>`）。指定があればその見出し配下の ROI だけを集計する。
  const [dvhOpen, setDvhOpen] = useState(false);
  const [seriesTableOpen, setSeriesTableOpen] = useState(false);
  const [statsOpen, setStatsOpen] = useState<{ focus?: string; section?: string } | null>(null);
  // ⚠ ダイアログの `targets` は毎レンダで作り直さない。参照が変わるたびに統計の再計算
  // （非同期ループ）が最初からやり直しになり、表がちらつく。保存通知などで
  // このパネルは頻繁に再レンダされる。
  const statsTargets = useMemo<RoiStatsTarget[]>(
    () => {
      const sec = statsOpen?.section;
      const inSec = (o: RowOwner) => !sec || inSection(o, sec);
      const roiTargets: RoiStatsTarget[] = [];
      for (const r of model.rois) {
        if (!inSec(r)) continue;
        if (r.rowKind === "shape") roiTargets.push({ uid: r.uid, tool: r.tool });
        // 塗りの ROI は segment ごとに 1 件。uid は一意にし、マスクと segment は別フィールドで持つ（文字列を分解しない）。
        else if (r.rowKind === "painted") {
          roiTargets.push({ uid: r.key, tool: "mask", kind: "mask", label: r.name, maskId: r.maskId, segmentIndex: segFilterOf(r) });
        }
      }
      return [...roiTargets, ...model.measures.filter(inSec).map((m) => ({ uid: m.uid, tool: m.tool }))];
    },
    [model, statsOpen?.section],
  );
  // 行のチェックは一覧の外（LUT のヒストグラム）からも読むので共有の置き場に持つ。一覧を閉じたら外す。
  const selected = useSyncExternalStore(subscribeRoiRowSelection, getRoiRowSelection);
  const setSelected = setRoiRowSelection;
  useEffect(() => () => setRoiRowSelection(new Set()), []);
  /** 一覧で選んでいる ROI（ハイライト＋スライス移動の対象）。マスクの選択チェックとは別物。 */
  const [focusedRoi, setFocusedRoi] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // SEG⬆ インポートの進捗率（0〜1）。null は非実行中（SEG⬆ ボタンの円形プログレス表示に使う）。
  const [segImportProgress, setSegImportProgress] = useState<number | null>(null);
  const [segPick, setSegPick] = useState<{ candidates: SegCandidate[]; resolve: (picked: SegCandidate[] | null) => void } | null>(null);
  const [segResult, setSegResult] = useState<SegImportOutcome[] | null>(null);
  const [rtResult, setRtResult] = useState<RtStructOutcome[] | null>(null);
  const [stats, setStats] = useState<Record<string, MaskVolumeStats>>({});
  const [spheres, setSpheres] = useState<Roi3dBox[]>([]);
  const [rulers, setRulers] = useState<Measure3d[]>([]);
  const selectedSolidId = useSyncExternalStore(subscribeRoi3d, selectedRoi3dId);
  // Split の 3D 連結性（6=面/18=面+辺/26=全て）。既定 26＝斜め接続もつなぎ過分割を抑える。
  const [splitConn, setSplitConn] = useState<SplitConnectivity>(26);
  const [morph, setMorph] = useState<{ operands: MorphOperand[]; locked: boolean; name: string; viewportIds: string[] } | null>(null);
  // マスク行の初期値（環境設定 viewer.maskFillOpacity / maskOutlineWidth に追従）。
  const [maskDefaults, setMaskDefaults] = useState({ fillOpacity: 0.5, outlineWidth: 1 });
  useEffect(() => {
    fetchSettings()
      .then((m) => {
        const op = Number(m["viewer.maskFillOpacity"]);
        const ow = Number(m["viewer.maskOutlineWidth"]);
        setMaskDefaults({
          fillOpacity: Number.isFinite(op) ? Math.min(1, Math.max(0, op / 100)) : 0.5,
          outlineWidth: Number.isFinite(ow) ? ow : 1,
        });
      })
      .catch(() => {
        /* 既定のまま */
      });
  }, []);
  const importInputRef = useRef<HTMLInputElement>(null);

  // 画面に出ているシリーズ。参照が毎回変わっても再計算しないよう、中身の文字列をキーにする。
  const shownKey = (shownSeries ?? []).map((x) => `${x.patientKey}\u0001${x.seriesUid}\u0001${x.phase ? `${x.phase.index}/${x.phase.total}` : ""}`).join("\u0000");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const shown = useMemo(() => (shownSeries ? shownSeries.map((x) => ({ patientKey: x.patientKey, seriesUid: x.seriesUid, phase: x.phase })) : undefined), [shownKey]);
  // 保存・購読の対象にする患者（全患者表示なら表示中の全員。そうでなければフォーカス患者だけ）。
  const shownPatients = useMemo(() => (shown ? [...new Set(shown.map((x) => x.patientKey))] : [activePatientKey]), [shown, activePatientKey]);
  // Cornerstone で選択中の ROI（行のハイライトに使う）。パネルの focusedRoi とは別に、画像上・Ctrl クリックでの選択も映す。
  const [selUids, setSelUids] = useState<ReadonlySet<string>>(new Set());
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const sync = () => {
      try { setSelUids(new Set(csAnnotation.selection.getAnnotationsSelected() ?? [])); } catch { /* ignore */ }
    };
    sync();
    const ev = csToolsEnums.Events.ANNOTATION_SELECTION_CHANGE;
    if (!ev) return;
    eventTarget.addEventListener(ev, sync);
    return () => eventTarget.removeEventListener(ev, sync);
  }, []);

  // ROI の明示保存（自動保存は Viewer2DScreen が変更契機で走らせる）。
  // 最終保存の時刻・件数を出して「本当に書けたか」を人が確認できるようにする。
  const [saving, setSaving] = useState(false);
  const [lastSave, setLastSave] = useState<{ ok: boolean; at: string; count?: number; error?: string } | null>(null);
  useEffect(() => subscribeRoiSave((pk, r) => {
    if (!shownPatients.includes(pk)) return;
    setLastSave({
      ok: r.ok,
      at: formatClockTime(new Date(), { seconds: true }),
      count: r.roiCount,
      error: r.error,
    });
  }), [shownPatients]);
  const runSaveRois = async () => {
    setSaving(true);
    try {
      await Promise.all(shownPatients.map((pk) => saveRoiNow(pk)));
    } finally {
      setSaving(false);
    }
  };
  const saveTitle = lastSave
    ? lastSave.ok
      ? `${t("roiMgr.save")} — ${t("roiMgr.saved")} ${lastSave.at} (${lastSave.count ?? 0})`
      : `${t("roiMgr.save")} — ${t("roiMgr.saveFailed")}: ${lastSave.error ?? ""}`
    : t("roiMgr.save");

  const refresh = useCallback(() => {
    const env: RoiRowEnv = {
      patientKey: activePatientKey,
      shown,
      metaOf: getRoiMaskMeta,
      isAnnotationVisible: (uid) => csAnnotation.visibility.isAnnotationVisible(uid) ?? true,
      isLocked: isRoiLocked,
      scopeText: (id) => {
        const scope = getRoiMaskMeta(id)?.scope;
        const phased = phaseInfo(id);
        const time = !phased ? undefined : phased.mode === "shared" ? t("maskPhase.shared") : t("maskPhase.eachNow", { n: phased.current + 1, total: phased.count });
        return formatScope(scope, phaseOfSeries(shown ?? [], scope?.seriesUid), time);
      },
      isSegmentVisible: getSegmentVisible,
    };
    const allSpheres = listRoi3d();
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const anns = csAnnotation.state.getAllAnnotations() as any[];
      let segs: Array<{ segmentationId: string; label?: string }> = [];
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        segs = ((csSeg.state.getSegmentations() as any[]) ?? []).map((x) => ({ segmentationId: x.segmentationId as string, label: x.label as string | undefined }));
      } catch {
        /* マスクが読めなくても形の ROI は出す */
      }
      setModel(buildRoiPanelModel(anns, segs, allSpheres, env, getMaskSegments));
    } catch {
      setModel({ rois: [], measures: [] });
    }
    setSpheres(allSpheres);
    setRulers(listMeasure3d().filter((m) => isShown(env, m.patientKey, m.seriesUid)));
  }, [activePatientKey, shown, t]);

  // 時相の切り替え: 行の表示を作り直し、前の時相の体積統計は消す
  const [, setPhaseTick] = useState(0);
  useEffect(() => subscribePhaseView(() => {
    setStats((s) => Object.fromEntries(Object.entries(s).filter(([key]) => !phaseInfo(key.slice(0, key.lastIndexOf("#"))))));
    setPhaseTick((n) => n + 1);
    refresh();
  }), [refresh]);

  useEffect(() => {
    refresh();
    const ev = csToolsEnums.Events;
    const names = [
      ev.ANNOTATION_ADDED,
      ev.ANNOTATION_REMOVED,
      ev.ANNOTATION_MODIFIED,
      ev.ANNOTATION_LOCK_CHANGE,
      ev.ANNOTATION_VISIBILITY_CHANGE,
      ev.SEGMENTATION_MODIFIED,
      ev.SEGMENTATION_REMOVED,
      csEnums.Events.STACK_NEW_IMAGE,
    ].filter(Boolean) as string[];
    for (const n of names) eventTarget.addEventListener(n, refresh);
    const unsub = subscribeRoiMaskStore(refresh);
    const unsubSphere = subscribeRoi3d(refresh);
    const unsubRuler = subscribeMeasure3d(refresh);
    return () => {
      unsubSphere();
      unsubRuler();
      for (const n of names) eventTarget.removeEventListener(n, refresh);
      unsub();
    };
  }, [refresh]);

  const deleteRoi = (uid: string) => {
    if (isRoiLocked(uid)) return;
    // 全患者表示では、消す ROI の持ち主の患者へ保存を予約する（フォーカス患者とは限らない）。
    removeRois([uid], activePatientKey);
    refresh();
  };
  // マスク色: そのセグメンテーションを表示中の全ビューポートで、対象 segment の色を変更。
  // アクティブマスクなら**アクティブ segment**、それ以外は segment 1 を対象にする（多セグメント D3）。
  const setMaskColor = (id: string, hex: string, segIndex?: number) => {
    const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
    if (!m) return;
    const color: [number, number, number, number] = [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16), 255];
    const idx = segIndex ?? (getSegEditTarget().segmentationId === id ? getSegEditTarget().segmentIndex : 1);
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const vps = (csSeg.state as any).getViewportIdsWithSegmentation(id) as string[] | undefined;
      for (const vpId of vps ?? []) {
        try { csSeg.config.color.setSegmentIndexColor(vpId, id, idx, color); } catch { /* ignore */ }
      }
      renderAll();
    } catch {
      /* ignore */
    }
  };
  // 指定 segment の現在色（#rrggbb）。segment チップの色表示用。
  const segColorHex = (id: string, idx: number): string | null => {
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const vps = (csSeg.state as any).getViewportIdsWithSegmentation(id) as string[] | undefined;
      const vp = vps?.[0];
      if (!vp) return null;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const c = (csSeg.config.color as any).getSegmentIndexColor(vp, id, idx) as number[] | undefined;
      if (!c || c.length < 3) return null;
      return `#${[c[0], c[1], c[2]].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;
    } catch {
      return null;
    }
  };
  const toggleRoiLock = (uid: string, locked: boolean) => {
    setRoiLocked(uid, locked);
    refresh();
  };
  const toggleRoi = (uid: string, vis: boolean) => {
    try { csAnnotation.visibility.setAnnotationVisibility(uid, vis); } catch { /* ignore */ }
    // 上流は表示の切り替えで再描画しない。選択中の ROI は選択解除の副作用で再描画されて動いて見えるだけ。
    renderAll();
    refresh();
  };
  // scope の Z を global("all") ↔ local(原本 index) でトグル。
  const toggleScopeZ = (itemId: string) => {
    const meta = getRoiMaskMeta(itemId);
    const cur = meta?.scope ?? {};
    const base = meta?.origin ?? cur;
    setRoiMaskMeta(itemId, { scope: { ...cur, z: cur.z === "all" ? (base.z ?? 0) : "all" } });
  };
  // 塗りの ROI（segment 1 つ）を削除。最後の 1 つなら（removeMaskSegment が）マスクごと消す。
  const toggleLock = (r: PaintedRoiRow) => {
    setSegmentLocked(r.maskId, r.segIndex, !isSegmentLocked(r.maskId, r.segIndex));
    refresh();
  };

  const deletePainted = (r: PaintedRoiRow) => {
    if (isSegmentLocked(r.maskId, r.segIndex)) return void window.alert(t("roiRules.lockedKept"));
    if (!window.confirm(t(r.single ? "roiMgr.deleteMaskConfirm" : "roiMgr.deleteSegmentConfirm"))) return;
    removeMaskSegment(r.maskId, r.segIndex);
    setSelected((s) => { const n = new Set(s); n.delete(r.key); return n; });
    renderAll();
    refresh();
  };

  // ── アクティブ編集対象（D2: モードレス）──
  // 新しい塗り ROI は、編集対象が無い状態（筆を切った・まだ 1 つも無い）で塗り始めると作られる。
  const toggleSelect = (id: string) =>
    setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  // 演算結果を表示するビューポート: 選択 ROI を表示中のもの（union）。無ければエンジン全 viewport。
  // 形の ROI は、その ROI を載せているスタックのビューポート。
  const viewportsForOperands = (ops: RoiOperand[]): string[] => {
    const set = new Set<string>();
    for (const o of ops) {
      try {
        if (o.kind === "painted") {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          for (const vp of ((csSeg.state as any).getViewportIdsWithSegmentation(o.maskId) as string[] | undefined) ?? []) set.add(vp);
        } else {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const ref = (csAnnotation.state as any).getAnnotation(o.uid)?.metadata?.referencedImageId as string | undefined;
          for (const vp of (ref ? resolveRoiStack(ref)?.viewportIds : undefined) ?? []) set.add(vp);
        }
      } catch { /* ignore */ }
    }
    if (set.size === 0) {
      try { for (const vp of getRenderingEngine(ENGINE_ID)?.getViewports() ?? []) set.add(vp.id); } catch { /* ignore */ }
    }
    return [...set];
  };
  // 選択行 → 演算の入力。球は対象外。
  const focusRois = useMemo(
    () => model.rois.filter((r) => !r.patientKey || r.patientKey === activePatientKey),
    [model, activePatientKey],
  );
  // 複数シリーズの表に当てられる、この患者の面の ROI
  const areaUids = focusRois.flatMap((r) => (r.rowKind === "shape" && r.kind === "area" ? [r.uid] : []));
  // 形の行は注釈の選択（画像上・Ctrl+クリック・描画直後と同じ）、塗り ROI は行のチェックで選ぶ。
  const selectedRows = model.rois.filter((r) => (r.rowKind === "shape" ? selUids.has(r.uid) : selected.has(r.key)) && r.rowKind !== "sphere");
  const operands: RoiOperand[] = selectedRows.map((r) =>
    r.rowKind === "painted" ? { kind: "painted", maskId: r.maskId, segIndex: segFilterOf(r) } : { kind: "shape", uid: (r as { uid: string }).uid },
  );
  const [rangeTarget, setRangeTarget] = useState<{ maskId: string; segmentIndex?: number; name: string } | null>(null);
  const [segExportTarget, setSegExportTarget] = useState<{ id: string; shape?: { uid: string; tool: string } } | null>(null);
  const [replace, setReplace] = useState<{ context: MaskReplaceContext; rois: ReplaceRoi[] } | null>(null);
  useEffect(() => {
    setRuleAreas(selectedRows.map((r) => (r.rowKind === "painted" ? { kind: "painted", maskId: r.maskId, segIndex: r.segIndex } : { kind: "shape", uid: (r as { uid: string }).uid })));
  });
  useEffect(() => () => setRuleAreas([]), []);
  const [subtract, setSubtract] = useState<SubtractChoice[] | null>(null);
  const openSubtract = () =>
    setSubtract(selectedRows.map((r) => {
      const operand: MorphOperand = r.rowKind === "painted"
        ? { kind: "painted", maskId: r.maskId, segIndex: segFilterOf(r), writeIndex: r.segIndex }
        : { kind: "shape", uid: (r as { uid: string }).uid };
      const name = r.rowKind === "painted" ? r.name : getRoiMaskMeta((r as { uid: string }).uid)?.label || (r as { tool: string }).tool;
      return { operand, name, voxels: async () => {
        const src = await loadMorphSource([operand]);
        return !src || src === "series" ? 0 : src.input.fg.reduce((n, v) => n + v, 0);
      } };
    }));
  const canReplace = selectedRows.length > 0 && selectedRows.every((r) => r.rowKind === "painted" || (r.rowKind === "shape" && r.kind === "area"));
  const openReplace = () => {
    if (!onMaskReplaceContext) return;
    const res = onMaskReplaceContext(operands);
    if (!res.ok) {
      window.alert(t(`roiMgr.replace.refuse.${res.reason}`));
      return;
    }
    const rois = selectedRows.map((r, i) => ({
      operand: operands[i],
      name: r.rowKind === "painted" ? r.name : getRoiMaskMeta((r as { uid: string }).uid)?.label || (r as { tool: string }).tool,
    }));
    setReplace({ context: res.context, rois });
  };
  // 整形: 画素置換と同じく、塗りと面の図形（開いた線・点・球は不可）を 1 件以上。
  const openMorph = () => {
    const shapeUids = selectedRows.flatMap((r) => (r.rowKind === "shape" ? [r.uid] : []));
    const ids = selectedRows.map((r) => (r.rowKind === "painted" ? r.maskId : (r as { uid: string }).uid));
    if (spansPatients(ids, (u) => getRoiMaskMeta(u)?.patientKey)) { window.alert(t("roiMgr.morphPatients")); return; }
    const first = selectedRows[0];
    setMorph({
      operands: selectedRows.map((r): MorphOperand =>
        r.rowKind === "painted"
          ? { kind: "painted", maskId: r.maskId, segIndex: segFilterOf(r), writeIndex: r.segIndex }
          : { kind: "shape", uid: (r as { uid: string }).uid }),
      locked: shapeUids.some((u) => isRoiLocked(u)),
      name: first.rowKind === "painted" ? first.name : getRoiMaskMeta((first as { uid: string }).uid)?.label || (first as { tool: string }).tool,
      viewportIds: viewportsForOperands(operands),
    });
  };
  // ブール演算（or/and/xor/merge）。merge=OR。選択 2 件以上で実行。形の ROI は一時的にラスタ化して計算し、結果だけを残す。
  const runCombine = async (op: BoolOp) => {
    if (operands.length < 2 || busy) return;
    setBusy(true);
    try {
      const res = await combineRois(operands, op, viewportsForOperands(operands));
      if (!res) window.alert(t("roiMgr.opFailed"));
    } finally {
      setBusy(false);
      refresh();
    }
  };
  // ベクタ ROI（エリア型）をラスタ化して新規 Mask に変換（→ 以後 Mask 演算の対象に）。
  const runRoiToMask = async (uid: string) => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await roiToMask(uid);
      if (!res) window.alert(t("roiMgr.opFailed"));
    } finally {
      setBusy(false);
      refresh();
    }
  };
  // 円 ROI → 3D 球 Mask（即ラスタ化, GRAPHY SphereRoi3D→mask 相当）。
  const runSphere = async (uid: string) => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await sphereFromCircleRoi(uid);
      if (!res) window.alert(t("roiMgr.opFailed"));
    } finally {
      setBusy(false);
      refresh();
    }
  };
  // 円 ROI → パラメトリック 3D 球（保持＋全スライスライブプレビュー）。
  const runDefineSphere = (uid: string) => {
    if (!createSphere3DFromCircleRoi(uid)) window.alert(t("roiMgr.opFailed"));
  };
  // パラメトリック球を Mask に焼き込み。
  const runBakeSphere = async (id: string) => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await bakeSolid3D(id, activePatientKey);
      if (!res) window.alert(t("roiMgr.opFailed"));
    } finally {
      setBusy(false);
      refresh();
    }
  };
  // 3D→2D split: ボリュームの塗り ROI を非空スライスごとの単一スライスの塗り ROI に分解（segment 指定ならその segment のみ）。
  const runSplitToSlices = async (r: PaintedRoiRow) => {
    if (busy) return;
    setBusy(true);
    try {
      const created = await splitMaskToSlices(r.maskId, segFilterOf(r));
      if (created.length === 0) window.alert(t("roiMgr.opFailed"));
    } finally {
      setBusy(false);
      refresh();
    }
  };
  // ROI 群を ImageJ RoiSet.zip として書き出し（保存優先=ImageJ）。
  const runExportRois = async () => {
    if (busy) return;
    const dtos = annotationsToImageJDtos(annotationUids);
    if (dtos.length === 0) { window.alert(t("roiMgr.exportEmpty")); return; }
    setBusy(true);
    try {
      const { blob, filename } = await exportImageJRoiSet(dtos);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      window.alert(t("roiMgr.opFailed"));
    } finally {
      setBusy(false);
    }
  };
  // ROI（形・塗り）を DICOM RTSTRUCT として保存（新シリーズ）。`only` を渡すとその塗りの ROI 1 件だけ。
  // 計測は書き出さない（exportRoisAsRtStruct 側でも除外）。
  const runExportRtStruct = async (only?: PaintedRoiRow) => {
    if (busy) return;
    setBusy(true);
    try {
      const shapeUids = only ? [] : focusRois.flatMap((r) => (r.rowKind === "shape" ? [r.uid] : []));
      const maskRefs = (only ? [only] : focusRois.filter((r): r is PaintedRoiRow => r.rowKind === "painted"))
        .map((r) => ({ maskId: r.maskId, segIndex: segFilterOf(r) }));
      const res = await exportRoisAsRtStruct(shapeUids, maskRefs);
      if (res) {
        emitToast(
          t("roiMgr.exportRtDone") +
            (res.written.length > 1 ? t("roiMgr.exportRtSplit", { n: res.written.length }) : "") +
            (res.skippedRois > 0 ? t("roiMgr.exportRtSkippedRois", { n: res.skippedRois }) : "") +
            (res.failedFiles > 0 ? t("roiMgr.exportRtFailedFiles", { n: res.failedFiles }) : ""),
        );
        emitSeriesRefresh();
        // 他ウィンドウ（メイン画面の検索リスト等）へ新規シリーズ発生を通知（CPR/中心線解析/Slicer と同様）。
        emitDbChanged({ reason: "series-create", studyUids: res.studyUids });
      } else window.alert(t("roiMgr.exportRtFail"));
    } catch {
      window.alert(t("roiMgr.exportRtFail"));
    } finally {
      setBusy(false);
    }
  };
  // ROI・注釈を DICOM GSPS（PR シリーズ）として保存。全ツール（面・線・点・計測・文字・矢印）が対象。`uids` はその注釈だけ。
  const runExportGsps = async (uids: string[]) => {
    if (busy) return;
    setBusy(true);
    try {
      const out = await exportRoisAsGsps(uids);
      if (!out) {
        window.alert(t("roiMgr.exportGspsNone"));
        return;
      }
      emitToast(
        out.skipped > 0
          ? t("roiMgr.exportGspsDoneSkipped", { n: out.written, m: out.skipped })
          : t("roiMgr.exportGspsDone", { n: out.written }),
      );
      emitSeriesRefresh();
      const studyUids = [...new Set(uids.map((u) => getRoiMaskMeta(u)?.scope?.studyUid).filter((v): v is string => !!v))];
      emitDbChanged({ reason: "series-create", studyUids });
    } catch {
      window.alert(t("roiMgr.exportGspsFail"));
    } finally {
      setBusy(false);
    }
  };
  // 表示中スタディの RTSTRUCT を読み込み、表示中シリーズへ ROI を復元。
  const runImportRtStruct = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const { structureCount, shapeCount, outcomes } = await importRtStructForCurrentView();
      // 読み込めなかった輪郭があれば、構造ごとの結果を閉じるまで残る窓で出す
      if (outcomes.some(hasRtProblem)) setRtResult(outcomes);
      else if (structureCount === 0) window.alert(t("roiMgr.importRtEmpty"));
      else emitToast(t("roiMgr.importRtDone", { n: structureCount }) + (shapeCount > 0 ? t("roiMgr.importRtShapes", { n: shapeCount }) : ""));
    } catch {
      window.alert(t("roiMgr.opFailed"));
    } finally {
      setBusy(false);
      refresh();
    }
  };
  // 表示中スタディの SEG を読み込み、表示中シリーズへ Mask を復元。
  const runImportSeg = async () => {
    if (busy) return;
    setBusy(true);
    setSegImportProgress(0);
    try {
      const r = await importSegForCurrentView((frac) => setSegImportProgress(frac), (info) =>
        window.confirm(t("roiMgr.importSegConfirmLarge", { label: info.label, n: info.segments, mb: Math.round(info.totalBytes / 1048576) })),
        (candidates) => new Promise((resolve) => setSegPick({ candidates, resolve: (picked) => { setSegPick(null); resolve(picked); } })));
      // 取り込めなかった SEG があるときは、SEG ごとの結果を一覧で出す（全部取り込めたときは短い通知だけ）
      if (hasSegProblem(r)) {
        setSegResult(r.outcomes);
        if (r.byPosition) emitToast(t("maskPhase.byPosition", { n: r.byPosition }).trim());
      }
      else if (r.segments > 0) {
        const regrids = [...new Set(r.outcomes.flatMap((o) => o.regrids ?? []).map((g) => regridText(t, g)))];
        emitToast(
          t("roiMgr.importSegDone", { n: r.segments })
          + (regrids.length ? t("roiMgr.regrid.toast", { detail: regrids.join(" / ") }) : "")
          + (r.byPosition ? t("maskPhase.byPosition", { n: r.byPosition }) : ""),
        );
      }
      else if (!r.cancelled) window.alert(t("roiMgr.importSegEmpty"));
    } catch {
      window.alert(t("roiMgr.opFailed"));
    } finally {
      setBusy(false);
      setSegImportProgress(null);
      refresh();
    }
  };
  // ImageJ .roi/.zip をインポートして Cornerstone ROI に復元。
  const runImportRois = async (file: File) => {
    if (busy) return;
    setBusy(true);
    try {
      const dtos = await importImageJRoiSet(file);
      const n = importImageJDtos(dtos);
      if (n === 0) window.alert(t("roiMgr.importEmpty"));
    } catch {
      window.alert(t("roiMgr.opFailed"));
    } finally {
      setBusy(false);
      refresh();
    }
  };
  // 塗りの ROI の体積統計（行下にインライン表示。再クリックで消す）。segment 指定ならその segment のみ。
  const runStats = (r: PaintedRoiRow) => {
    setStats((s) => {
      const n = { ...s };
      if (n[r.key]) { delete n[r.key]; return n; }
      const v = maskVolumeStats(r.maskId, segFilterOf(r));
      if (v) {
        n[r.key] = v;
        // Volumetry 結果をメタへ持ち回す（SEG エクスポート時の SegmentDescription 生成にも利用）。
        // マスクに複数 segment があるとき 1 つの segment の体積をマスク全体のメタに書くと誤るので、行＝マスク全体のときだけ。
        if (r.single && v.volumeMl !== undefined) setRoiMaskMeta(r.maskId, { custom: { volumeMl: v.volumeMl.toFixed(2), volumeComputedAt: new Date().toISOString() } });
      }
      return n;
    });
  };
  // マスク → DICOM SEG 書き出し（新シリーズとして DB 保存）。同じマスクを再度書き出すと、
  // standalone なら直前のエクスポート先シリーズを自動削除し「更新」相当にする（exportMaskAsSeg 参照）。
  // `shape` があれば、その形の ROI を一時的に塗りへ変えて書き出す。SEG の名前は行と同じ。
  // 2 回目以降の置き換えに使う記録は形の ROI に残す（一時の塗りは毎回作り直すため）。
  // `choice` は「▾」の窓で選んだ形式。省くと今の形式・圧縮なし。重なりで保存できなかったときは内容を返す。
  const runExportSeg = async (id: string, shape?: { uid: string; tool: string }, choice?: SegExportChoice): Promise<SegOverlap | null> => {
    const shapeUid = shape?.uid;
    if (busy) return null;
    setBusy(true);
    try {
      const res = shapeUid
        ? await withTempMask(shape.uid, async (tmp) => {
            const m = getRoiMaskMeta(shapeUid);
            setRoiMaskMeta(tmp, { label: m?.label || shape.tool, lastSegExport: m?.lastSegExport });
            const r = await exportMaskAsSeg(tmp, { mode, ...choice });
            if (r.ok) setRoiMaskMeta(shapeUid, { lastSegExport: getRoiMaskMeta(tmp)?.lastSegExport });
            return r;
          }) ?? { ok: false as const, reason: "noMask" as const }
        : await exportMaskAsSeg(id, { mode, ...choice });
      if (res.ok) {
        setSegExportTarget(null);
        emitToast(res.replacedPrevious ? t("roiMgr.exportSegUpdated") : t("roiMgr.exportSegDone"));
        emitSeriesRefresh(); // 2D Viewer の検索ツリーを再取得（新 SEG シリーズを出す）。
        // 他ウィンドウ（メイン画面の検索リスト等）へ新規シリーズ発生を通知（CPR/中心線解析/Slicer と同様）。
        // これが無いと、実際は保存されているのにメイン画面の検索結果には反映されず「保存されていない」
        // ように見えるバグになる（実機報告により判明）。
        const studyUid = getRoiMaskMeta(shapeUid ?? id)?.scope?.studyUid;
        emitDbChanged({ reason: "series-create", studyUids: studyUid ? [studyUid] : undefined });
      } else if (res.reason === "empty") {
        window.alert(t("roiMgr.exportSegEmpty"));
      } else {
        window.alert(t(...(segExportRefusal(res) ?? ["roiMgr.exportSegFail"] as const)));
      }
    } catch (e) {
      const overlap = segOverlapOf(e);
      if (overlap) return overlap;
      window.alert(t("roiMgr.exportSegFail"));
    } finally {
      setBusy(false);
    }
    return null;
  };
  // SPLIT（連結成分分割）。選んだ塗りの ROI 1 件で実行。
  // 元の ROI（その segment）を構成成分（segment 1..N）の新規 ROI で**置換**する（元を残すと同一位置で重なり、
  // 下の ROI が消せない・操作できない混乱を招くため）。元が最後の segment ならマスクごと消え、結果をアクティブ化。
  const runSplit = async () => {
    if (selectedRows.length !== 1 || busy) return;
    const r = selectedRows[0];
    if (r.rowKind !== "painted") { window.alert(t("roiMgr.opNeedPainted")); return; }
    setBusy(true);
    try {
      const res = await splitMask(r.maskId, viewportsForOperands(operands), splitConn, segFilterOf(r));
      if (!res) { window.alert(t("roiMgr.opFailed")); return; }
      // 分割は元を結果に置き換える操作なので、編集モードの入り切りは変えない。
      const wasOff = isEditOff();
      removeMaskSegment(r.maskId, r.segIndex, { record: false });
      setEditOff(wasOff);
      setSelected(new Set());
      activateMask(res);
    } finally {
      setBusy(false);
      refresh();
    }
  };
  // 塗りつぶしの今の状態は、実際のスタイルから読む（行が作り直されてもボタンと画像がずれない）。
  const maskFilled = (maskId: string, segIndex: number): boolean => {
    try {
      const st = csSeg.segmentationStyle.getStyle({ type: LABELMAP, segmentationId: maskId, segmentIndex: segIndex }) as { renderFill?: boolean } | undefined;
      return st?.renderFill !== false;
    } catch {
      return true;
    }
  };
  // 塗りの ROI の不透明度・塗りは segment 単位。輪郭の太さは Cornerstone がマスク単位でしか持てない。
  const setSegmentStyle = (maskId: string, segIndex: number, style: { fillAlpha?: number; renderFill?: boolean }) => {
    try {
      csSeg.segmentationStyle.setStyle({ type: LABELMAP, segmentationId: maskId, segmentIndex: segIndex }, style);
      renderAll();
    } catch {
      /* ignore */
    }
  };
  const setMaskOutline = (maskId: string, outlineWidth: number) => {
    try {
      csSeg.segmentationStyle.setStyle({ type: LABELMAP, segmentationId: maskId }, { outlineWidth });
      renderAll();
    } catch {
      /* ignore */
    }
  };
  // ROI（annotation）スタイル: 色・線幅・塗り。
  const setRoiStyle = (uid: string, style: Record<string, unknown>) => {
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (csAnnotation.config.style as any).setAnnotationStyles(uid, style);
      renderAll();
    } catch {
      /* ignore */
    }
  };

  // 書き出し（IJ・RT）は**フォーカス患者の ROI だけ**。患者をまたぐと 1 つのファイルに別の患者が混ざる。
  const ofFocus = (o: RowOwner) => !o.patientKey || o.patientKey === activePatientKey;
  const shapeRows = focusRois.filter((r): r is ShapeRoiRow => r.rowKind === "shape");
  const paintedRows = focusRois.filter((r): r is PaintedRoiRow => r.rowKind === "painted");
  const shapeCount = shapeRows.length;
  // IJ RoiSet に書ける annotation（形の ROI と計測。Length 等は線として書き出せる）。
  // テキスト注釈（Label・ArrowAnnotate）は計測と別の見出しに出す（統計・→ROI の対象ではない）。
  const measureOnly = model.measures.filter((m) => m.kind !== "text");
  const textOnly = model.measures.filter((m) => m.kind === "text");
  const annotationUids = [...shapeRows.map((r) => r.uid), ...model.measures.filter(ofFocus).map((m) => m.uid)];

  // 行の**余白**を押したら「この ROI を見せる」。
  //
  // 🔴 **行内のボタンは `stopPropagation()` すること。** しないと子の onClick の後に
  //    親のこれが走り、**ボタンの結果を上書きする**。実機で踏んだ: ⧉（複製）を押すと
  //    複製先スライスへ移った直後に、行の reveal が**元 ROI のスライスへ引き戻していた**
  //    （複製はできているのに「同じ場所に戻った」ようにしか見えない）。
  const onAnnotationRowClick = (e: React.MouseEvent, uid: string) => {
    // Ctrl/⌘＋クリックは画像上と同じく選択を足す・外す。スライスは動かさない（表示中のスライスでまとめて動かすため）。
    if (e.ctrlKey || e.metaKey) { toggleRoiSelection(uid); return; }
    setFocusedRoi(uid); onRevealRoi?.(uid);
  };
  const renameAnnotation = (uid: string, value: string) => setRoiMaskMeta(uid, { label: value });
  const renamePainted = (r: PaintedRoiRow, value: string) => {
    const cur = getRoiMaskMeta(r.maskId)?.segmentLabels ?? {};
    // segment が 1 つだけなら、✎ 属性編集や SEG 書き出しが見る `label` も同じ名前にそろえる。
    setRoiMaskMeta(r.maskId, { segmentLabels: { ...cur, [String(r.segIndex)]: value }, ...(r.single ? { label: value } : {}) });
  };
  const annotationBasics = (r: { uid: string; tool: string; visible: boolean; locked: boolean }) => (
    <>
      <button onClick={(e) => { e.stopPropagation(); toggleRoi(r.uid, !r.visible); }} style={eyeBtn} title={t("roiMgr.visible")} data-testid="roi-row-visible"><EyeIcon open={r.visible} /></button>
      <button
        onClick={(e) => { e.stopPropagation(); toggleRoiLock(r.uid, !r.locked); }}
        style={eyeBtn}
        title={r.locked ? t("roiMgr.unlock") : t("roiMgr.lock")}
        aria-pressed={r.locked}
        data-testid="roi-mgr-lock"
      >
        {r.locked ? "🔒" : "🔓"}
      </button>
    </>
  );
  const annotationDelete = (r: { uid: string; locked: boolean }) => (
    <button
      onClick={(e) => { e.stopPropagation(); deleteRoi(r.uid); }}
      disabled={r.locked}
      style={r.locked ? { ...delBtn, opacity: 0.35, cursor: "not-allowed" } : delBtn}
      title={r.locked ? t("roiMgr.lockedNoDelete") : t("common.delete")}
      data-testid="roi-row-delete"
    >
      🗑
    </button>
  );

  // プラグインの提案: 出所の札と、未採用の間だけ［採用］［破棄］。
  const proposalBadge = (uid: string) => {
    const custom = getRoiMaskMeta(uid)?.custom;
    const review = reviewOf(custom);
    if (review === "user") return null;
    const name = proposerName(custom) ?? "";
    return (
      <span style={proposalRow} data-testid="roi-proposal-badge" data-review={review}>
        <span style={proposalTag}>{t(review === "proposed" ? "roiMgr.proposal.tag" : `roiMgr.proposal.${review}`, { name })}</span>
        {review === "proposed" && (
          <>
            <button onClick={(e) => { e.stopPropagation(); acceptProposal(uid); }} style={editBtn} data-testid="roi-accept">{t("roiMgr.proposal.accept")}</button>
            <button onClick={(e) => { e.stopPropagation(); deleteRoi(uid); }} disabled={isRoiLocked(uid)} style={editBtn} data-testid="roi-discard">{t("roiMgr.proposal.discard")}</button>
          </>
        )}
      </span>
    );
  };
  const proposedUids = shapeRows.map((r) => r.uid).filter(isUnacceptedRoi);

  // 行の「コピー」。貼り付けは、貼り付け先のタイルを 1 度クリックしてから ROI メニュー／Ctrl+V。
  const copyButton = (uid: string) =>
    onCopyRoi ? (
      <button
        onClick={(e) => { e.stopPropagation(); onCopyRoi(uid); }}
        disabled={busy}
        style={editBtn}
        title={t("roiMgr.copy")}
        data-testid="roi-mgr-copy"
      >
        ⎘
      </button>
    ) : null;

  // 形の ROI（面積・線・点）。
  const renderShapeRow = (r: ShapeRoiRow) => (
    <div key={r.key} data-testid="roi-row" data-kind="shape" data-roi-key={r.key}>
      <div
        style={focusedRoi === r.uid || selUids.has(r.uid) ? { ...row, ...focusedRowBox } : row}
        onClick={(e) => onAnnotationRowClick(e, r.uid)}
        data-testid="roi-mgr-row"
        data-roi-uid={r.uid}
      >
        {annotationBasics(r)}
        {proposalBadge(r.uid)}
        <input type="checkbox" checked={selUids.has(r.uid)} onClick={(e) => e.stopPropagation()} onChange={() => toggleRoiSelection(r.uid)} title={t("roiMgr.select")} data-testid="roi-row-select" />
        <span title={t("roiMgr.iconShape")} style={{ color: "#5a6672" }}>{r.kind === "area" ? "▭" : r.kind === "line" ? "╱" : "•"}</span>
        <SyncedNameInput
          style={nameInRow} title={getRoiMaskMeta(r.uid)?.label || r.tool}
          value={getRoiMaskMeta(r.uid)?.label ?? r.tool}
          onClick={(e) => e.stopPropagation()}
          onValueChange={(v) => renameAnnotation(r.uid, v)}
        />
        <span style={lineBreak} />
        <input type="color" defaultValue="#ffff00" onClick={(e) => e.stopPropagation()} onChange={(e) => setRoiStyle(r.uid, { color: hexToRgb(e.target.value) })} title={t("roiMgr.color")} style={colorInput} />
        <input type="number" min={1} max={10} defaultValue={1} onClick={(e) => e.stopPropagation()} onChange={(e) => setRoiStyle(r.uid, { lineWidth: String(e.target.value) })} title={t("roiMgr.lineWidth")} style={numInput} />
        {/* 塗れるのは閉じた面だけ（開いた線・点には出さない） */}
        {r.kind === "area" && <FillToggle value={roiFillOpacity(r.uid) > 0} title={t("roiMgr.fill")} onChange={(on) => { installRoiFill(); setRoiStyle(r.uid, { fillOpacity: on ? 0.3 : 0 }); }} />}
        {r.scope && <button onClick={(e) => { e.stopPropagation(); toggleScopeZ(r.uid); }} style={scopeChip} title={t("roiMgr.scopeToggle")}>{r.scope}</button>}
        {isAreaRoi(r.tool) && <button onClick={(e) => { e.stopPropagation(); runRoiToMask(r.uid); }} disabled={busy} style={editBtn} title={t("roiMgr.toMask")}>▦</button>}
        {r.kind === "area" && !isUnacceptedRoi(r.uid) && (
          <button
            onClick={(e) => { e.stopPropagation(); runExportSeg(r.uid, r); }}
            disabled={busy}
            style={editBtn}
            title={mode === "standalone" ? t("roiMgr.exportSegStandalone") : t("roiMgr.exportSeg")}
            data-testid="roi-row-export-seg"
          >
            SEG ⬇
          </button>
        )}
        {r.kind === "area" && !isUnacceptedRoi(r.uid) && (
          <button
            onClick={(e) => { e.stopPropagation(); setSegExportTarget({ id: r.uid, shape: r }); }}
            disabled={busy} style={editBtn} title={t("roiMgr.segExport.options")} aria-label={t("roiMgr.segExport.options")} data-testid="roi-row-export-seg-options"
          >
            ▾
          </button>
        )}
        {onDuplicateRoi && (
          <button
            onClick={(e) => { e.stopPropagation(); setFocusedRoi(r.uid); onDuplicateRoi(r.uid); }}
            disabled={busy}
            style={editBtn}
            title={t("roiMgr.duplicate")}
            data-testid="roi-mgr-duplicate"
          >
            ⧉
          </button>
        )}
        {onTransferRoi && (
          <button
            onClick={(e) => { e.stopPropagation(); setFocusedRoi(r.uid); onTransferRoi(r.uid); }}
            disabled={busy}
            style={editBtn}
            title={t("roiMgr.transfer")}
            data-testid="roi-mgr-transfer"
          >
            ⇄
          </button>
        )}
        {copyButton(r.uid)}
        {!isDemo && !isUnacceptedRoi(r.uid) && <button onClick={(e) => { e.stopPropagation(); runExportGsps([r.uid]); }} disabled={busy} style={editBtn} title={t("roiMgr.exportGspsOne")} data-testid="roi-row-export-gsps">GSPS ⬇</button>}
        {/circle/i.test(r.tool) && <button onClick={(e) => { e.stopPropagation(); runDefineSphere(r.uid); }} disabled={busy} style={editBtn} title={t("roiMgr.defineSphere")} data-testid="roi-mgr-define-sphere">◎</button>}
        {/circle/i.test(r.tool) && <button onClick={(e) => { e.stopPropagation(); runSphere(r.uid); }} disabled={busy} style={editBtn} title={t("roiMgr.toSphere")}>⬤</button>}
        <button onClick={(e) => { e.stopPropagation(); setStatsOpen({ focus: r.uid }); }} style={editBtn} title={t("roiMgr.statsRoi")}>Σ</button>
        <button onClick={(e) => { e.stopPropagation(); setEditId(r.uid); }} style={editBtn} title={t("roiMgr.editTitle")}>✎</button>
        {annotationDelete(r)}
      </div>
    </div>
  );

  // 計測（長さ・角度・プローブなど）。ROI ではないので、塗り・RT・演算の対象にしない。
  const renderMeasureRow = (m: MeasureRow) => (
    <div
      key={m.key}
      style={focusedRoi === m.uid || selUids.has(m.uid) ? { ...row, ...focusedRowBox } : row}
      onClick={(e) => onAnnotationRowClick(e, m.uid)}
      data-testid="measure-row"
      data-roi-uid={m.uid}
    >
      {annotationBasics(m)}
      <SyncedNameInput
        style={nameInRow} title={getRoiMaskMeta(m.uid)?.label || m.tool}
        value={getRoiMaskMeta(m.uid)?.label ?? m.tool}
        onClick={(e) => e.stopPropagation()}
        onValueChange={(v) => renameAnnotation(m.uid, v)}
      />
      <span style={lineBreak} />
      <input type="color" defaultValue="#ffff00" onClick={(e) => e.stopPropagation()} onChange={(e) => setRoiStyle(m.uid, { color: hexToRgb(e.target.value) })} title={t("roiMgr.color")} style={colorInput} />
      {onDuplicateRoi && (
        <button
          onClick={(e) => { e.stopPropagation(); setFocusedRoi(m.uid); onDuplicateRoi(m.uid); }}
          disabled={busy}
          style={editBtn}
          title={t("roiMgr.duplicate")}
          data-testid="roi-mgr-duplicate"
        >
          ⧉
        </button>
      )}
      {onTransferRoi && (
        <button
          onClick={(e) => { e.stopPropagation(); setFocusedRoi(m.uid); onTransferRoi(m.uid); }}
          disabled={busy}
          style={editBtn}
          title={t("roiMgr.transfer")}
          data-testid="roi-mgr-transfer"
        >
          ⇄
        </button>
      )}
      {copyButton(m.uid)}
      {!isDemo && <button onClick={(e) => { e.stopPropagation(); runExportGsps([m.uid]); }} disabled={busy} style={editBtn} title={t("roiMgr.exportGspsOne")} data-testid="roi-row-export-gsps">GSPS ⬇</button>}
      {onConvertToRoi && canConvertMeasureToRoi(m.tool) && (
        <button
          onClick={(e) => { e.stopPropagation(); setFocusedRoi(m.uid); onConvertToRoi(m.uid); }}
          disabled={busy || m.locked}
          style={editBtn}
          title={m.locked ? t("roi.toRoi.locked") : t("viewer2d.roi.toRoi")}
          data-testid="roi-mgr-to-roi"
        >
          →ROI
        </button>
      )}
      <button onClick={(e) => { e.stopPropagation(); setStatsOpen({ focus: m.uid }); }} style={editBtn} title={t("roiMgr.statsRoi")}>Σ</button>
      <button onClick={(e) => { e.stopPropagation(); setEditId(m.uid); }} style={editBtn} title={t("roiMgr.editTitle")}>✎</button>
      {annotationDelete(m)}
    </div>
  );

  // 3D の定規（3D 窓で測った 2 点間の距離。台帳に載り、窓をまたいで共有される）。距離は端点から導く。
  const renderRulerRow = (m: Measure3d) => (
    <div key={m.id} style={row} data-testid="ruler-row" data-roi-key={m.id}>
      <RoiItemHeader item={m} onChange={updateMeasure3d} defaultName="Ruler 3D" icon="📏" iconTitle={t("roiMgr.ruler3d")} defaultColor="#ffd24a" nameStyle={nameInRow} />
      <span style={{ color: "#33404d", fontSize: 12 }} data-testid="ruler-distance">{measureDistanceMm(m).toFixed(1)} mm</span>
      <button onClick={() => removeMeasure3d(m.id)} style={delBtn} title={t("common.delete")} data-testid="ruler-delete">🗑</button>
    </div>
  );

  // 塗りの ROI（labelmap の segment 1 つ）。行を押す＝この segment を塗り先（Brush/Wand の編集対象）にする。
  const renderPaintedRow = (r: PaintedRoiRow) => {
    const target = getSegEditTarget();
    const isActive = target.segmentationId === r.maskId && target.segmentIndex === r.segIndex;
    const col = segColorHex(r.maskId, r.segIndex);
    const st = stats[r.key];
    const rename = (value: string) => renamePainted(r, value);
    return (
      <div
        key={r.key}
        style={isActive ? activeMaskBox : undefined}
        onClick={(e) => {
          if ((e.target as HTMLElement).closest("button,input,select")) return;
          // 編集モードを切っている間の行クリックは、スライスへの移動だけ（筆でだけ戻す）。
          if (!isEditOff()) activateMask(r.maskId, r.segIndex);
          refresh();
          const sum = maskSliceSummary(r.maskId, r.segIndex);
          if (sum) revealNearestPainted(r.maskId, sum);
        }}
        data-testid="roi-row"
        data-kind="painted"
        data-roi-key={r.key}
        data-mask-id={r.maskId}
        data-seg-index={r.segIndex}
      >
        <div style={row}>
          {/* 編集対象（ブラシ・Wand の塗り先）。全体で多くても 1 つ。点いている筆をもう一度押すと消える。 */}
          <button
            type="button" style={isActive ? brushRadioOn : brushRadio} title={t("roiMgr.activeMask")} aria-label={t("roiMgr.activeMask")}
            aria-pressed={isActive} data-testid="roi-active-brush" data-active={isActive ? "1" : "0"}
            onClick={() => {
              if (isActive) setEditOff(true);
              else {
                setEditOff(false);
                activateMask(r.maskId, r.segIndex);
              }
              refresh();
            }}
          >
            <ToolIcon id={TOOL_IDS.brush} size={14} style={isActive ? { filter: "invert(1) brightness(2)" } : { opacity: 0.55 }} />
          </button>
          <button
            onClick={() => { setSegmentVisible(r.maskId, r.segIndex, !r.visible); renderAll(); refresh(); }}
            style={eyeBtn} title={t("roiMgr.visible")} data-testid="roi-row-visible"
          >
            <EyeIcon open={r.visible} />
          </button>
          <input type="checkbox" checked={selected.has(r.key)} onChange={() => toggleSelect(r.key)} title={t("roiMgr.select")} data-testid="roi-row-select" />
          <span title={t("roiMgr.iconPainted")} style={{ color: col ?? "#5a6672" }}>▨</span>
          <SyncedNameInput
            style={{ ...nameInRow, minWidth: 40 }} title={r.maskId}
            value={r.name}
            onValueChange={rename}
          />
          <button
            onClick={() => toggleLock(r)} style={eyeBtn} data-testid="roi-row-lock" aria-pressed={isSegmentLocked(r.maskId, r.segIndex)}
            title={t(isSegmentLocked(r.maskId, r.segIndex) ? "roiRules.unlock" : "roiRules.lock")}
          >
            {isSegmentLocked(r.maskId, r.segIndex) ? "🔒" : "🔓"}
          </button>
          <PaintedRowMenu
            maskId={r.maskId} segIndex={segFilterOf(r)} writeIndex={r.segIndex} name={r.name} locked={isSegmentLocked(r.maskId, r.segIndex)}
            viewportIds={() => viewportsForOperands([{ kind: "painted", maskId: r.maskId }])}
            onDone={(id) => { if (id) activateMask(id); renderAll(); refresh(); }}
          />
          <button onClick={() => deletePainted(r)} style={delBtn} title={t("common.delete")} data-testid="roi-row-delete">🗑</button>
        </div>
        <PaintedSummary maskId={r.maskId} segIndex={r.segIndex} />
        {getRoiMaskMeta(r.maskId)?.regrid && (
          <div style={{ color: "#8a5a00", fontSize: 11 }} data-testid="roi-row-regrid">{t("roiMgr.regrid.row", { detail: regridText(t, getRoiMaskMeta(r.maskId)!.regrid!) })}</div>
        )}
        {getRoiMaskMeta(r.maskId)?.description && (
          <div style={{ color: "#5a6672", fontSize: 11 }} data-testid="roi-row-note">{getRoiMaskMeta(r.maskId)?.description}</div>
        )}
        <div style={row}>
          <input type="color" value={col ?? "#ff0000"} onChange={(e) => { setMaskColor(r.maskId, e.target.value, r.segIndex); refresh(); }} title={t("roiMgr.color")} style={colorInput} />
          <input
            type="range" min={0} max={1} step={0.05} defaultValue={maskDefaults.fillOpacity}
            onChange={(e) => setSegmentStyle(r.maskId, r.segIndex, { fillAlpha: Number(e.target.value) })}
            style={{ width: 56 }} title={t("roiMgr.opacity")}
          />
          <input type="number" min={0} max={10} defaultValue={maskDefaults.outlineWidth} onChange={(e) => setMaskOutline(r.maskId, Number(e.target.value))} title={t("roiMgr.lineWidth")} style={numInput} />
          <FillToggle value={maskFilled(r.maskId, r.segIndex)} title={t("roiMgr.fill")} onChange={(on) => setSegmentStyle(r.maskId, r.segIndex, { renderFill: on })} />
          {/* 範囲は中身（塗ったスライス）で決まる。メタを書き換えても中身は変わらないので押せない表示にする */}
          {r.scope && <span style={scopeChipStatic} title={t("roiMgr.scopeToggleMask")} data-testid="mask-scope">{r.scope}</span>}
          {phaseInfo(r.maskId)?.mode === "shared" && (
            <PhaseSplitButton maskId={r.maskId} total={phaseInfo(r.maskId)!.count} onDone={() => { renderAll(); refresh(); }} />
          )}
        </div>
        <div style={row}>
          <button onClick={() => runStats(r)} data-testid="mask-stats-run" style={editBtn} title={t("roiMgr.stats")}>Σ³</button>
          <button onClick={() => setStatsOpen({ focus: r.key })} data-testid="mask-stats-dialog" style={editBtn} title={t("roiMgr.statsMask")}>Σ</button>
          <button onClick={() => runSplitToSlices(r)} disabled={busy} style={editBtn} title={t("roiMgr.toSlices")}>⬚</button>
          <button onClick={() => setRangeTarget({ maskId: r.maskId, segmentIndex: segFilterOf(r), name: r.name })} disabled={busy} data-testid="mask-range-open" style={editBtn} title={t("roiMgr.range.open")}>{t("roiMgr.range.short")}</button>
          {onMaskToContour && (
            <MaskToContourButton
              title={t("roiMgr.toContour")} disabled={busy} style={editBtn}
              convert={() => onMaskToContour(r.maskId, r.segIndex, r.name)}
              hideSource={() => { setSegmentVisible(r.maskId, r.segIndex, false); renderAll(); refresh(); }}
            />
          )}
          {/* SEG書き出しは毎晩の自動リストアで確実に消えるため、他の持ち出し系と異なりデモでも許可
             （backend DemoModeFilter・fw/web-demo-hosting.md 参照）。マスク全体（同じマスクの ROI すべて）を書く。 */}
          <button onClick={() => runExportSeg(r.maskId)} disabled={busy} style={editBtn} title={mode === "standalone" ? t("roiMgr.exportSegStandalone") : t("roiMgr.exportSeg")}>SEG ⬇</button>
          <button onClick={() => setSegExportTarget({ id: r.maskId })} disabled={busy} style={editBtn} title={t("roiMgr.segExport.options")} aria-label={t("roiMgr.segExport.options")} data-testid="mask-row-export-seg-options">▾</button>
          {!isDemo && <button onClick={() => runExportRtStruct(r)} disabled={busy} style={editBtn} title={t("roiMgr.exportRtOne")} data-testid="roi-row-export-rt">RT ⬇</button>}
          <button onClick={() => setEditId(r.maskId)} style={editBtn} title={t("roiMgr.editTitle")}>✎</button>
        </div>
        {st && (
          <div style={statLine} data-testid="mask-stats">
            {t("roiMgr.statVol")}: {st.volumeMl === undefined ? "—" : `${st.volumeMl.toFixed(2)} mL (${st.volumeMm3!.toFixed(0)} mm³)`} ·
            {" "}{t("roiMgr.statVoxels")}: {st.voxels.toLocaleString()} · {t("roiMgr.statSlices")}: {st.slices}
            {st.warnings.length > 0 && (
              <>
                <br />
                <span data-testid="mask-stats-warn">{st.warnings.map((w) => t(`roiStats.warn.${w}`)).join(" / ")}</span>
              </>
            )}
            {(st.missingValueSlices ?? 0) > 0 && (
              <>
                <br />
                {t("roiMgr.statMissingSlices", { n: st.missingValueSlices! })}
              </>
            )}
            {st.mean !== undefined && (
              <>
                <br />
                {t("roiMgr.statMean")}: {formatNumber(st.mean!)} ± {formatNumber(st.sd!)} ·
                {" "}min {formatNumber(st.min!)} / max {formatNumber(st.max!)} {valueUnitLabel(st.unit ?? "", t)}
                {st.paddingVoxels !== undefined && (
                  <>
                    <br />
                    {formatPadding(st.paddingVoxels, st.paddingExcluded, t)}
                  </>
                )}
                {meanTimesVolumeLabelKey(st.unit) && st.meanTimesVolumeMl !== undefined && (
                  <>
                    <br />
                    {t(meanTimesVolumeLabelKey(st.unit)!)}: {formatNumber(st.meanTimesVolumeMl!)} {st.unit === "%ID/cc" ? "%ID" : `${valueUnitLabel(st.unit ?? "", t)}·mL`}
                  </>
                )}
              </>
            )}
          </div>
        )}
      </div>
    );
  };

  // パラメトリック球（保持＋全スライスのライブ断面）。「塗りにする」で塗りの ROI に焼き込む。
  const renderSphereRow = (id: string) => {
    const s = spheres.find((x) => x.id === id);
    if (!s) return null;
    const radius = solidRadius(s);
    const upd = (patch: Partial<Roi3dBox>) => updateSolid(s.id, patch);
    const open = s.id === selectedSolidId;
    return (
      <div key={s.id} style={row} data-testid="roi-row" data-kind="sphere" data-roi-key={s.id}>
        <button onClick={() => upd({ visible: s.visible === false })} style={eyeBtn} title={t("roiMgr.visible")} data-testid="roi-row-visible"><EyeIcon open={s.visible !== false} /></button>
        <input type="checkbox" checked={selected.has(s.id)} onChange={() => toggleSelect(s.id)} title={t("roiMgr.select")} data-testid="roi-row-select" />
        <span title={t("roiMgr.iconSphere")} style={{ color: s.color ?? SOLID_COLOR }}>{s.shape === "box" ? "▣" : "◍"}</span>
        <SyncedNameInput style={name} testId="solid-name" value={s.label ?? "Sphere"} onValueChange={(v) => upd({ label: v })} />
        <input type="color" defaultValue={s.color ?? SOLID_COLOR} onChange={(e) => upd({ color: e.target.value })} title={t("roiMgr.color")} style={colorInput} />
        <button onClick={() => selectRoi3d(open ? null : s.id)} style={eyeBtn} title={t("roiMgr.solidDetail")} data-testid="solid-expand">{open ? "▾" : "▸"}</button>
        {radius !== null ? (
          <input type="number" min={0.1} step={0.5} defaultValue={Number(radius.toFixed(1))} onChange={(e) => { const v = Number(e.target.value); if (v > 0) upd({ size: [2 * v, 2 * v, 2 * v] }); }} title={t("roiMgr.radiusMm")} style={numInput} data-testid="sphere-radius" />
        ) : (
          (["X", "Y", "Z"] as const).map((ax, i) => (
            <NumField
              key={ax}
              testid={`solid-size-${ax.toLowerCase()}`}
              value={s.size[i]}
              format={(v) => v.toFixed(1)}
              title={`${t("roiMgr.sizeMm")} ${ax}`}
              style={numInput}
              onCommit={(v) => upd(withSize(s, i as 0 | 1 | 2, v))}
            />
          ))
        )}
        <span style={{ color: "#9aa6b2", fontSize: 10 }}>mm</span>
        <span style={{ color: "#9aa6b2", fontSize: 10 }}>{t("roiMgr.centerMm")}</span>
        {(["X", "Y", "Z"] as const).map((ax, i) => (
          <NumField
            key={ax}
            testid={`sphere-center-${ax.toLowerCase()}`}
            value={s.center[i]}
            format={(v) => v.toFixed(2)}
            title={t(`roiMgr.center${ax}`)}
            style={centerInput}
            onCommit={(v) => { const c = [...s.center] as [number, number, number]; c[i] = v; upd({ center: c }); }}
          />
        ))}
        <button onClick={() => runBakeSphere(s.id)} disabled={busy || !solidRefImageId(s)} style={editBtn} title={solidRefImageId(s) ? t("roiMgr.bakeSphere") : t("roiMgr.bakeNoRef")} data-testid="sphere-bake">{t("roiMgr.bakeSphereShort")}</button>
        <button onClick={() => removeRoi3d(s.id)} style={delBtn} title={t("common.delete")} data-testid="roi-row-delete">🗑</button>
        {open && <div style={{ flexBasis: "100%", fontSize: 11, color: "#33404d" }}><SolidRoiInfo solid={s} bounds={null} /></div>}
      </div>
    );
  };

  // ── ROI グループ ──
  // メンバーは、形の ROI・計測＝注釈 uid（`a:`）、塗り ROI＝マスク（`m:`。同じマスクの segment は同じグループ）、球＝球 id（`s:`）。
  // 所属は各メンバーが持つ（形の ROI・計測・球は `/api/rois`、塗り ROI は `/api/roi-masks` のメタ）。患者が分からない塗り ROI は保存されず、再読み込みで外れる。
  const annUids = new Set([...model.rois.flatMap((r) => (r.rowKind === "shape" ? [r.uid] : [])), ...model.measures.map((m) => m.uid)]);
  const selectedAnnUids = [...selUids].filter((u) => annUids.has(u));
  const selectedPaintedMasks = [...new Set(model.rois.flatMap((r) => (r.rowKind === "painted" && selected.has(r.key) ? [r.maskId] : [])))];
  const selectedSphereIds = model.rois.flatMap((r) => (r.rowKind === "sphere" && selected.has(r.key) ? [r.id] : []));
  const selectedMembers = [
    ...selectedAnnUids.map((u) => `a:${u}`),
    ...selectedPaintedMasks.map((m) => `m:${m}`),
    ...selectedSphereIds.map((i) => `s:${i}`),
  ];
  const patientOfMember = (k: string): string | undefined =>
    k[0] === "s" ? spheres.find((x) => x.id === k.slice(2))?.patientKey : getRoiMaskMeta(k.slice(2))?.patientKey;
  const setMemberGroup = (k: string, patch: { groupId?: string; groupName?: string }) => {
    if (k[0] === "s") updateSolid(k.slice(2), patch);
    else setRoiMaskMeta(k.slice(2), patch);
  };
  const groupRowsOf = (gid: string) => ({
    rois: model.rois.filter((r) => r.groupId === gid),
    measures: model.measures.filter((m) => m.groupId === gid),
  });
  const groupMembers = (gid: string): string[] => {
    const g = groupRowsOf(gid);
    return [...new Set([
      ...g.rois.map((r) => (r.rowKind === "shape" ? `a:${r.uid}` : r.rowKind === "painted" ? `m:${r.maskId}` : `s:${r.id}`)),
      ...g.measures.map((m) => `a:${m.uid}`),
    ])];
  };
  const groupAnnUids = (gid: string) => groupMembers(gid).filter((k) => k[0] === "a").map((k) => k.slice(2));
  const groupNames = [...model.rois, ...model.measures].map((r) => r.groupName);
  // メンバーが 2 件に満たないグループは見出しを出さない（再読み込みで塗り ROI・球が外れた残りなど）。
  const groupSizes = new Map<string, number>();
  for (const r of [...model.rois, ...model.measures]) if (r.groupId) groupSizes.set(r.groupId, (groupSizes.get(r.groupId) ?? 0) + 1);
  const isRealGroup = (gid: string | undefined): gid is string => !!gid && (groupSizes.get(gid) ?? 0) >= 2;
  const makeGroup = () => {
    if (unresolvedMembers(selectedMembers, patientOfMember).length > 0) { emitToast(t("roiMgr.group.unknownPatient")); return; }
    const prefix = t("roiMgr.groupPrefix");
    const plan = planGroup(
      selectedMembers,
      patientOfMember,
      () => crypto.randomUUID(),
      `${prefix} ${nextGroupNumber(groupNames, prefix)}`,
    );
    if (!plan.ok) { emitToast(t(plan.reason === "crossPatient" ? "roiMgr.group.crossPatient" : "roiMgr.group.tooFew")); return; }
    for (const k of selectedMembers) setMemberGroup(k, { groupId: plan.groupId, groupName: plan.name });
    emitToast(t("roiMgr.group.made", { n: selectedMembers.length, name: plan.name }));
    refresh();
  };
  const renameGroup = (gid: string, name: string) => { for (const k of groupMembers(gid)) setMemberGroup(k, { groupName: name }); };
  const ungroup = (gid: string) => { for (const k of groupMembers(gid)) setMemberGroup(k, { groupId: undefined, groupName: undefined }); refresh(); };
  // 錠があるのは形の ROI・計測だけ（塗り ROI・球には無い）。
  const lockGroup = (gid: string) => {
    const uids = groupAnnUids(gid);
    const allLocked = uids.length > 0 && uids.every(isRoiLocked);
    for (const u of uids) setRoiLocked(u, !allLocked);
    refresh();
  };
  const selectGroup = (gid: string) => {
    const g = groupRowsOf(gid);
    selectRois(groupAnnUids(gid));
    setSelected(new Set(g.rois.filter((r) => r.rowKind !== "shape").map((r) => r.key)));
  };
  // 一括削除の共通部分（グループ・選択・見出し）。ロック中の形の ROI・計測・塗り ROI は残し、球はロックの対象外。
  const deleteRows = (rois: RoiRow[], measures: MeasureRow[], confirmText: (n: number) => string) => {
    const plan = planDelete(rois, measures, isRoiLocked, (r) => isSegmentLocked(r.maskId, r.segIndex));
    if (plan.total === 0) {
      if (plan.keptLocked > 0) emitToast(t("roi.keptLocked", { n: plan.keptLocked }));
      return;
    }
    const lockedNote = plan.keptLocked > 0 ? ` ${t("roiMgr.bulk.lockedKept", { n: plan.keptLocked })}` : "";
    if (!window.confirm(confirmText(plan.total) + lockedNote)) return;
    groupEdits(() => {
      removeRois(plan.annUids, activePatientKey);
      for (const r of plan.painted) removeMaskSegment(r.maskId, r.segIndex);
    });
    for (const r of plan.spheres) removeRoi3d(r.id);
    const gone = new Set([...plan.painted.map((r) => r.key), ...plan.spheres.map((r) => r.key)]);
    if (gone.size > 0) setSelected((s) => new Set([...s].filter((k) => !gone.has(k))));
    if (plan.keptLocked > 0) emitToast(t("roi.keptLocked", { n: plan.keptLocked }));
    renderAll();
    refresh();
  };
  const deleteGroup = (gid: string, name: string) => {
    const g = groupRowsOf(gid);
    deleteRows(g.rois, g.measures, (n) => t("roiMgr.group.deleteConfirm", { name, n }));
  };
  // 一括操作の対象: 形の ROI・計測は画像上・行のチェックで選んだ注釈、塗り ROI・球は行のチェック。
  const bulkSelected = (): { rois: RoiRow[]; measures: MeasureRow[] } => ({
    rois: model.rois.filter((r) => (r.rowKind === "shape" ? selUids.has(r.uid) : selected.has(r.key))),
    measures: model.measures.filter((m) => selUids.has(m.uid)),
  });
  const bulkCount = (() => { const b = bulkSelected(); return b.rois.length + b.measures.length; })();
  const deleteSelectedRows = () => {
    const b = bulkSelected();
    const uids = [...b.rois.map((r) => (r.rowKind === "shape" ? r.uid : r.rowKind === "painted" ? r.maskId : "")), ...b.measures.map((m) => m.uid)];
    if (spansPatients(uids, (u) => getRoiMaskMeta(u)?.patientKey)) { emitToast(t("roi.delete.crossPatient")); return; }
    deleteRows(b.rois, b.measures, (n) => t("roiMgr.bulk.deleteConfirm", { n }));
  };
  // 名前の一括変更: 表示順（ROI → 計測）に並べて、行の種類ごとの既存の書き込みへ流す。計測の文字（text）の行も名前を持つので含める。
  const renameRows = (name: string, numbered: boolean) => {
    const b = bulkSelected();
    const targets: Array<{ key: string; row: RoiRow | MeasureRow }> = [
      ...b.rois.map((r) => ({ key: r.key, row: r as RoiRow | MeasureRow })),
      ...b.measures.map((m) => ({ key: m.key, row: m as RoiRow | MeasureRow })),
    ];
    const plan = planRename(targets, name, numbered);
    const byKey = new Map(targets.map((x) => [x.key, x.row]));
    for (const { key, name: nm } of plan) {
      const r = byKey.get(key)!;
      if ("rowKind" in r) {
        if (r.rowKind === "shape") renameAnnotation(r.uid, nm);
        else if (r.rowKind === "painted") renamePainted(r, nm);
        else updateSolid(r.id, { label: nm });
      } else renameAnnotation(r.uid, nm);
    }
    setRenameOpen(false);
    refresh();
    emitToast(t("roiMgr.bulk.renamed", { n: plan.length }));
  };
  const rowName = (r: RoiRow | MeasureRow): string =>
    "rowKind" in r
      ? r.rowKind === "shape" ? (getRoiMaskMeta(r.uid)?.label ?? r.tool)
        : r.rowKind === "painted" ? r.name
          : (spheres.find((x) => x.id === r.id)?.label ?? "Sphere")
      : (getRoiMaskMeta(r.uid)?.label ?? r.tool);
  const sameNameBase = (() => {
    const b = bulkSelected();
    const all = [...b.rois, ...b.measures.filter((m) => m.kind !== "text")];
    return all.length === 1 ? all[0] : null;
  })();
  const selectSameName = () => {
    if (!sameNameBase) return;
    const pool: Array<RoiRow | MeasureRow> = [...model.rois, ...model.measures.filter((m) => m.kind !== "text")];
    const hit = sameNameRows<RoiRow | MeasureRow>(pool, sameNameBase, rowName);
    const uids = hit.flatMap((r) => ("rowKind" in r ? (r.rowKind === "shape" ? [r.uid] : []) : [r.uid]));
    selectRois(uids);
    setSelected(new Set(hit.flatMap((r) => ("rowKind" in r && r.rowKind !== "shape" ? [r.key] : []))));
    emitToast(t("roiMgr.bulk.sameNameSelected", { name: rowName(sameNameBase).trim(), n: hit.length }));
  };
  const groupHead = (gid: string, name: string, list: FoldList) => {
    const g = groupRowsOf(gid);
    const uids = groupAnnUids(gid);
    const allLocked = uids.length > 0 && uids.every(isRoiLocked);
    const anyVisible = g.rois.some(roiVisible) || g.measures.some((m) => m.visible);
    // 塗り ROI・球はロックの対象ではない。グループ全体がロック中でも、これらを含むグループは削除できる。
    const tempOnly = g.rois.some((r) => r.rowKind !== "shape");
    const sec = groupSec(gid);
    const fk = foldKey(list, sec);
    return (
      <div key={`h:${sec}:${gid}`} style={groupHeadStyle} data-testid="roi-group-head" data-group-id={gid}>
        <button onClick={() => toggleCollapsed(fk)} style={eyeBtn} title={t("roiMgr.sectionFold")} aria-expanded={!collapsed.has(fk)}>
          {collapsed.has(fk) ? "▸" : "▾"}
        </button>
        <input
          type="text" style={{ ...name_, fontWeight: 600, flex: "1 1 80px" }} defaultValue={name} title={t("roiMgr.group.rename")}
          onChange={(e) => renameGroup(gid, e.target.value)}
          data-testid="roi-group-name"
        />
        <span style={countBadge}>{g.rois.length + g.measures.length}</span>
        <button onClick={() => setRowsVisible(g.rois, g.measures, !anyVisible)} style={eyeBtn} title={t("roiMgr.sectionEye")} data-testid="roi-group-visible">
          <EyeIcon open={anyVisible} />
        </button>
        <button onClick={() => lockGroup(gid)} disabled={uids.length === 0} style={eyeBtn} title={t("roiMgr.group.lock")} aria-pressed={allLocked} data-testid="roi-group-lock">
          {allLocked ? "🔒" : "🔓"}
        </button>
        <button onClick={() => selectGroup(gid)} style={editBtn} title={t("roiMgr.group.select")} data-testid="roi-group-select">◎</button>
        <button onClick={() => setStatsOpen({ section: sec })} style={editBtn} title={t("roiMgr.sectionStats")} data-testid="roi-group-stats">Σ</button>
        <button onClick={() => ungroup(gid)} style={editBtn} title={t("roiMgr.group.ungroup")} data-testid="roi-group-ungroup">⛓</button>
        <button onClick={() => deleteGroup(gid, name)} disabled={allLocked && !tempOnly} style={allLocked && !tempOnly ? { ...delBtn, opacity: 0.35, cursor: "not-allowed" } : delBtn} title={t("roiMgr.group.delete")} data-testid="roi-group-delete">🗑</button>
      </div>
    );
  };

  // ── 患者→シリーズの見出し（全患者表示）──
  // 1 患者・1 シリーズだけで、グループも無いときは見出しを出さない（従来の見た目のまま）。
  const anyGroup = [...groupSizes.keys()].some((gid) => isRealGroup(gid));
  const grouping = !!shownSeries && (new Set(shownSeries.map((x) => x.patientKey)).size > 1 || shownSeries.length > 1 || anyGroup);
  const toggleCollapsed = (k: string) => setCollapsed((c) => toggleFold(c, k));
  const roiVisible = (r: RoiRow): boolean =>
    r.rowKind === "sphere" ? (spheres.find((x) => x.id === r.id)?.visible ?? true) : r.visible;
  // 見出し配下をまとめて表示・非表示（1 つでも見えていれば隠す、全部隠れていれば出す）。
  const setRowsVisible = (rois: RoiRow[], measures: MeasureRow[], vis: boolean) => {
    for (const r of rois) {
      if (r.rowKind === "shape") { try { csAnnotation.visibility.setAnnotationVisibility(r.uid, vis); } catch { /* ignore */ } }
      else if (r.rowKind === "painted") setSegmentVisible(r.maskId, r.segIndex, vis);
      else updateSolid(r.id, { visible: vis });
    }
    for (const m of measures) { try { csAnnotation.visibility.setAnnotationVisibility(m.uid, vis); } catch { /* ignore */ } }
    renderAll();
    refresh();
  };
  const sectionHead = (sec: string, title: string, level: 0 | 1, rois: RoiRow[], measures: MeasureRow[], list: FoldList, isFocus = false) => {
    const n = rois.length + measures.length;
    const anyVisible = rois.some(roiVisible) || measures.some((m) => m.visible);
    const fk = foldKey(list, sec);
    return (
      <div key={`h:${sec}`} style={level === 0 ? patientHead : seriesHead} data-testid="roi-section-head" data-section={sec} data-fold-list={list}>
        <button onClick={() => toggleCollapsed(fk)} style={eyeBtn} title={t("roiMgr.sectionFold")} aria-expanded={!collapsed.has(fk)}>
          {collapsed.has(fk) ? "▸" : "▾"}
        </button>
        <span style={headTitle} title={title}>{title}</span>
        {isFocus && <span style={focusBadge} title={t("roiMgr.focusPatient")}>●</span>}
        <span style={countBadge}>{n}</span>
        {n > 0 && (
          <>
            <button onClick={() => setRowsVisible(rois, measures, !anyVisible)} style={eyeBtn} title={t("roiMgr.sectionEye")} data-testid="roi-section-visible">
              <EyeIcon open={anyVisible} />
            </button>
            <button onClick={() => setStatsOpen({ section: sec })} style={editBtn} title={t("roiMgr.sectionStats")} data-testid="roi-section-stats">Σ</button>
            <button onClick={() => deleteRows(rois, measures, (c) => t("roiMgr.bulk.sectionDeleteConfirm", { name: title, n: c }))} style={delBtn} title={t("roiMgr.bulk.sectionDelete")} data-testid="roi-section-delete">🗑</button>
          </>
        )}
      </div>
    );
  };
  /** 行を患者→シリーズの見出しで並べる。見出しの無い（患者不明の）行は先頭に素のまま出す。 */
  function renderGrouped<T extends RowOwner & ({ rowKind: RoiRow["rowKind"] } | { uid: string })>(
    rows: T[],
    render: (r: T) => React.ReactNode,
    asRois: (rs: T[]) => RoiRow[],
    asMeasures: (rs: T[]) => MeasureRow[],
    list: FoldList,
  ): React.ReactNode[] {
    if (!grouping || !shownSeries) return rows.map(render);
    const out: React.ReactNode[] = rows.filter((r) => !r.patientKey).map(render);
    const patients = [...new Map(shownSeries.map((x) => [x.patientKey, x.patientName])).entries()];
    for (const [pk, pname] of patients) {
      const prow = rows.filter((r) => r.patientKey === pk);
      const psec = patientSec(pk);
      out.push(sectionHead(psec, pname || pk, 0, asRois(prow), asMeasures(prow), list, pk === activePatientKey));
      if (collapsed.has(foldKey(list, psec))) continue;
      // グループ: 所属 ROI はグループ見出しの下にだけ出す（シリーズ区画には重複させない）。
      for (const gid of [...new Set(prow.map((r) => r.groupId).filter(isRealGroup))]) {
        const grow = prow.filter((r) => r.groupId === gid);
        out.push(groupHead(gid, grow[0].groupName ?? "", list));
        if (!collapsed.has(foldKey(list, groupSec(gid)))) out.push(...grow.map(render));
      }
      const ungrouped = prow.filter((r) => !isRealGroup(r.groupId));
      const seriesOf = uniqueSeries(shownSeries).filter((x) => x.patientKey === pk);
      const known = new Set(seriesOf.map((x) => x.seriesUid));
      out.push(...ungrouped.filter((r) => !r.seriesUid || !known.has(r.seriesUid)).map(render));
      for (const se of seriesOf) {
        const srow = ungrouped.filter((r) => r.seriesUid === se.seriesUid);
        if (seriesOf.length > 1) {
          const ssec = seriesSec(pk, se.seriesUid);
          out.push(sectionHead(ssec, se.label, 1, asRois(srow), asMeasures(srow), list));
          if (collapsed.has(foldKey(list, ssec))) continue;
        }
        out.push(...srow.map(render));
      }
    }
    return out;
  }

  return (
    <div style={panel}>
      <div style={head}>
        <strong style={{ fontSize: 13 }}>{t("roiMgr.title")}</strong>
        <span style={{ flex: 1 }} />
        {/* 明示保存。ROI は変更のたびに自動保存されるが、席を離れる前に確実に書いたと
            分かるようにする（自動保存の完了は見えないため）。 */}
        <button
          onClick={runSaveRois}
          disabled={saving}
          style={hbtn}
          title={saveTitle}
          data-testid="roi-mgr-save"
        >
          {saving ? "…" : "💾"}
        </button>
        <button onClick={refresh} style={hbtn} title={t("roiMgr.refresh")}>⟳</button>
        <button onClick={onClose} style={hbtn} title={t("common.close")}>×</button>
      </div>

      {fusionMeasure.length > 0 && (
        <div style={fusionNote} data-testid="roi-mgr-fusion-warn">
          ⚠ {t("roiMgr.fusionWarn", { blend: t(`fusion.blend.name.${fusionMeasure[0].blend}`) })}
        </div>
      )}

      {showsPhaseSeries(activePatientKey) && <PhaseScopeSelect />}

      <EditUndoBar
        nameOf={(kind, id) =>
          kind === "paint" ? paintedRows.find((r) => r.maskId === id)?.name : shapeRows.find((r) => r.uid === id)?.tool
        }
      />

      <div style={{ ...section, display: "flex", alignItems: "center", gap: 4 }}>
        <span>{t("roiMgr.rois")} ({model.rois.length})</span>
        <span style={{ flex: 1 }} />
        <input
          ref={importInputRef} type="file" accept=".roi,.zip" style={{ display: "none" }}
          onChange={(e) => { const f = e.target.files?.[0]; if (f) runImportRois(f); e.target.value = ""; }}
        />
        {!isDemo && <button onClick={() => importInputRef.current?.click()} disabled={busy} style={opBtn} title={t("roiMgr.importIJ")}>IJ ⬆</button>}
        <button onClick={runImportRtStruct} disabled={busy} style={opBtn} title={t("roiMgr.importRt")}>RT ⬆</button>
        <button
          onClick={runImportSeg}
          disabled={busy}
          style={{ ...opBtn, display: "inline-flex", alignItems: "center", gap: 4 }}
          title={segImportProgress != null ? `${t("roiMgr.importSeg")} ${Math.round(segImportProgress * 100)}%` : t("roiMgr.importSeg")}
        >
          {segImportProgress != null ? (
            <>
              <LoadingSpinner size={12} color="#2b8aef" trackColor="#dde4ea" progress={segImportProgress} />
              {Math.round(segImportProgress * 100)}%
            </>
          ) : (
            "SEG ⬆"
          )}
        </button>
        {statsTargets.length > 0 && (
          <button onClick={() => setStatsOpen({})} style={opBtn} title={t("roiMgr.statsAll")} data-testid="roi-mgr-stats-all">Σ</button>
        )}
        {!isDemo && annotationUids.length > 0 && <button onClick={runExportRois} disabled={busy} style={opBtn} title={t("roiMgr.exportIJ")}>IJ ⬇</button>}
        {!isDemo && shapeCount + paintedRows.length > 0 && <button onClick={() => runExportRtStruct()} disabled={busy} style={opBtn} title={t("roiMgr.exportRt")} data-testid="roi-mgr-export-rt">RT ⬇</button>}
        {shapeCount + paintedRows.length > 0 && <button onClick={() => setDvhOpen(true)} style={opBtn} title={t("rtdose.dvh.open")} data-testid="roi-mgr-dvh">DVH</button>}
        {!isDemo && annotationUids.length > 0 && <button onClick={() => runExportGsps(annotationUids)} disabled={busy} style={opBtn} title={t("roiMgr.exportGsps")} data-testid="roi-mgr-export-gsps">GSPS ⬇</button>}
      </div>
      {proposedUids.length > 0 && (
        <div style={{ ...row, justifyContent: "flex-start" }}>
          <button onClick={() => proposedUids.forEach(acceptProposal)} style={opBtn} data-testid="roi-accept-all">{t("roiMgr.proposal.acceptAll", { n: proposedUids.length })}</button>
          <button onClick={() => proposedUids.filter((u) => !isRoiLocked(u)).forEach(deleteRoi)} style={opBtn} data-testid="roi-discard-all">{t("roiMgr.proposal.discardAll", { n: proposedUids.length })}</button>
        </div>
      )}
      {areaUids.length > 0 && shownSeries && (
        <div style={{ ...row, justifyContent: "flex-start" }}>
          <button onClick={() => setSeriesTableOpen(true)} style={opBtn} title={t("roiSeries.open.hint")} data-testid="roi-mgr-series-table">{t("roiSeries.open.button")}</button>
        </div>
      )}
      <div style={{ ...row, justifyContent: "flex-start" }}>
        <button onClick={makeGroup} disabled={selectedMembers.length < 2} style={editBtn} title={t("roiMgr.group.make")} data-testid="roi-group-make">🗂 {t("roiMgr.groupPrefix")} ({selectedMembers.length})</button>
        <RoiBulkBar selectedCount={bulkCount} canSelectSameName={sameNameBase !== null} onSelectSameName={selectSameName} onDeleteSelected={deleteSelectedRows} onRenameSelected={() => setRenameOpen(true)} />
      </div>
      {model.rois.length === 0 && <div style={empty}>{t("roiMgr.empty")}</div>}
      {renderGrouped<RoiRow>(
        model.rois,
        (r) => {
          if (r.rowKind === "shape") return renderShapeRow(r);
          if (r.rowKind === "painted") return renderPaintedRow(r);
          return renderSphereRow(r.id);
        },
        (rs) => rs,
        () => [],
        "roi",
      )}

      {shapeCount + paintedRows.length > 0 && <EditRulesBox selectedCount={operands.length} />}

      {shapeCount + paintedRows.length > 0 && (
        <div style={opsBar}>
          <span style={{ color: "#5a6672", marginRight: 2 }} title={t("roiMgr.ops")}>{t("roiMgr.ops")} ({selectedRows.length})</span>
          <button onClick={() => runCombine("or")} disabled={busy || operands.length < 2} style={opBtn} title={t("roiMgr.opMerge")}>{t("roiMgr.merge")}</button>
          <button onClick={() => runCombine("and")} disabled={busy || operands.length < 2} style={opBtn} title={t("roiMgr.opAnd")}>AND</button>
          <button onClick={() => runCombine("xor")} disabled={busy || operands.length < 2} style={opBtn} title={t("roiMgr.opXor")}>XOR</button>
          <button
            onClick={openSubtract} disabled={busy || !canReplace || operands.length < 2}
            style={opBtn} title={t("roiOps.subtract.hint")} data-testid="roi-mgr-subtract"
          >{t("roiOps.subtract")}</button>
          <button onClick={runSplit} disabled={busy || operands.length !== 1 || operands[0].kind !== "painted"} style={opBtn} title={t("roiMgr.opSplit")}>{t("roiMgr.split")}</button>
          <button
            onClick={openMorph}
            disabled={busy || !canReplace}
            style={opBtn} title={t("roiMgr.opMorph")} data-testid="roi-mgr-morph"
          >{t("roiMgr.morph")}</button>
          {!isDemo && onMaskReplaceContext && (
            <button onClick={openReplace} disabled={busy || !canReplace} style={opBtn} title={t("roiMgr.replace.hint")} data-testid="roi-mgr-replace">{t("roiMgr.replace.button")}</button>
          )}
          <select value={splitConn} onChange={(e) => setSplitConn(Number(e.target.value) as SplitConnectivity)} title={t("roiMgr.splitConn")} style={{ ...opBtn, padding: "2px 4px" }}>
            <option value={26}>26</option>
            <option value={18}>18</option>
            <option value={6}>6</option>
          </select>
        </div>
      )}

      {subtract && (
        <SubtractDialog
          choices={subtract}
          viewportIds={() => viewportsForOperands(operands)}
          onDone={(id) => { setSelected(new Set()); setSelUids(new Set()); activateMask(id); renderAll(); refresh(); }}
          onClose={() => setSubtract(null)}
        />
      )}
      {segPick && <SegPickDialog candidates={segPick.candidates} onDone={segPick.resolve} />}
      {segResult && <SegResultDialog outcomes={segResult} onClose={() => setSegResult(null)} />}
      {rtResult && <RtStructResultDialog outcomes={rtResult} onClose={() => setRtResult(null)} />}
      {rangeTarget && <MaskRangeDialog {...rangeTarget} onClose={() => setRangeTarget(null)} />}
      {segExportTarget && (
        <SegExportDialog busy={busy} onSave={(choice) => runExportSeg(segExportTarget.id, segExportTarget.shape, choice)} onClose={() => setSegExportTarget(null)} />
      )}
      {replace && <MaskReplaceDialog {...replace} onClose={() => setReplace(null)} />}
      {morph && (
        <MorphologyDialog
          {...morph}
          conn={splitConn}
          onConn={setSplitConn}
          visiblePainted={model.rois.flatMap((r) => (r.rowKind === "painted" && r.visible
            ? [{ operand: { kind: "painted" as const, maskId: r.maskId, segIndex: segFilterOf(r), writeIndex: r.segIndex }, name: r.name }]
            : []))}
          onDone={(segId) => {
            const only = morph.operands.length === 1 ? morph.operands[0] : null;
            if (only?.kind !== "painted" || only.maskId !== segId) {
              setSelected(new Set());
              activateMask(segId);
            }
            refresh();
          }}
          onClose={() => setMorph(null)}
        />
      )}

      <div style={section} title={t("roiMgr.measuresNote")}>{t("roiMgr.measures")} ({measureOnly.length + rulers.length})</div>
      {measureOnly.length + rulers.length === 0 && <div style={empty}>{t("roiMgr.empty")}</div>}
      {renderGrouped<MeasureRow>(measureOnly, renderMeasureRow, () => [], (ms) => ms, "meas")}
      {rulers.map((m) => renderRulerRow(m))}
      {textOnly.length > 0 && (
        <>
          <div style={section} data-testid="roi-text-section">{t("roiMgr.texts")} ({textOnly.length})</div>
          {renderGrouped<MeasureRow>(textOnly, renderMeasureRow, () => [], (ms) => ms, "text")}
        </>
      )}

      <div style={note}>{t("roiMgr.m1note")}</div>
      {renameOpen && <RoiRenameDialog count={bulkCount} onApply={renameRows} onClose={() => setRenameOpen(false)} />}
      {editId && <RoiMetaEditDialog itemId={editId} phase={phaseOfSeries(shown ?? [], getRoiMaskMeta(editId)?.scope?.seriesUid)} onClose={() => { setEditId(null); refresh(); }} />}
      {dvhOpen && (
        <DvhDialog
          shapeUids={shapeRows.map((r) => r.uid)}
          masks={paintedRows.map((r) => ({ maskId: r.maskId, segIndex: segFilterOf(r) }))}
          onClose={() => setDvhOpen(false)}
        />
      )}
      {seriesTableOpen && shownSeries && (
        <RoiSeriesTableDialog
          mode={mode === "web" ? "web" : "standalone"}
          patientKey={activePatientKey}
          shownSeries={shownSeries}
          roiUids={areaUids}
          preselected={selectedRows.map((r) => r.key)}
          onClose={() => setSeriesTableOpen(false)}
        />
      )}
      {statsOpen && (
        <RoiStatsDialog
          targets={statsTargets}
          initialUid={statsOpen.focus}
          groupTitle={
            statsOpen.section?.startsWith("g:")
              ? [...model.rois, ...model.measures].find((r) => r.groupId === statsOpen.section!.slice(2))?.groupName ?? ""
              : undefined
          }
          compareUids={selectedRows.map((r) => (r.rowKind === "painted" ? r.key : (r as { uid: string }).uid))}
          skippedSpheres={model.rois.filter((r) => r.rowKind === "sphere" && (!statsOpen.section || inSection(r, statsOpen.section))).length}
          onClose={() => setStatsOpen(null)}
        />
      )}
    </div>
  );
}

const panel: React.CSSProperties = {
  width: 260, flex: "none", borderLeft: "1px solid #dde4ea", background: "#fafbfc",
  display: "flex", flexDirection: "column", overflowY: "auto", fontSize: 12,
};
const head: React.CSSProperties = { display: "flex", alignItems: "center", gap: 4, padding: "6px 8px", borderBottom: "1px solid #e6eaee", background: "#fff" };
const hbtn: React.CSSProperties = { border: "1px solid #cdd5de", borderRadius: 5, background: "#fff", cursor: "pointer", fontSize: 13, padding: "1px 7px" };
const groupHeadStyle: React.CSSProperties = {
  display: "flex", flexWrap: "wrap", alignItems: "center", gap: 4, padding: "2px 8px 2px 14px", background: "#f1eefb",
  borderLeft: "3px solid #8a6fd1", color: "#4a3a7a",
};
const name_: React.CSSProperties = {
  flex: 1, minWidth: 0, color: "#33404d", fontSize: 12,
  border: "1px solid transparent", borderRadius: 4, background: "transparent", padding: "2px 4px",
};
const patientHead: React.CSSProperties = {
  display: "flex", alignItems: "center", gap: 4, padding: "4px 8px", background: "#eaf0f6",
  borderTop: "1px solid #dde4ea", borderBottom: "1px solid #dde4ea", fontWeight: 600, color: "#33404d",
};
const seriesHead: React.CSSProperties = {
  display: "flex", alignItems: "center", gap: 4, padding: "2px 8px 2px 18px", background: "#f3f6f9",
  fontWeight: 500, color: "#5a6672",
};
const headTitle: React.CSSProperties = { flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" };
const countBadge: React.CSSProperties = { fontSize: 10, color: "#5a6672", background: "#fff", border: "1px solid #dde4ea", borderRadius: 8, padding: "0 6px" };
const focusBadge: React.CSSProperties = { fontSize: 8, color: "#2b8aef" };
const section: React.CSSProperties = { padding: "6px 8px 2px", fontWeight: 600, color: "#5a6672" };
const row: React.CSSProperties = { display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, padding: "3px 8px" };
const name: React.CSSProperties = {
  flex: 1, minWidth: 0, color: "#33404d", fontSize: 12,
  border: "1px solid transparent", borderRadius: 4, background: "transparent", padding: "2px 4px",
};
// マスク名は色/不透明度/各種操作ボタンと同じ行だと flex-wrap の詰め合いで幅を奪われ見切れるため、
// マスク行では名前だけ幅いっぱいの専用行にする（flexBasis 指定で強制的に単独行にする）。
// 塗りの行: 名前は 1 行目の残り幅に収め、🗑 を同じ行の右端に置く。
const nameInRow: React.CSSProperties = { ...name, minWidth: 80 };
// 形の ROI・計測の行: 名前の後で折り返し、色・ボタン群を 2 行目に回す。
const lineBreak: React.CSSProperties = { flexBasis: "100%", height: 0 };
const delBtn: React.CSSProperties = { border: "1px solid #e3c2c2", borderRadius: 5, background: "#fff", cursor: "pointer", fontSize: 12, padding: "1px 6px" };
const editBtn: React.CSSProperties = { border: "1px solid #cdd5de", borderRadius: 5, background: "#fff", cursor: "pointer", fontSize: 12, padding: "1px 6px" };
const eyeBtn: React.CSSProperties = { border: "none", background: "transparent", cursor: "pointer", fontSize: 13, padding: 0, lineHeight: 1 };
const colorInput: React.CSSProperties = { width: 22, height: 20, padding: 0, border: "1px solid #cdd5de", borderRadius: 3, background: "#fff", cursor: "pointer" };
const numInput: React.CSSProperties = { width: 36, border: "1px solid #cdd5de", borderRadius: 4, fontSize: 11 };
const centerInput: React.CSSProperties = { ...numInput, width: 64 }; // 「-123.45」が欠けずに読める幅
const proposalRow: React.CSSProperties = { display: "flex", flexBasis: "100%", alignItems: "center", gap: 4 };
const proposalTag: React.CSSProperties = { fontSize: 10, color: "#0b4f71", background: "#e2f4ff", border: "1px dashed #4cc2ff", borderRadius: 4, padding: "1px 4px" };
const scopeChip: React.CSSProperties = { fontSize: 10, color: "#5a6672", background: "#eef2f6", border: "1px solid #dde4ea", borderRadius: 4, padding: "1px 4px", whiteSpace: "nowrap", cursor: "pointer" };
const scopeChipStatic: React.CSSProperties = { ...scopeChip, cursor: "default", background: "transparent" };
const opsBar: React.CSSProperties = { display: "flex", flexWrap: "wrap", alignItems: "center", gap: 4, padding: "6px 8px", borderTop: "1px solid #eef1f4" };
const opBtn: React.CSSProperties = { border: "1px solid #cdd5de", borderRadius: 5, background: "#fff", cursor: "pointer", fontSize: 11, padding: "2px 7px" };
const statLine: React.CSSProperties = { padding: "0 10px 4px 28px", color: "#5a6672", fontSize: 11 };
const fusionNote: React.CSSProperties = {
  margin: "6px 8px 0", padding: "5px 8px", border: "1px solid #e0b25a", background: "#fff6e0",
  color: "#7a4b00", fontSize: 11, lineHeight: 1.5, borderRadius: 4,
};
const empty: React.CSSProperties = { padding: "2px 10px", color: "#9aa6b2" };
const note: React.CSSProperties = { marginTop: "auto", padding: 8, color: "#9aa6b2", fontSize: 11, borderTop: "1px solid #eef1f4" };
// アクティブ編集対象（D2）のハイライト。
const activeMaskBox: React.CSSProperties = { background: "#eef7ff", borderLeft: "3px solid #2b8aef" };
// 一覧で選んでいる ROI の行。マスクのアクティブ表示と同じ見た目に揃える（別の意味に見せない）。
/**
 * 塗り ROI の要約行。塗り ROI はシリーズ全体の 3D マスクなので、「いくつのスライスに塗ってあるか・体積」を常に見せ、
 * ◀ ▶ で前後の塗ったスライスへ移れるようにする。塗るたびに計算し直す（400ms 待って 1 回にまとめる）。
 */
function PaintedSummary({ maskId, segIndex }: { maskId: string; segIndex: number }) {
  const { t } = useI18n();
  const [sum, setSum] = useState<MaskSliceSummary | null>(null);
  useEffect(() => {
    let timer: number | undefined;
    const compute = () => setSum(maskSliceSummary(maskId, segIndex));
    compute();
    const ev = csToolsEnums.Events.SEGMENTATION_DATA_MODIFIED;
    const onData = (e: Event) => {
      const id = (e as CustomEvent<{ segmentationId?: string }>).detail?.segmentationId;
      if (id && id !== maskId) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(compute, 400);
    };
    if (ev) eventTarget.addEventListener(ev, onData);
    return () => {
      window.clearTimeout(timer);
      if (ev) eventTarget.removeEventListener(ev, onData);
    };
  }, [maskId, segIndex]);
  const n = sum?.paintedZ.length ?? 0;
  const vol = sum?.volumeMm3 === undefined ? "—" : `${(sum.volumeMm3 / 1000).toFixed(2)} mL`;
  const step = (dir: -1 | 1) => {
    const fresh = maskSliceSummary(maskId, segIndex);
    if (fresh) stepToPainted(maskId, fresh, dir);
  };
  return (
    <div style={{ ...row, fontSize: 11, color: "#5a6672" }} data-testid="mask-summary" data-slices={n}>
      <span>{n === 0 ? t("roiMgr.unpainted") : t("roiMgr.maskSummary", { n, vol })}</span>
      <button style={editBtn} disabled={n === 0} onClick={(e) => { e.stopPropagation(); step(-1); }} title={t("roiMgr.prevPaintedSlice")} data-testid="mask-slice-prev">◀</button>
      <button style={editBtn} disabled={n === 0} onClick={(e) => { e.stopPropagation(); step(1); }} title={t("roiMgr.nextPaintedSlice")} data-testid="mask-slice-next">▶</button>
    </div>
  );
}

const brushRadio: React.CSSProperties = {
  position: "relative", display: "inline-flex", alignItems: "center", justifyContent: "center", width: 22, height: 22, flex: "none",
  border: "1px solid #cdd5de", borderRadius: 5, background: "#fff", boxSizing: "border-box",
};
const brushRadioOn: React.CSSProperties = { ...brushRadio, background: "#0b5cad", border: "1px solid #0b5cad" };
const focusedRowBox: React.CSSProperties = { background: "#eef7ff", borderLeft: "3px solid #2b8aef" };

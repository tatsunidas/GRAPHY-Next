/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** Slicer の計測の状態: 道具・描きかけ・保存された形の読み書き。 */
import { useCallback, useMemo, useRef, useState } from "react";
import { loadRoisCached, getGeometryForSeries, getMeasures3dForSeries, setGeometryForSeries, setMeasures3dForSeries } from "../viewer/roiSaveStore";
import type { LpsPoint, PatientGeometry } from "../viewer/patientGeometry";
import type { Measure3d } from "../viewer/roiMeasure3d";
import type { SlicerGeometry } from "../viewer/slicer";
import {
  appendPoint,
  buildPlaneShape,
  buildShape,
  nextLabel,
  shapeRows,
  FIXED_POINTS,
  type MeasureTool,
  type NewShapeContext,
  type ShapeRow,
} from "./slicerMeasure";

/** 保存先。患者の ROI 保存ファイルの、このシリーズ（と時相・チャンネル）の分。 */
export interface MeasureTarget {
  patientKey: string;
  studyUid: string;
  seriesUid: string;
  frameOfReferenceUid: string | null;
  c: number;
  t: number;
}

interface Store {
  geometry: PatientGeometry[];
  measures: Measure3d[];
}
const EMPTY: Store = { geometry: [], measures: [] };

export function useSlicerMeasure(typeName: (type: ShapeRow["type"]) => string) {
  const [tool, setToolState] = useState<MeasureTool>("select");
  const toolRef = useRef<MeasureTool>("select");
  const [draft, setDraftState] = useState<LpsPoint[]>([]);
  const draftRef = useRef<LpsPoint[]>([]);
  const [store, setStore] = useState<Store>(EMPTY);
  const storeRef = useRef<Store>(EMPTY);
  const targetRef = useRef<MeasureTarget | null>(null);
  const [basePlaneId, setBasePlaneId] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [saveError, setSaveError] = useState(false);

  const setDraft = useCallback((next: LpsPoint[]) => {
    draftRef.current = next;
    setDraftState(next);
  }, []);
  const setTool = useCallback((next: MeasureTool) => {
    toolRef.current = next;
    setToolState(next);
    setDraft([]);
  }, [setDraft]);

  const show = useCallback((target: MeasureTarget) => {
    // このシリーズの形のうち、同じ時相・チャンネルのもの（指定の無いものはすべてで出す）。
    const geometry = getGeometryForSeries(target.patientKey, target.seriesUid)
      .filter((g) => (g.space.c ?? target.c) === target.c && (g.space.t ?? target.t) === target.t);
    const measures = getMeasures3dForSeries(target.patientKey, target.seriesUid)
      .filter((m) => m.t === undefined || m.t === "all" || m.t === target.t);
    storeRef.current = { geometry, measures };
    setStore(storeRef.current);
  }, []);

  /** 開いたシリーズ（または時相）の保存済みの形を読む。 */
  const open = useCallback(async (target: MeasureTarget) => {
    targetRef.current = target;
    setDraft([]);
    setSelected(null);
    storeRef.current = EMPTY;
    setStore(EMPTY);
    await loadRoisCached(target.patientKey);
    if (targetRef.current === target) show(target);
  }, [setDraft, show]);

  /** 一覧の全体を保存する。`known` は、この窓が持っていた id（持っていない id は消さない）。 */
  const save = useCallback(async (next: Store, kind: keyof Store) => {
    const target = targetRef.current;
    if (!target) return;
    const before = storeRef.current;
    storeRef.current = next;
    setStore(next);
    const result = kind === "geometry"
      ? await setGeometryForSeries(target.patientKey, target.seriesUid, next.geometry, new Set(before.geometry.map((x) => x.id)))
      : await setMeasures3dForSeries(target.patientKey, target.seriesUid, next.measures, new Set(before.measures.map((x) => x.id)));
    setSaveError(!result.ok);
  }, []);

  const context = useCallback((type: ShapeRow["type"], section: SlicerGeometry): NewShapeContext | null => {
    const target = targetRef.current;
    if (!target) return null;
    const labels = [...storeRef.current.geometry, ...storeRef.current.measures].map((x) => x.label ?? "");
    return {
      id: crypto.randomUUID(),
      label: nextLabel(typeName(type), labels),
      now: new Date().toISOString(),
      section,
      space: { frameOfReferenceUid: target.frameOfReferenceUid, studyUid: target.studyUid, seriesUid: target.seriesUid, c: target.c, t: target.t },
    };
  }, [typeName]);

  /** 描きかけを確定する。点数が足りなければ何もしない。 */
  const finish = useCallback((section: SlicerGeometry) => {
    const current = toolRef.current;
    if (current === "select") return;
    const ctx = context(current, section);
    const made = ctx && buildShape(current, draftRef.current, ctx);
    if (!made) return;
    setDraft([]);
    setSelected(ctx.id);
    const s = storeRef.current;
    if ("measure" in made) void save({ ...s, measures: [...s.measures, made.measure] }, "measures");
    else void save({ ...s, geometry: [...s.geometry, made.geometry] }, "geometry");
  }, [context, save, setDraft]);

  const click = useCallback((point: LpsPoint, section: SlicerGeometry, minMm: number) => {
    const current = toolRef.current;
    if (current === "select") return;
    setDraft(appendPoint(draftRef.current, point, minMm));
    const need = FIXED_POINTS[current];
    if (need !== undefined && draftRef.current.length >= need) finish(section);
  }, [finish, setDraft]);

  const addPlane = useCallback((section: SlicerGeometry) => {
    const ctx = context("plane", section);
    if (!ctx) return;
    setSelected(ctx.id);
    setBasePlaneId(ctx.id);
    const s = storeRef.current;
    void save({ ...s, geometry: [...s.geometry, buildPlaneShape(ctx)] }, "geometry");
  }, [context, save]);

  const remove = useCallback((id: string) => {
    const s = storeRef.current;
    if (s.measures.some((m) => m.id === id)) void save({ ...s, measures: s.measures.filter((m) => m.id !== id) }, "measures");
    else void save({ ...s, geometry: s.geometry.filter((g) => g.id !== id) }, "geometry");
  }, [save]);

  // 基準の平面は、選んだもの。無ければ最初の平面。
  const planes = store.geometry.filter((g) => g.kind === "plane");
  const base = planes.find((g) => g.id === basePlaneId) ?? planes[0] ?? null;
  const rows = useMemo(() => shapeRows(store.geometry, store.measures, base?.plane ?? null), [store, base]);

  return {
    tool, setTool, toolRef, draft, draftRef, setDraft, rows, geometry: store.geometry, open, click, finish, addPlane, remove,
    basePlaneId: base?.id ?? null, setBasePlaneId, selected, setSelected, saveError,
  };
}
export type SlicerMeasureState = ReturnType<typeof useSlicerMeasure>;

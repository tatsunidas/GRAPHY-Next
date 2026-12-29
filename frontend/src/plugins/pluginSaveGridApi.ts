/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * `saveVolumeSeries` と `saveAnnotationState`。どちらも保存の前に本体の確認の窓を必ず出す。
 * 患者・検査は参照シリーズから本体（backend）が引き継ぐ。プラグインは指定できない。
 */
import { fetchInstances, fetchSeries, fetchStatus, fetchStudies } from "../api";
import { emitDbChanged } from "../dbEvents";
import { httpSend } from "../http";
import type { PluginSaveRequest } from "../viewer2d/PluginSaveConfirmDialog";
import { confirmPluginSaveInApp } from "./pluginSaveGridConfirm";
import { buildGspsBody, buildVolumeSeriesBody } from "./pluginSaveGridCore";
import { withAlgorithm } from "./pluginProvenance";
import type {
  PluginAnnotationStateRequest,
  PluginAnnotationStateResult,
  PluginManifest,
  PluginVolumeSeriesRequest,
  PluginVolumeSeriesResult,
} from "./pluginTypes";

interface Reference {
  modality: string | null;
  patient: string;
  study: string;
}

/** 参照シリーズを引き、確認の窓に出す患者・検査を組み立てる。無ければ null。 */
async function lookupReference(studyUid: string, seriesUid: string): Promise<Reference | null> {
  const [studies, series] = await Promise.all([fetchStudies({ studyInstanceUid: studyUid }), fetchSeries(studyUid)]);
  const study = studies.find((s) => s.studyInstanceUid === studyUid);
  const se = series.find((s) => s.seriesInstanceUid === seriesUid);
  if (!study || !se) return null;
  return {
    modality: se.modality,
    patient: [study.patientName, study.patientId].filter(Boolean).join(" / "),
    study: [study.studyDate, study.studyDescription].filter(Boolean).join(" "),
  };
}

const producerOf = (m: PluginManifest) => ({ id: m.id, name: m.name, version: m.version });
const algorithmLabel = (a: { name: string; version: string } | undefined) => (a ? `${a.name} ${a.version}` : undefined);
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function savePluginVolumeSeries(
  m: PluginManifest,
  req: PluginVolumeSeriesRequest,
  /** 本体が組み立てる保存（斜断面）だけが指定する。プラグインの要求には無い。 */
  imageType?: string[],
): Promise<PluginVolumeSeriesResult> {
  try {
    let ref: Reference | null = null;
    if (req?.reference) {
      ref = await lookupReference(req.reference.studyUid, req.reference.seriesUid);
      if (!ref) return { ok: false, error: "reference series is not in the database" };
    }
    const built = buildVolumeSeriesBody(req, ref?.modality ?? null);
    if (!built.ok) return { ok: false, error: built.error };
    const { body } = built;
    body.series.producer = withAlgorithm(producerOf(m), req);
    if (imageType) body.series.imageType = imageType;
    const [nx, ny, nz] = req.grid.dims;
    const request: PluginSaveRequest = {
      kind: "volume",
      pluginName: m.name,
      pluginVersion: m.version,
      seriesDescription: req.seriesDescription.trim(),
      instanceCount: nz,
      mode: await appMode(),
      patient: ref?.patient,
      study: ref?.study,
      modality: built.modality,
      grid: `${nx} x ${ny} x ${nz}`,
      parametricMap: !!req.parametricMap,
      algorithm: algorithmLabel(req.algorithm),
    };
    if (!(await confirmPluginSaveInApp(request))) return { ok: false, cancelled: true };
    const res = await httpSend<{ studyInstanceUid: string; seriesInstanceUid: string; sopInstanceUids: string[] }>(
      "/api/series/derived/volume",
      "POST",
      body,
    );
    emitDbChanged({ reason: "series-create", studyUids: [res.studyInstanceUid] });
    return { ok: true, studyInstanceUid: res.studyInstanceUid, seriesInstanceUid: res.seriesInstanceUid, sopInstanceUids: res.sopInstanceUids };
  } catch (e) {
    return { ok: false, error: messageOf(e) };
  }
}

export async function savePluginAnnotationState(m: PluginManifest, req: PluginAnnotationStateRequest): Promise<PluginAnnotationStateResult> {
  try {
    const { studyUid, seriesUid } = req?.reference ?? {};
    if (!studyUid || !seriesUid) return { ok: false, error: "reference.studyUid and reference.seriesUid are required" };
    const ref = await lookupReference(studyUid, seriesUid);
    if (!ref) return { ok: false, error: "reference series is not in the database" };
    const instances = await fetchInstances(studyUid, seriesUid);
    const built = buildGspsBody(req, new Set(instances.map((i) => i.sopInstanceUid)));
    if (!built.ok) return { ok: false, error: built.error };
    const seriesDescription = req.seriesDescription?.trim() || "Annotations";
    const request: PluginSaveRequest = {
      kind: "gsps",
      pluginName: m.name,
      pluginVersion: m.version,
      seriesDescription,
      instanceCount: 1,
      mode: await appMode(),
      patient: ref.patient,
      study: ref.study,
      shapeCount: built.shapes,
      textCount: built.body.texts.length,
      imageCount: built.images,
      algorithm: algorithmLabel(req.algorithm),
    };
    if (!(await confirmPluginSaveInApp(request))) return { ok: false, cancelled: true };
    const res = await httpSend<{ seriesInstanceUid: string; sopInstanceUid: string }>("/api/dicom/gsps", "POST", {
      studyInstanceUid: studyUid,
      seriesInstanceUid: seriesUid,
      label: req.label ?? null,
      graphics: built.body.graphics,
      texts: built.body.texts,
      seriesDescription,
      producer: withAlgorithm(producerOf(m), req),
    });
    emitDbChanged({ reason: "series-create", studyUids: [studyUid] });
    return { ok: true, seriesInstanceUid: res.seriesInstanceUid, sopInstanceUid: res.sopInstanceUid };
  } catch (e) {
    return { ok: false, error: messageOf(e) };
  }
}

export const appMode = async (): Promise<"standalone" | "web"> => ((await fetchStatus()).mode === "web" ? "web" : "standalone");

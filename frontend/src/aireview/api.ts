/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// AI の結果の一覧・採否の記録・モデル台帳の API（backend の aireview・aimodel と対応）。
import { httpGet, httpSend } from "../http";
import type { RevisionMetrics } from "./revision";

export type ResultKind = "SEG" | "PRESENTATION_STATE" | "PARAMETRIC_MAP" | "DERIVED";
export type Decision = "ACCEPTED" | "REJECTED" | "ACCEPTED_WITH_CHANGES" | "REVOKED";
export type ResultStatus = "UNREVIEWED" | "ACCEPTED" | "REJECTED" | "ACCEPTED_WITH_CHANGES";

export interface Algorithm {
  type: string | null;
  name: string | null;
  version: string | null;
  weightsSha256: string | null;
}

export interface ReviewEntry {
  id: number;
  recordedAt: string;
  decision: Decision;
  operatorName: string;
  operatorAffiliation: string | null;
  operatorRole: string | null;
  identification: string;
  studyInstanceUid: string | null;
  seriesInstanceUid: string;
  sopInstanceUid: string | null;
  revisedSeriesInstanceUid: string | null;
  revisedSopInstanceUid: string | null;
  comment: string | null;
  /** 所見 1 件への判断のとき、その所見の番号。 */
  findingId?: number | null;
  /** 修正量。修正して採用で差を出した行だけ（前の版が作った行は無い）。 */
  revision?: RevisionMetrics | null;
}

export interface AiResult {
  studyInstanceUid: string;
  seriesInstanceUid: string;
  /** null はシリーズ全体が 1 件の結果。 */
  sopInstanceUid: string | null;
  kind: ResultKind;
  modality: string | null;
  seriesDescription: string | null;
  instanceCount: number;
  savedAt: number | null;
  algorithms: Algorithm[];
  status: ResultStatus;
  latest: ReviewEntry | null;
  /** AI の分割で確定してから保存するまでの修正量。 */
  savedRevision?: { recordedAt: string; revision: RevisionMetrics } | null;
}

export interface AiResultListing {
  results: AiResult[];
  /** ファイルが読めず、来歴を確かめていない件数。 */
  notChecked: number;
}

export interface ReviewRequest {
  seriesInstanceUid: string;
  sopInstanceUid: string | null;
  decision: Decision;
  comment: string | null;
  revisedSeriesInstanceUid?: string | null;
  revisedSopInstanceUid?: string | null;
  revision?: RevisionMetrics | null;
  /** 所見 1 件への判断。対象の UID は backend が所見から取る。 */
  findingId?: number;
}

export const fetchAiResults = (unreviewedOnly = false) =>
  httpGet<AiResultListing>(`/api/ai-results${unreviewedOnly ? "?unreviewedOnly=true" : ""}`);

export const fetchReviewHistory = (seriesUid: string, sopUid: string | null) =>
  httpGet<ReviewEntry[]>(
    `/api/ai-reviews?seriesInstanceUid=${encodeURIComponent(seriesUid)}` +
      (sopUid ? `&sopInstanceUid=${encodeURIComponent(sopUid)}` : ""),
  );

export const recordReview = (req: ReviewRequest) => httpSend<ReviewEntry>("/api/ai-reviews", "POST", req);

export type ModelStatus = "CONFIRMED" | "NONCOMMERCIAL" | "UNCONFIRMED";

export interface LedgerModel {
  pluginId: string;
  pluginName: string;
  modelId: string;
  name: string;
  version: string;
  capabilities: string[] | null;
  weightsSha256: string | null;
  weightsLicense: string | null;
  codeLicense: string | null;
  modalities: string[] | null;
  inputs: string | null;
  gpu: string | null;
  outputs: string[] | null;
  trainingData: string | null;
  nonCommercial: boolean;
  status: ModelStatus;
  termsLocation: string | null;
  confirmedAt: string | null;
  confirmedBy: string | null;
  changedSinceConfirmation: boolean;
  selectable: boolean;
}

export interface Ledger {
  confirmedOnly: boolean;
  models: LedgerModel[];
}

export const fetchLedger = () => httpGet<Ledger>("/api/ai-models");

export const setConfirmation = (req: {
  pluginId: string;
  modelId: string;
  version: string;
  weightsSha256: string | null;
  status: ModelStatus;
  termsLocation: string | null;
}) => httpSend<Ledger>("/api/ai-models/confirmation", "PUT", req);

export const setConfirmedOnly = (confirmedOnly: boolean) =>
  httpSend<Ledger>("/api/ai-models/policy", "PUT", { confirmedOnly });

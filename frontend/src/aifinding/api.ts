/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 所見の読み出し・件数・SR 保存の API（backend の aireview と対応）。採否の記録は aireview/api の recordReview。
import { httpGet, httpSend } from "../http";
import type { ReviewEntry } from "../aireview/api";

export type FindingStatus = "UNREVIEWED" | "ACCEPTED" | "REJECTED";

export interface FindingRow {
  id: number;
  runId: number;
  findingIndex: number;
  className: string;
  probability: number | null;
  shape: "point" | "box" | "region" | null;
  /** 患者座標（LPS・mm）。"x,y,z;x,y,z"。 */
  points: string | null;
  sopInstanceUid: string | null;
  frameNumber: number | null;
  needsReview: boolean | null;
  note: string | null;
  status: FindingStatus;
  latest: ReviewEntry | null;
}

export interface FindingRun {
  id: number;
  recordedAt: string;
  modelName: string;
  modelVersion: string;
  studyInstanceUid: string;
  seriesInstanceUid: string;
  findings: FindingRow[];
}

export interface StudySummary {
  studyInstanceUid: string;
  findingCount: number;
  unreviewed: number;
  accepted: number;
  rejected: number;
  /** 印を返すモデルの所見が 1 件も無ければ null。 */
  needsReview: number | null;
  top: { findingId: number; className: string; probability: number | null; modelName: string; modelVersion: string } | null;
}

export const fetchFindings = (studyUid: string) =>
  httpGet<FindingRun[]>(`/api/ai-findings?studyInstanceUid=${encodeURIComponent(studyUid)}`);

export const fetchFindingSummary = () => httpGet<StudySummary[]>("/api/ai-findings/summary");

export const fetchFindingHistory = (findingId: number) => httpGet<ReviewEntry[]>(`/api/ai-reviews?findingId=${findingId}`);

export const saveFindingSr = (studyInstanceUid: string) =>
  httpSend<{ seriesInstanceUid: string; sopInstanceUid: string; count: number; withoutImage: number }>(
    "/api/ai-findings/sr", "POST", { studyInstanceUid });

/** 所見か採否が変わったことを、他のウィンドウ（検査一覧・ビューア）へ知らせる。 */
const CHANNEL = "graphy-ai-findings";

export function announceFindingsChanged(): void {
  if (typeof BroadcastChannel === "undefined") return;
  const bc = new BroadcastChannel(CHANNEL);
  bc.postMessage("changed");
  bc.close();
}

export function onFindingsChanged(handler: () => void): () => void {
  if (typeof BroadcastChannel === "undefined") return () => {};
  const bc = new BroadcastChannel(CHANNEL);
  bc.onmessage = () => handler();
  return () => bc.close();
}

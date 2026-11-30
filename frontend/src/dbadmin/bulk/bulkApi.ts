/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 検査の一括操作（standalone のみ。backend の dbadmin/bulk）。
import { httpGet, httpSend } from "../../http";

const BASE = "/api/dbadmin/bulk";

export type BulkOperation = "delete" | "move" | "copy";

export interface BulkItem {
  studyUid: string;
  patientId: string | null;
  patientName: string | null;
  studyDate: string | null;
  modality: string | null;
  instances: number;
  sizeBytes: number;
  /** 保護の理由のキー（`lock`・`inUse`・`report` など）。コピーでは空。 */
  reasons: string[];
}

export interface BulkPreview {
  previewId: string;
  operation: BulkOperation;
  items: BulkItem[];
  deleteFiles: boolean;
  cacheMode: boolean;
}

export interface BulkOutcome {
  studyUid: string;
  reason: string;
  /** 消せずに残った画像の数（無ければ 0）。 */
  files: number;
  message: string | null;
}

export interface BulkJobStatus {
  jobId: string;
  operation: BulkOperation;
  state: "QUEUED" | "RUNNING" | "DONE" | "FAILED" | "CANCELLED";
  phase: "" | "deleting" | "copying" | "verifying";
  total: number;
  processed: number;
  targetStudies: number;
  doneStudies: number;
  skipped: BulkOutcome[];
  failed: BulkOutcome[];
  copiedOnly: BulkOutcome[];
  error: string | null;
}

export const preflightBulk = (operation: BulkOperation, studyUids: string[]) =>
  httpSend<BulkPreview>(`${BASE}/preflight`, "POST", { operation, studyUids });

export const startBulk = (previewId: string, excludeReasons: string[], targetFolder: string | null) =>
  httpSend<BulkJobStatus>(`${BASE}/jobs`, "POST", { previewId, excludeReasons, targetFolder });

export const fetchBulkJob = (jobId: string) => httpGet<BulkJobStatus>(`${BASE}/jobs/${encodeURIComponent(jobId)}`);

export const cancelBulkJob = (jobId: string) =>
  httpSend(`${BASE}/jobs/${encodeURIComponent(jobId)}/cancel`, "POST");

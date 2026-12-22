/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 自動返送（standalone のみ。web モードでは 404）。送信先の選択は汎用の設定（AUTO_SEND_AE_KEY）で保存する。
import { httpGet, httpSend } from "../http";
import type { AutoSendStatus } from "./autoSendView";

const BASE = "/api/dicom/auto-send";

/** 送信先 AE タイトル（`dicom.remoteAes` の 1 つ）。空＝オフ。 */
export const AUTO_SEND_AE_KEY = "dicom.autoSend.aeTitle";

export const fetchAutoSendStatus = () => httpGet<AutoSendStatus>(`${BASE}/status`);
/** 拒否を含め、設定の送信先の待ちをいま送り直す。 */
export const retryAutoSend = () => httpSend<{ requeued: number }>(`${BASE}/retry`, "POST");
/** 待ちを捨てる（送った分は取り消せない）。 */
export const clearAutoSend = () => httpSend<{ removed: number }>(`${BASE}/clear`, "POST");

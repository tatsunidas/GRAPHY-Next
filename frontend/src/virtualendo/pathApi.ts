/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 経路の一式の保存 API（`/api/endo-paths?seriesUid=`。standalone）。版が違う保存は 409 で断られる。 */
import { apiBase } from "../apiBase";
import { extractErrorMessage, HttpError, httpGet, httpSend, KEEPALIVE_MAX_BYTES } from "../http";

export interface EndoPathDto {
  seriesUid: string;
  /** 未保存なら null。 */
  json: string | null;
  pathCount: number;
  updatedAt: string | null;
  version: number | null;
}
const path = (seriesUid: string): string => `/api/endo-paths?seriesUid=${encodeURIComponent(seriesUid)}`;

export const fetchEndoPaths = (seriesUid: string): Promise<EndoPathDto> => httpGet<EndoPathDto>(path(seriesUid));

export async function saveEndoPaths(seriesUid: string, json: string, pathCount: number, version: number | null, keepalive = false): Promise<EndoPathDto> {
  const body = JSON.stringify({ json, pathCount, version });
  // 窓を閉じる直前に送るとき用。keepalive は本体が小さいときだけ付けられる。
  if (keepalive && new Blob([body]).size <= KEEPALIVE_MAX_BYTES) {
    const res = await fetch(`${apiBase()}${path(seriesUid)}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body, keepalive: true });
    if (!res.ok) throw new HttpError(await extractErrorMessage(res), res.status);
    return (await res.json()) as EndoPathDto;
  }
  return httpSend<EndoPathDto>(path(seriesUid), "PUT", { json, pathCount, version });
}

/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// API 共通の fetch ラッパ。backend の構造化エラー({status,error,message,path})を解析し、
// 失敗は必ずログに残す。各 api モジュールはこれを使う。
import { apiBase } from "./apiBase";
import { log } from "./log";
import { SEARCH_WARNING_HEADER, parseSearchWarning, setSearchWarnings } from "./searchWarning";

// バックエンド側（web モードの PACS 中継等）が応答なしのままハングすると、タイムアウトが無い fetch は
// 無期限に pending になり、呼び出し元の busy/loading フラグが finally まで永久に到達できず、
// 関連ボタンが恒久的にグレーアウトしたままになる（実機報告: 3D wand マスク編集後の SEG↓ で発生）。
// それを避けるため、明示的な上限時間で必ず reject させる。
const REQUEST_TIMEOUT_MS = 5 * 60 * 1000; // SEG 等の大きいペイロード転送も許容する余裕を持たせる。

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const url = `${apiBase()}${path}`;
  const timeoutController = new AbortController();
  const timer = setTimeout(() => timeoutController.abort(), REQUEST_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: timeoutController.signal });
  } catch (e) {
    // ネットワーク到達不可、またはタイムアウト（AbortError）。
    log.error("network error", init?.method ?? "GET", url, e);
    const timedOut = e instanceof DOMException && e.name === "AbortError";
    throw new Error(timedOut ? `request timed out after ${REQUEST_TIMEOUT_MS / 1000}s: ${url}` : `network error: ${String(e)}`);
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    const clone = res.clone();
    const message = await extractErrorMessage(res);
    log.warn("api error", init?.method ?? "GET", url, res.status, message);
    // 構造化エラーの本文（例: QR の { kind, status }）を、画面が分類で出し分けられるよう持たせる。
    const detail = await clone.json().then((b: unknown) => (b && typeof b === "object" ? (b as Record<string, unknown>) : null)).catch(() => null);
    throw new HttpError(message, res.status, detail);
  }
  // スタディ検索だけ、相手が条件を緩めた・断った知らせ（応答ヘッダ）を画面へ渡す。知らせが無ければ消す。
  if (url.includes("/api/studies?") || url.endsWith("/api/studies")) {
    setSearchWarnings(parseSearchWarning(res.headers.get(SEARCH_WARNING_HEADER)));
  }
  // 204 No Content、および Spring の void ハンドラ（200 だが本文が空）の両方に対応する。
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

/**
 * API エラー。**状態番号を持つ**（メッセージの文字列照合で 409 を見分けると、
 * backend の文言を変えた途端に競合検出が壊れる）。
 */
export class HttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** 応答本文の JSON（無ければ null）。 */
    readonly detail: Record<string, unknown> | null = null,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

/**
 * backend の {message} を優先し、無ければ HTTP ステータスを返す。
 *
 * <p>`fetch` を直に使う経路（ZIP のようにストリームを受けるもの）からも使えるよう export する。
 * 🔴 ここを通さずに本文を丸ごと文字列化すると、`{"status":409,"error":...}` という生の JSON が
 * そのまま画面に出て、**backend が丁寧に書いた理由が読めなくなる**（実機で発覚・2026-09-07）。
 */
export async function extractErrorMessage(res: Response): Promise<string> {
  try {
    const ct = res.headers.get("content-type") ?? "";
    if (ct.includes("application/json")) {
      const body = await res.json();
      if (body && typeof body.message === "string" && body.message) return body.message;
      if (body && typeof body.error === "string" && body.error) return body.error;
    }
  } catch {
    // パース失敗時はステータスへフォールバック
  }
  return `HTTP ${res.status}`;
}

/**
 * `keepalive: true` の fetch の本体の上限（ブラウザは合計 64 KiB まで。超えると要求ごと失敗する）。
 * 余裕を見て少し下げてある。閉じる・再読み込みの最中でも送れるのは、これ以下の本体だけ。
 */
export const KEEPALIVE_MAX_BYTES = 60_000;

export const httpGet = <T>(path: string): Promise<T> => request<T>(path);

export const httpSend = <T = void>(path: string, method: string, body?: unknown): Promise<T> =>
  request<T>(path, {
    method,
    headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

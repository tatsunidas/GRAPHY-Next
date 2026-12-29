/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 院内の推論サーバー（nnInteractive）で、点・箱・なぞりからマスクを作る対話の状態。
 * 画像は backend が匿名化して、利用者の同意のあとに 1 回だけ送る。仮のマスクはここ（メモリ）にだけ持ち、
 * ［確定］で塗り ROI になる。切断・期限切れ・閉じたときは、仮のマスクと指定を全部捨てる。
 */
import { apiBase } from "../apiBase";
import { desktop } from "../desktopBridge";
import { HttpError, httpSend } from "../http";
import { thinPath, voxelVolumeMm3, type AiGrid } from "./aiSegGeometry";
import type { OverlayShape } from "./maskOverlay";

export type AiSegTool = "point" | "box" | "scribble";

export interface AiSegTarget {
  tileId: string;
  studyUid: string;
  seriesUid: string;
  seriesLabel: string;
}

export interface AiSegServer {
  id: string;
  label: string;
  kind: string;
}

export interface AiSegOpened {
  sessionId: string;
  server: AiSegServer;
  grid: AiGrid;
  interactions: string[];
  license: string;
  version: string;
}

export interface AiSegPrompt {
  tool: AiSegTool;
  shape: OverlayShape;
  /** 患者座標 mm（MPR はこちらで描く）。 */
  world: Array<[number, number, number]>;
}

export interface AiSegState {
  target: AiSegTarget | null;
  phase: "setup" | "connecting" | "ready" | "failed";
  servers: AiSegServer[] | null;
  serverId: string;
  opened: AiSegOpened | null;
  /** 仮のマスク（0/1、z が最も遅い）。 */
  mask: Uint8Array | null;
  foreground: number;
  prompts: AiSegPrompt[];
  tool: AiSegTool | null;
  include: boolean;
  busy: boolean;
  /** 失敗の理由（`inference.err.<code>`）。 */
  error: string | null;
  /** 続けられる知らせ（画像の外を指した・戻すものが無い、など）。 */
  notice: string | null;
  name: string;
  /** 「確定していないマスクがあります」の確認の後に行うこと。null は確認を出していない。 */
  pendingClose: (() => void) | null;
}

/** セッションを残したまま、その指定だけ断られる理由。 */
const RECOVERABLE = new Set(["point-outside", "box-not-planar", "scribble-not-planar", "unsupported-interaction", "bad-request"]);
const MAX_PATH = 2000;
const BASE = "/api/inference/interactive/sessions";

const closed: AiSegState = {
  target: null, phase: "setup", servers: null, serverId: "", opened: null, mask: null, foreground: 0, prompts: [],
  tool: null, include: true, busy: false, error: null, notice: null, name: "", pendingClose: null,
};

let state = closed;
/** 閉じた・開き直した後に届いた応答を捨てるための番号。 */
let generation = 0;
let nameSeq = 0;
const listeners = new Set<() => void>();

export const getAiSeg = () => state;
export function subscribeAiSeg(l: () => void): () => void {
  listeners.add(l);
  return () => void listeners.delete(l);
}
function set(patch: Partial<AiSegState>): void {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

function errorCode(e: unknown): string {
  if (e instanceof HttpError) {
    const code = e.detail?.error;
    return typeof code === "string" ? code : `http-${e.status}`;
  }
  return "request-failed";
}

const at = (sessionId: string) => `${BASE}/${encodeURIComponent(sessionId)}`;

function release(sessionId: string): void {
  void httpSend(at(sessionId), "DELETE").catch(() => {
    /* backend 側は期限でも閉じる */
  });
}

export async function openAiSeg(target: AiSegTarget, defaultName: (n: number) => string): Promise<void> {
  if (state.target) return;
  const g = ++generation;
  set({ ...closed, target, name: defaultName(++nameSeq) });
  try {
    const all = await httpSend<AiSegServer[]>("/api/inference/servers", "GET");
    if (g !== generation) return;
    const servers = all.filter((s) => s.kind === "nninteractive");
    set({ servers, serverId: servers[0]?.id ?? "" });
  } catch (e) {
    if (g === generation) set({ phase: "failed", error: errorCode(e) });
  }
}

export const selectAiSegServer = (serverId: string) => set({ serverId });
export const setAiSegName = (name: string) => set({ name });
export const setAiSegInclude = (include: boolean) => set({ include });
/** 選んでいる道具をもう一度押すと外れる（左ドラッグはいつもの道具に戻る）。 */
export const toggleAiSegTool = (tool: AiSegTool) => set({ tool: state.tool === tool ? null : tool, notice: null });

/** 画像を用意し、main の同意の窓を通してから 1 回だけ送る。 */
export async function connectAiSeg(): Promise<void> {
  const target = state.target;
  if (!target || state.phase === "connecting" || !state.serverId) return;
  const d = desktop();
  if (!d?.computeConfirm) return set({ phase: "failed", error: "desktop-only" });
  const g = ++generation;
  set({ phase: "connecting", error: null, notice: null });
  try {
    const created = await httpSend<{ requestId: string }>(BASE, "POST", {
      serverId: state.serverId, studyUid: target.studyUid, seriesUid: target.seriesUid,
    });
    const consent = await d.computeConfirm(created.requestId);
    if (g !== generation) return release(created.requestId);
    if (!consent.ok || !consent.approved) {
      release(created.requestId);
      return set({ phase: "setup", notice: consent.ok ? "canceled" : consent.error });
    }
    const opened = await httpSend<AiSegOpened>(`${at(created.requestId)}/open`, "POST", {});
    if (g !== generation) return release(opened.sessionId);
    const [nx, ny, nz] = opened.grid.dims;
    set({
      phase: "ready", opened, mask: new Uint8Array(nx * ny * nz), foreground: 0, prompts: [],
      tool: opened.interactions.includes("point") ? "point" : "box",
    });
  } catch (e) {
    if (g === generation) set({ phase: "failed", error: errorCode(e) });
  }
}

/** 失敗。サーバー側のセッションも仮のマスクも残さない。 */
function fail(code: string): void {
  if (state.opened) release(state.opened.sessionId);
  generation++;
  set({ phase: "failed", error: code, opened: null, mask: null, foreground: 0, prompts: [], tool: null, busy: false, notice: null, pendingClose: null });
}

interface Outcome {
  changed: boolean;
  foreground: number;
}

async function fetchMask(sessionId: string, voxels: number): Promise<Uint8Array> {
  const res = await fetch(`${apiBase()}${at(sessionId)}/mask`);
  if (!res.ok) throw new HttpError("mask", res.status);
  const data = new Uint8Array(await res.arrayBuffer());
  if (data.length !== voxels) throw new HttpError("mask", 422, { error: "bad-grid" });
  return data;
}

async function act(path: string, body: unknown, apply: (r: unknown) => { outcome: Outcome; patch: Partial<AiSegState> }): Promise<void> {
  const s = state;
  if (s.phase !== "ready" || !s.opened || !s.mask || s.busy) return;
  const g = generation;
  const id = s.opened.sessionId;
  set({ busy: true, notice: null });
  try {
    const { outcome, patch } = apply(await httpSend<unknown>(`${at(id)}/${path}`, "POST", body));
    const mask = await fetchMask(id, s.mask.length);
    if (g !== generation) return;
    set({ ...patch, mask, foreground: outcome.foreground, busy: false });
  } catch (e) {
    if (g !== generation) return;
    const code = errorCode(e);
    if (RECOVERABLE.has(code)) set({ busy: false, notice: code });
    else fail(code);
  }
}

/** 画像の上で置いた指定を送る。{@code world} は患者座標 mm。 */
export function sendAiSegPrompt(tool: AiSegTool, shape: OverlayShape, world: Array<[number, number, number]>): void {
  const include = shape.include;
  const body =
    tool === "point" ? { lps: world[0], include }
    : tool === "box" ? { fromLps: world[0], toLps: world[1], include }
    : { path: thinPath(world, MAX_PATH), include };
  void act(tool, body, (r) => ({ outcome: r as Outcome, patch: { prompts: [...state.prompts, { tool, shape, world }] } }));
}

export function undoAiSeg(): void {
  if (!state.prompts.length) return;
  void act("undo", {}, (r) => {
    const u = r as { undone: boolean; outcome: Outcome };
    return { outcome: u.outcome, patch: u.undone ? { prompts: state.prompts.slice(0, -1) } : { notice: "nothing-to-undo" } };
  });
}

export function resetAiSeg(): void {
  if (!state.prompts.length) return;
  void act("reset", {}, (r) => ({ outcome: r as Outcome, patch: { prompts: [] } }));
}

/** つながりを確かめる。切れていれば仮のマスクを捨てる。 */
export async function checkAiSegAlive(): Promise<void> {
  const s = state;
  if (s.phase !== "ready" || !s.opened || s.busy) return;
  const g = generation;
  try {
    await httpSend(`${at(s.opened.sessionId)}/alive`, "GET");
  } catch (e) {
    if (g === generation) fail(errorCode(e));
  }
}

export const aiSegHasDraft = () => state.phase === "ready" && state.prompts.length > 0;

/** 閉じて、仮のマスクと指定を捨てる。 */
export function closeAiSeg(): void {
  if (!state.target) return;
  if (state.opened) release(state.opened.sessionId);
  generation++;
  set({ ...closed });
}

/**
 * 利用者の操作で閉じる（{@code then} はタイルを閉じるなど、続けて行うこと）。
 * 確定していないマスクがあれば、先に確認を出す。
 */
export function requestCloseAiSeg(then?: () => void): void {
  const done = () => {
    closeAiSeg();
    then?.();
  };
  if (aiSegHasDraft()) set({ pendingClose: done });
  else done();
}

export const cancelAiSegClose = () => set({ pendingClose: null });

/** 仮のマスクの体積（mL）。 */
export function aiSegVolumeMl(s: AiSegState): number {
  return s.opened ? (s.foreground * voxelVolumeMm3(s.opened.grid)) / 1000 : 0;
}

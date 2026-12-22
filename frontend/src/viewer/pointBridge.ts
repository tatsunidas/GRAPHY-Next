/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 目印（点の ROI）を、別ウィンドウの 3D ビューアから使うための橋（同一オリジンの `BroadcastChannel`）。
 *
 * <p>点の持ち主は 2D ビューア窓（保存もそこ）。3D は一覧・追加・削除・名前変更・「その点へ」を頼むだけで、
 * サーバーへは書かない。2D 窓は **0 件でも一覧に答える**ので、3D は「窓が無い」と「点が無い」を区別できる。
 * 座標は患者 LPS（mm）。患者と FrameOfReference が一致する点だけをやり取りする。
 */
export type Lps = [number, number, number];

export interface PointContext {
  patientKey: string;
  forUid: string;
  studyUid: string;
  seriesUid: string;
  c: number;
  t: number;
}

export interface RefPoint {
  uid: string;
  label: string;
  lps: Lps;
  visible: boolean;
  locked: boolean;
}

export type AddPointResult =
  | { ok: true; uid: string; label: string }
  | { ok: false; reason: "series-not-open" | "blocked" | "outOfRange" | "forMismatch" | "failed" };

/** 2D 窓の側の実装。 */
export interface PointHost {
  list(ctx: PointContext): RefPoint[];
  add(ctx: PointContext, lps: Lps): AddPointResult;
  remove(ctx: PointContext, uid: string): boolean;
  rename(ctx: PointContext, uid: string, label: string): boolean;
  goto(ctx: PointContext, lps: Lps, uid: string): void;
}

export type PointEvent = { type: "changed" } | { type: "goto"; ctx: PointContext; lps: Lps; uid: string };

/** 3D 窓の側の口（テストでは偽物に差し替える）。 */
export interface PointClient {
  /** 2D 窓が答えなければ null。 */
  list(ctx: PointContext): Promise<{ windowId: string; points: RefPoint[] } | null>;
  add(windowId: string, ctx: PointContext, lps: Lps): Promise<AddPointResult>;
  remove(windowId: string, ctx: PointContext, uid: string): Promise<boolean>;
  rename(windowId: string, ctx: PointContext, uid: string, label: string): Promise<boolean>;
  goto(ctx: PointContext, lps: Lps, uid: string): void;
  subscribe(cb: (e: PointEvent) => void): () => void;
}

const CHANNEL_NAME = "graphy-point-bridge";
const MAX_LABEL = 64;
const TIMEOUT_MS = 600;

type Request =
  | { op: "list" }
  | { op: "add"; lps: Lps }
  | { op: "remove"; uid: string }
  | { op: "rename"; uid: string; label: string };

type Message =
  | { type: "request"; from: string; to?: string; id: string; ctx: PointContext; req: Request }
  | { type: "response"; from: string; to: string; id: string; res: unknown }
  | { type: "goto"; from: string; ctx: PointContext; lps: Lps; uid: string; fromHost?: boolean }
  | { type: "changed"; from: string };

const newId = () => `${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`;

const isLps = (v: unknown): v is Lps => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === "number" && Number.isFinite(n));
const isCtx = (v: unknown): v is PointContext => {
  const c = v as PointContext | null;
  return !!c && [c.patientKey, c.forUid, c.studyUid, c.seriesUid].every((s) => typeof s === "string" && s.length > 0) && Number.isInteger(c.c) && Number.isInteger(c.t);
};
export const cleanLabel = (v: unknown): string => (typeof v === "string" ? v.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, MAX_LABEL) : "");

function open(onMessage: (m: Message) => void): BroadcastChannel | null {
  if (typeof BroadcastChannel === "undefined") return null;
  const ch = new BroadcastChannel(CHANNEL_NAME);
  ch.onmessage = (ev: MessageEvent<Message>) => {
    if (ev.data && typeof ev.data === "object") onMessage(ev.data);
  };
  return ch;
}

/** 2D ビューア窓で 1 回呼ぶ。`changed()` は点が変わった（かもしれない）ときに呼ぶ。 */
export function servePoints(host: PointHost): { changed(): void; goto(ctx: PointContext, lps: Lps, uid: string): void; close(): void } {
  const self = newId();
  const handle = (ctx: PointContext, req: Request): unknown => {
    if (req.op === "list") return host.list(ctx);
    if (req.op === "add") return isLps(req.lps) ? host.add(ctx, req.lps) : { ok: false, reason: "failed" };
    if (typeof req.uid !== "string") return false;
    if (req.op === "remove") return host.remove(ctx, req.uid);
    const label = cleanLabel(req.label);
    return label ? host.rename(ctx, req.uid, label) : false;
  };
  const ch = open((m) => {
    if (m.type === "request") {
      if ((m.to && m.to !== self) || !isCtx(m.ctx)) return;
      ch?.postMessage({ type: "response", from: self, to: m.from, id: m.id, res: handle(m.ctx, m.req) } satisfies Message);
    } else if (m.type === "goto" && !m.fromHost && isCtx(m.ctx) && isLps(m.lps) && typeof m.uid === "string") {
      host.goto(m.ctx, m.lps, m.uid);
    }
  });
  const changed = () => ch?.postMessage({ type: "changed", from: self } satisfies Message);
  changed(); // 開いたことを 3D に知らせる
  return {
    changed,
    goto: (ctx, lps, uid) => ch?.postMessage({ type: "goto", from: self, ctx, lps, uid, fromHost: true } satisfies Message),
    close: () => {
      changed();
      ch?.close();
    },
  };
}

export function createPointClient(timeoutMs = TIMEOUT_MS): PointClient {
  const self = newId();
  const pending = new Map<string, (from: string, res: unknown) => void>();
  const listeners = new Set<(e: PointEvent) => void>();
  const ch = open((m) => {
    if (m.type === "response") {
      if (m.to === self) pending.get(m.id)?.(m.from, m.res);
    } else if (m.type === "changed") {
      for (const l of listeners) l({ type: "changed" });
    } else if (m.type === "goto" && isCtx(m.ctx) && isLps(m.lps)) {
      for (const l of listeners) l({ type: "goto", ctx: m.ctx, lps: m.lps, uid: m.uid });
    }
  });
  const ask = (ctx: PointContext, req: Request, to?: string): Promise<{ from: string; res: unknown } | null> =>
    new Promise((resolve) => {
      if (!ch) return resolve(null);
      const id = newId();
      const done = (v: { from: string; res: unknown } | null) => {
        clearTimeout(timer);
        pending.delete(id);
        resolve(v);
      };
      const timer = setTimeout(() => done(null), timeoutMs);
      pending.set(id, (from, res) => done({ from, res }));
      ch.postMessage({ type: "request", from: self, to, id, ctx, req } satisfies Message);
    });
  return {
    async list(ctx) {
      const r = await ask(ctx, { op: "list" });
      return r && Array.isArray(r.res) ? { windowId: r.from, points: (r.res as RefPoint[]).filter((p) => isLps(p.lps)) } : null;
    },
    async add(windowId, ctx, lps) {
      const r = await ask(ctx, { op: "add", lps }, windowId);
      return (r?.res as AddPointResult | undefined) ?? { ok: false, reason: "failed" };
    },
    async remove(windowId, ctx, uid) {
      return (await ask(ctx, { op: "remove", uid }, windowId))?.res === true;
    },
    async rename(windowId, ctx, uid, label) {
      return (await ask(ctx, { op: "rename", uid, label }, windowId))?.res === true;
    },
    goto(ctx, lps, uid) {
      ch?.postMessage({ type: "goto", from: self, ctx, lps, uid } satisfies Message);
    },
    subscribe(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
}

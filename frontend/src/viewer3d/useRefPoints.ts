/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 3D 窓の目印の状態。持ち主は 2D 窓なので、ここは問い合わせた写しだけを持つ。 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPointClient, type Lps, type PointClient, type PointContext, type RefPoint } from "../viewer/pointBridge";

export interface RefPoints {
  ctx: PointContext | null;
  /** null＝確認中。false＝2D ビューアが答えない。 */
  connected: boolean | null;
  points: RefPoint[];
  selected: string | null;
  add(lps: Lps): ReturnType<PointClient["add"]>;
  select(uid: string): void;
  remove(uid: string): Promise<boolean>;
  rename(uid: string, label: string): Promise<boolean>;
}

/** @param onGoto 別の窓で「その点へ」が押されたとき（同じ患者・同じ座標系の点だけ）。 */
export function useRefPoints(ctx: PointContext | null, injected?: PointClient, onGoto?: (lps: Lps) => void): RefPoints {
  const onGotoRef = useRef(onGoto);
  onGotoRef.current = onGoto;
  const client = useMemo(() => injected ?? createPointClient(), [injected]);
  const [state, setState] = useState<{ windowId: string | null; points: RefPoint[]; connected: boolean | null }>({ windowId: null, points: [], connected: null });
  const [selected, setSelected] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!ctx) return;
    const r = await client.list(ctx);
    setState(r ? { windowId: r.windowId, points: r.points, connected: true } : { windowId: null, points: [], connected: false });
  }, [client, ctx]);

  useEffect(() => {
    void refresh();
    const off = client.subscribe((e) => {
      if (e.type === "changed") void refresh();
      else if (ctx && e.ctx.patientKey === ctx.patientKey && e.ctx.forUid === ctx.forUid) {
        setSelected(e.uid);
        onGotoRef.current?.(e.lps);
      }
    });
    // 2D 窓が閉じたことは通知されないことがあるので、3D に戻ってきたときに確かめ直す。
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      off();
      window.removeEventListener("focus", onFocus);
    };
  }, [client, ctx, refresh]);

  return {
    ctx,
    connected: state.connected,
    points: state.points,
    selected,
    async add(lps) {
      if (!ctx || !state.windowId) return { ok: false, reason: "failed" };
      const r = await client.add(state.windowId, ctx, lps);
      if (r.ok) setSelected(r.uid);
      await refresh();
      return r;
    },
    select(uid) {
      const p = state.points.find((x) => x.uid === uid);
      if (!ctx || !p) return;
      setSelected(uid);
      client.goto(ctx, p.lps, uid);
    },
    async remove(uid) {
      const ok = !!ctx && !!state.windowId && (await client.remove(state.windowId, ctx, uid));
      await refresh();
      return ok;
    },
    async rename(uid, label) {
      const ok = !!ctx && !!state.windowId && (await client.rename(state.windowId, ctx, uid, label));
      await refresh();
      return ok;
    },
  };
}

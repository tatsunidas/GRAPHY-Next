/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * LUT ダイアログの「詳細設定」タブの中身。範囲とヒストグラムを読み（スライス／シリーズ全体）、`LutProfileEditor` を出す。
 * 2D（階調カーブ）と 3D（不透明度カーブ）で共通。範囲の読み方だけを `loadContext` で差し替える。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../i18n/i18n";
import type { LutContext } from "./lutContext";
import { LutProfileEditor } from "./LutProfileEditor";
import { grayPalette, paletteFromLut, resolveForTarget, type UserLut } from "./lutProfile";
import { useUserLuts } from "./userLutStore";

export interface LutAdvancedConfig {
  mode: "tone" | "opacity";
  /** 範囲とヒストグラムを読む。series は canSeries が真のときだけ呼ぶ。 */
  loadContext: (scope: "slice" | "series", onProgress?: (done: number, total: number) => void) => Promise<LutContext | null>;
  canSeries: boolean;
  /** 編集中の LUT（絶対値）を適用先へ反映する（ライブ）。 */
  onApplyUserLut: (lut: UserLut, range: { lo: number; hi: number }) => void;
  /** いま適用中の自作 LUT（絶対値）。開き直したとき、既定の LUT ではなくこれから編集を始める。 */
  current?: UserLut | null;
  /** 開いただけで適用するか（3D は既定のカーブを反映する従来の動き、2D は開いただけでは変えない）。 */
  applyOnOpen: boolean;
}

export function LutAdvancedPane({ config }: { config: LutAdvancedConfig }) {
  const { t } = useI18n();
  const userLuts = useUserLuts();
  const [scope, setScope] = useState<"slice" | "series">("slice");
  const [ctx, setCtx] = useState<LutContext | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [progress, setProgress] = useState<[number, number] | null>(null);
  const [editId, setEditId] = useState("");
  const loadRef = useRef(config.loadContext);
  loadRef.current = config.loadContext;

  useEffect(() => {
    let alive = true;
    setState("loading");
    setProgress(null);
    loadRef
      .current(scope, (d, n) => alive && setProgress([d, n]))
      .then((c) => {
        if (!alive) return;
        setCtx(c);
        setState(c ? "ready" : "error");
      })
      .catch(() => alive && setState("error"));
    return () => {
      alive = false;
    };
  }, [scope]);

  // ライブ反映は描画フレームに 1 回へ間引く（ドラッグ中に毎イベント colormap を登録しない）
  const pending = useRef<UserLut | null>(null);
  const raf = useRef<number | null>(null);
  const apply = useRef(config.onApplyUserLut);
  apply.current = config.onApplyUserLut;
  const onChange = (lut: UserLut) => {
    if (!ctx) return;
    pending.current = lut;
    if (raf.current !== null) return;
    raf.current = requestAnimationFrame(() => {
      raf.current = null;
      const l = pending.current;
      if (l) apply.current(l, { lo: ctx.lo, hi: ctx.hi });
    });
  };
  useEffect(
    () => () => {
      if (raf.current !== null) cancelAnimationFrame(raf.current);
    },
    [],
  );

  // 編集する LUT を、いまの範囲・単位に合わせて開く。単位が違う絶対値の LUT は、作った範囲 → いまの範囲へ換算して開く
  // （換算しないと、HU の値が Bq/ml の値として開かれ、別名で保存すると単位ラベルだけが付け替わる）
  const { initial, converted } = useMemo(() => {
    const u = userLuts.find((l) => l.id === editId);
    if (u && ctx) {
      const r = resolveForTarget(u, ctx.lo, ctx.hi, ctx.unit);
      return { initial: r.lut, converted: r.converted };
    }
    return { initial: editId === "" ? (config.current ?? undefined) : undefined, converted: false };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editId, userLuts, ctx]);

  // 色の既定 = 適用中の組み込み LUT（Grayscale なら黒→白のグラデーション）
  const basePalette = useMemo(
    () => (ctx ? (ctx.baseLut ? paletteFromLut(ctx.baseLut, ctx.lo, ctx.hi) : grayPalette(ctx.lo, ctx.hi)) : undefined),
    [ctx],
  );

  return (
    <div data-testid="lut-advanced" style={{ padding: "8px 16px", overflowY: "auto" }}>
      <div style={{ display: "flex", gap: 6, alignItems: "center", marginBottom: 6, flexWrap: "wrap" }}>
        <span style={muted}>{t("lutEditor.scope")}</span>
        <button data-testid="lut-scope-slice" style={scope === "slice" ? on : off} onClick={() => setScope("slice")}>
          {config.mode === "opacity" ? t("lutEditor.scopeVolume") : t("lutEditor.scopeSlice")}
        </button>
        {config.canSeries && (
          <button data-testid="lut-scope-series" style={scope === "series" ? on : off} onClick={() => setScope("series")}>
            {t("lutEditor.scopeSeries")}
          </button>
        )}
        <span style={{ flex: 1 }} />
        <span style={muted}>{t("lutEditor.edit")}</span>
        <select data-testid="lut-edit-select" style={sel} value={editId} onChange={(e) => setEditId(e.target.value)}>
          <option value="">{t("lutEditor.editNew")}</option>
          {userLuts.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
      </div>
      {converted && (
        <div data-testid="lut-edit-converted-note" style={{ ...muted, marginBottom: 6 }}>
          {t("lutEditor.unitConvertedNote")}
        </div>
      )}
      {state === "loading" && (
        <div style={muted} data-testid="lut-advanced-loading">
          {t("lutEditor.loading")}
          {progress ? ` ${progress[0]}/${progress[1]}` : ""}
        </div>
      )}
      {state === "error" && (
        <div style={{ ...muted, color: "#ff8a80" }} data-testid="lut-advanced-error">
          {t("lutEditor.loadFailed")}
        </div>
      )}
      {state === "ready" && ctx && (
        <LutProfileEditor
          key={`${scope}:${editId}:${ctx.lo}:${ctx.hi}`}
          mode={config.mode}
          range={{ lo: ctx.lo, hi: ctx.hi, unit: ctx.unit }}
          histogram={ctx.histogram}
          initial={initial}
          basePalette={basePalette}
          defaultWindow={config.mode === "tone" ? ctx.window : null}
          applyOnOpen={config.applyOnOpen}
          onChange={onChange}
        />
      )}
    </div>
  );
}

const muted: React.CSSProperties = { color: "#8a9bb2", fontSize: 11 };
const base: React.CSSProperties = { padding: "3px 8px", fontSize: 11, borderRadius: 4, border: "1px solid #3a4252", cursor: "pointer" };
const on: React.CSSProperties = { ...base, background: "#0b5cad", color: "#fff", border: "1px solid #0b5cad" };
const off: React.CSSProperties = { ...base, background: "#2a3242", color: "#c0cad8" };
const sel: React.CSSProperties = { padding: "3px 6px", fontSize: 11, borderRadius: 4, border: "1px solid #3a4252", background: "#10151b", color: "#e0e6f0" };

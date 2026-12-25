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
import { LUT_HIST_BINS, type LutContext } from "./lutContext";
import type { LutRoiResult, LutRoiTarget } from "./lutRoiHistogramCore";
import type { LutRoiChoice, LutRoiSource } from "./lutRoiSource";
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
  /** ヒストグラムを ROI の中だけにするための読み口。無ければ欄を出さない。 */
  roi?: LutRoiSource;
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

  // ── ヒストグラムの対象（すべての画素／ROI の中）。横軸の範囲は変えず、棒だけを差し替える。──
  const [target, setTarget] = useState<"all" | LutRoiTarget>("all");
  const [pickedGroup, setPickedGroup] = useState<string | null>(null);
  const [roiResult, setRoiResult] = useState<LutRoiResult | null>(null);
  const [choiceVersion, setChoiceVersion] = useState(0);
  const roiRef = useRef(config.roi);
  roiRef.current = config.roi;
  const hasRoi = !!config.roi;

  // 選択肢（グループ・3D の ROI）は、対象が「すべての画素」でも作り直す（使えるようになったら灰色を解く）。
  useEffect(() => {
    if (!hasRoi) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const bump = () => {
      if (timer !== null) return;
      timer = setTimeout(() => {
        timer = null;
        setChoiceVersion((v) => v + 1);
      }, ROI_DEBOUNCE_MS);
    };
    const unsubscribe = roiRef.current!.subscribe(bump);
    bump();
    return () => {
      if (timer !== null) clearTimeout(timer);
      unsubscribe();
    };
  }, [hasRoi, state]);

  const choices = useMemo(
    () => ({ groups: roiRef.current?.groups?.() ?? [], rois: roiRef.current?.rois?.() ?? null }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [choiceVersion, hasRoi, state, target],
  );
  // 表示中のスライスのグループ。選んだものがそこにあればそれ、無ければ 1 つ目。
  // グループの無いスライスへ送ったときは直前のグループのまま（範囲が「シリーズ全体」なら引き続き集計できる）。
  const groupOptions: LutRoiChoice[] = choices.groups;
  const lastGroup = useRef<string | null>(null);
  const groupId =
    target !== "group"
      ? null
      : ((groupOptions.find((g) => g.id === pickedGroup) ?? groupOptions[0])?.id ?? lastGroup.current);
  if (groupId) lastGroup.current = groupId;

  // 対象・範囲・グループを変えたら、前の結果は出さない（同じ条件で作り直す間は、前の棒を残す）。
  useEffect(() => setRoiResult(null), [target, scope, groupId, ctx]);

  useEffect(() => {
    const source = roiRef.current;
    if (!source || target === "all" || state !== "ready" || !ctx) return;
    let alive = true;
    let generation = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const run = () => {
      const mine = ++generation;
      const isStale = () => !alive || mine !== generation;
      source
        .compute({ target, scope, groupId, lo: ctx.lo, hi: ctx.hi, unit: ctx.unit, isStale })
        .then((r) => {
          if (r && !isStale()) setRoiResult(r);
        })
        .catch(() => {
          if (!isStale()) setRoiResult({ ok: false, reason: "unreadable", excluded: 0 });
        });
    };
    const schedule = () => {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(run, ROI_DEBOUNCE_MS);
    };
    const unsubscribe = source.subscribe(schedule);
    schedule();
    return () => {
      alive = false;
      if (timer !== null) clearTimeout(timer);
      unsubscribe();
    };
  }, [target, scope, groupId, ctx, state]);

  const histogram = useMemo(() => {
    if (!ctx) return null;
    if (target === "all") return ctx.histogram;
    const counts = roiResult?.ok ? roiResult.counts : new Array<number>(LUT_HIST_BINS).fill(0);
    return { counts, min: ctx.lo, max: ctx.hi };
  }, [ctx, target, roiResult]);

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
      {config.roi && (
        <div style={{ display: "flex", gap: 6, alignItems: "center", marginBottom: 6, flexWrap: "wrap" }}>
          <span style={muted}>{t("lutEditor.histTarget.label")}</span>
          <button data-testid="lut-hist-all" aria-pressed={target === "all"} style={target === "all" ? on : off} onClick={() => setTarget("all")}>
            {t("lutEditor.histTarget.all")}
          </button>
          {config.roi.targets.map((x) => {
            const disabled = x === "group" && target !== "group" && groupOptions.length === 0;
            return (
              <button
                key={x}
                data-testid={`lut-hist-${x}`}
                aria-pressed={target === x}
                disabled={disabled}
                title={disabled ? t("lutEditor.histTarget.noGroupHint") : undefined}
                style={target === x ? on : disabled ? { ...off, opacity: 0.45, cursor: "default" } : off}
                onClick={() => setTarget(x)}
              >
                {t(`lutEditor.histTarget.${x}`)}
              </button>
            );
          })}
          {config.roi.targets.includes("group") && groupOptions.length === 0 && target !== "group" && (
            <span style={muted} data-testid="lut-hist-group-hint">
              {t("lutEditor.histTarget.noGroupHint")}
            </span>
          )}
          {target === "group" && groupOptions.length > 1 && (
            <select data-testid="lut-hist-group-select" style={sel} value={groupId ?? ""} onChange={(e) => setPickedGroup(e.target.value)}>
              {groupOptions.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          )}
          {target === "selected" && choices.rois && (
            <select
              data-testid="lut-hist-roi-select"
              style={sel}
              value={choices.rois.selectedId ?? ""}
              onChange={(e) => config.roi?.selectRoi?.(e.target.value || null)}
            >
              <option value="">{t("lutEditor.histTarget.pickRoi")}</option>
              {choices.rois.items.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          )}
        </div>
      )}
      {config.roi && target !== "all" && (
        <div
          data-testid="lut-hist-status"
          data-state={roiResult ? (roiResult.ok ? "ok" : roiResult.reason) : "loading"}
          data-pixels={roiResult?.ok ? roiResult.pixels : undefined}
          data-counts={roiResult?.ok ? JSON.stringify(roiResult.counts.flatMap((n, i) => (n ? [[i, n]] : []))) : undefined}
          style={{ ...muted, minHeight: 16, marginBottom: 6, color: roiResult && !roiResult.ok ? "#ffcc80" : muted.color }}
        >
          {!roiResult
            ? t("lutEditor.histRoi.loading")
            : [
                roiResult.ok ? t("lutEditor.histRoi.pixels", { n: roiResult.pixels }) : t(`lutEditor.histRoi.${roiResult.reason}`),
                roiResult.ok && roiResult.outOfRange > 0 ? t("lutEditor.histRoi.outOfRange", { n: roiResult.outOfRange }) : "",
                roiResult.excluded > 0 ? t("lutEditor.histRoi.excluded", { n: roiResult.excluded }) : "",
              ]
                .filter(Boolean)
                .join(" / ")}
        </div>
      )}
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
          histogram={histogram}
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

const ROI_DEBOUNCE_MS = 100;

const muted: React.CSSProperties = { color: "#8a9bb2", fontSize: 11 };
const base: React.CSSProperties = { padding: "3px 8px", fontSize: 11, borderRadius: 4, border: "1px solid #3a4252", cursor: "pointer" };
const on: React.CSSProperties = { ...base, background: "#0b5cad", color: "#fff", border: "1px solid #0b5cad" };
const off: React.CSSProperties = { ...base, background: "#2a3242", color: "#c0cad8" };
const sel: React.CSSProperties = { padding: "3px 6px", fontSize: 11, borderRadius: 4, border: "1px solid #3a4252", background: "#10151b", color: "#e0e6f0" };

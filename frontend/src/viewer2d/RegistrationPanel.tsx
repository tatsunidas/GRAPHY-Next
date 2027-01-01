/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 自動位置合わせのパネル（設計: `fw/registration-design.md` §12）。
 *
 * <p>導線は Fusion コントロールバーの「⊹ 位置調整」の行にある `詳細…`。
 * 手動の 6 値は常に触れたままで、ここは**その上に乗る自動結果**を扱う（同 §12.1）。
 *
 * <p>R3 の範囲は剛体のみ。プロファイル・ROI・PET の扱い・非剛体は R4 以降。
 * ここで出していない設定は「まだ無い」であって「既定で動いている」ではない。
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n/i18n";
import { useDateFormat, formatDateTime } from "../i18n/dateFormat";
import { fetchSeriesLayout, type Instance, type Series, type Study } from "../api";
import type { ViewerMode } from "../viewer/imageId";
import { ManualSpacingBanner } from "../viewer/ManualSpacingBanner";
import { estimateRegVolume, REG_CONFIRM_BYTES, loadRegVolume, NonUniformSliceSpacingError, regLoadErrorText } from "../viewer/regVolumeLoader";
import { runRigidInWorker, toPayload } from "../viewer/regWorkerClient";
import type { MetricKind } from "../viewer/regMetrics";
import {
  PRESETS, STANDARD_PARAMS, matchingPreset, parseSpacings, formatSpacings,
  type PresetId, type RegistrationParams,
} from "../viewer/regParams";
import type { RegistrationMode } from "../viewer/regProtocol";
import type { RegistrationResult } from "../viewer/regResult";
import {
  createSro, listSro, sroLabel, sroRequestFromResult, sroToRegistrationResult,
  type ParsedSro,
} from "../viewer/sro";


export interface RegistrationPanelProps {
  /** ビューアのモード（standalone / web）。位置合わせの「変換」とは別物。 */
  viewerMode: ViewerMode;
  /** fixed = タイルの基準シリーズ（背景）。 */
  fixed: { study: Study; series: Series; instances: Instance[]; c: number; t: number };
  /** moving = Fusion で重ねているシリーズ（前景）。 */
  moving: { study: Study; series: Series; instances: Instance[]; c: number; t: number };
  /** 現在の自動位置合わせ結果（無ければ null）。 */
  result: RegistrationResult | null;
  /**
   * 結果が**この場で計算されたものでない**とき、その出自。
   *
   * <p>保存済みの記録は Fusion した時点で自動復元されるので、**実行していないのに
   * 結果があり、SRO も保存できる**状態が普通に起きる。復元の帯はタイル側に出るため、
   * パネルだけを見ていると「なぜ押せるのか」が分からない（実際に分からなかった）。
   */
  restoredAt: string | null;
  onResult: (r: RegistrationResult | null) => void;
  onClose: () => void;
}

type Phase = "idle" | "loading" | "running";

export function RegistrationPanel({
  viewerMode, fixed, moving, result, restoredAt, onResult, onClose,
}: RegistrationPanelProps) {
  const { t } = useI18n();
  useDateFormat(); // 書式の設定が変わったら再描画する
  const [phase, setPhase] = useState<Phase>("idle");
  const [progress, setProgress] = useState(0);
  const [status, setStatus] = useState("");
  const [error, setError] = useState<string | null>(null);
  // ハイパーパラメータ一式。**そのままレシピとして結果に保存される**。
  const [params, setParams] = useState<RegistrationParams>(STANDARD_PARAMS);
  const [showDetails, setShowDetails] = useState(false);
  const preset = matchingPreset(params);
  const set = <K extends keyof RegistrationParams>(k: K, v: RegistrationParams[K]) =>
    setParams((p) => ({ ...p, [k]: v }));
  // 既定は剛体のみ（R3 と同じ。安全側）。非剛体は変形のある症例で選ぶ。
  const [mode, setMode] = useState<RegistrationMode>("rigid");
  const abortRef = useRef<(() => void) | null>(null);
  const cancelledRef = useRef(false);

  // ── DICOM SRO（R5） ───────────────────────────────────────────────
  // FrameOfReferenceUID は SRO の本体（FoR どうしの関係を書くのが SRO なので）。
  // ボリュームを読むと数十秒かかるが、レイアウトなら metadata だけで済む。
  const [fors, setFors] = useState<{ fixed: string | null; moving: string | null } | null>(null);
  const [sroList, setSroList] = useState<ParsedSro[] | null>(null);
  const [sroBusy, setSroBusy] = useState(false);
  const [sroMsg, setSroMsg] = useState<string | null>(null);
  const [sroError, setSroError] = useState<string | null>(null);

  useEffect(() => () => { abortRef.current?.(); }, []);

  const refreshSroList = useCallback(async (studyUid: string) => {
    try {
      setSroList(await listSro(studyUid));
    } catch {
      // 一覧が引けないことで保存までできなくなるのは筋が悪い。空として続ける。
      setSroList([]);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [f, m] = await Promise.all([
          fetchSeriesLayout(fixed.study.studyInstanceUid, fixed.series.seriesInstanceUid),
          fetchSeriesLayout(moving.study.studyInstanceUid, moving.series.seriesInstanceUid),
        ]);
        if (cancelled) return;
        setFors({ fixed: f.frameOfReferenceUID ?? null, moving: m.frameOfReferenceUID ?? null });
      } catch {
        if (!cancelled) setFors({ fixed: null, moving: null });
      }
    })();
    void refreshSroList(fixed.study.studyInstanceUid);
    return () => { cancelled = true; };
  }, [fixed.study.studyInstanceUid, fixed.series.seriesInstanceUid,
      moving.study.studyInstanceUid, moving.series.seriesInstanceUid, refreshSroList]);

  /**
   * SRO を保存できない理由（できるなら null）。
   *
   * <p>**押せない理由を先に出す**。押してから backend の 400 で知らせると、
   * 利用者は「壊れている」と受け取る。ここで挙げる条件は backend の検証と同じもの。
   */
  const sroBlockedReason = (): string | null => {
    if (!result) return t("registration.sroNeedResult");
    if (!fors) return t("registration.sroLoading");
    if (!fors.fixed || !fors.moving) return t("registration.sroNeedFor");
    // 同じ FoR どうしは SRO として表現できない（読み手が moving 側を見分けられない）。
    if (fors.fixed === fors.moving) return t("registration.sroSameFor");
    return null;
  };

  /** 一覧と保存メッセージで使う短い種別名。 */
  const kindLabel = useCallback(
    (deformable: boolean) => t(deformable ? "registration.kindDeformable" : "registration.kindRigid"),
    [t],
  );

  const saveSro = useCallback(async () => {
    if (!result || !fors?.fixed || !fors.moving) return;
    setSroBusy(true);
    setSroError(null);
    setSroMsg(null);
    try {
      const label = moving.series.seriesDescription || moving.series.modality || "REG";
      const created = await createSro(sroRequestFromResult(result, {
        studyInstanceUid: fixed.study.studyInstanceUid,
        fixedSeriesInstanceUid: fixed.series.seriesInstanceUid,
        fixedFrameOfReferenceUid: fors.fixed,
        movingFrameOfReferenceUid: fors.moving,
        contentLabel: label,
        contentDescription:
          `${fixed.series.seriesDescription ?? "fixed"} ← ${moving.series.seriesDescription ?? "moving"}`,
      }));
      setSroMsg(t("registration.sroSaved", { kind: kindLabel(created.deformable) }));
      await refreshSroList(fixed.study.studyInstanceUid);
    } catch (e) {
      setSroError(e instanceof Error ? e.message : String(e));
    } finally {
      setSroBusy(false);
    }
  }, [result, fors, fixed, moving, t, kindLabel, refreshSroList]);

  const sameModality = (fixed.series.modality ?? "") === (moving.series.modality ?? "");

  const run = useCallback(async () => {
    setError(null);
    cancelledRef.current = false;
    setPhase("loading");
    setProgress(0);
    try {
      // ── 事前の見積り（設計 §7-1） ──
      setStatus(t("registration.status.estimating"));
      const [ef, em] = await Promise.all([
        estimateRegVolume(viewerMode, fixed.study.studyInstanceUid, fixed.series.seriesInstanceUid, fixed.instances, fixed.c, fixed.t),
        estimateRegVolume(viewerMode, moving.study.studyInstanceUid, moving.series.seriesInstanceUid, moving.instances, moving.c, moving.t),
      ]);
      if (!ef.spatial || !em.spatial) {
        setError(t("registration.error.notSpatial"));
        setPhase("idle");
        return;
      }
      // ピラミッド（1/8 + 1/64 …）の分を上乗せして見積もる。
      const total = Math.round((ef.bytes + em.bytes) * 1.15);
      if (total > REG_CONFIRM_BYTES) {
        const mb = Math.round(total / 1024 / 1024);
        if (!window.confirm(t("registration.confirmMemory", { mb }))) {
          setPhase("idle");
          return;
        }
      }

      // ── 読み込み ──
      setStatus(t("registration.status.loadingFixed"));
      const f = await loadRegVolume(viewerMode, fixed.study.studyInstanceUid, fixed.series.seriesInstanceUid,
        fixed.instances, fixed.c, fixed.t, (n, all) => setProgress((n / all) * 0.4));
      if (cancelledRef.current) { setPhase("idle"); return; }
      setStatus(t("registration.status.loadingMoving"));
      const m = await loadRegVolume(viewerMode, moving.study.studyInstanceUid, moving.series.seriesInstanceUid,
        moving.instances, moving.c, moving.t, (n, all) => setProgress(0.4 + (n / all) * 0.2));
      if (cancelledRef.current) { setPhase("idle"); return; }
      if (!f || !m) {
        setError(t("registration.error.notSpatial"));
        setPhase("idle");
        return;
      }

      // ── 実行 ──
      setPhase("running");
      setStatus(t("registration.status.running"));
      const sameFor = Boolean(f.frameOfReferenceUid) && f.frameOfReferenceUid === m.frameOfReferenceUid;
      const handle = runRigidInWorker(
        {
          fixed: toPayload(f.volume, f.iop, f.sliceStep),
          moving: toPayload(m.volume, m.iop, m.sliceStep),
          mode,
          metric: params.metric === "auto" ? undefined : params.metric,
          sameModality,
          sameFrameOfReference: sameFor,
          samplesPerIteration: params.samplesPerIteration,
          maxIterationsPerLevel: params.maxIterationsPerLevel,
          seed: params.seed,
          ...(params.limitTranslationMm != null && params.limitRotationDeg != null
            ? { limits: { translationMm: params.limitTranslationMm, rotationDeg: params.limitRotationDeg } }
            : {}),
          deformable: {
            controlSpacingsMm: params.controlSpacingsMm,
            smoothingSigma: params.smoothingSigma,
            maxDisplacementMm: params.maxDisplacementMm,
            displacementStepMm: params.displacementStepMm,
            descriptorSpacingMm: params.descriptorSpacingMm,
            regularizationWeight: params.regularizationWeight,
          },
        },
        (p) => setProgress(0.6 + p.fraction * 0.4),
      );
      abortRef.current = handle.abort;
      const done = await handle.promise;
      abortRef.current = null;

      onResult({
        matrix: done.matrix,
        center: done.center,
        translationMm: done.translationMm,
        eulerDeg: done.eulerDeg,
        metric: done.metric,
        metricValue: done.metricValue,
        elapsedMs: done.elapsedMs,
        sameFrameOfReference: sameFor,
        initialization: done.initialization,
        dvf: done.dvf ?? null,
        mode,
        params,
      });
      setPhase("idle");
      setProgress(1);
      setStatus("");
    } catch (e) {
      abortRef.current = null;
      // 中止は「失敗」ではないので赤字にしない。
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg === "registration aborted" ? null : e instanceof NonUniformSliceSpacingError ? regLoadErrorText(e, t) : msg);
      setPhase("idle");
      setStatus("");
    }
  }, [mode, viewerMode, fixed, moving, params, sameModality, onResult, t]);

  const cancel = () => {
    cancelledRef.current = true;
    abortRef.current?.();
    abortRef.current = null;
    setPhase("idle");
    setStatus("");
  };

  const busy = phase !== "idle";
  const label = (s: Series) =>
    s.seriesDescription || `#${s.seriesNumber ?? "?"} ${s.modality ?? ""}`.trim();

  return (
    <div style={panel} role="dialog" aria-label={t("registration.title")}>
      <div style={header}>
        <span style={{ fontWeight: 600 }}>{t("registration.title")}</span>
        <button onClick={onClose} style={closeBtn} title={t("common.close")}>×</button>
      </div>

      {/* 見出しと閉じるボタンは残したまま、中身だけをスクロールさせる。
          パネルは画面下端に貼り付いて上へ伸びるので、SRO（REG）が増えると上端＝手法や指標の
          選択が画面の外へ出て**触れなくなっていた**。 */}
      <div style={body}>

      <div style={row}>
        <span style={key}>{t("registration.fixed")}</span>
        <span style={val}>{fixed.series.modality} {label(fixed.series)}</span>
      </div>
      <div style={row}>
        <span style={key}>{t("registration.moving")}</span>
        <span style={val}>{moving.series.modality} {label(moving.series)}</span>
      </div>

      <div style={row}>
        <span style={key}>{t("registration.metric")}</span>
        <select
          value={params.metric}
          disabled={busy}
          onChange={(e) => set("metric", e.target.value as "auto" | MetricKind)}
          style={select}
        >
          <option value="auto">
            {t("registration.metricAuto", { metric: sameModality ? "NCC" : "MI" })}
          </option>
          <option value="mi">{t("registration.metricMi")}</option>
          <option value="nmi">{t("registration.metricNmi")}</option>
          <option value="ncc">{t("registration.metricNcc")}</option>
          <option value="lncc">{t("registration.metricLncc")}</option>
        </select>
      </div>

      <div style={row}>
        <span style={key}>{t("registration.mode")}</span>
        <select
          value={mode}
          disabled={busy}
          onChange={(e) => setMode(e.target.value as RegistrationMode)}
          style={select}
        >
          <option value="rigid">{t("registration.modeRigid")}</option>
          <option value="deformable">{t("registration.modeDeformable")}</option>
          <option value="rigid+deformable">{t("registration.modeBoth")}</option>
        </select>
      </div>
      <div style={{ ...hint, marginBottom: 6 }}>
        {mode === "rigid" ? t("registration.hintRigid")
          : mode === "deformable" ? t("registration.hintDeformable")
          : t("registration.hintBoth")}
      </div>

      <div style={row}>
        <span style={key}>{t("registration.preset")}</span>
        <select
          value={preset ?? "custom"}
          disabled={busy}
          onChange={(e) => {
            const id = e.target.value as PresetId | "custom";
            if (id !== "custom") setParams(PRESETS[id]);
          }}
          style={select}
        >
          <option value="standard">{t("registration.presetStandard")}</option>
          <option value="smooth">{t("registration.presetSmooth")}</option>
          <option value="accurate">{t("registration.presetAccurate")}</option>
          {preset === null && <option value="custom">{t("registration.presetCustom")}</option>}
        </select>
      </div>

      <button onClick={() => setShowDetails((v) => !v)} style={detailsToggle}>
        {showDetails ? "▾" : "▸"} {t("registration.details")}
      </button>
      {showDetails && (
        <div style={detailsBox}>
          <div style={hint}>{t("registration.detailsHintRigid")}</div>
          <Num label={t("registration.pSamples")} value={params.samplesPerIteration}
               step={500} disabled={busy} onChange={(v) => set("samplesPerIteration", v)} />
          <Num label={t("registration.pIterations")} value={params.maxIterationsPerLevel}
               step={20} disabled={busy} onChange={(v) => set("maxIterationsPerLevel", v)} />
          <Num label={t("registration.pSeed")} value={params.seed}
               step={1} disabled={busy} onChange={(v) => set("seed", v)} />

          <div style={{ ...hint, marginTop: 6 }}>{t("registration.detailsHintDeformable")}</div>
          <Text label={t("registration.pControl")} value={formatSpacings(params.controlSpacingsMm)}
                disabled={busy}
                onChange={(v) => set("controlSpacingsMm", parseSpacings(v, params.controlSpacingsMm))} />
          <Num label={t("registration.pSmoothing")} value={params.smoothingSigma}
               step={0.1} disabled={busy} onChange={(v) => set("smoothingSigma", Math.max(0.1, v))} />
          <Num label={t("registration.pMaxDisp")} value={params.maxDisplacementMm}
               step={2} disabled={busy} onChange={(v) => set("maxDisplacementMm", v)} />
          <Num label={t("registration.pDispStep")} value={params.displacementStepMm}
               step={1} disabled={busy} onChange={(v) => set("displacementStepMm", v)} />
          <Num label={t("registration.pDescriptor")} value={params.descriptorSpacingMm}
               step={1} disabled={busy} onChange={(v) => set("descriptorSpacingMm", v)} />
          <Num label={t("registration.pRegularization")} value={params.regularizationWeight}
               step={2} disabled={busy} onChange={(v) => set("regularizationWeight", v)} />
          <div style={hint}>{t("registration.pRegularizationNote")}</div>
          <button onClick={() => setParams(STANDARD_PARAMS)} disabled={busy}
                  style={{ ...btn, marginTop: 6 }}>
            {t("registration.resetParams")}
          </button>
        </div>
      )}

      <div style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 4 }}>
        <button onClick={run} disabled={busy} style={runBtn}>{t("registration.run")}</button>
        <button onClick={cancel} disabled={!busy} style={btn}>{t("registration.cancel")}</button>
        {result && !busy && (
          <button onClick={() => onResult(null)} style={btn}>{t("registration.clear")}</button>
        )}
      </div>

      {busy && (
        <div style={{ marginTop: 6 }}>
          <div style={barOuter}><div style={{ ...barInner, width: `${Math.round(progress * 100)}%` }} /></div>
          <div style={hint}>{status}</div>
        </div>
      )}

      {error && <div style={errorBox}>{error}</div>}
      <ManualSpacingBanner reload={false} />

      {result && (
        <div style={resultBox}>
          <div style={row}>
            <span style={key}>{t("registration.resultTranslation")}</span>
            <span style={val}>
              {result.translationMm.map((v) => v.toFixed(2)).join(", ")} mm
            </span>
          </div>
          <div style={row}>
            <span style={key}>{t("registration.resultRotation")}</span>
            <span style={val}>{result.eulerDeg.map((v) => v.toFixed(2)).join(", ")} °</span>
          </div>
          {/* 結果の出自を必ず 1 行出す。SRO から読み込んだものは類似度も所要時間も
              持たないので、0 を出す代わりに出自を書く。復元されたものは「実行して
              いないのに結果がある」理由そのものなので、同じ場所に出す。 */}
          {result.metric === "sro" ? (
            <div style={hint}>{t("registration.fromSro")}</div>
          ) : restoredAt ? (
            <div style={hint}>
              {t("registration.fromRecord", { at: formatDateTime(restoredAt) })}
            </div>
          ) : (
            <div style={row}>
              <span style={key}>{t("registration.resultMetric")}</span>
              <span style={val}>
                {result.metric.toUpperCase()} = {result.metricValue.toFixed(4)}
                {"  "}({(result.elapsedMs / 1000).toFixed(1)} s)
              </span>
            </div>
          )}
          <div style={hint}>
            {result.sameFrameOfReference
              ? t("registration.forSame")
              : t("registration.forDifferent")}
          </div>
          {result.dvf && (
            <>
              {/* SRO には品質指標が入らない。NaN のまま整形すると "NaN mm" と出るので、
                  **測っていないことを書く**。0 で埋めて測ったように見せてはいけない。 */}
              {Number.isFinite(result.dvf.maxDisplacementMm) && (
                <div style={row}>
                  <span style={key}>{t("registration.resultMaxDisp")}</span>
                  <span style={val}>{result.dvf.maxDisplacementMm.toFixed(1)} mm</span>
                </div>
              )}
              {Number.isFinite(result.dvf.jacobian.min) ? (
                <>
                  <div style={row}>
                    <span style={key}>{t("registration.resultJacobian")}</span>
                    <span style={val}>
                      {result.dvf.jacobian.min.toFixed(2)}–{result.dvf.jacobian.max.toFixed(2)}
                      {"  "}({t("registration.resultNegative", {
                        pct: (result.dvf.jacobian.negativeFraction * 100).toFixed(2),
                      })})
                    </span>
                  </div>
                  {result.dvf.jacobian.negativeFraction > 0 && (
                    <div style={errorBox}>{t("registration.foldingWarning")}</div>
                  )}
                </>
              ) : (
                <div style={hint}>{t("registration.qualityUnknown")}</div>
              )}
            </>
          )}
          <div style={hint}>{t("registration.manualOnTop")}</div>
        </div>
      )}

      {/* ── DICOM SRO（設計 §12.4 の第 2 段） ──────────────────────────
          アプリ内保存が「開き直せば同じ絵」を担うのに対し、こちらは患者記録として
          可搬な形で残す。**どちらか一方では足りない**ので両方を出す。 */}
      <div style={sroBox}>
        <div style={sroHead}>{t("registration.sroTitle")}</div>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <button
            style={runBtn}
            disabled={busy || sroBusy || sroBlockedReason() !== null}
            title={sroBlockedReason() ?? t("registration.sroSaveTitle")}
            onClick={() => void saveSro()}
          >
            {sroBusy ? t("registration.sroSaving") : t("registration.sroSave")}
          </button>
          {/* 押せないときは理由を常に見せる。tooltip だけだと気付かれない。 */}
          {sroBlockedReason() && <span style={hint}>{sroBlockedReason()}</span>}
        </div>
        {sroMsg && <div style={hint}>{sroMsg}</div>}
        {sroError && <div style={errorBox}>{sroError}</div>}

        {sroList && sroList.length > 0 && (
          <div style={{ marginTop: 6 }}>
            <div style={hint}>{t("registration.sroExisting", { count: sroList.length })}</div>
            {/* 一覧そのものにも上限を置く。件数が増えても他の項目の位置が動かないようにするため
                （パネル全体のスクロールは、それでも足りないとき用の受け皿）。 */}
            <div style={sroListBox}>
            {sroList.map((s) => (
              <div key={s.sopInstanceUid} style={sroRow}>
                <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis" }}>
                  {sroLabel(s, kindLabel(s.deformable))}
                </span>
                <button
                  style={{ ...runBtn, flex: "none" }}
                  disabled={busy || sroBusy}
                  title={t("registration.sroLoadTitle")}
                  onClick={() => {
                    onResult(sroToRegistrationResult(s));
                    setSroMsg(t("registration.sroLoaded"));
                  }}
                >
                  {t("registration.sroLoad")}
                </button>
              </div>
            ))}
            </div>
          </div>
        )}
      </div>

      </div>
    </div>
  );
}

/** 詳細設定の数値入力。フォーカス中は props からの同期を止める（`AdjustNumber` と同じ理由）。 */
function Num({ label, value, step, disabled, onChange }: {
  label: string; value: number; step: number; disabled: boolean; onChange: (v: number) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(String(value));
  useEffect(() => {
    if (document.activeElement !== ref.current) setText(String(value));
  }, [value]);
  return (
    <label style={paramRow}>
      <span style={paramLabel}>{label}</span>
      <input
        ref={ref} type="number" step={step} value={text} disabled={disabled}
        onChange={(e) => {
          setText(e.target.value);
          const n = Number(e.target.value);
          if (e.target.value.trim() !== "" && Number.isFinite(n)) onChange(n);
        }}
        onBlur={() => setText(String(value))}
        style={paramInput}
      />
    </label>
  );
}

/** 詳細設定の文字列入力（制御点間隔のような「1, 2, 3」形式）。 */
function Text({ label, value, disabled, onChange }: {
  label: string; value: string; disabled: boolean; onChange: (v: string) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(value);
  useEffect(() => {
    if (document.activeElement !== ref.current) setText(value);
  }, [value]);
  return (
    <label style={paramRow}>
      <span style={paramLabel}>{label}</span>
      <input
        ref={ref} type="text" value={text} disabled={disabled}
        onChange={(e) => { setText(e.target.value); onChange(e.target.value); }}
        onBlur={() => setText(value)}
        style={{ ...paramInput, width: 96 }}
      />
    </label>
  );
}

// ── styles ───────────────────────────────────────────────────────────────────

const panel: React.CSSProperties = {
  position: "absolute",
  right: 8,
  bottom: 44,
  zIndex: 30,
  width: 340,
  padding: 10,
  background: "#fff",
  border: "1px solid #c9d2dc",
  borderRadius: 6,
  boxShadow: "0 6px 24px rgba(0,0,0,0.18)",
  fontSize: 12,
  color: "#25303b",
  // 画面より高くならないようにする。下端に貼り付いて上へ伸びる配置なので、
  // 上限が無いと伸びた分だけ上端が画面の外へ出てしまう。
  display: "flex",
  flexDirection: "column",
  maxHeight: "calc(100vh - 56px)",
};
/** スクロールするのは中身だけ（見出しと閉じるボタンは常に見える位置に残す）。 */
const body: React.CSSProperties = {
  flex: 1,
  minHeight: 0, // これが無いと flex の子は縮まず、overflow が効かない
  overflowY: "auto",
  overflowX: "hidden",
  paddingRight: 2,
};
const header: React.CSSProperties = {
  display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8,
};
const closeBtn: React.CSSProperties = {
  border: "none", background: "transparent", cursor: "pointer", fontSize: 16, lineHeight: 1, color: "#5a6672",
};
const row: React.CSSProperties = { display: "flex", gap: 6, alignItems: "center", marginBottom: 4 };
const key: React.CSSProperties = { flex: "none", width: 96, color: "#5a6672" };
const val: React.CSSProperties = { flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" };
const select: React.CSSProperties = { flex: 1, fontSize: 12, padding: "2px 4px" };
const hint: React.CSSProperties = { fontSize: 10, color: "#8a94a2", marginTop: 2 };
const btn: React.CSSProperties = {
  fontSize: 12, padding: "3px 10px", borderWidth: "1px", borderStyle: "solid", borderColor: "#c9d2dc", borderRadius: 4,
  background: "#f6f8fa", cursor: "pointer",
};
const runBtn: React.CSSProperties = { ...btn, background: "#2b6cb0", color: "#fff", borderColor: "#2b6cb0" };
const barOuter: React.CSSProperties = { height: 6, background: "#e6ebf0", borderRadius: 3, overflow: "hidden" };
const barInner: React.CSSProperties = { height: "100%", background: "#2b6cb0", transition: "width 120ms linear" };
const errorBox: React.CSSProperties = {
  marginTop: 6, padding: 6, background: "#fdecec", border: "1px solid #f3b7b7", borderRadius: 4, color: "#a33",
};
const detailsToggle: React.CSSProperties = {
  border: "none", background: "transparent", cursor: "pointer", padding: "2px 0",
  fontSize: 11, color: "#2b6cb0", textAlign: "left",
};
const detailsBox: React.CSSProperties = {
  padding: "4px 0 2px 8px", borderLeft: "2px solid #e6ebf0", marginBottom: 4,
};
const paramRow: React.CSSProperties = {
  display: "flex", alignItems: "center", gap: 6, marginBottom: 2,
};
const paramLabel: React.CSSProperties = { flex: 1, fontSize: 11, color: "#5a6672" };
const paramInput: React.CSSProperties = { width: 72, fontSize: 11, padding: "1px 3px" };
const resultBox: React.CSSProperties = {
  marginTop: 8, paddingTop: 8, borderTop: "1px solid #e6ebf0",
};
const sroBox: React.CSSProperties = {
  marginTop: 8, paddingTop: 8, borderTop: "1px solid #e6ebf0",
};
const sroHead: React.CSSProperties = {
  fontSize: 11, fontWeight: 600, color: "#5a6672", marginBottom: 4,
};
const sroRow: React.CSSProperties = {
  display: "flex", gap: 6, alignItems: "center", fontSize: 11, marginTop: 3,
};
/** SRO 一覧の高さ上限（およそ 6 行）。件数が増えてもパネルの他の項目が押し上げられない。 */
const sroListBox: React.CSSProperties = { maxHeight: 150, overflowY: "auto", overflowX: "hidden" };

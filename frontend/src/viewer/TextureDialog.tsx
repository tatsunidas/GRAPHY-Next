/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * Texture（Radiomics 可視化マップ）ダイアログ。SUV 校正ダイアログと同型の設定モーダル。
 *
 * <p>ターゲットシリーズ（＋任意マスク）と特徴・カーネル・stride・2D/3D を指定して
 * {@code POST /api/series/texture} を呼び、計算された可視化マップ（派生シリーズ）を保存する。
 * Radiomics の各種パラメータは環境設定 Settings ▸ Texture（{@code texture.*} キー）から取得する。
 * バッチ処理は対象外（単一マップのみ）。設計 {@code fw/texture-radiomics-design.md}。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { NumberField } from "../hooks/NumberField";
import { useI18n } from "../i18n/i18n";
import {
  fetchSeries,
  fetchSeriesLayout,
  submitTextureJob,
  estimateTextureMap,
  checkTextureMask,
  type TextureMaskCheck,
  getTextureJob,
  cancelTextureJob,
  type Series,
  type Study,
  type TextureEstimate,
  type TextureJobStatus,
  type TextureMapRequest,
  type MaskShift,
} from "../api";
import { HttpError } from "../http";
import { MaskShiftNote } from "../radiomics/maskShiftNote";
import { fetchSettings } from "../settings/settingsApi";
import { CalibratedSeriesNote, PetCalibrationField, calibrationToSend, isCalibratedParametricMap, isPetModality, showsPetCalibration } from "../radiomics/PetCalibrationField";
import type { CalibrationChoice } from "../radiomics/roiFeatureSettings";
import {
  TEXTURE_FAMILIES,
  GLAM_FAMILY_KEY,
  GLAM_MATRICES,
  GLAM_MIN_FILTER_SIZE,
  glamFeatureString,
  glamStatisticsFor,
  resamplingSpacing,
} from "./textureFeatures";

/** ジョブの進み具合を見に行く間隔。 */
const POLL_INTERVAL_MS = 700;
/** 見積もりがこれを超えたら、始める前に確認する（利用者の決定・2026-12-03: 1 分）。 */
export const CONFIRM_OVER_MS = 60_000;

export function TextureDialog({
  study,
  series,
  onCreated,
  onClose,
}: {
  study: Study;
  series: Series;
  /** 生成成功時、新シリーズ UID を通知（呼び出し側でタイル表示）。 */
  onCreated: (seriesInstanceUid: string) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();

  const [familyKey, setFamilyKey] = useState(TEXTURE_FAMILIES[0].key);
  const family = useMemo(() => TEXTURE_FAMILIES.find((f) => f.key === familyKey)!, [familyKey]);
  const [feature, setFeature] = useState(TEXTURE_FAMILIES[0].features[0]);
  const [targetSeriesUid, setTargetSeriesUid] = useState(series.seriesInstanceUid);
  const [maskSeriesUid, setMaskSeriesUid] = useState<string>("");
  const [maskChannel, setMaskChannel] = useState(0);
  const [maskNC, setMaskNC] = useState(1);
  const [kernel, setKernel] = useState(7);
  const [stride, setStride] = useState(1);
  const [force2D, setForce2D] = useState(false); // 既定は 3D base
  const [channel, setChannel] = useState(0);
  const [timePoint, setTimePoint] = useState(0);
  const [nC, setNC] = useState(1);
  const [nT, setNT] = useState(1);
  /** PET の校正。既定 auto（PET は SUVbw）。欄はターゲットが PET のときだけ出す。 */
  const [calibration, setCalibration] = useState<CalibrationChoice>("auto");
  /** 見積もりが長いときの確認待ち。条件を変えたら消える（古い見積もりで始めない）。 */
  const [confirm, setConfirm] = useState<{ est: TextureEstimate; req: TextureMapRequest } | null>(null);
  const [estimating, setEstimating] = useState(false);
  /** 見積もり中の［やめる］用。増えたら、返ってきた見積もりを捨てる。 */
  const estimateSeq = useRef(0);

  // GLAM は 19 行列 × 8 統計。1 本のドロップダウンでは選べないので、行列と統計を別々に選ばせる。
  const [glamMatrixName, setGlamMatrixName] = useState(GLAM_MATRICES[0].name);
  const [glamStatistic, setGlamStatistic] = useState("Mean");

  const [allSeries, setAllSeries] = useState<Series[]>([series]);
  const [settings, setSettings] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [job, setJob] = useState<TextureJobStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** 非可逆圧縮の画像から作り終えた（警告を見せるため、閉じずに残す）。 */
  const [lossyDone, setLossyDone] = useState(false);
  const [shiftDone, setShiftDone] = useState<MaskShift[] | null>(null);
  const jobIdRef = useRef<string | null>(null);

  const isGlam = familyKey === GLAM_FAMILY_KEY;
  const glamMatrix = useMemo(
    () => GLAM_MATRICES.find((m) => m.name === glamMatrixName),
    [glamMatrixName],
  );
  const glamStatOptions = useMemo(() => glamStatisticsFor(glamMatrix), [glamMatrix]);
  const minKernel = isGlam ? GLAM_MIN_FILTER_SIZE : 3;
  /**
   * 境界補正が入っていると、この 2 行列は 1 に張り付いて情報が消える。
   * 設定は真偽値なので "false"、backend の Property 表記に合わせた "0" のどちらでも来うる。
   */
  const boundaryCorrectionRaw = settings.BOOL_GLAM_boundaryCorrection;
  const boundaryCorrectionOn = boundaryCorrectionRaw !== "0" && boundaryCorrectionRaw !== "false";
  const glamBoundaryWarning =
    isGlam && glamMatrix?.needsBoundaryCorrectionOff === true && boundaryCorrectionOn;

  /**
   * リサンプリングは環境設定で決まるので、この画面からは見えない。だが「距離 1 の意味」を
   * 変えてしまう＝値の意味が変わるパラメータなので、有効なら計算前に見えるようにしておく。
   */
  const resamplingNote = useMemo(() => {
    const spacing = resamplingSpacing(settings);
    return spacing ? t("texture.resampling.on", { spacing: spacing.join(", ") }) : null;
  }, [settings, t]);

  const targetSeries = useMemo(
    () => allSeries.find((s) => s.seriesInstanceUid === targetSeriesUid),
    [allSeries, targetSeriesUid],
  );
  const targetModality = targetSeries?.modality;
  const targetSopClassUid = targetSeries?.sopClassUid;
  const targetIsPet = showsPetCalibration(targetModality, targetSopClassUid);
  const targetIsCalibratedPet = isPetModality(targetModality) && isCalibratedParametricMap(targetSopClassUid);

  // ターゲット候補＝同一 study の全シリーズ。マスク候補はターゲットを除いたもの。
  const maskCandidates = useMemo(
    () => allSeries.filter((s) => s.seriesInstanceUid !== targetSeriesUid),
    [allSeries, targetSeriesUid],
  );

  // study のシリーズ一覧＋保存済み Radiomics 設定を取得。
  useEffect(() => {
    let cancelled = false;
    void fetchSeries(study.studyInstanceUid)
      .then((list) => {
        if (!cancelled && list.length) setAllSeries(list);
      })
      .catch(() => {});
    void fetchSettings()
      .then((raw) => {
        if (cancelled) return;
        // "texture.<KEY>" → "<KEY>" に変換して backend へ渡す。
        const s: Record<string, string> = {};
        for (const [k, v] of Object.entries(raw)) {
          if (k.startsWith("texture.")) s[k.slice("texture.".length)] = v;
        }
        setSettings(s);
        if (s.D3Basis !== undefined) setForce2D(s.D3Basis !== "true");
      })
      .catch(() => {});
  }, [study.studyInstanceUid]);

  // ターゲット変更でマルチ次元スタック（C/T）の有無を取得し、C/T を初期化。マスクがターゲットと一致したら解除。
  useEffect(() => {
    let cancelled = false;
    setChannel(0);
    setTimePoint(0);
    if (maskSeriesUid === targetSeriesUid) setMaskSeriesUid("");
    void fetchSeriesLayout(study.studyInstanceUid, targetSeriesUid)
      .then((layout) => {
        if (cancelled) return;
        setNC(Math.max(1, layout.nC));
        setNT(Math.max(1, layout.nT));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [study.studyInstanceUid, targetSeriesUid]);

  // マスク変更でマスクの C 次元数（SEG マルチセグメント）を取得。未選択は 1。
  useEffect(() => {
    let cancelled = false;
    setMaskChannel(0);
    if (!maskSeriesUid) {
      setMaskNC(1);
      return;
    }
    void fetchSeriesLayout(study.studyInstanceUid, maskSeriesUid)
      .then((layout) => {
        if (!cancelled) setMaskNC(Math.max(1, layout.nC));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [study.studyInstanceUid, maskSeriesUid]);

  // SEG の参照元と、選んだ対象（シリーズ・C・T）が合っているか。合わなくても実行は止めない（知らせるだけ）。
  const [maskCheck, setMaskCheck] = useState<TextureMaskCheck | null>(null);
  useEffect(() => {
    let cancelled = false;
    setMaskCheck(null);
    if (!maskSeriesUid || !targetSeriesUid) return;
    void checkTextureMask({
      studyInstanceUid: study.studyInstanceUid, sourceSeriesUid: targetSeriesUid, maskSeriesUid, channel, timePoint,
    })
      .then((r) => {
        if (!cancelled) setMaskCheck(r);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [study.studyInstanceUid, targetSeriesUid, maskSeriesUid, channel, timePoint]);

  // ファミリー変更で特徴を先頭にリセット。GLAM は行列×統計なので features は空。
  useEffect(() => {
    setFeature(family.features[0] ?? "");
  }, [family]);

  // GLAM は 3D 専用（球殻上の動径分布として定義されている）。カーネルも下限が上がる。
  useEffect(() => {
    if (!isGlam) return;
    setForce2D(false);
    setKernel((k) => (k < GLAM_MIN_FILTER_SIZE ? GLAM_MIN_FILTER_SIZE + 2 : k));
  }, [isGlam]);

  // 自己ペアだけの行列に切り替えたら、対角/非対角の統計は選べなくなる。
  useEffect(() => {
    if (!glamStatOptions.includes(glamStatistic)) setGlamStatistic(glamStatOptions[0]);
  }, [glamStatOptions, glamStatistic]);

  // 投入したジョブの進み具合を追う。ダイアログを閉じても取り違えないよう jobId で照合する。
  useEffect(() => {
    if (!job || job.state === "DONE" || job.state === "FAILED" || job.state === "CANCELLED") return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void getTextureJob(job.jobId)
        .then((next) => {
          if (cancelled || jobIdRef.current !== next.jobId) return;
          setJob(next);
          if (next.state === "DONE" && next.result) {
            onCreated(next.result.seriesInstanceUid);
            const shifts = next.result.maskShifts?.length ? next.result.maskShifts : null;
            if (next.result.lossyCompressed || shifts) {
              // 注記があるときは閉じずに残す
              setBusy(false);
              setLossyDone(next.result.lossyCompressed);
              setShiftDone(shifts);
            } else {
              onClose();
            }
          } else if (next.state === "FAILED") {
            setBusy(false);
            setError(next.error ?? t("texture.err.failed"));
          } else if (next.state === "CANCELLED") {
            setBusy(false);
          }
        })
        .catch((e) => {
          if (cancelled) return;
          setBusy(false);
          setError(t("common.fetchError", { error: String(e) }));
        });
    }, POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job]);

  const featureString = isGlam
    ? glamFeatureString(glamMatrixName, glamStatistic)
    : `${family.key}_${feature}`;

  useEffect(() => {
    setConfirm(null);
  }, [targetSeriesUid, maskSeriesUid, maskChannel, featureString, kernel, stride, force2D, channel, timePoint, settings, calibration]);

  const startJob = async (req: TextureMapRequest) => {
    setBusy(true);
    try {
      const status = await submitTextureJob(req);
      jobIdRef.current = status.jobId;
      setJob(status);
    } catch (e) {
      setBusy(false);
      setError(t("common.fetchError", { error: String(e) }));
    }
  };

  const onRun = async () => {
    setError(null);
    if (!(kernel >= minKernel && kernel <= 99)) {
      return setError(isGlam ? t("texture.err.kernelGlam", { min: minKernel }) : t("texture.err.kernel"));
    }
    if (!(stride >= 1 && stride <= 32)) return setError(t("texture.err.stride"));
    // GLAM を全面マスクで回すと窓数が桁違いになる（backend も拒否する）。先に UI で止める。
    if (isGlam && !maskSeriesUid) return setError(t("texture.err.glamNeedsMask"));
    setShiftDone(null);
    const req: TextureMapRequest = {
      studyInstanceUid: study.studyInstanceUid,
      sourceSeriesUid: targetSeriesUid,
      maskSeriesUid: maskSeriesUid || null,
      maskChannel,
      feature: featureString,
      filterSize: kernel,
      stride,
      force2D: isGlam ? false : force2D,
      channel,
      timePoint,
      settings,
      margin: null,
      seriesDescription: null,
      seriesNumber: null,
      calibration: calibrationToSend(targetModality, calibration, targetSopClassUid),
    };
    // 先に窓数と所要時間を見積もる。長いときだけ確認を挟む。
    const seq = ++estimateSeq.current;
    setEstimating(true);
    setBusy(true);
    try {
      const est = await estimateTextureMap(req);
      if (seq !== estimateSeq.current) return;
      setEstimating(false);
      if (est.estimatedMs > CONFIRM_OVER_MS) {
        setBusy(false);
        setConfirm({ est, req });
        return;
      }
    } catch (e) {
      if (seq !== estimateSeq.current) return;
      setEstimating(false);
      // 別の計算が実行中で見積もれないときだけ、見積もりなしで始める。それ以外（入力の誤りなど）は始めない。
      if (!(e instanceof HttpError && e.status === 409)) {
        setBusy(false);
        return setError(t("common.fetchError", { error: String(e) }));
      }
    }
    await startJob(req);
  };

  const onCancelJob = () => {
    if (estimating) {
      estimateSeq.current++;
      setEstimating(false);
      setBusy(false);
      return;
    }
    const id = jobIdRef.current;
    if (!id) return;
    void cancelTextureJob(id)
      .then(setJob)
      .catch(() => {});
  };

  const seriesLabel = (s: Series) =>
    `#${s.seriesNumber ?? "?"} ${s.modality ?? ""} ${s.seriesDescription ?? ""}`.trim();

  return (
    <div style={overlay} onMouseDown={busy ? undefined : onClose}>
      <div style={panel} onMouseDown={(e) => e.stopPropagation()}>
        <div style={header}>{t("texture.title")}</div>

        <Field label={t("texture.field.target")}>
          <select value={targetSeriesUid} onChange={(e) => setTargetSeriesUid(e.target.value)} disabled={busy} style={input}>
            {allSeries.map((s) => (
              <option key={s.seriesInstanceUid} value={s.seriesInstanceUid}>{seriesLabel(s)}</option>
            ))}
          </select>
        </Field>

        {/* ターゲットが C/T 次元を持つ場合のみ、Target 直下に選択欄を表示。 */}
        {nC > 1 && (
          <Field label={t("texture.field.targetC")}>
            <select value={channel} onChange={(e) => setChannel(Number(e.target.value))} disabled={busy} style={input}>
              {Array.from({ length: nC }, (_, i) => (
                <option key={i} value={i}>{i}</option>
              ))}
            </select>
          </Field>
        )}
        {nT > 1 && (
          <Field label={t("texture.field.targetT")}>
            <select value={timePoint} onChange={(e) => setTimePoint(Number(e.target.value))} disabled={busy} style={input}>
              {Array.from({ length: nT }, (_, i) => (
                <option key={i} value={i}>{i}</option>
              ))}
            </select>
          </Field>
        )}

        {/* PET のときだけ。CT・MR は校正の対象外で、auto を送る（backend では何も起きない）。 */}
        {targetIsPet && (
          <PetCalibrationField value={calibration} onChange={setCalibration} disabled={busy}
            labelKey="texture.field.calibration" noneWarnKey="texture.calibration.noneWarn"
            helpKey="texture.calibration.help"
            testId="texture-calibration" />
        )}
        {targetIsCalibratedPet && <CalibratedSeriesNote testId="texture-calibration-calibrated" />}

        <Field label={t("texture.field.mask")}>
          <select value={maskSeriesUid} onChange={(e) => setMaskSeriesUid(e.target.value)} disabled={busy} style={input}>
            <option value="">{t("texture.mask.none")}</option>
            {maskCandidates.map((s) => (
              <option key={s.seriesInstanceUid} value={s.seriesInstanceUid}>{seriesLabel(s)}</option>
            ))}
          </select>
        </Field>

        {maskCheck && maskCheck.status !== "MATCH" && maskCheck.status !== "UNKNOWN" && (
          <div data-testid="texture-mask-check" style={{ color: "#b45309", fontSize: 12, margin: "2px 0 8px" }}>
            {t(`texture.maskCheck.${maskCheck.status}`, {
              n: maskCheck.matched, total: maskCheck.referenced, t: maskCheck.suggestedTimePoint,
            })}
            {maskCheck.status === "OTHER_TIMEPOINT" && maskCheck.suggestedTimePoint >= 0 && (
              <button type="button" data-testid="texture-mask-check-switch" disabled={busy}
                onClick={() => setTimePoint(maskCheck.suggestedTimePoint)} style={{ marginLeft: 8 }}>
                {t("texture.maskCheck.switch", { t: maskCheck.suggestedTimePoint })}
              </button>
            )}
          </div>
        )}

        {/* マスクがマルチチャンネル（DICOM SEG マルチセグメント等）のときのみ選択可能に。 */}
        {maskSeriesUid !== "" && maskNC > 1 && (
          <Field label={t("texture.field.maskChannel")}>
            <select value={maskChannel} onChange={(e) => setMaskChannel(Number(e.target.value))} disabled={busy} style={input}>
              {Array.from({ length: maskNC }, (_, i) => (
                <option key={i} value={i}>{i}</option>
              ))}
            </select>
          </Field>
        )}

        <Field label={t("texture.field.family")}>
          <select value={familyKey} onChange={(e) => setFamilyKey(e.target.value)} disabled={busy} style={input}>
            {TEXTURE_FAMILIES.map((f) => (
              <option key={f.key} value={f.key}>{f.label}</option>
            ))}
          </select>
        </Field>
        {/* GLAM は行列（記述子）と統計（その要約）の 2 段。GLCM でいう共起行列と統計の関係。 */}
        {isGlam ? (
          <>
            <Field label={t("texture.field.glamMatrix")}>
              <select value={glamMatrixName} onChange={(e) => setGlamMatrixName(e.target.value)} disabled={busy} style={input}>
                {GLAM_MATRICES.map((m) => (
                  <option key={m.name} value={m.name}>{t(m.labelKey)}</option>
                ))}
              </select>
            </Field>
            <Field label={t("texture.field.glamStatistic")}>
              <select value={glamStatistic} onChange={(e) => setGlamStatistic(e.target.value)} disabled={busy} style={input}>
                {glamStatOptions.map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </Field>
          </>
        ) : (
          <Field label={t("texture.field.feature")}>
            <select value={feature} onChange={(e) => setFeature(e.target.value)} disabled={busy} style={input}>
              {family.features.map((f) => (
                <option key={f} value={f}>{f}</option>
              ))}
            </select>
          </Field>
        )}

        <Field label={t("texture.field.kernel")}>
          {/* 確定時に奇数へ丸める（min から step=2 刻み）。backend も奇数へ切り上げる。 */}
          <NumberField value={kernel} onChange={setKernel} min={minKernel} max={99} step={2}
            disabled={busy} style={input} />
        </Field>
        <Field label={t("texture.field.stride")}>
          <NumberField value={stride} onChange={setStride} min={1} max={32}
            disabled={busy} style={input} />
        </Field>
        <Field label={t("texture.field.dim")}>
          <select value={isGlam ? "3d" : force2D ? "2d" : "3d"}
            onChange={(e) => setForce2D(e.target.value === "2d")} disabled={busy || isGlam} style={input}>
            <option value="2d">{t("texture.dim.2d")}</option>
            <option value="3d">{t("texture.dim.3d")}</option>
          </select>
        </Field>

        {isGlam && <div style={note}>{t("texture.glam.note")}</div>}
        {glamBoundaryWarning && <div style={warnText}>{t("texture.glam.boundaryWarn")}</div>}
        {resamplingNote && <div style={note}>{resamplingNote}</div>}

        <div style={{ color: "#6b7785", fontSize: 11, marginTop: 6 }}>{t("texture.paramsNote")}</div>
        {error && <div style={errText}>{error}</div>}
        <MaskShiftNote shifts={shiftDone} style={warnText} testId="texture-mask-shift" />
        {lossyDone && (
          <div style={warnText} data-testid="texture-lossy-warning">⚠ {t("radiomics.lossyWarning")}</div>
        )}

        {/* 計算中の進み具合。backend がスライス単位で報告する。 */}
        {busy && (
          <>
            <div style={progressTrack}>
              {job && job.slicesTotal > 0 ? (
                <div style={{ ...progressFill, width: `${Math.round((job.slicesDone / job.slicesTotal) * 100)}%` }} />
              ) : (
                <>
                  <div style={progressBar} />
                  <style>{"@keyframes texbar{0%{left:-40%}100%{left:100%}}"}</style>
                </>
              )}
            </div>
            <div style={note}>
              {job && job.slicesTotal > 0
                ? t("texture.progress.slices", {
                    done: job.slicesDone,
                    total: job.slicesTotal,
                    seconds: Math.round(job.elapsedMs / 1000),
                  })
                : estimating ? t("texture.estimate.running") : t("texture.progress.starting")}
            </div>
          </>
        )}

        {confirm && (
          <div style={{ ...note, border: "1px solid #FF6900", borderRadius: 4, padding: 8, marginTop: 8 }} data-testid="texture-confirm-long">
            <div style={warnText}>
              {t("texture.estimate.long", {
                windows: confirm.est.windows.toLocaleString(),
                slices: confirm.est.slices,
                minutes: Math.max(1, Math.round(confirm.est.estimatedMs / 60000)),
              })}
            </div>
            <div style={{ marginTop: 4 }}>{t("texture.estimate.shorten")}</div>
            <div style={{ display: "flex", gap: 6, marginTop: 8, justifyContent: "flex-end" }}>
              <button onClick={() => setConfirm(null)} style={btn} data-testid="texture-confirm-cancel">{t("texture.estimate.back")}</button>
              <button
                onClick={() => { const r = confirm.req; setConfirm(null); void startJob(r); }}
                style={btnPrimary}
                data-testid="texture-confirm-start"
              >{t("texture.estimate.start")}</button>
            </div>
          </div>
        )}

        <div style={{ display: "flex", gap: 6, marginTop: 12, justifyContent: "flex-end" }}>
          {busy ? (
            <button onClick={onCancelJob} style={btn}>{estimating ? t("texture.estimate.back") : t("texture.cancelJob")}</button>
          ) : (
            <button onClick={onClose} style={btn}>{t("common.cancel")}</button>
          )}
          <button onClick={onRun} disabled={busy || confirm !== null} style={{ ...btnPrimary, opacity: busy || confirm ? 0.6 : 1 }}>
            {busy ? t("texture.running") : t("texture.run")}
          </button>
        </div>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={fieldRow}>
      <span style={fieldLabel}>{label}</span>
      <span style={fieldValue}>{children}</span>
    </div>
  );
}

const overlay: React.CSSProperties = {
  position: "fixed", inset: 0, zIndex: 70, background: "rgba(0,0,0,0.35)",
  display: "flex", alignItems: "center", justifyContent: "center",
};
const panel: React.CSSProperties = {
  width: 420, maxHeight: "90vh", overflowY: "auto",
  background: "#fff", border: "1px solid #cfd8e2", borderRadius: 8,
  boxShadow: "0 12px 40px rgba(0,0,0,0.25)", padding: 16, fontSize: 12, color: "#222",
};
const header: React.CSSProperties = { fontSize: 14, fontWeight: 600, color: "#0b5cad", marginBottom: 10 };
const fieldRow: React.CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, padding: "4px 0" };
const fieldLabel: React.CSSProperties = { color: "#5a6672", flex: "none", minWidth: 150 };
const fieldValue: React.CSSProperties = { flex: 1, textAlign: "right" };
const input: React.CSSProperties = { width: "100%", boxSizing: "border-box", border: "1px solid #cdd5de", borderRadius: 4, fontSize: 12, padding: "3px 6px" };
const errText: React.CSSProperties = { color: "#b00020", marginTop: 8 };
const warnText: React.CSSProperties = {
  color: "#8a5300", background: "#fff6e5", border: "1px solid #f0d9a8",
  borderRadius: 4, padding: "5px 7px", marginTop: 8, fontSize: 11, lineHeight: 1.5,
};
const note: React.CSSProperties = { color: "#6b7785", fontSize: 11, marginTop: 6, lineHeight: 1.5 };
const progressFill: React.CSSProperties = {
  position: "absolute", left: 0, top: 0, height: "100%", borderRadius: 3,
  background: "#0b5cad", transition: "width 0.3s linear",
};
const progressTrack: React.CSSProperties = {
  position: "relative", height: 6, marginTop: 10, borderRadius: 3,
  background: "#e1e7ee", overflow: "hidden",
};
const progressBar: React.CSSProperties = {
  position: "absolute", top: 0, height: "100%", width: "40%", borderRadius: 3,
  background: "#0b5cad", animation: "texbar 1.1s linear infinite",
};
const btn: React.CSSProperties = { border: "1px solid #cdd5de", borderRadius: 6, background: "#fff", cursor: "pointer", fontSize: 12, padding: "5px 12px" };
const btnPrimary: React.CSSProperties = { ...btn, background: "#0b5cad", border: "1px solid #0b5cad", color: "#fff" };

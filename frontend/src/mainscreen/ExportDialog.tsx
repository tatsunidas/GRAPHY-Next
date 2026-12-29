/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { HttpError } from "../http";
import { useEffect, useRef, useState } from "react";
import {
  cancelExportJob,
  exportZip,
  fetchExportAnonymizePlan,
  fetchReportKeyImages,
  fetchSeries,
  getExportJob,
  submitExportJob,
  type ExportAnonymizePlan,
  type ExportJobStatus,
  type ExportSelection,
  type KeyImageSet,
  type Series,
  type Study,
} from "../api";
import { useI18n } from "../i18n/i18n";
import { desktop } from "../desktopBridge";
import { selectionHasCfm } from "./cfmNotice";
import { fetchStudiesOfPatient } from "../patientStudies";
import { exportPercent, runExportJob } from "./exportJob";
import { TriCheckbox } from "./TriCheckbox";
import { DicomDate } from "../i18n/dateFormat";

/**
 * Export: MainScreen の一覧で行頭を<b>チェックしたスタディ</b>の患者の
 * 過去の全スタディをツリー表示し、選択シリーズを DICOM 交換メディア（PS3.10）形式で書き出す。
 * 行を選択（クリック）しただけでは対象にならない。開いた時は、チェックしたスタディの全シリーズだけが選択済みで、
 * ほかのスタディ（過去分）やシリーズはツリーで足し引きできる。
 *
 * オプションは「2D Viewer (portable) を同梱」（DICOMDIR・README も付く）と「ZIP にまとめる」の 2 つだけ。
 * デスクトップは出力先フォルダを選んでジョブ（進捗・中止つき）で書き出す。Web 版は従来どおり ZIP のダウンロード。
 *
 * Export 対象の粒度は<b>シリーズ</b>。スタディのチェックは配下シリーズの一括選択トグル
 * （スタディが選択されていても、実際に Export されるのは選択中シリーズのみ）。
 *
 * チェックが 0 件のときは MainScreen 側で案内を出し、本ダイアログを開かない。
 */
export function ExportDialog({
  open,
  onClose,
  studies: targets,
}: {
  open: boolean;
  onClose: () => void;
  /** 一覧でチェックしたスタディ。 */
  studies: Study[];
}) {
  const { t } = useI18n();

  // 対象患者のスタディ/シリーズツリー
  const [studies, setStudies] = useState<Study[] | null>(null);
  const [seriesLoading, setSeriesLoading] = useState(false);
  const [seriesByStudy, setSeriesByStudy] = useState<Map<string, Series[]>>(new Map());
  const [expandedStudies, setExpandedStudies] = useState<Set<string>>(new Set());
  const [checkedSeries, setCheckedSeries] = useState<Set<string>>(new Set());
  const seriesStudy = useRef<Map<string, string>>(new Map());

  // 患者情報: 書き出すたびに選ぶ（覚えない）。選ぶまで書き出せない。
  const [identity, setIdentity] = useState<"real" | "anon" | null>(null);
  const [anonName, setAnonName] = useState(ANON_NAME);
  const [anonId, setAnonId] = useState(ANON_ID);
  const [plan, setPlan] = useState<{ key: string; value: ExportAnonymizePlan } | null>(null);
  const resetIdentity = () => {
    setIdentity(null);
    setAnonName(ANON_NAME);
    setAnonId(ANON_ID);
    setPlan(null);
  };

  // オプション
  const [includePortable, setIncludePortable] = useState(false);
  const [zip, setZip] = useState(false);
  // 「キー画像のみ」: チェックしたスタディごとのキー画像（確定済み＋下書き）。シリーズの選択は使わない。
  const [keyOnly, setKeyOnly] = useState(false);
  const [includeKo, setIncludeKo] = useState(true);
  const [keySets, setKeySets] = useState<Map<string, KeyImageSet>>(new Map());

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [job, setJob] = useState<ExportJobStatus | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const cancelRequested = useRef(false);
  const [doneMsg, setDoneMsg] = useState<string | null>(null);

  const patientKeys = new Set(targets.map((s) => `${s.patientId ?? ""}\u0000${s.patientName ?? ""}`));
  const patientId = targets[0]?.patientId ?? null;
  const patientName = targets[0]?.patientName ?? null;
  const targetKey = targets.map((s) => s.studyInstanceUid).join("|");

  // 開いた時／対象が変わった時にツリーを初期化する。ツリーには、チェックしたスタディの患者の
  // 過去の全スタディを並べる（「1 年前のデータも一緒に」に応えるため）。チェックしたスタディは
  // 全シリーズを選択済みにし、ほかのスタディは未選択で、利用者が選べる。
  useEffect(() => {
    if (!open || targets.length === 0) return;
    setStudies(targets);
    setSeriesByStudy(new Map());
    setExpandedStudies(new Set(targets.length === 1 ? [targets[0].studyInstanceUid] : []));
    setCheckedSeries(new Set());
    seriesStudy.current = new Map();
    setError(null);
    setSeriesLoading(true);
    setKeySets(new Map());
    resetIdentity();

    let cancelled = false;
    void Promise.all(
      targets.map((st) =>
        fetchReportKeyImages(st.studyInstanceUid)
          .then((r): [string, KeyImageSet] => [
            st.studyInstanceUid,
            // 古い backend（この API が無い）などで形が違っても画面を落とさず、「キー画像なし」として扱う
            { images: r?.images ?? [], kos: r?.kos ?? [], frameRefSops: r?.frameRefSops ?? [] },
          ])
          .catch((): [string, KeyImageSet] => [st.studyInstanceUid, { images: [], kos: [], frameRefSops: [] }]),
      ),
    ).then((rows) => {
      if (!cancelled) setKeySets(new Map(rows));
    });
    void (async () => {
      const errors: string[] = [];
      // 患者ごとの全スタディ（取れなかった患者は、チェックしたスタディだけを出して理由を表示する）
      const patientIds = Array.from(new Set(targets.map((s) => s.patientId ?? "")));
      const found = await Promise.allSettled(patientIds.map((pid) => fetchStudiesOfPatient(pid)));
      if (cancelled) return;
      const all = new Map<string, Study>();
      for (const st of targets) all.set(st.studyInstanceUid, st);
      found.forEach((r, i) => {
        if (r.status === "fulfilled") {
          for (const st of r.value) if (!all.has(st.studyInstanceUid)) all.set(st.studyInstanceUid, st);
        } else {
          errors.push(`${patientIds[i] || "—"}: ${String(r.reason)}`);
        }
      });
      const list = Array.from(all.values()).sort((a, b) => (b.studyDate ?? "").localeCompare(a.studyDate ?? ""));
      setStudies(list);

      // チェックしたスタディのシリーズだけ先に読み、全シリーズを選択済みにする。
      const results = await Promise.allSettled(targets.map((st) => fetchSeries(st.studyInstanceUid)));
      if (cancelled) return;
      const byStudy = new Map<string, Series[]>();
      const checkedAll = new Set<string>();
      results.forEach((r, i) => {
        const uid = targets[i].studyInstanceUid;
        if (r.status === "fulfilled") {
          byStudy.set(uid, r.value);
          for (const se of r.value) {
            seriesStudy.current.set(se.seriesInstanceUid, uid);
            checkedAll.add(se.seriesInstanceUid);
          }
        } else {
          errors.push(`${targets[i].patientId ?? ""} ${targets[i].studyDescription ?? uid}: ${String(r.reason)}`);
        }
      });
      setSeriesByStudy(byStudy);
      setCheckedSeries(checkedAll);
      // 読めなかったものは黙って落とさず、理由を出す。
      if (errors.length > 0) setError(errors.join("\n"));
      setSeriesLoading(false);
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, targetKey]);

  // 閉じたら完了・失敗・進捗の表示を消す（開き直したとき、前回のメッセージを残さない）。
  // 選択肢（portable 同梱・ZIP）は覚えておく。
  useEffect(() => {
    if (open) return;
    resetIdentity();
    setDoneMsg(null);
    setJob(null);
    setError(null);
    setCancelling(false);
    cancelRequested.current = false;
  }, [open]);

  /** 「キー画像のみ」の選択: キー画像のあるスタディだけ。シリーズごとに、そのキー画像（＋KO）の SOP を渡す。 */
  const buildKeySelections = (): ExportSelection[] => {
    const out: ExportSelection[] = [];
    for (const st of targets) {
      const set = keySets.get(st.studyInstanceUid);
      if (!set || set.images.length === 0) continue;
      const refs = includeKo ? [...set.images, ...set.kos] : set.images;
      out.push({
        studyUid: st.studyInstanceUid,
        seriesUids: [...new Set(refs.map((r) => r.series))],
        sopUids: [...new Set(refs.map((r) => r.sop))],
      });
    }
    return out;
  };

  const buildSelections = (): ExportSelection[] => {
    if (keyActive) return buildKeySelections();
    const byStudy = new Map<string, string[]>();
    for (const seriesUid of checkedSeries) {
      const studyUid = seriesStudy.current.get(seriesUid);
      if (!studyUid) continue;
      if (!byStudy.has(studyUid)) byStudy.set(studyUid, []);
      byStudy.get(studyUid)!.push(seriesUid);
    }
    return [...byStudy].map(([studyUid, seriesUids]) => ({ studyUid, seriesUids }));
  };

  const keyImageTotal = targets.reduce((n, st) => n + (keySets.get(st.studyInstanceUid)?.images.length ?? 0), 0);
  const keyAvailable = keyImageTotal > 0;
  const keyActive = keyOnly && keyAvailable;

  // 匿名化を選んでいる間、対象が変わるたびに「何件入り、何件除くか」を問い合わせる。
  const planSelections = open && identity === "anon" && !seriesLoading ? buildSelections() : [];
  const planKey = planSelections.length > 0 ? JSON.stringify(planSelections) : "";
  useEffect(() => {
    if (!planKey) return;
    let cancelled = false;
    fetchExportAnonymizePlan(JSON.parse(planKey) as ExportSelection[])
      .then((value) => {
        if (!cancelled) setPlan({ key: planKey, value });
      })
      .catch((e) => {
        if (!cancelled) setError(t("common.fetchError", { error: String(e) }));
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planKey]);

  if (!open) return null;

  const currentPlan = plan && plan.key === planKey ? plan.value : null;
  const anonValid = ASCII_VALUE.test(anonName.trim()) && ASCII_VALUE.test(anonId.trim());
  const anonymize = identity === "anon" ? { patientName: anonName.trim(), patientId: anonId.trim() } : undefined;
  const identityReady = identity === "real" || (identity === "anon" && anonValid && (currentPlan?.included ?? 0) > 0);
  const excludedCount = currentPlan ? currentPlan.total - currentPlan.included : 0;
  const excludedLine = (kind: "burn" | "document" | "other") => {
    const rows = (currentPlan?.excluded ?? []).filter((x) => x[kind] > 0);
    if (rows.length === 0) return null;
    const series = rows.map((x) => `#${x.seriesNumber ?? "—"} ${x.modality ?? ""} ${x.description ?? ""}`.trim()).join(", ");
    return <div key={kind}>{t(`export.anon.${kind}`, { n: rows.reduce((n, x) => n + x[kind], 0), series })}</div>;
  };

  const loadSeries = async (studyUid: string): Promise<Series[]> => {
    const cached = seriesByStudy.get(studyUid);
    if (cached) return cached;
    const series = await fetchSeries(studyUid);
    for (const s of series) seriesStudy.current.set(s.seriesInstanceUid, studyUid);
    setSeriesByStudy((m) => new Map(m).set(studyUid, series));
    return series;
  };

  const toggleExpand = async (studyUid: string) => {
    const next = new Set(expandedStudies);
    if (next.has(studyUid)) {
      next.delete(studyUid);
    } else {
      next.add(studyUid);
      try {
        await loadSeries(studyUid);
      } catch (e) {
        setError(String(e));
      }
    }
    setExpandedStudies(next);
  };

  const toggleSeries = (seriesUid: string, studyUid: string) => {
    seriesStudy.current.set(seriesUid, studyUid);
    const cs = new Set(checkedSeries);
    if (cs.has(seriesUid)) cs.delete(seriesUid);
    else cs.add(seriesUid);
    setCheckedSeries(cs);
  };

  // スタディのチェック状態（配下シリーズから導出）
  const studyCheckState = (studyUid: string): "all" | "some" | "none" => {
    const series = seriesByStudy.get(studyUid);
    if (!series || series.length === 0) return "none";
    const n = series.filter((s) => checkedSeries.has(s.seriesInstanceUid)).length;
    return n === 0 ? "none" : n === series.length ? "all" : "some";
  };

  const toggleStudy = async (studyUid: string) => {
    let series = seriesByStudy.get(studyUid);
    if (!series) {
      try {
        series = await loadSeries(studyUid);
        setExpandedStudies((s) => new Set(s).add(studyUid));
      } catch (e) {
        setError(String(e));
        return;
      }
    }
    const cs = new Set(checkedSeries);
    const allChecked = series.every((s) => cs.has(s.seriesInstanceUid));
    for (const s of series) {
      seriesStudy.current.set(s.seriesInstanceUid, studyUid);
      if (allChecked) cs.delete(s.seriesInstanceUid);
      else cs.add(s.seriesInstanceUid);
    }
    setCheckedSeries(cs);
  };

  /** 完了・中止・失敗の通知（ダイアログ内表示 + OS 通知。権限が無ければ前者だけ）。 */
  const announce = (msg: string) => {
    setDoneMsg(msg);
    try {
      if (typeof Notification !== "undefined") {
        const fire = () => new Notification(t("export.notify.title"), { body: msg });
        if (Notification.permission === "granted") fire();
        else if (Notification.permission !== "denied") void Notification.requestPermission().then((p) => p === "granted" && fire());
      }
    } catch {
      // 通知が使えない環境ではダイアログ内の表示だけ
    }
  };

  const runJob = async (selections: ExportSelection[], pickDirectory: () => Promise<string | null>) => {
    const destination = await pickDirectory();
    if (!destination) return; // 出力先の選択を取り消した
    cancelRequested.current = false;
    setCancelling(false);
    setBusy(true);
    setError(null);
    setDoneMsg(null);
    try {
      const last = await runExportJob(
        {
          submit: () => submitExportJob({ selections, includePortableViewer: includePortable, zip, destination, anonymize }),
          get: getExportJob,
          cancel: cancelExportJob,
        },
        setJob,
        () => cancelRequested.current,
      );
      if (last.state === "DONE") {
        const skipped = last.skipped ?? 0;
        announce(t("export.done", { path: last.outputPath ?? "" }) + (skipped > 0 ? ` — ${t(anonymize ? "export.skippedAnon" : "export.skipped", { count: skipped })}` : ""));
        resetIdentity(); // 次の書き出しでも、もう一度選ぶ
      }
      else if (last.state === "CANCELLED") announce(t("export.cancelled"));
      else setError(t("export.failed", { error: last.error ?? "" }));
    } catch (e) {
      setError(e instanceof HttpError && e.detail?.error === "inside-db-folder" ? t("export.insideDbFolder") : t("common.fetchError", { error: String(e) }));
    } finally {
      setBusy(false);
      setJob(null);
      setCancelling(false);
    }
  };

  const requestCancel = () => {
    cancelRequested.current = true;
    setCancelling(true);
  };

  const run = async () => {
    if (!identityReady) return;
    const selections = buildSelections();
    if (selections.length === 0 && keyActive) {
      setError(t("export.empty"));
      return;
    }
    // 本体が作る CFM は 32 ビット（規格外）。相手が受け付けないことがあるので、黙って出さない（fw/microscopy-cfm.md）
    if (selections.length > 0 && selectionHasCfm(seriesByStudy, checkedSeries) && !window.confirm(t("cfm.nonStandardConfirm"))) return;
    if (selections.length === 0) return;
    const pick = desktop()?.pickDirectory;
    if (pick) {
      await runJob(selections, pick);
      return;
    }
    // Web 版: 従来どおり ZIP をダウンロード（フォルダを選べない・進捗なし）
    setBusy(true);
    setError(null);
    setDoneMsg(null);
    try {
      const { blob, filename } = await exportZip({
        selections,
        includeDicomDir: includePortable,
        includePortableViewer: includePortable,
        includeReadme: includePortable,
        anonymize,
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      resetIdentity();
    } catch (e) {
      setError(t("common.fetchError", { error: String(e) }));
    } finally {
      setBusy(false);
    }
  };

  const keyStudiesWithout = targets.filter((st) => (keySets.get(st.studyInstanceUid)?.images.length ?? 0) === 0).length;
  const keyFrameTotal = targets.reduce((n, st) => n + (keySets.get(st.studyInstanceUid)?.frameRefSops.length ?? 0), 0);
  const selectedSeriesCount = checkedSeries.size;
  const selectedStudyCount = new Set(Array.from(checkedSeries, (u) => seriesStudy.current.get(u))).size;
  const isDesktop = !!desktop()?.pickDirectory;
  const safeClose = () => {
    if (!busy) onClose();
  };
  const pct = job ? exportPercent(job) : null;
  const runDisabled = busy || !identityReady || (!keyActive && selectedSeriesCount === 0);

  return (
    <div style={overlay} onClick={safeClose}>
      <div style={dialog} onClick={(e) => e.stopPropagation()}>
        <div style={header}>
          <span style={{ fontWeight: 700 }}>{t("export.title")}</span>
          <button style={closeBtn} onClick={safeClose} disabled={busy} aria-label={t("common.close")}>
            ✕
          </button>
        </div>

        {/* 対象ヘッダ（患者が 1 人なら名前と ID、複数なら件数） */}
        <div style={patientBar} data-testid="export-target-header">
          {patientKeys.size <= 1 ? (
            <>
              <span style={{ fontWeight: 700 }}>{patientName || "—"}</span>
              <span style={{ color: "#8a98a6", fontSize: 12 }}> {patientId}</span>
            </>
          ) : (
            <span style={{ fontWeight: 700 }}>{t("export.patients", { patients: patientKeys.size, studies: studies?.length ?? targets.length })}</span>
          )}
        </div>

        {/* スタディ/シリーズツリー */}
        <div style={{ ...treePane, ...(keyActive ? { opacity: 0.45, pointerEvents: "none" as const } : {}) }}>
          {!studies && <div style={{ color: "#888" }}>{t("common.loading")}</div>}
          {studies?.length === 0 && <div style={{ color: "#888" }}>{t("study.empty")}</div>}
          {studies?.map((st) => {
            const expanded = expandedStudies.has(st.studyInstanceUid);
            const cstate = studyCheckState(st.studyInstanceUid);
            const series = seriesByStudy.get(st.studyInstanceUid);
            return (
              <div key={st.studyInstanceUid}>
                <div style={studyRow}>
                  <button
                    style={expander}
                    onClick={() => void toggleExpand(st.studyInstanceUid)}
                    aria-label="expand"
                  >
                    {expanded ? "▾" : "▸"}
                  </button>
                  <TriCheckbox state={cstate} onChange={() => void toggleStudy(st.studyInstanceUid)} testId={`export-study-check-${st.studyInstanceUid}`} />
                  <span style={{ cursor: "pointer" }} onClick={() => void toggleExpand(st.studyInstanceUid)}>
                    {st.studyDate ? <DicomDate value={st.studyDate} /> : "—"} / {st.studyDescription || "—"}
                    <span style={{ color: "#8a98a6", fontSize: 11 }}>
                      {" "}
                      {st.modality || ""} ({st.numberOfInstances})
                    </span>
                  </span>
                </div>
                {expanded && (
                  <div style={{ paddingLeft: 40 }}>
                    {!series && <div style={{ color: "#888" }}>{t("common.loading")}</div>}
                    {series?.length === 0 && <div style={{ color: "#888" }}>{t("series.empty")}</div>}
                    {series?.map((ser) => (
                      <label key={ser.seriesInstanceUid} style={seriesRow}>
                        <input
                          type="checkbox"
                          checked={checkedSeries.has(ser.seriesInstanceUid)}
                          onChange={() => toggleSeries(ser.seriesInstanceUid, st.studyInstanceUid)}
                        />
                        <span>
                          #{ser.seriesNumber ?? "—"} {ser.modality || ""} {ser.seriesDescription || "—"}
                          <span style={{ color: "#8a98a6", fontSize: 11 }}> ({ser.numberOfInstances})</span>
                        </span>
                      </label>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* 患者情報（毎回選ぶ） */}
        <div style={identityPane} data-testid="export-identity">
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "4px 24px" }}>
            <span style={{ fontWeight: 700 }}>{t("export.identity")}</span>
            {(["real", "anon"] as const).map((v) => (
              <label key={v} style={opt}>
                <input
                  type="radio"
                  name="export-identity"
                  checked={identity === v}
                  disabled={busy}
                  onChange={() => {
                    setIdentity(v);
                    setDoneMsg(null);
                    setError(null);
                  }}
                  data-testid={`export-identity-${v}`}
                />
                {t(`export.identity.${v}`)}
              </label>
            ))}
          </div>
          {identity === null && <div style={{ color: "#8a4b00", fontSize: 12 }}>{t("export.identity.choose")}</div>}
          {identity === "anon" && (
            <>
              <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "6px 16px", marginTop: 6 }}>
                <label style={opt}>
                  {t("export.anon.name")}
                  <input style={textInput} value={anonName} disabled={busy} maxLength={64} onChange={(e) => setAnonName(e.target.value)} data-testid="export-anon-name" />
                </label>
                <label style={opt}>
                  {t("export.anon.id")}
                  <input style={textInput} value={anonId} disabled={busy} maxLength={64} onChange={(e) => setAnonId(e.target.value)} data-testid="export-anon-id" />
                </label>
                <span style={{ color: "#6b7785", fontSize: 11 }}>{t("export.anon.idHint")}</span>
              </div>
              {!anonValid && <div style={{ color: "#b00020", fontSize: 12 }}>{t("export.anon.invalid")}</div>}
              <div style={{ color: "#52606d", fontSize: 11, marginTop: 4 }}>{t("export.anon.what")}</div>
              <div style={{ color: "#52606d", fontSize: 11 }}>{t("export.anon.limit")}</div>
              {planKey && !currentPlan && <div style={{ fontSize: 12, marginTop: 4 }}>{t("export.anon.checking")}</div>}
              {currentPlan && (
                <div style={excludedCount > 0 ? warnBox : { fontSize: 12, marginTop: 4 }} data-testid="export-anon-plan">
                  <div style={{ fontWeight: 700 }}>
                    {excludedCount > 0
                      ? t("export.anon.count", { total: currentPlan.total, included: currentPlan.included, excluded: excludedCount })
                      : t("export.anon.countAll", { total: currentPlan.total })}
                  </div>
                  {excludedLine("burn")}
                  {excludedLine("document")}
                  {excludedLine("other")}
                </div>
              )}
            </>
          )}
        </div>

        {/* オプション + 実行 */}
        <div style={footer}>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "4px 16px", flex: 1 }}>
            <label style={opt}>
              <input
                type="checkbox"
                checked={includePortable}
                disabled={busy}
                onChange={(e) => setIncludePortable(e.target.checked)}
              />
              {t("export.opt.portable")}
              <span style={{ color: "#8a98a6", fontSize: 11 }}>{t("export.opt.portableHint")}</span>
            </label>
            <label style={opt} title={keyAvailable ? undefined : t("export.opt.keyOnly.none")}>
              <input
                type="checkbox"
                checked={keyActive}
                disabled={busy || !keyAvailable}
                onChange={(e) => setKeyOnly(e.target.checked)}
                data-testid="export-key-only"
              />
              <span data-testid="export-key-count">{t("export.opt.keyOnly", { n: keyImageTotal })}</span>
            </label>
            {keyAvailable && (
              <label style={opt}>
                <input
                  type="checkbox"
                  checked={includeKo}
                  disabled={busy || !keyActive}
                  onChange={(e) => setIncludeKo(e.target.checked)}
                  data-testid="export-key-ko"
                />
                {t("export.opt.keyOnly.ko")}
              </label>
            )}
            {!keyAvailable && <span style={{ fontSize: 11, color: "#8a98a6" }}>{t("export.opt.keyOnly.none")}</span>}
            {keyActive && (
              <span data-testid="export-key-note" style={{ fontSize: 11, color: "#8a98a6" }}>
                {t("export.opt.keyOnly.note")}
                {keyStudiesWithout > 0 && ` ${t("export.opt.keyOnly.skipped", { n: keyStudiesWithout })}`}
                {keyFrameTotal > 0 && ` ${t("export.opt.keyOnly.frameNote", { n: keyFrameTotal })}`}
              </span>
            )}
            {isDesktop && (
              <label style={opt}>
                <input type="checkbox" checked={zip} disabled={busy} onChange={(e) => setZip(e.target.checked)} data-testid="export-zip" />
                {t("export.opt.zip")}
              </label>
            )}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span style={{ fontSize: 12, color: "#556" }}>
              {seriesLoading ? t("common.loading") : t("export.targetCount", { studies: selectedStudyCount, count: selectedSeriesCount })}
            </span>
            <button onClick={safeClose} disabled={busy} style={btn}>
              {t("common.close")}
            </button>
            <button
              onClick={run}
              data-testid="export-run"
              disabled={runDisabled}
              style={{
                ...btn,
                background: runDisabled ? "#9fb6cf" : "#0b5cad",
                color: "#fff",
                cursor: runDisabled ? "default" : "pointer",
              }}
            >
              {busy ? t("export.running") : t("export.run")}
            </button>
          </div>
        </div>
        {job && (
          <div style={progressRow} data-testid="export-progress">
            <span style={{ whiteSpace: "nowrap" }}>
              {cancelling
                ? t("export.cancelling")
                : t(job.total > 0 ? "export.progress" : "export.progressNoTotal", { processed: job.processed, total: job.total })}
            </span>
            <div style={track} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined}>
              <div style={{ height: "100%", background: "#0b5cad", width: pct === null ? "30%" : `${pct}%`, opacity: pct === null ? 0.6 : 1, transition: "width 0.2s" }} />
            </div>
            <button onClick={requestCancel} disabled={cancelling} style={btn} data-testid="export-cancel">
              {t("export.cancel")}
            </button>
          </div>
        )}
        {doneMsg && !busy && (
          <div style={{ color: "#2e5d27", padding: "0 16px 10px" }} data-testid="export-done">
            {doneMsg}
          </div>
        )}
        {error && <div style={{ color: "#b00020", padding: "0 16px 10px" }}>{error}</div>}
      </div>
    </div>
  );
}

const ANON_NAME = "de-identified";
const ANON_ID = "ANON-0001";
/** 匿名化後の患者名・ID に使える文字（backend と同じ）。 */
const ASCII_VALUE = /^[\x20-\x5b\x5d-\x7e]{1,64}$/;

const identityPane: React.CSSProperties = { padding: "8px 16px", borderTop: "1px solid #eee", fontSize: 13, maxHeight: "45%", overflow: "auto", flexShrink: 0 };
const textInput: React.CSSProperties = { padding: "3px 8px", border: "1px solid #cdd5de", borderRadius: 5, fontSize: 12, width: 190 };
const warnBox: React.CSSProperties = { marginTop: 6, padding: "6px 10px", background: "#fff6e5", border: "1px solid #e8c88a", borderRadius: 6, fontSize: 12, color: "#5c3d00" };

const overlay: React.CSSProperties = {
  position: "fixed",
  inset: 0,
  background: "rgba(0,0,0,0.35)",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  zIndex: 1000,
};
const dialog: React.CSSProperties = {
  width: 760,
  maxWidth: "96vw",
  height: 720,
  maxHeight: "94vh",
  background: "#fff",
  borderRadius: 10,
  boxShadow: "0 12px 40px rgba(0,0,0,0.3)",
  display: "flex",
  flexDirection: "column",
  overflow: "hidden",
  fontFamily: "system-ui, sans-serif",
  color: "#1a1a1a",
};
const header: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  padding: "12px 16px",
  borderBottom: "1px solid #eee",
};
const patientBar: React.CSSProperties = {
  padding: "8px 16px",
  borderBottom: "1px solid #eef1f4",
  background: "#f7f9fb",
};
const treePane: React.CSSProperties = { flex: 1, overflow: "auto", padding: "12px 16px", fontSize: 13 };
const studyRow: React.CSSProperties = { display: "flex", alignItems: "center", gap: 6, padding: "3px 0" };
const seriesRow: React.CSSProperties = { display: "flex", alignItems: "center", gap: 8, padding: "2px 0", cursor: "pointer" };
const expander: React.CSSProperties = {
  border: "none",
  background: "transparent",
  cursor: "pointer",
  fontSize: 12,
  width: 16,
  color: "#667",
  padding: 0,
};
const footer: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 12,
  padding: "10px 16px",
  borderTop: "1px solid #eee",
};
const progressRow: React.CSSProperties = { display: "flex", alignItems: "center", gap: 12, padding: "0 16px 10px", fontSize: 13 };
const track: React.CSSProperties = { flex: 1, height: 8, background: "#dbe4ee", borderRadius: 4, overflow: "hidden" };
const opt: React.CSSProperties = { display: "flex", alignItems: "center", gap: 6, fontSize: 13, cursor: "pointer" };
const closeBtn: React.CSSProperties = { border: "none", background: "transparent", fontSize: 16, cursor: "pointer", color: "#666" };
const btn: React.CSSProperties = { padding: "6px 14px", border: "1px solid #cdd5de", borderRadius: 6, background: "#fff", cursor: "pointer", fontSize: 13 };

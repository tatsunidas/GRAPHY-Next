/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { useEffect, useRef, useState } from "react";
import {
  echoDicom,
  fetchRemoteAes,
  fetchSendKeyImages,
  fetchSeries,
  sendDicom,
  sendDicomStow,
  fetchStorageCommitment,
  type StorageCommitmentView,
  type RemoteAe,
  type SendSelection,
  type SendTransferSyntax,
  type Series,
  type Study,
} from "../api";
import { fetchStudiesOfPatient } from "../patientStudies";
import { useI18n } from "../i18n/i18n";
import { selectionHasCfm } from "./cfmNotice";
import { TriCheckbox } from "./TriCheckbox";
import { DicomDate } from "../i18n/dateFormat";

import { backdropClose } from "../ui/backdropClose";
/**
 * DICOM Send: MainScreen の一覧で行頭を<b>チェックしたスタディ</b>の患者の過去の全スタディ/シリーズをツリー表示し、
 * 選択シリーズをリモート AE へ C-STORE（DICOM Send）する。行を選択（クリック）しただけでは対象にならない。
 * 開いた時に選択済みなのは、チェックしたスタディの全シリーズだけ。過去分やほかのシリーズはツリーで足し引きできる
 * （Export と同じ。チェックが 0 件のときは MainScreen 側で案内を出し、本ダイアログを開かない）。
 *
 * 送信先は設定済みリモート AE（{@code graphy.dicom.remote-aes}）からの選択、または手動入力
 * （AE タイトル / ホスト / ポート / TLS）。送信前に C-ECHO で疎通確認できる。
 * 粒度は Export と同じく<b>シリーズ</b>（スタディのチェックは配下シリーズの一括トグル）。
 */
export function SendDialog({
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

  // 対象患者のスタディ/シリーズツリー（ExportDialog と同構造）
  const [studies, setStudies] = useState<Study[] | null>(null);
  const [seriesLoading, setSeriesLoading] = useState(false);
  const [seriesByStudy, setSeriesByStudy] = useState<Map<string, Series[]>>(new Map());
  const [expandedStudies, setExpandedStudies] = useState<Set<string>>(new Set());
  const [checkedSeries, setCheckedSeries] = useState<Set<string>>(new Set());
  const seriesStudy = useRef<Map<string, string>>(new Map());

  // 送信先
  const [remoteAes, setRemoteAes] = useState<RemoteAe[]>([]);
  const [selectedAe, setSelectedAe] = useState<string>(""); // "" = 手動入力
  const [aeTitle, setAeTitle] = useState("");
  const [host, setHost] = useState("");
  const [port, setPort] = useState("104");
  const [tls, setTls] = useState(false);
  // DICOMweb（STOW-RS）で送るとき。トークンは保存せず、この画面の状態にだけ置く（閉じれば消える）。
  const [stow, setStow] = useState(false);
  const [stowUrl, setStowUrl] = useState("");
  const [stowToken, setStowToken] = useState("");
  const [transferSyntax, setTransferSyntax] = useState<SendTransferSyntax>("STORED");
  const [keyImagesOnly, setKeyImagesOnly] = useState(false);
  const [includeKeyObject, setIncludeKeyObject] = useState(true);
  // 相手が保管したことの確認（Storage Commitment）。既定は要求しない。要求したら結果を台帳から読んで出す。
  const [requestCommitment, setRequestCommitment] = useState(false);
  const [commitmentTx, setCommitmentTx] = useState<string | null>(null);
  const [commitment, setCommitment] = useState<StorageCommitmentView | null>(null);
  // スタディごとの、確定済みレポートのキー画像の数（「キー画像のみ」を選べるかの判定に使う）。
  const [keyImageCounts, setKeyImageCounts] = useState<Map<string, number>>(new Map());
  const [keyFrameCounts, setKeyFrameCounts] = useState<Map<string, number>>(new Map());

  const [busy, setBusy] = useState(false);
  const [echoing, setEchoing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const patientKeys = new Set(targets.map((s) => `${s.patientId ?? ""}\u0000${s.patientName ?? ""}`));
  const patientId = targets[0]?.patientId ?? null;
  const patientName = targets[0]?.patientName ?? null;
  const targetKey = targets.map((s) => s.studyInstanceUid).join("|");

  // 開いた時／対象が変わった時にツリーを初期化する。ツリーには、チェックしたスタディの患者の過去の全スタディを並べ、
  // チェックしたスタディの全シリーズだけを選択済みにする（Export と同じ）。
  useEffect(() => {
    if (!open || targets.length === 0) return;
    setStudies(targets);
    setSeriesByStudy(new Map());
    setExpandedStudies(new Set(targets.length === 1 ? [targets[0].studyInstanceUid] : []));
    setCheckedSeries(new Set());
    setKeyImageCounts(new Map());
    setKeyImagesOnly(false);
    seriesStudy.current = new Map();
    setError(null);
    setInfo(null);
    setSeriesLoading(true);

    let cancelled = false;
    void (async () => {
      const errors: string[] = [];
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
      // 「キー画像のみ」を選べるかの判定用に、ツリーに並べた全スタディの数を取る（過去分を選んだときも効く）。
      void Promise.all(
        list.map((s) =>
          fetchSendKeyImages(s.studyInstanceUid)
            .then((r) => [s.studyInstanceUid, r.keyImages, r.frameRefs ?? 0] as const)
            .catch(() => [s.studyInstanceUid, 0, 0] as const),
        ),
      ).then((rows) => {
        if (cancelled) return;
        setKeyImageCounts(new Map(rows.map((r) => [r[0], r[1]] as const)));
        setKeyFrameCounts(new Map(rows.map((r) => [r[0], r[2]] as const)));
      });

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
      if (errors.length > 0) setError(errors.join("\n"));
      setSeriesLoading(false);
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, targetKey]);

  // 設定済みリモート AE の読み込み（ダイアログを開くたび）。
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    fetchRemoteAes()
      .then((aes) => {
        if (cancelled) return;
        setRemoteAes(aes);
        if (aes.length > 0) {
          applyAe(aes[0]);
          setSelectedAe(aes[0].aeTitle);
        }
      })
      .catch(() => {
        // リモート AE 未設定でも手動入力で送信できる。
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  // 保管の確認の結果は、相手が後から返すことがある。確約・失敗が分かるまで（または 60 秒）台帳を読み直す。
  useEffect(() => {
    if (!commitmentTx) return;
    let alive = true;
    let tries = 0;
    const poll = async () => {
      try {
        const v = await fetchStorageCommitment(commitmentTx);
        if (!alive) return;
        setCommitment(v);
        if (v.status !== "REQUESTED" && v.status !== "NO_RESPONSE") return; // 結果が出た
      } catch {
        // 次の周期で再試行
      }
      if (alive && ++tries < 30) timer = window.setTimeout(poll, 2000);
    };
    let timer = window.setTimeout(poll, 0);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [commitmentTx]);

  if (!open) return null;

  const applyAe = (ae: RemoteAe) => {
    setAeTitle(ae.aeTitle);
    setHost(ae.host);
    setPort(String(ae.port));
    setTls(ae.tls);
  };

  const onSelectAe = (val: string) => {
    setSelectedAe(val);
    const ae = remoteAes.find((a) => a.aeTitle === val);
    if (ae) applyAe(ae);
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

  const buildSelections = (): SendSelection[] => {
    const byStudy = new Map<string, string[]>();
    for (const seriesUid of checkedSeries) {
      const studyUid = seriesStudy.current.get(seriesUid);
      if (!studyUid) continue;
      if (!byStudy.has(studyUid)) byStudy.set(studyUid, []);
      byStudy.get(studyUid)!.push(seriesUid);
    }
    return [...byStudy].map(([studyUid, seriesUids]) => ({ studyUid, seriesUids }));
  };

  const destReady = stow
    ? /^https?:\/\/\S+$/i.test(stowUrl.trim())
    : host.trim() !== "" && aeTitle.trim() !== "" && /^\d+$/.test(port.trim());

  const runEcho = async () => {
    if (!destReady) return;
    setEchoing(true);
    setError(null);
    setInfo(null);
    try {
      const r = await echoDicom({ host: host.trim(), port: Number(port), calledAet: aeTitle.trim(), tls });
      if (r.success) {
        setInfo(t("send.echo.ok", { ms: r.elapsedMs }));
      } else {
        setError(t("send.echo.fail", { message: r.message }));
      }
    } catch (e) {
      setError(t("common.fetchError", { error: String(e) }));
    } finally {
      setEchoing(false);
    }
  };

  const run = async () => {
    const selections = buildSelections();
    // 本体が作る CFM は 32 ビット（規格外）。相手が受け付けないことがあるので、黙って出さない（fw/microscopy-cfm.md）
    if (selections.length > 0 && selectionHasCfm(seriesByStudy, checkedSeries) && !window.confirm(t("cfm.nonStandardConfirm"))) return;
    if (selections.length === 0 || !destReady) return;
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      const r = stow
        ? await sendDicomStow({ selections, url: stowUrl.trim(), token: stowToken })
        : await sendDicom({
        selections,
        host: host.trim(),
        port: Number(port),
        calledAet: aeTitle.trim(),
        tls,
        transferSyntax,
        keyImagesOnly: keyImagesOnly && keyImagesAvailable,
        includeKeyObject,
        requestCommitment,
      });
      setCommitmentTx(r.commitmentTransactionUid ?? null);
      setCommitment(null);
      if (r.failed > 0) {
        setError(t("send.result.partial", { sent: r.sent, total: r.total, failed: r.failed }));
        if (r.messages.length > 0) setInfo(r.messages.slice(0, 5).join(" / "));
      } else {
        // 注記（特定フレームのキー画像を全体で送った、など）は成功でも出す。
        setInfo([t("send.result.ok", { sent: r.sent }), ...r.messages.slice(0, 5)].join(" / "));
      }
    } catch (e) {
      setError(t("common.fetchError", { error: String(e) }));
    } finally {
      setBusy(false);
    }
  };

  const selectedSeriesCount = checkedSeries.size;
  // 「キー画像のみ」は、チェックしたシリーズのあるスタディのどれかに、確定済みレポートのキー画像がある時だけ選べる。
  const checkedStudies = new Set([...checkedSeries].map((s) => seriesStudy.current.get(s)).filter((s): s is string => !!s));
  const keyImagesAvailable = [...checkedStudies].some((s) => (keyImageCounts.get(s) ?? 0) > 0);
  const keyFrameTotal = [...checkedStudies].reduce((n, s) => n + (keyFrameCounts.get(s) ?? 0), 0);
  const canSend = !busy && selectedSeriesCount > 0 && destReady;

  return (
    <div style={overlay} {...backdropClose(onClose)}>
      <div data-testid="send-dialog" style={dialog} onClick={(e) => e.stopPropagation()}>
        <div style={header}>
          <span style={{ fontWeight: 700 }}>{t(stow ? "send.title.stow" : "send.title")}</span>
          <button data-testid="dialog-close-button" style={closeBtn} onClick={onClose} aria-label={t("common.close")}>
            ✕
          </button>
        </div>

        {/* 対象ヘッダ（患者が 1 人なら名前と ID、複数なら件数） */}
        <div style={patientBar} data-testid="send-target-header">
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
        <div style={treePane}>
          {!studies && <div style={{ color: "#888" }}>{t("common.loading")}</div>}
          {studies?.length === 0 && <div style={{ color: "#888" }}>{t("study.empty")}</div>}
          {studies?.map((st) => {
            const expanded = expandedStudies.has(st.studyInstanceUid);
            const cstate = studyCheckState(st.studyInstanceUid);
            const series = seriesByStudy.get(st.studyInstanceUid);
            return (
              <div key={st.studyInstanceUid}>
                <div style={studyRow}>
                  <button style={expander} onClick={() => void toggleExpand(st.studyInstanceUid)} aria-label="expand">
                    {expanded ? "▾" : "▸"}
                  </button>
                  <TriCheckbox state={cstate} onChange={() => void toggleStudy(st.studyInstanceUid)} testId={`send-study-check-${st.studyInstanceUid}`} />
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

        {/* 送信先 */}
        <div style={destPane}>
          <div style={destRow}>
            <label style={destLabel}>{t("send.proto")}</label>
            <label style={opt}>
              <input type="radio" name="send-proto" data-testid="send-proto-dimse" checked={!stow} onChange={() => setStow(false)} />
              {t("send.proto.dimse")}
            </label>
            <label style={{ ...opt, marginLeft: 8 }}>
              <input type="radio" name="send-proto" data-testid="send-proto-stow" checked={stow} onChange={() => setStow(true)} />
              {t("send.proto.stow")}
            </label>
          </div>
          {stow && (
            <>
              <div style={destRow}>
                <label style={{ ...destLabel, flexShrink: 0, minWidth: 64 }}>{t("send.stow.url")}</label>
                <input data-testid="send-stow-url" value={stowUrl} onChange={(e) => setStowUrl(e.target.value)} style={{ ...input, flex: 3 }}
                  placeholder="https://pacs.example.org/dicom-web" autoComplete="off" spellCheck={false} />
              </div>
              <div style={destRow}>
                <label style={{ ...destLabel, flexShrink: 0, minWidth: 64 }}>{t("send.stow.token")}</label>
                <input data-testid="send-stow-token" type="password" value={stowToken} onChange={(e) => setStowToken(e.target.value)} style={input}
                  autoComplete="off" placeholder={t("send.stow.tokenHint")} />
              </div>
              <div style={{ fontSize: 11, color: "#8a98a6" }}>{t("send.stow.note")}</div>
            </>
          )}
          {!stow && (<>
          <div style={destRow}>
            <label style={destLabel}>{t("send.dest")}</label>
            <select value={selectedAe} onChange={(e) => onSelectAe(e.target.value)} style={input}>
              {remoteAes.map((ae) => (
                <option key={ae.aeTitle} value={ae.aeTitle}>
                  {ae.aeTitle} ({ae.host}:{ae.port})
                </option>
              ))}
              <option value="">{t("send.dest.manual")}</option>
            </select>
          </div>
          <div style={destRow}>
            <label style={destLabel}>{t("send.aeTitle")}</label>
            <input data-testid="send-ae-title" value={aeTitle} onChange={(e) => { setAeTitle(e.target.value); setSelectedAe(""); }} style={input} placeholder="AET" />
            <label style={{ ...destLabel, marginLeft: 8 }}>{t("send.host")}</label>
            <input data-testid="send-host" value={host} onChange={(e) => { setHost(e.target.value); setSelectedAe(""); }} style={{ ...input, flex: 2 }} placeholder="host" />
            <label style={{ ...destLabel, marginLeft: 8 }}>{t("send.port")}</label>
            <input data-testid="send-port" value={port} onChange={(e) => { setPort(e.target.value); setSelectedAe(""); }} style={{ ...input, width: 70, flex: "none" }} placeholder="104" />
            <label style={{ ...opt, marginLeft: 8 }}>
              <input type="checkbox" checked={tls} onChange={(e) => setTls(e.target.checked)} />
              {t("send.tls")}
            </label>
            <button onClick={runEcho} disabled={echoing || !destReady} style={{ ...btn, marginLeft: 8 }}>
              {echoing ? t("send.echo.running") : t("send.echo")}
            </button>
          </div>
          <div style={destRow}>
            <label style={destLabel}>{t("send.ts")}</label>
            {(["STORED", "EXPLICIT_LE", "IMPLICIT_LE"] as const).map((v) => (
              <label key={v} style={opt}>
                <input
                  type="radio"
                  name="send-ts"
                  checked={transferSyntax === v}
                  onChange={() => setTransferSyntax(v)}
                />
                {t(`send.ts.${v}`)}
              </label>
            ))}
          </div>
          <div style={destRow}>
            <label style={opt} title={keyImagesAvailable ? undefined : t("send.keyOnly.unavailable")}>
              <input
                type="checkbox"
                checked={keyImagesOnly && keyImagesAvailable}
                disabled={!keyImagesAvailable}
                onChange={(e) => setKeyImagesOnly(e.target.checked)}
              />
              {t("send.keyOnly")}
            </label>
            {keyImagesAvailable && (
              <label style={{ ...opt, marginLeft: 8 }}>
                <input
                  type="checkbox"
                  checked={includeKeyObject}
                  disabled={!keyImagesOnly}
                  onChange={(e) => setIncludeKeyObject(e.target.checked)}
                  data-testid="send-key-ko"
                />
                {t("send.keyOnly.ko")}
              </label>
            )}
            {!keyImagesAvailable && <span style={{ fontSize: 11, color: "#8a98a6" }}>{t("send.keyOnly.unavailable")}</span>}
            <label style={{ ...opt, marginLeft: 8 }} title={t("send.commitment.help")}>
              <input
                type="checkbox"
                checked={requestCommitment}
                onChange={(e) => setRequestCommitment(e.target.checked)}
                data-testid="send-commitment"
              />
              {t("send.commitment")}
            </label>
            {keyImagesOnly && keyImagesAvailable && keyFrameTotal > 0 && (
              <span data-testid="send-key-frame-note" style={{ fontSize: 11, color: "#8a98a6" }}>
                {t("send.keyOnly.frameNote", { n: keyFrameTotal })}
              </span>
            )}
          </div>
          </>)}
        </div>

        {/* 実行 */}
        <div style={footer}>
          <div style={{ flex: 1, minWidth: 0 }}>
            {info && <div style={{ color: "#2e5d27", fontSize: 12, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{info}</div>}
            {error && <div style={{ color: "#b00020", fontSize: 12, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{error}</div>}
            {commitmentTx && (
              <div data-testid="send-commitment-status" style={{ fontSize: 12, color: commitment?.status === "COMMITTED" ? "#2e5d27" : commitment?.status === "PARTIAL_FAILURE" || commitment?.status === "REQUEST_FAILED" ? "#b00020" : "#8a5a00" }}>
                {t(`send.commitment.status.${commitment?.status ?? "REQUESTED"}`, { failed: commitment?.failed ?? 0, total: commitment?.total ?? 0 })}
                {commitment?.status === "REQUEST_FAILED" && commitment.detail ? `: ${commitment.detail}` : ""}
              </div>
            )}
          </div>
          <span style={{ fontSize: 12, color: "#556" }}>{seriesLoading ? t("common.loading") : t("export.targetCount", { studies: checkedStudies.size, count: selectedSeriesCount })}</span>
          <button onClick={onClose} style={btn}>
            {t("common.close")}
          </button>
          <button
            data-testid="send-run"
            onClick={run}
            disabled={!canSend}
            style={{
              ...btn,
              background: canSend ? "#0b5cad" : "#9fb6cf",
              color: "#fff",
              cursor: canSend ? "pointer" : "default",
            }}
          >
            {busy ? t("send.running") : t("send.run")}
          </button>
        </div>
      </div>
    </div>
  );
}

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
  width: 820,
  maxWidth: "96vw",
  height: 620,
  maxHeight: "92vh",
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
const destPane: React.CSSProperties = {
  borderTop: "1px solid #eef1f4",
  background: "#f7f9fb",
  padding: "10px 16px",
  display: "flex",
  flexDirection: "column",
  gap: 8,
};
const destRow: React.CSSProperties = { display: "flex", alignItems: "center", gap: 6 };
const destLabel: React.CSSProperties = { fontSize: 12, color: "#556", whiteSpace: "nowrap" };
const input: React.CSSProperties = {
  flex: 1,
  minWidth: 0,
  padding: "5px 8px",
  border: "1px solid #cdd5de",
  borderRadius: 6,
  fontSize: 13,
};
const footer: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 12,
  padding: "10px 16px",
  borderTop: "1px solid #eee",
};
const opt: React.CSSProperties = { display: "flex", alignItems: "center", gap: 6, fontSize: 13, cursor: "pointer" };
const closeBtn: React.CSSProperties = { border: "none", background: "transparent", fontSize: 16, cursor: "pointer", color: "#666" };
const btn: React.CSSProperties = { padding: "6px 14px", border: "1px solid #cdd5de", borderRadius: 6, background: "#fff", cursor: "pointer", fontSize: 13, whiteSpace: "nowrap" };

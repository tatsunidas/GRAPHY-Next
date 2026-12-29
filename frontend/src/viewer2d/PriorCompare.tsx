/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 前回検査を並べて同期する、2D ビューアの帯とその状態。
 *
 * - 同じ患者 ID（完全一致。空は対象外）の、日付が前の同じモダリティの検査があれば帯を出す。
 * - ［並べる］で、今回のタイルの右に前回を足し、位置合わせをして同期する。
 * - 合わせられなければ同期せずに並べ、利用者が［3D ポイント］で同じ場所を 1 点ずつ指すと、そのずれの平行移動だけで同期する。
 *
 * 状態は患者ごとに持つ（タブを替えても残る）。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { fetchInstances, type Instance, type Series, type Study } from "../api";
import { useI18n } from "../i18n/i18n";
import { formatDicomDate } from "../i18n/dateFormat";
import { fetchStudiesOfPatient } from "../patientStudies";
import { fetchSettings } from "../settings/settingsApi";
import { getCrossPoint, isSeriesTileReady, refreshCrossPointRegistry, subscribeCrossPoint } from "../viewer/crossPoint";
import type { ViewerMode } from "../viewer/imageId";
import { alignPrior, forgetRecord, pickPriorSeries, type AlignFailureReason, type AlignHandle } from "../viewer/priorCompareRun";
import {
  describeAlignment,
  removePriorLink,
  setPriorLink,
  translationFromPoints,
  type PriorEnd,
  type PriorLinkKind,
} from "../viewer/priorLink";
import { dateKey, daysBetween, priorCandidates } from "../viewer/priorStudies";
import type { SeriesRef } from "../viewer/registrationRecord";
import type { Vec3 } from "../viewer/regTransform";

export const PRIOR_AUTO_KEY = "viewer.priorAutoCompare";

export interface PriorTile {
  readonly id: string;
  readonly study: Study;
  readonly series: Series;
  readonly instances: Instance[];
  readonly syncEnabled: boolean;
  readonly virtual: boolean;
}

export interface PriorPatient {
  readonly patientKey: string;
  readonly tiles: readonly PriorTile[];
}

interface Member {
  readonly tileId: string;
  readonly study: Study;
  readonly series: Series;
}

interface Picked {
  readonly p: Vec3;
  readonly end: PriorEnd;
}

type Phase =
  | { k: "preparing" }
  | { k: "aligning"; fraction: number }
  | {
      k: "synced";
      kind: PriorLinkKind;
      move: Vec3;
      rotationDeg: number;
      fromRecord: boolean;
      saved: { patientKey: string; fixed: SeriesRef; moving: SeriesRef } | null;
    }
  | { k: "failed"; reason: AlignFailureReason | "stopped"; detail?: string }
  | { k: "off" };

interface Session {
  readonly run: number;
  readonly current: Member;
  readonly prior: Member;
  /** 前回のタイルが画面に現れたか（現れる前は「閉じられた」とみなさない）。 */
  readonly seen: boolean;
  readonly phase: Phase;
  readonly picked: { current?: Picked; prior?: Picked };
}

const linkId = (patientKey: string) => `prior:${patientKey}`;
const tileIdOf = (study: Study, series: Series) => `${study.studyInstanceUid}|${series.seriesInstanceUid}`;

export interface PriorCompareOptions {
  readonly mode: ViewerMode;
  /** 帯を出す患者。 */
  readonly patientKey: string;
  readonly patients: readonly PriorPatient[];
  /** 今回のタイルの右隣へ前回のシリーズを足す。 */
  readonly insertAfter: (patientKey: string, targetTileId: string, study: Study, series: Series) => unknown;
  readonly setSync: (patientKey: string, tileId: string, enabled: boolean) => void;
  readonly notify: (message: string) => void;
}

export function usePriorCompare({ mode, patientKey, patients, insertAfter, setSync, notify }: PriorCompareOptions) {
  const { t } = useI18n();
  const [sessions, setSessions] = useState<Record<string, Session>>({});
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const patientsRef = useRef(patients);
  patientsRef.current = patients;
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());
  const [found, setFound] = useState<{ key: string; studies: Study[] } | null>(null);
  const handles = useRef(new Map<string, AlignHandle>());
  const runSeq = useRef(0);
  const autoDone = useRef(new Set<string>());

  // 今回の検査: 表示中の患者のタイルのうち、検査日が最も新しいものの、先頭のタイル。
  const patient = patients.find((p) => p.patientKey === patientKey) ?? null;
  const current = useMemo(() => {
    let best: PriorTile | null = null;
    for (const tl of patient?.tiles ?? []) {
      if (tl.virtual || !tl.study.patientId || !dateKey(tl.study.studyDate) || !tl.series.modality) continue;
      if (!best || (dateKey(tl.study.studyDate) as string) > (dateKey(best.study.studyDate) as string)) best = tl;
    }
    return best;
  }, [patient]);
  const currentKey = current
    ? `${current.study.patientId}\u0000${current.study.studyInstanceUid}\u0000${current.series.modality}`
    : "";
  const currentRef = useRef(current);
  currentRef.current = current;

  useEffect(() => {
    const cur = currentRef.current;
    if (!currentKey || !cur) return;
    let alive = true;
    fetchStudiesOfPatient(cur.study.patientId)
      .then((list) => {
        if (alive) setFound({ key: currentKey, studies: priorCandidates(list, cur.study, cur.series.modality as string) });
      })
      .catch(() => {
        if (alive) setFound({ key: currentKey, studies: [] });
      });
    return () => {
      alive = false;
    };
  }, [currentKey]);
  const candidates = found && found.key === currentKey ? found.studies : [];

  const update = useCallback((pk: string, run: number, fn: (s: Session) => Session) => {
    setSessions((prev) => (prev[pk]?.run === run ? { ...prev, [pk]: fn(prev[pk]) } : prev));
  }, []);

  const align = useCallback(
    (pk: string, run: number, cur: PriorTile, pri: { study: Study; series: Series; instances: Instance[] }) => {
      update(pk, run, (s) => ({ ...s, phase: { k: "aligning", fraction: 0 }, picked: {} }));
      const input = (x: { study: Study; series: Series; instances: Instance[] }) => ({
        studyUid: x.study.studyInstanceUid,
        seriesUid: x.series.seriesInstanceUid,
        instances: x.instances,
      });
      let shown = 0;
      const handle = alignPrior({
        mode,
        patientKey: pk,
        current: input(cur),
        prior: input(pri),
        confirmMemory: (mb) => window.confirm(t("registration.confirmMemory", { mb })),
        onProgress: (fraction) => {
          const pct = Math.floor(fraction * 100);
          if (pct === shown) return;
          shown = pct;
          update(pk, run, (s) => (s.phase.k === "aligning" ? { ...s, phase: { k: "aligning", fraction } } : s));
        },
      });
      handles.current.set(pk, handle);
      void handle.promise.then((r) => {
        if (sessionsRef.current[pk]?.run !== run) return;
        if (r.kind === "cancelled") {
          update(pk, run, (s) => ({ ...s, phase: { k: "failed", reason: "stopped" } }));
          return;
        }
        if (r.kind === "failed") {
          if (r.detail) console.warn("[prior-compare] alignment failed:", r.reason, r.detail);
          update(pk, run, (s) => ({ ...s, phase: { k: "failed", reason: r.reason, detail: r.detail } }));
          return;
        }
        setPriorLink({ id: linkId(pk), current: r.current, prior: r.prior, transform: r.transform, anchor: r.anchor, kind: "registration" });
        if (r.saved) refreshCrossPointRegistry();
        const d = describeAlignment(r.transform, r.anchor);
        update(pk, run, (s) => ({
          ...s,
          phase: { k: "synced", kind: "registration", ...d, fromRecord: r.fromRecord, saved: r.saved },
        }));
      });
    },
    [mode, t, update],
  );

  const start = useCallback(
    async (study: Study) => {
      const cur = currentRef.current;
      const pk = patientKey;
      if (!cur) return;
      handles.current.get(pk)?.cancel();
      removePriorLink(linkId(pk));
      const run = ++runSeq.current;
      let series: Series | null = null;
      let instances: Instance[] = [];
      try {
        series = await pickPriorSeries(cur.study.studyInstanceUid, cur.series, study);
        if (series) instances = await fetchInstances(study.studyInstanceUid, series.seriesInstanceUid);
      } catch (e) {
        notify(t("priorCompare.loadFailed", { detail: e instanceof Error ? e.message : String(e) }));
        return;
      }
      if (!series) {
        notify(t("priorCompare.noSeries"));
        return;
      }
      const existing = patientsRef.current
        .find((p) => p.patientKey === pk)
        ?.tiles.find((tl) => tl.study.studyInstanceUid === study.studyInstanceUid && tl.series.seriesInstanceUid === series.seriesInstanceUid);
      const priorId = existing?.id ?? tileIdOf(study, series);
      const session: Session = {
        run,
        current: { tileId: cur.id, study: cur.study, series: cur.series },
        prior: { tileId: priorId, study, series },
        seen: !!existing,
        phase: { k: "preparing" },
        picked: {},
      };
      sessionsRef.current = { ...sessionsRef.current, [pk]: session };
      setSessions((prev) => ({ ...prev, [pk]: session }));
      // 合わせ終わるまで同期しない。
      setSync(pk, cur.id, false);
      if (existing) setSync(pk, priorId, false);
      else await insertAfter(pk, cur.id, study, series);
      align(pk, run, cur, { study, series, instances });
    },
    [patientKey, insertAfter, setSync, notify, t, align],
  );

  // 自動で並べる（設定が入のときだけ。既定は切）。1 つの検査につき 1 回。
  useEffect(() => {
    if (!currentKey || !found || found.key !== currentKey || found.studies.length === 0) return;
    if (autoDone.current.has(currentKey) || sessionsRef.current[patientKey]) return;
    let alive = true;
    fetchSettings()
      .then((m) => {
        if (!alive || m[PRIOR_AUTO_KEY] !== "true" || autoDone.current.has(currentKey)) return;
        autoDone.current.add(currentKey);
        void start(found.studies[0]);
      })
      .catch(() => {
        /* 設定が読めなければ自動では並べない */
      });
    return () => {
      alive = false;
    };
  }, [currentKey, found, patientKey, start]);

  // タイルが閉じられたら対応を捨てる。
  useEffect(() => {
    let next: Record<string, Session> | null = null;
    for (const [pk, s] of Object.entries(sessions)) {
      const ids = new Set(patients.find((p) => p.patientKey === pk)?.tiles.map((tl) => tl.id) ?? []);
      const hasCurrent = ids.has(s.current.tileId);
      const hasPrior = ids.has(s.prior.tileId);
      if (hasCurrent && hasPrior) {
        if (!s.seen) (next ??= { ...sessions })[pk] = { ...s, seen: true };
      } else if (!hasCurrent || s.seen) {
        handles.current.get(pk)?.cancel();
        removePriorLink(linkId(pk));
        next ??= { ...sessions };
        delete next[pk];
      }
    }
    if (next) setSessions(next);
  }, [sessions, patients]);
  useEffect(
    () => () => {
      for (const h of handles.current.values()) h.cancel();
      for (const pk of Object.keys(sessionsRef.current)) removePriorLink(linkId(pk));
    },
    [],
  );

  const syncedRuns = useRef(new Set<number>());
  const [tileTick, setTileTick] = useState(0);
  // 同期を入れる順は、前回が先・今回があと。同期を入れたタイルは自分の位置を相手へ伝えるので、
  // あとから入れる今回の位置が残り、前回がそこへ合う（今見ている断面は動かない）。
  useEffect(() => {
    for (const [pk, s] of Object.entries(sessions)) {
      if (s.phase.k !== "synced") continue;
      const tiles = patients.find((p) => p.patientKey === pk)?.tiles ?? [];
      const pri = tiles.find((tl) => tl.id === s.prior.tileId);
      const cur = tiles.find((tl) => tl.id === s.current.tileId);
      if (!pri || !cur || syncedRuns.current.has(s.run)) continue;
      // 幾何を読み込む前に同期を入れると、読み込んだ側が後から位置を伝えて、今見ている断面が動く。
      if (!isSeriesTileReady(pri.series.seriesInstanceUid) || !isSeriesTileReady(cur.series.seriesInstanceUid)) continue;
      if (!pri.syncEnabled) setSync(pk, pri.id, true);
      else {
        if (!cur.syncEnabled) setSync(pk, cur.id, true);
        syncedRuns.current.add(s.run);
      }
    }
  }, [sessions, patients, setSync, tileTick]);
  // タイルの登録・読み込みは 3D ポイントの知らせで分かる（点が無くても届く）。
  useEffect(
    () =>
      subscribeCrossPoint(() => {
        const waiting = Object.values(sessionsRef.current).some((s) => s.phase.k === "synced" && !syncedRuns.current.has(s.run));
        if (waiting) setTileTick((n) => n + 1);
      }),
    [],
  );

  // 合わせられなかったとき: 3D ポイントで指した点を、今回・前回それぞれ最後の 1 点だけ控え、2 点そろったら平行移動を当てる。
  // ボタンを押している間（ドラッグで直している途中）は当てない。ビューアは、すぐ離したクリックを離した後に知らせてくる
  // （ダブルクリックを見分けるため）ので、「離した時」だけでなく「点が届いた時に押していない」場合にも当てる。
  useEffect(() => {
    let held = false;
    const apply = () => {
      if (held) return;
      for (const [pk, s] of Object.entries(sessionsRef.current)) {
        const { current: a, prior: b } = s.picked;
        if (s.phase.k !== "failed" || !a || !b) continue;
        const transform = translationFromPoints(a.p, b.p);
        setPriorLink({ id: linkId(pk), current: a.end, prior: b.end, transform, anchor: a.p, kind: "manual" });
        const d = describeAlignment(transform, a.p);
        const next: Session = { ...s, phase: { k: "synced", kind: "manual", ...d, fromRecord: false, saved: null } };
        sessionsRef.current = { ...sessionsRef.current, [pk]: next };
        setSessions((prev) => (prev[pk]?.run === s.run ? { ...prev, [pk]: next } : prev));
      }
    };
    const down = () => { held = true; };
    const up = () => { held = false; apply(); };
    window.addEventListener("mousedown", down, true);
    window.addEventListener("mouseup", up, true);
    const off = subscribeCrossPoint(() => {
      const cp = getCrossPoint();
      if (!cp?.seriesUid) return;
      for (const [pk, s] of Object.entries(sessionsRef.current)) {
        if (s.phase.k !== "failed") continue;
        const side =
          cp.seriesUid === s.current.series.seriesInstanceUid
            ? "current"
            : cp.seriesUid === s.prior.series.seriesInstanceUid
              ? "prior"
              : null;
        if (!side) continue;
        const old = s.picked[side];
        if (old && old.p[0] === cp.p[0] && old.p[1] === cp.p[1] && old.p[2] === cp.p[2]) continue;
        const picked: Picked = {
          p: [cp.p[0], cp.p[1], cp.p[2]],
          end: { studyUid: cp.studyUid ?? "", seriesUid: cp.seriesUid, forUid: cp.forUid },
        };
        const next = { ...s, picked: { ...s.picked, [side]: picked } };
        sessionsRef.current = { ...sessionsRef.current, [pk]: next };
        setSessions((prev) => (prev[pk]?.run === s.run ? { ...prev, [pk]: { ...prev[pk], picked: next.picked } } : prev));
        apply();
      }
    });
    return () => {
      off();
      window.removeEventListener("mousedown", down, true);
      window.removeEventListener("mouseup", up, true);
    };
  }, []);

  const unlink = (pk: string, s: Session) => {
    removePriorLink(linkId(pk));
    setSync(pk, s.current.tileId, false);
    setSync(pk, s.prior.tileId, false);
    if (s.phase.k === "synced" && s.phase.saved) {
      void forgetRecord(s.phase.saved)
        .then(refreshCrossPointRegistry)
        .catch(() => notify(t("priorCompare.forgetFailed")));
    }
    update(pk, s.run, (x) => ({ ...x, phase: { k: "off" }, picked: {} }));
  };

  const retry = (pk: string, s: Session) => {
    const tiles = patientsRef.current.find((p) => p.patientKey === pk)?.tiles ?? [];
    const cur = tiles.find((tl) => tl.id === s.current.tileId);
    const pri = tiles.find((tl) => tl.id === s.prior.tileId);
    if (!cur || !pri) return;
    const run = ++runSeq.current;
    const next: Session = { ...s, run, phase: { k: "preparing" }, picked: {} };
    sessionsRef.current = { ...sessionsRef.current, [pk]: next };
    setSessions((prev) => ({ ...prev, [pk]: next }));
    setSync(pk, cur.id, false);
    setSync(pk, pri.id, false);
    align(pk, run, cur, pri);
  };

  const session = sessions[patientKey] ?? null;
  const roles = useMemo(() => {
    const m = new Map<string, "current" | "prior">();
    for (const s of Object.values(sessions)) {
      m.set(s.current.tileId, "current");
      m.set(s.prior.tileId, "prior");
    }
    return m;
  }, [sessions]);

  const describe = (study: Study) => {
    const now = dateKey(current?.study.studyDate);
    const then = dateKey(study.studyDate);
    const days = now && then ? t("priorCompare.daysAgo", { n: daysBetween(then, now) }) : "";
    return [formatDicomDate(study.studyDate ?? ""), study.studyDescription].filter(Boolean).join(" ・ ") + days;
  };

  const moveText = (move: Vec3) => {
    const axis = (v: number, plus: string, minus: string) => `${t(v >= 0 ? plus : minus)} ${Math.abs(v).toFixed(1)}`;
    // DICOM の患者座標: +x は左、+y は後、+z は頭。
    return [
      axis(move[0], "priorCompare.left", "priorCompare.right"),
      axis(move[1], "priorCompare.posterior", "priorCompare.anterior"),
      axis(move[2], "priorCompare.head", "priorCompare.foot"),
    ].join("・");
  };

  const bar = (selectPointTool: () => void): ReactNode => {
    if (!session) {
      if (!current || candidates.length === 0 || dismissed.has(current.study.studyInstanceUid)) return null;
      const [latest, ...older] = candidates;
      return (
        <div style={{ ...box, ...info }} data-testid="prior-banner" role="status">
          <strong>{t("priorCompare.found")}</strong>
          <span data-testid="prior-banner-study">{describe(latest)}</span>
          <span style={{ flex: 1 }} />
          {older.length > 0 && (
            <select
              style={btn}
              data-testid="prior-other"
              value=""
              onChange={(e) => {
                const study = older.find((s) => s.studyInstanceUid === e.target.value);
                if (study) void start(study);
              }}
            >
              <option value="">{t("priorCompare.others")}</option>
              {older.map((s) => (
                <option key={s.studyInstanceUid} value={s.studyInstanceUid}>{describe(s)}</option>
              ))}
            </select>
          )}
          <button type="button" style={{ ...btn, ...primary }} data-testid="prior-compare" onClick={() => void start(latest)}>
            {t("priorCompare.compare")}
          </button>
          <button
            type="button" style={btn} data-testid="prior-dismiss" aria-label={t("common.close")}
            onClick={() => setDismissed((prev) => new Set(prev).add(current.study.studyInstanceUid))}
          >×</button>
        </div>
      );
    }

    const s = session;
    const phase = s.phase;
    const close = (
      <button
        type="button" style={btn} data-testid="prior-close" aria-label={t("common.close")}
        onClick={() => {
          setDismissed((prev) => new Set(prev).add(s.current.study.studyInstanceUid));
          if (phase.k !== "synced") {
            handles.current.get(patientKey)?.cancel();
            setSessions((prev) => {
              const next = { ...prev };
              delete next[patientKey];
              return next;
            });
          }
        }}
      >×</button>
    );
    if (phase.k === "preparing" || phase.k === "aligning") {
      const pct = phase.k === "aligning" ? Math.floor(phase.fraction * 100) : 0;
      return (
        <div style={{ ...box, ...info }} data-testid="prior-aligning" role="status">
          <strong>{t("priorCompare.aligning")}</strong>
          <span style={{ fontVariantNumeric: "tabular-nums" }}>{pct} %</span>
          <progress max={100} value={pct} />
          <span style={note}>{t("priorCompare.aligningNote")}</span>
          <span style={{ flex: 1 }} />
          {phase.k === "aligning" && (
            <button type="button" style={btn} data-testid="prior-stop" onClick={() => handles.current.get(patientKey)?.cancel()}>
              {t("priorCompare.stop")}
            </button>
          )}
        </div>
      );
    }
    if (phase.k === "synced") {
      // 閉じた帯は出さない（同期は続く。🔗 で外せる）。
      if (dismissed.has(s.current.study.studyInstanceUid)) return null;
      const manual = phase.kind === "manual";
      return (
        <div style={{ ...box, ...(manual ? warn : ok) }} data-testid="prior-synced" data-kind={phase.kind} role="status">
          <strong>{t(manual ? "priorCompare.syncedManual" : "priorCompare.synced")}</strong>
          <span data-testid="prior-shift">
            {t("priorCompare.shift", { move: moveText(phase.move) })}
            {manual ? "" : t("priorCompare.rotation", { deg: phase.rotationDeg.toFixed(1) })}
          </span>
          {manual && <span data-testid="prior-manual-note">{t("priorCompare.noRotation")}</span>}
          {phase.fromRecord && <span style={note}>{t("priorCompare.fromRecord")}</span>}
          <span style={{ flex: 1 }} />
          <button type="button" style={btn} data-testid="prior-unlink" onClick={() => unlink(patientKey, s)}>
            {t("priorCompare.unlink")}
          </button>
          {close}
        </div>
      );
    }
    if (phase.k === "off") {
      return (
        <div style={{ ...box, ...info }} data-testid="prior-off" role="status">
          <strong>{t("priorCompare.off")}</strong>
          <span style={{ flex: 1 }} />
          <button type="button" style={btn} data-testid="prior-retry" onClick={() => retry(patientKey, s)}>
            {t("priorCompare.alignAgain")}
          </button>
          {close}
        </div>
      );
    }
    return (
      <div style={{ ...box, ...warn, flexDirection: "column", alignItems: "stretch" }} data-testid="prior-failed" data-reason={phase.reason} role="alert">
        <div style={row}>
          <strong>{t("priorCompare.failed", { reason: t(`priorCompare.reason.${phase.reason}`) })}</strong>
          <span style={{ flex: 1 }} />
          <button type="button" style={btn} data-testid="prior-retry" onClick={() => retry(patientKey, s)}>
            {t("priorCompare.retry")}
          </button>
          {close}
        </div>
        <div style={row}>
          <span>{t("priorCompare.manualHow")}</span>
          <button type="button" style={btn} data-testid="prior-pick-tool" onClick={selectPointTool}>
            {t("priorCompare.pickTool")}
          </button>
          <span data-testid="prior-pick-current">{t(s.picked.current ? "priorCompare.currentPicked" : "priorCompare.currentNotPicked")}</span>
          <span data-testid="prior-pick-prior">{t(s.picked.prior ? "priorCompare.priorPicked" : "priorCompare.priorNotPicked")}</span>
        </div>
      </div>
    );
  };

  return { bar, roles };
}

const box: CSSProperties = {
  display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, margin: "6px 8px 0",
  padding: "5px 10px", borderRadius: 6, fontSize: 12, color: "#33404d", flex: "none",
};
const row: CSSProperties = { display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 };
const info: CSSProperties = { background: "#e8f1fb", border: "1px solid #b8d0ea" };
const ok: CSSProperties = { background: "#e8f5e9", border: "1px solid #c8e6c9" };
const warn: CSSProperties = { background: "#fdf0e3", border: "1px solid #e0b884", color: "#6b3a00" };
const note: CSSProperties = { color: "#52606d", fontSize: 11 };
const btn: CSSProperties = {
  border: "1px solid #9aa5b1", borderRadius: 4, background: "#fff", padding: "2px 10px",
  fontSize: 12, cursor: "pointer", color: "#33404d",
};
const primary: CSSProperties = { background: "#0b5cad", borderColor: "#0b5cad", color: "#fff" };

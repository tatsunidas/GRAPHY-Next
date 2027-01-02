/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 仮想内視鏡ウィンドウ。断面 3 面（経路を引く）＋内視鏡パネルの 2×2 と、左右の畳める機能パネル。
 *
 * 起動: 開く側が選択中のスタディ／シリーズを `localStorage("graphy-virtualendo-ctx")` に書き、
 * desktop=`openViewer("virtualendo")` / web=`window.open("#virtualendo")` で開く（`virtualEndoCtx.ts`）。
 * 断面は患者座標（LPS mm）の自前の幾何で描き（`MprPane`）、内視鏡パネルはこのウィンドウ専用の 3D 表示を持つ（`EndoPane`）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AppStatus } from "../api";
import { useI18n } from "../i18n/i18n";
import { isTextEntryTarget } from "../shortcuts/registry";
import { desktop } from "../desktopBridge";
import { Centerline3D } from "../viewer/centerline";
import { executeEndoCommand, isEndoCommand } from "../viewer/endoCommands";
import type { EndoController, EndoPose } from "../viewer/endoscopy";
import { useLaunchReload, type LaunchCtxLike } from "../viewer/launchReload";
import { volumeCenterWorld, type OrthoAxis } from "../viewer/orthoMpr";
import type { Vec3 } from "../viewer/reslice";
import { toneAfterWindowChange } from "../viewer/seriesTone";
import { ToneBadge } from "../viewer/ToneBadge";
import type { VtkVolumeView } from "../viewer/vtkVolumeView";
import { EndoPane, type EndoDisplay } from "./EndoPane";
import { loadVirtualEndoVolume, type LoadedVolume } from "./loadVolume";
import { WALL_COLORS, suggestLumen, type Lumen, type LumenKind } from "./lumen";
import { dataRange } from "./loadVolume";
import { MprPane, type PaneEndo, type PanePath, type Wl } from "./MprPane";
import { MaskPathDialog } from "./MaskPathDialog";
import { usePathAutosave } from "./pathAutosave";
import { buildPathDoc, parsePathDoc, refuseReason, type PathDocTarget } from "./pathFile";
import { PathPanel } from "./PathPanel";
import { saveBytes } from "./saveBytes";
import { activePath, addPath, addPoint, appendPaths, deleteIntent, getPaths, toSeeds, commitMove, movePointLive, redoPath, removePoint, removePoints, resetPaths, reversePoints, selectPoint, setActivePath, undoPath, updatePath, updatePaths, usePaths, type PathItem } from "./pathStore";
import { snapToSlices } from "./mprPaneGeometry";
import { RecordDialog } from "./RecordDialog";
import { SidePanel, usePanelOpen } from "./SidePanel";
import { VIRTUAL_ENDO_CTX_KEY, readVirtualEndoCtx, takeImportPath } from "./virtualEndoCtx";
import { VirtualEndoMenuBar, type MenuEntry } from "./VirtualEndoMenuBar";
import { ManualSpacingBanner } from "../viewer/ManualSpacingBanner";

/** 面ごとの色（枠と、ほかの面に出る十字線）。 */
export const PLANE_COLORS: Record<OrthoAxis, string> = { axial: "#e0b23a", coronal: "#4fb3e8", sagittal: "#6bd48a" };
const PANES: { axis: OrthoAxis; labelKey: string }[] = [
  { axis: "axial", labelKey: "mpr.axial" },
  { axis: "coronal", labelKey: "mpr.coronal" },
  { axis: "sagittal", labelKey: "mpr.sagittal" },
];

type Phase = "loading" | "error" | "ready";

const NO_CURVE: { samples: Vec3[]; lengthMm: number } = { samples: [], lengthMm: 0 };
/** 経路の曲線の点列（断面に描く用。約 0.5 mm 間隔、多くても 4000 点）と長さ。2 点未満・長さ 0 は空。 */
export function pathCurve(points: Vec3[]): { samples: Vec3[]; lengthMm: number } {
  if (points.length < 2) return NO_CURVE;
  const cl = new Centerline3D();
  for (const p of points) cl.addControlPoint([p[0], p[1], p[2]]);
  const total = cl.getTotalLength();
  if (!(total > 0)) return NO_CURVE;
  const n = Math.min(4000, Math.max(2, Math.ceil(total / 0.5) + 1));
  const samples = Array.from({ length: n }, (_, i) => {
    const q = cl.frameAt((total * i) / (n - 1), "ROTATION_MINIMIZING").position;
    return [q[0], q[1], q[2]] as Vec3;
  });
  return { samples, lengthMm: total };
}
export const samplePath = (points: Vec3[]): Vec3[] => pathCurve(points).samples;
/** 点列（編集のたびに新しい配列になる）ごとに、曲線を 1 回だけ作る。 */
const curveCache = new WeakMap<Vec3[], { samples: Vec3[]; lengthMm: number }>();
function curveOf(points: Vec3[]): { samples: Vec3[]; lengthMm: number } {
  let c = curveCache.get(points);
  if (!c) curveCache.set(points, (c = pathCurve(points)));
  return c;
}
const WALL_KEY = "graphy-virtualendo-wall-color";
const readWall = (): string | null => {
  try {
    const v = localStorage.getItem(WALL_KEY);
    return v && /^#[0-9a-f]{6}$/i.test(v) ? v : null;
  } catch {
    return null;
  }
};

const SURFACE_OPACITY_KEY = "graphy-virtualendo-surface-opacity";
/** 表面の不透明度（%）。10〜100。 */
const readSurfaceOpacity = (): number => {
  try {
    const v = Number(localStorage.getItem(SURFACE_OPACITY_KEY));
    return Number.isFinite(v) && v >= 10 && v <= 100 ? v : 100;
  } catch {
    return 100;
  }
};

export function VirtualEndoScreen({ status }: { status: AppStatus | null }) {
  const { t } = useI18n();
  const mode = status?.mode === "standalone" ? "standalone" : "web";
  const [phase, setPhase] = useState<Phase>("loading");
  const [message, setMessage] = useState("");
  const [loaded, setLoaded] = useState<LoadedVolume | null>(null);
  const [center, setCenter] = useState<Vec3>([0, 0, 0]);
  const [wl, setWl] = useState<Wl>({ center: 40, width: 400 });
  // 断面の窓を変えた（VOI LUT は線形になる）。
  const [windowChanged, setWindowChanged] = useState(false);
  const onPaneWl = useCallback((w: Wl) => {
    setWl(w);
    setWindowChanged(true);
  }, []);
  const tone = windowChanged ? toneAfterWindowChange(loaded?.tone ?? null) : (loaded?.tone ?? null);
  const [crosshair, setCrosshair] = useState(true);
  const [axes, setAxes] = useState(true);
  const [maximized, setMaximized] = useState(false);
  const [resetKey, setResetKey] = useState(0);
  const [leftOpen, toggleLeft] = usePanelOpen("left");
  /** 削除の確認の待ち（path＝経路ごと、all＝全部の点）。左パネルに出す。 */
  const [deleteAsk, setDeleteAsk] = useState<"path" | "all" | null>(null);
  const [rightOpen, toggleRight] = usePanelOpen("right");
  const viewRef = useRef<VtkVolumeView | null>(null);
  const paths = usePaths();
  const path = activePath(paths);
  const samples = curveOf(path.points).samples;
  const [wallColor, setWallColorState] = useState<string | null>(readWall);
  const setWallColor = useCallback((hex: string | null) => {
    setWallColorState(hex);
    try {
      if (hex) localStorage.setItem(WALL_KEY, hex);
      else localStorage.removeItem(WALL_KEY);
    } catch {
      /* 保存できなくても、この窓の間は効く */
    }
  }, []);
  const [surfacePct, setSurfacePctState] = useState<number>(readSurfaceOpacity);
  const setSurfacePct = useCallback((pct: number) => {
    setSurfacePctState(pct);
    try {
      localStorage.setItem(SURFACE_OPACITY_KEY, String(pct));
    } catch {
      /* 保存できなくても、この窓の間は効く */
    }
  }, []);
  const [recording, setRecording] = useState(false);
  const [display, setDisplay] = useState<EndoDisplay>("vr");
  const [ctrl, setCtrl] = useState<EndoController | null>(null);
  const [pose, setPose] = useState<EndoPose | null>(null);
  const [follow, setFollow] = useState(true);
  const [fovDeg, setFovDeg] = useState(90);
  const [speedPct, setSpeedPct] = useState(100);
  /** 内腔の境目。利用者が決めた値（経路ごと。無ければ、経路の上の値から自動で決める）。 */
  const [lumenByPath, setLumenByPath] = useState<Record<string, Lumen>>({});
  const lumenUser = lumenByPath[path.id] ?? null;
  const setLumenUser = (l: Lumen | null) =>
    setLumenByPath((m) => {
      const next = { ...m };
      if (l) next[path.id] = l;
      else delete next[path.id];
      return next;
    });
  const lumenAuto = useMemo(() => (loaded ? suggestLumen(loaded.vol, samples) : null), [loaded, samples]);
  const lumen = lumenUser ?? lumenAuto;
  const range = useMemo<[number, number]>(() => (loaded ? dataRange(loaded.vol.data) : [0, 1]), [loaded]);
  const [maskOpen, setMaskOpen] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const target = useMemo<PathDocTarget | null>(() => (loaded ? { seriesUid: loaded.series.seriesInstanceUid, frameOfReferenceUid: loaded.frameOfReferenceUid ?? null } : null), [loaded]);
  const save = usePathAutosave(target, mode === "standalone");
  /** 経路をファイルへ書き出す（all=点のある経路すべて、そうでなければ選択中の 1 本）。 */
  const exportPaths = useCallback(
    async (all: boolean) => {
      if (!target) return;
      const st = getPaths();
      const seeds = toSeeds(all ? st : { ...st, paths: [activePath(st)] }).filter((p) => p.points.length > 0);
      if (seeds.length === 0) return;
      const bytes = new TextEncoder().encode(JSON.stringify(buildPathDoc(seeds, target), null, 1));
      const r = await saveBytes(bytes, "virtual-endoscopy-paths.json", "application/json", "json");
      setNotice(r.ok ? { ok: true, text: t("virtualEndo.file.exported", { n: seeds.length }) } : { ok: false, text: t("virtualEndo.file.exportFailed") });
    },
    [target, t],
  );
  /** 経路のファイルを読み込んで、経路として足す。別のシリーズ・座標系のファイルは読み込まない。 */
  const importFile = useCallback(
    async (file: File) => {
      if (!target) return;
      const fail = (key: string) => setNotice({ ok: false, text: t(`virtualEndo.file.refuse.${key}`) });
      if (file.size > 8 * 1024 * 1024) return fail("broken");
      const parsed = parsePathDoc(await file.text());
      if (!parsed.ok) return fail(parsed.reason);
      const why = refuseReason(parsed.doc, target);
      if (why) return fail(why);
      const seeds = parsed.doc.paths.filter((p) => p.points.length > 0);
      if (seeds.length === 0) return fail("empty");
      updatePaths((s) => appendPaths(s, seeds));
      setNotice({ ok: true, text: t("virtualEndo.file.imported", { n: seeds.length }) });
    },
    [target, t],
  );
  const openMask = useCallback(() => {
    setNotice(null); // 前の読み込み・書き出しの結果を残さない
    setMaskOpen(true);
  }, []);
  const recordingRef = useRef(recording);
  recordingRef.current = recording;
  const followRef = useRef(follow);
  followRef.current = follow;

  // ウィンドウを開くたびに、経路は空から始める。
  useEffect(() => resetPaths(), []);

  // 内視鏡の位置・視線を断面へ。位置が進んだら、3 面をその位置へ合わせる（追従）。
  useEffect(() => {
    if (!ctrl) {
      setPose(null);
      return;
    }
    let lastArc = NaN;
    const read = () => {
      const p = ctrl.getPose();
      setPose(p);
      if (p && followRef.current && Math.abs(p.arcMm - lastArc) > 1e-6) setCenter([p.position[0], p.position[1], p.position[2]]);
      if (p) lastArc = p.arcMm;
    };
    read();
    return ctrl.onChange(read);
  }, [ctrl]);

  // 外部 AI クライアント（main の中継）からの、内視鏡の読み取りと操作。画面の操作と同じ口（内視鏡のカメラ）を使う。
  const cmdState = useRef({ ctrl, maximized, ready: phase === "ready" });
  cmdState.current = { ctrl, maximized, ready: phase === "ready" };
  useEffect(() => {
    const d = desktop();
    if (!d?.onViewerCmd || !d.viewerCmdResult) return;
    return d.onViewerCmd((cmd) => {
      const kind: string = cmd.kind;
      const st = cmdState.current;
      const c = recordingRef.current ? null : st.ctrl; // 動画を撮っている間は、外から動かさない
      const result = !isEndoCommand(kind)
        ? { ok: false, error: "bad-command" }
        : !st.ready
          ? { ok: false, error: "no-volume" }
          : kind === "setEndoView" && st.ctrl && !c
            ? { ok: false, error: "busy" }
            : (executeEndoCommand({ endo: () => (st.ctrl?.getPose() ? { pose: st.ctrl.getPose()!, playing: st.ctrl.isPlaying(), sections: !st.maximized } : null), endoControl: () => c }, cmd) ?? { ok: false, error: "bad-command" });
      d.viewerCmdResult?.(cmd.reqId, result);
    });
  }, []);

  // キー: Delete＝選択中の点を消す（全部選んでいても、経路の行は消さない）、Ctrl/⌘+Z＝元に戻す、Ctrl/⌘+Y・Shift+Z＝やり直す、Space＝再生・停止。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTextEntryTarget(e.target) || recordingRef.current) return;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (e.key === "Delete" || e.key === "Backspace") {
        updatePath((s) => removePoints(s, s.selected));
      } else if (mod && k === "z" && !e.shiftKey) updatePath(undoPath);
      else if (mod && (k === "y" || (k === "z" && e.shiftKey))) updatePath(redoPath);
      else if (e.key === " " && ctrl) ctrl.togglePlay();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ctrl]);

  const panePath: PanePath = useMemo(
    () => ({
      color: path.color,
      visible: path.visible,
      others: paths.paths.filter((o) => o.id !== path.id && o.visible).map((o) => ({ id: o.id, color: o.color, points: o.points, samples: curveOf(o.points).samples })),
      onActivate: (id) => updatePaths((s) => setActivePath(s, id)),
      points: path.points,
      selected: path.selected,
      samples,
      onAdd: (p, index) => updatePath((s) => addPoint(s, p, index ?? undefined)),
      onSelect: (i) => updatePath((s) => selectPoint(s, i)),
      onMoveLive: (i, p) => updatePath((s) => movePointLive(s, i, p)),
      onMoveCommit: (before) => updatePath((s) => commitMove(s, before)),
      onDelete: (i) => updatePath((s) => removePoint(s, i)),
    }),
    [paths, path, samples],
  );
  const paneEndo: PaneEndo | null = useMemo(
    () => (ctrl && pose ? { position: pose.position, forward: pose.forward, lengthMm: pose.lengthMm, onArcMm: (mm) => ctrl.setArcMm(mm), onLook: (d) => ctrl.setLookDirection(d) } : null),
    [ctrl, pose],
  );

  const loadedCtxRef = useRef<LaunchCtxLike | null>(null);
  useLaunchReload(VIRTUAL_ENDO_CTX_KEY, loadedCtxRef);
  const startedRef = useRef(false);

  useEffect(() => {
    // status（mode）が決まってから 1 回だけ読む。
    if (!status || startedRef.current) return;
    startedRef.current = true;
    const ctx = readVirtualEndoCtx();
    if (!ctx) {
      setPhase("error");
      setMessage(t("virtualEndo.noContext"));
      return;
    }
    loadedCtxRef.current = ctx;
    setPhase("loading");
    setMessage(t("virtualEndo.loading"));
    void loadVirtualEndoVolume(ctx, mode, t).then((r) => {
      if (!r.ok) {
        setPhase("error");
        setMessage(r.message);
        return;
      }
      setLoaded(r.value);
      setCenter(snapToSlices(r.value.vol, volumeCenterWorld(r.value.vol))); // 最初の十字線は、スライスの上に置く
      setWl(r.value.wl);
      setWindowChanged(false);
      setPhase("ready");
    });
  }, [status, mode, t]);

  // 3D ビューアの中心線から開かれたとき: 渡された点列を、新しい経路として足す（今の経路は変えない）。
  // 保存してある経路の読み込みが済んでから足す（先に足すと、読み込みで置き換わる）。開いたまま渡されたときは storage で受ける。
  const importReady = phase === "ready" && !!loaded && (mode !== "standalone" || (save.status !== "off" && save.status !== "loading"));
  const importSeries = loaded?.series.seriesInstanceUid;
  useEffect(() => {
    if (!importReady || !importSeries) return;
    const take = () => {
      const ip = takeImportPath(importSeries);
      if (!ip) return;
      updatePaths((s) => addPath(s, ip.points, ip.name));
      setNotice({ ok: true, text: t("virtualEndo.fromCenterline.added", { name: ip.name, n: ip.points.length }) });
    };
    take();
    const onStorage = (e: StorageEvent) => {
      if (e.key === VIRTUAL_ENDO_CTX_KEY) take();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [importReady, importSeries, t]);

  useEffect(() => {
    document.title = loaded ? `${t("virtualEndo.title")} — ${loaded.title}` : t("virtualEndo.title");
  }, [loaded, t]);

  const resetView = useCallback(() => {
    if (!loaded) return;
    setCenter(snapToSlices(loaded.vol, volumeCenterWorld(loaded.vol)));
    setWl(loaded.wl);
    setWindowChanged(false);
    setResetKey((k) => k + 1);
  }, [loaded]);
  const toggleMaximize = useCallback(() => setMaximized((v) => !v), []);
  const onView = useCallback((v: VtkVolumeView | null) => {
    viewRef.current = v;
  }, []);

  // 一覧の下の削除ボタンと経路メニューの共通の入口。選んだ点だけならすぐ消す。経路ごと・全部の点は、左パネルで確かめる。
  const intent = deleteIntent(path);
  const requestDelete = () => {
    if (intent === "some") updatePath((s) => removePoints(s, s.selected));
    else if (intent === "path" || intent === "all") {
      if (!leftOpen) toggleLeft();
      setDeleteAsk(intent);
    }
  };
  const deleteLabel = intent === "some" ? t("virtualEndo.path.deleteSelected", { n: path.selected.length }) : intent === "path" ? t("virtualEndo.path.deletePath") : t("virtualEndo.path.clearAll");

  const pathMenu: MenuEntry[] = [
    { label: t("virtualEndo.paths.add"), onClick: () => updatePaths((s) => addPath(s)), testId: "ve-menu-add-path" },
    { label: t("virtualEndo.mask.open"), onClick: openMask, testId: "ve-menu-mask", disabled: phase !== "ready" },
    { label: t("virtualEndo.file.import"), onClick: () => fileRef.current?.click(), testId: "ve-menu-import", disabled: phase !== "ready" },
    { label: t("virtualEndo.file.exportActive"), onClick: () => void exportPaths(false), testId: "ve-menu-export-active", disabled: phase !== "ready" || path.points.length === 0 },
    { label: t("virtualEndo.file.exportAll"), onClick: () => void exportPaths(true), testId: "ve-menu-export-all", disabled: phase !== "ready" || !paths.paths.some((p) => p.points.length > 0) },
    { label: t("virtualEndo.path.undo"), onClick: () => updatePath(undoPath), testId: "ve-menu-undo", disabled: path.undo.length === 0 },
    { label: t("virtualEndo.path.redo"), onClick: () => updatePath(redoPath), testId: "ve-menu-redo", disabled: path.redo.length === 0 },
    { label: t("virtualEndo.path.reverse"), onClick: () => updatePath(reversePoints), testId: "ve-menu-reverse", disabled: path.points.length < 2 },
    { label: deleteLabel, onClick: requestDelete, testId: "ve-menu-clear", disabled: intent === "none" },
    { label: t("virtualEndo.path.follow"), onClick: () => setFollow((v) => !v), testId: "ve-menu-follow", checked: follow },
  ];
  const viewMenu: MenuEntry[] = [
    { label: t("virtualEndo.menu.leftPanel"), onClick: toggleLeft, testId: "ve-menu-left-panel", checked: leftOpen },
    { label: t("virtualEndo.menu.rightPanel"), onClick: toggleRight, testId: "ve-menu-right-panel", checked: rightOpen },
    { label: t("virtualEndo.menu.maximizeEndo"), onClick: toggleMaximize, testId: "ve-menu-maximize", checked: maximized, disabled: phase !== "ready" },
    { label: t("virtualEndo.menu.crosshair"), onClick: () => setCrosshair((v) => !v), testId: "ve-menu-crosshair", checked: crosshair },
    { label: t("virtualEndo.menu.axes"), onClick: () => setAxes((v) => !v), testId: "ve-menu-axes", checked: axes },
    { label: t("virtualEndo.menu.resetView"), onClick: resetView, testId: "ve-menu-reset", disabled: phase !== "ready" },
  ];

  const fmt = (v: number) => v.toFixed(1);
  return (
    <div style={root} data-testid="ve-screen" data-phase={phase}>
      <div style={header}>
        <strong>{t("virtualEndo.title")}</strong>
        <span style={{ color: "#aab4be" }} data-testid="ve-series-title">
          {loaded?.title ?? ""}
        </span>
        {loaded?.tiltDeg != null && <span style={chip}>{t("virtualEndo.tilt", { deg: loaded.tiltDeg.toFixed(1) })}</span>}
      </div>
      <ManualSpacingBanner />
      <VirtualEndoMenuBar view={viewMenu} path={pathMenu} />
      <div style={bodyWrap}>
        <SidePanel side="left" open={leftOpen} onToggle={toggleLeft} title={t("virtualEndo.panel.sections")} openLabel={t("virtualEndo.panel.open")} closeLabel={t("virtualEndo.panel.close")}>
          <PathPanel state={paths} lengthOf={(p: PathItem) => curveOf(p.points).lengthMm} follow={follow} onFollow={setFollow} onCenter={setCenter} save={save} onMask={openMask} onImport={() => fileRef.current?.click()} onDismissNotice={() => setNotice(null)} onExport={() => void exportPaths(true)} notice={notice} ready={phase === "ready"} deleteLabel={deleteLabel} onRequestDelete={requestDelete} deleteAsk={deleteAsk} onDeleteAsk={setDeleteAsk} />
          <input
            ref={fileRef}
            type="file"
            accept=".json,application/json"
            style={{ display: "none" }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void importFile(f);
            }}
            data-testid="ve-paths-file"
          />
          <hr style={rule} />
          <label style={check}>
            <input type="checkbox" checked={crosshair} onChange={(e) => setCrosshair(e.target.checked)} data-testid="ve-crosshair-check" />
            {t("virtualEndo.menu.crosshair")}
          </label>
          <div>
            <div style={caption}>{t("virtualEndo.position")}</div>
            <div style={mono} data-testid="ve-position">
              {phase === "ready" ? `L ${fmt(center[0])}  P ${fmt(center[1])}  S ${fmt(center[2])} mm` : "—"}
            </div>
          </div>
          <div>
            <div style={caption}>W/L</div>
            <div style={mono} data-testid="ve-wl">
              {phase === "ready" ? `W ${Math.round(wl.width)} / L ${Math.round(wl.center)}` : "—"}
              {phase === "ready" && tone && (
                <>
                  {" "}
                  <ToneBadge kind={tone.kind} testId="ve-voi-tone" />
                </>
              )}
            </div>
          </div>
          <button style={btn} onClick={resetView} disabled={phase !== "ready"} data-testid="ve-reset-view">
            {t("virtualEndo.menu.resetView")}
          </button>
          <div style={hint}>{t("virtualEndo.sections.hint")}</div>
        </SidePanel>

        <div style={main}>
          {phase !== "ready" || !loaded ? (
            <div style={stateBox} data-testid={phase === "error" ? "ve-error" : "ve-loading"} role={phase === "error" ? "alert" : "status"}>
              {message}
            </div>
          ) : (
            <div style={grid} data-testid="ve-grid">
              {PANES.map((p) => (
                <div key={p.axis} style={{ ...slot, display: maximized ? "none" : "flex" }}>
                  <MprPane
                    axis={p.axis}
                    label={t(p.labelKey)}
                    vol={loaded.vol}
                    center={center}
                    wl={wl}
                    tone={tone}
                    scheme={loaded.scheme}
                    colors={PLANE_COLORS}
                    crosshair={crosshair}
                    resetKey={resetKey}
                    onCenter={setCenter}
                    onWl={onPaneWl}
                    path={panePath}
                    endo={paneEndo}
                  />
                </div>
              ))}
              <div style={maximized ? { ...slot, gridColumn: "1 / 3", gridRow: "1 / 3" } : slot}>
                <EndoPane volumeId={loaded.volumeId} scheme={loaded.scheme} wl={wl} axes={axes} maximized={maximized} onToggleMaximize={toggleMaximize} onView={onView} points={path.points} pathId={path.id} wallColor={wallColor} display={display} surfaceOpacity={surfacePct / 100} vol={loaded.vol} lumen={lumen} range={range} fovDeg={fovDeg} speedPct={speedPct} onController={setCtrl} />
              </div>
            </div>
          )}
        </div>

        <SidePanel side="right" open={rightOpen} onToggle={toggleRight} title={t("virtualEndo.panel.endo")} openLabel={t("virtualEndo.panel.open")} closeLabel={t("virtualEndo.panel.close")}>
          <label style={check}>
            <input type="checkbox" checked={axes} onChange={(e) => setAxes(e.target.checked)} data-testid="ve-axes-check" />
            {t("virtualEndo.menu.axes")}
          </label>
          <div style={field}>
            <span style={caption}>{t("virtualEndo.lumen.title")}</span>
            <select
              style={input}
              value={lumen?.kind ?? "air"}
              disabled={!lumen}
              onChange={(e) => lumen && setLumenUser({ ...lumen, kind: e.target.value as LumenKind })}
              aria-label={t("virtualEndo.lumen.title")}
              data-testid="ve-lumen-kind"
            >
              <option value="air">{t("virtualEndo.lumen.air")}</option>
              <option value="contrast">{t("virtualEndo.lumen.contrast")}</option>
            </select>
            <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
              <span style={caption}>{t("virtualEndo.lumen.threshold")}</span>
              <input
                type="number"
                style={{ ...input, width: 76 }}
                value={lumen?.threshold ?? ""}
                disabled={!lumen}
                step={10}
                onChange={(e) => lumen && Number.isFinite(e.target.valueAsNumber) && setLumenUser({ ...lumen, threshold: e.target.valueAsNumber })}
                aria-label={t("virtualEndo.lumen.threshold")}
                data-testid="ve-lumen-threshold"
              />
              <button style={btn} disabled={!lumenUser} onClick={() => setLumenUser(null)} title={t("virtualEndo.lumen.autoHint")} data-testid="ve-lumen-auto">
                {t("virtualEndo.lumen.auto")}
              </button>
            </div>
            <div style={hint} data-testid="ve-lumen-hint">
              {lumen ? t(lumenUser ? "virtualEndo.lumen.manual" : "virtualEndo.lumen.autoHint") : t("virtualEndo.lumen.none")}
            </div>
            <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
              <span style={caption}>{t("virtualEndo.display.title")}</span>
              <select style={{ ...input, flex: 1, minWidth: 0 }} value={display} onChange={(e) => setDisplay(e.target.value as EndoDisplay)} title={t("virtualEndo.display.hint")} aria-label={t("virtualEndo.display.title")} data-testid="ve-display">
                <option value="vr">{t("virtualEndo.display.vr")}</option>
                <option value="surface">{t("virtualEndo.display.surface")}</option>
              </select>
            </div>
            {display === "surface" && (
              <label style={field} title={t("virtualEndo.surfaceOpacity.hint")}>
                <span style={caption}>
                  {t("virtualEndo.surfaceOpacity")} {surfacePct}%
                </span>
                <input type="range" min={10} max={100} step={5} value={surfacePct} onChange={(e) => setSurfacePct(Number(e.target.value))} data-testid="ve-surface-opacity" />
              </label>
            )}
            <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
              <span style={caption} title={t("virtualEndo.wall.hint")}>
                {t("virtualEndo.wall.title")}
              </span>
              <select
                style={{ ...input, flex: 1, minWidth: 0 }}
                value={wallColor === null ? "gray" : (WALL_COLORS.find((c) => c.hex === wallColor)?.key ?? "custom")}
                onChange={(e) => setWallColor(e.target.value === "custom" ? (wallColor ?? "#c8a0ff") : (WALL_COLORS.find((c) => c.key === e.target.value)?.hex ?? null))}
                aria-label={t("virtualEndo.wall.title")}
                data-testid="ve-wall-color"
              >
                {WALL_COLORS.map((c) => (
                  <option key={c.key} value={c.key}>
                    {t(`virtualEndo.wall.${c.key}`)}
                  </option>
                ))}
                <option value="custom">{t("virtualEndo.wall.custom")}</option>
              </select>
              <input type="color" value={wallColor ?? "#ffffff"} onChange={(e) => setWallColor(e.target.value)} style={{ width: 26, height: 22, padding: 0, border: "1px solid #3a444e", background: "transparent" }} aria-label={t("virtualEndo.wall.custom")} data-testid="ve-wall-custom" />
            </div>
          </div>
          <label style={field}>
            <span style={caption}>
              {t("virtualEndo.fov")} {fovDeg}°
            </span>
            <input type="range" min={20} max={150} step={5} value={fovDeg} onChange={(e) => setFovDeg(Number(e.target.value))} data-testid="ve-fov" />
          </label>
          <label style={field}>
            <span style={caption}>
              {t("virtualEndo.speed")} {speedPct}%
            </span>
            <input type="range" min={10} max={400} step={10} value={speedPct} onChange={(e) => setSpeedPct(Number(e.target.value))} data-testid="ve-speed" />
          </label>
          <div>
            <div style={caption}>{t("virtualEndo.snap")}</div>
            <div style={{ display: "flex", gap: 4 }}>
              {(["AX", "COR", "SAG"] as const).map((k) => (
                <button key={k} style={btn} disabled={phase !== "ready" || !!ctrl} onClick={() => viewRef.current?.snapOrientation(k)} data-testid={`ve-snap-${k.toLowerCase()}`}>
                  {k}
                </button>
              ))}
            </div>
          </div>
          <button style={btn} onClick={() => setRecording(true)} disabled={!ctrl} title={ctrl ? undefined : t("virtualEndo.movie.needPath")} data-testid="ve-movie-open">
            {t("virtualEndo.movie.open")}
          </button>
          <button style={btn} onClick={toggleMaximize} disabled={phase !== "ready"} data-testid="ve-maximize-btn" aria-pressed={maximized}>
            {t(maximized ? "virtualEndo.endo.restore" : "virtualEndo.endo.maximize")}
          </button>
        </SidePanel>
      </div>
      {maskOpen && loaded && <MaskPathDialog loaded={loaded} onClose={() => setMaskOpen(false)} />}
      {recording && ctrl && pose && <RecordDialog ctrl={ctrl} speedPct={speedPct} lengthMm={pose.lengthMm} capture={async () => (await viewRef.current?.captureFrame({ maxLongSide: 2048 })) ?? null} onClose={() => setRecording(false)} />}
    </div>
  );
}

const root: React.CSSProperties = { position: "fixed", inset: 0, display: "flex", flexDirection: "column", background: "#000", color: "#e6eaee", fontFamily: "system-ui, sans-serif" };
const header: React.CSSProperties = { display: "flex", alignItems: "center", gap: 12, padding: "6px 12px", background: "#14181c", borderBottom: "1px solid #23292f", fontSize: 13 };
const chip: React.CSSProperties = { fontSize: 11, color: "#d9a441", border: "1px solid #5a4a1e", borderRadius: 10, padding: "1px 8px" };
const bodyWrap: React.CSSProperties = { flex: 1, minHeight: 0, display: "flex" };
const main: React.CSSProperties = { flex: 1, minWidth: 0, minHeight: 0, display: "flex" };
const grid: React.CSSProperties = { flex: 1, minWidth: 0, minHeight: 0, display: "grid", gridTemplateColumns: "1fr 1fr", gridTemplateRows: "1fr 1fr", gap: 2, padding: 2 };
const slot: React.CSSProperties = { minWidth: 0, minHeight: 0, display: "flex" };
const stateBox: React.CSSProperties = { flex: 1, display: "flex", alignItems: "center", justifyContent: "center", padding: 24, fontSize: 14, color: "#cfd6dd", textAlign: "center", whiteSpace: "pre-line" };
const check: React.CSSProperties = { display: "flex", alignItems: "center", gap: 6, cursor: "pointer" };
const caption: React.CSSProperties = { fontSize: 11, color: "#8b96a1", marginBottom: 2 };
const mono: React.CSSProperties = { fontVariantNumeric: "tabular-nums", fontSize: 12 };
const btn: React.CSSProperties = { background: "#1c2228", color: "#e6eaee", border: "1px solid #3a444e", borderRadius: 5, padding: "4px 10px", cursor: "pointer", fontSize: 12 };
const hint: React.CSSProperties = { fontSize: 11, color: "#8b96a1", lineHeight: 1.5 };
const rule: React.CSSProperties = { width: "100%", border: "none", borderTop: "1px solid #23292f", margin: 0 };
const input: React.CSSProperties = { background: "#1c2228", color: "#e6eaee", border: "1px solid #3a444e", borderRadius: 4, padding: "2px 6px", fontSize: 12 };
const field: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 2 };

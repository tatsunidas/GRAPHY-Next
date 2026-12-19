/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 手動内視鏡経路 編集オーバーレイ（`fw/3d-viewer-design.md` §15-#6）。旧 GRAPHY `EndoPathPicker`＋`EndoPathRenderer`。
 *
 * ビューポート上の SVG レイヤは**表示だけ**で、ポインタイベントは受けない（通常の 3D 表示と同じく、左ドラッグ＝回転・
 * ホイール＝ズーム・中ドラッグ＝パン・右ドラッグ＝W/L がそのまま vtk に届く）。経路の操作は、ビューポート要素（`host`）に
 * 付けるリスナで拾う:
 *   - **左ダブルクリック**: その位置へ経路点を追加（表面ピック `scene3d.pickPathPoint`＝構造の上 or 焦点面フォールバック）
 *   - **点の左ドラッグ**: 点を移動（捕捉段階で拾い、vtk へは渡さない＝回転しない）
 *   - **点の右ダブルクリック**／Delete: 点を削除
 * 編集はすべて Undo スタックに載る（追加/移動/削除で 1 コマンド）。
 * 「中心線化」で `Centerline3D`（中心線オブジェクト）へ確定 → 既存の ▶ 内視鏡 / CPR にそのまま乗る。
 *
 * 点は患者座標（mm）で持つ。「物体を回す」モードでは、描くときにボリュームの回転を掛け、拾った点は回転を戻して保存する
 * （`Viewer3DPointOverlay` と同じ）。カメラ・物体の変化のたびに点列を再投影する（`onStateChanged` 購読＋指紋の監視）。
 */
import { useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n/i18n";
import type { VtkVolumeView } from "../viewer/vtkVolumeView";
import {
  applyEndoPath,
  commitEndoPath,
  commitEndoPathAsCenterline,
  pickPathPoint,
} from "./scene3d";
import { getEndoPath, setEndoSelected, useEndoPath } from "./endoPathStore";
import { makeCameraProjector } from "./volumeCut";
import { makeUnprojector } from "./measure3d";
import { rigidInverse } from "./pointPick";
import { volumeTransformOf } from "./pickInView";

type V3 = [number, number, number];
const HIT_PX = 8;
/** 右ダブルクリックと見なす、2 回の押下の間隔（ms）と位置のずれ（px）。 */
const DBL_MS = 400;
const DBL_PX = 6;

export function Viewer3DEndoPathOverlay({
  view,
  active,
  host,
  onExit,
}: {
  view: VtkVolumeView;
  active: boolean;
  /** ビューポート要素（vtk のインタラクタが付いている要素）。操作はここで拾う。 */
  host: HTMLElement | null;
  onExit: () => void;
}) {
  const { t } = useI18n();
  const { points, selected } = useEndoPath();
  const svgRef = useRef<SVGSVGElement>(null);
  const [, setVersion] = useState(0);
  const bump = () => setVersion((v) => v + 1);
  const [status, setStatus] = useState("");
  // リスナは host ごとに 1 回だけ付けるので、最新の値は ref から読む。
  const latest = useRef({ active, selected, t });
  latest.current = { active, selected, t };

  useEffect(() => {
    bump();
    const un = view.onStateChanged(bump);
    let ro: ResizeObserver | null = null;
    if (svgRef.current && typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(bump);
      ro.observe(svgRef.current);
    }
    // 「物体を回す」の回転はカメラの変更通知を出さないので、カメラとボリュームの変換の指紋を見て、変わったときだけ再投影する。
    let raf = 0;
    let last = "";
    const fingerprint = (): string => {
      try {
        const parts = view.getSceneParts();
        const cam = parts.renderer.getActiveCamera();
        const f = volumeTransformOf(view);
        const o = ([[0, 0, 0], [100, 0, 0], [0, 100, 0]] as V3[]).flatMap((p) => f(p));
        return [...cam.getPosition(), ...cam.getFocalPoint(), ...cam.getViewUp(), cam.getParallelScale(), ...o].map((x: number) => x.toFixed(3)).join(",");
      } catch {
        return "";
      }
    };
    const tick = () => {
      const fp = fingerprint();
      if (fp !== last) {
        last = fp;
        bump();
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      un();
      ro?.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [view]);

  useEffect(() => {
    if (!active) setStatus("");
  }, [active]);

  const rect = svgRef.current?.getBoundingClientRect();
  const parts = view.getSceneParts();
  const forward = volumeTransformOf(view);
  const project = rect ? makeCameraProjector(parts.renderer, rect.width, rect.height) : null;

  const projected = points.map((p) => project?.(forward(p)) ?? null);

  const deleteAt = (i: number) => {
    const before = getEndoPath().map((p) => [...p] as V3);
    if (i < 0 || i >= before.length) return;
    const after = before.filter((_, k) => k !== i);
    commitEndoPath(before, after, latest.current.t("endoPath.delete"));
    setEndoSelected(null);
  };

  // 経路の操作（host 上の左ダブルクリック・点の左ドラッグ・点の右ダブルクリック）。それ以外は何もせず vtk に任せる。
  useEffect(() => {
    if (!host || !active) return;
    type Geom = { rect: DOMRect; renderer: ReturnType<VtkVolumeView["getSceneParts"]>["renderer"]; forward: ReturnType<typeof volumeTransformOf> };
    const geom = (): Geom | null => {
      const svg = svgRef.current;
      if (!svg) return null;
      return { rect: svg.getBoundingClientRect(), renderer: view.getSceneParts().renderer, forward: volumeTransformOf(view) };
    };
    /** 点（患者座標）の、画面上の位置に近い点の番号。 */
    const markerAt = (g: Geom, clientX: number, clientY: number): number => {
      const proj = makeCameraProjector(g.renderer, g.rect.width, g.rect.height);
      if (!proj) return -1;
      const cx = clientX - g.rect.left;
      const cy = clientY - g.rect.top;
      const pts = getEndoPath();
      for (let i = 0; i < pts.length; i++) {
        const p = proj(g.forward(pts[i]));
        if (p && Math.hypot(p[0] - cx, p[1] - cy) <= HIT_PX) return i;
      }
      return -1;
    };
    /** 画面の位置から拾った点を、患者座標で返す。 */
    const pickAt = (g: Geom, clientX: number, clientY: number): V3 | null => {
      const ray = makeUnprojector(g.renderer, g.rect.width, g.rect.height)?.(clientX - g.rect.left, clientY - g.rect.top);
      if (!ray) return null;
      return rigidInverse(g.forward)(pickPathPoint(ray));
    };
    /**
     * 押下を vtk に渡さなかったので、対になる離上も vtk に渡さない（渡すと、押されていないボタンの離上になる）。
     * window の捕捉段階で 1 回だけ受ける。離上が host の外で起きたときは、止めずに通す（次の正規の離上を巻き込まない）。
     */
    const onceUp = (pointerId: number, then?: () => void) => {
      const h = (u: Event) => {
        if ((u as PointerEvent).pointerId !== pointerId) return;
        window.removeEventListener("pointerup", h, true);
        window.removeEventListener("pointercancel", h, true);
        if (u.target instanceof Node && host.contains(u.target)) u.stopPropagation();
        then?.();
      };
      window.addEventListener("pointerup", h, true);
      window.addEventListener("pointercancel", h, true);
    };

    let rightDown: { at: number; x: number; y: number; index: number } | null = null;

    const onDblClick = (e: MouseEvent) => {
      if (!latest.current.active || e.button !== 0) return;
      const g = geom();
      if (!g || markerAt(g, e.clientX, e.clientY) >= 0) return; // 点の上では足さない
      const p = pickAt(g, e.clientX, e.clientY);
      if (!p) return;
      const before = getEndoPath().map((q) => [...q] as V3);
      commitEndoPath(before, [...before, p], latest.current.t("endoPath.add"));
      setEndoSelected(before.length); // 追加点を選択
    };

    const onDownCapture = (e: PointerEvent) => {
      if (!latest.current.active) return;
      const g = geom();
      if (!g) return;
      const hit = markerAt(g, e.clientX, e.clientY);
      if (hit < 0) {
        rightDown = null;
        return;
      }
      if (e.button === 0) {
        e.preventDefault();
        e.stopPropagation();
        setEndoSelected(hit);
        const before = getEndoPath().map((q) => [...q] as V3);
        let moved = false;
        const onMove = (m: PointerEvent) => {
          if (m.pointerId !== e.pointerId) return;
          const p = pickAt(g, m.clientX, m.clientY);
          if (!p) return;
          moved = true;
          const cur = getEndoPath().map((q) => [...q] as V3);
          if (hit < cur.length) {
            cur[hit] = p;
            applyEndoPath(cur); // ライブ反映（記録なし）
          }
        };
        window.addEventListener("pointermove", onMove);
        onceUp(e.pointerId, () => {
          window.removeEventListener("pointermove", onMove);
          if (moved) commitEndoPath(before, getEndoPath(), latest.current.t("endoPath.move")); // 動いたときだけ 1 コマンドで確定
        });
      } else if (e.button === 2) {
        const now = e.timeStamp || Date.now();
        if (rightDown && rightDown.index === hit && now - rightDown.at <= DBL_MS && Math.hypot(e.clientX - rightDown.x, e.clientY - rightDown.y) <= DBL_PX) {
          e.preventDefault();
          e.stopPropagation(); // 2 回目だけ vtk に渡さない（1 回目は W/L のために通してある）
          onceUp(e.pointerId);
          rightDown = null;
          deleteAt(hit);
        } else {
          rightDown = { at: now, x: e.clientX, y: e.clientY, index: hit };
        }
      }
    };

    host.addEventListener("dblclick", onDblClick);
    host.addEventListener("pointerdown", onDownCapture, true);
    return () => {
      host.removeEventListener("dblclick", onDblClick);
      host.removeEventListener("pointerdown", onDownCapture, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host, active, view]);

  // Delete/Backspace で選択点を削除。
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      const tgt = e.target as HTMLElement | null;
      if (tgt && /^(INPUT|TEXTAREA|SELECT)$/.test(tgt.tagName)) return;
      if ((e.key === "Delete" || e.key === "Backspace") && selected != null) {
        e.preventDefault();
        deleteAt(selected);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, selected]);

  const onMakeCenterline = () => {
    const id = commitEndoPathAsCenterline();
    if (!id) {
      setStatus(t("endoPath.needTwo"));
      return;
    }
    // 確定したら編集経路をクリアしてモードを抜ける（中心線オブジェクトが残る）。
    commitEndoPath(getEndoPath(), [], t("endoPath.clear"));
    setStatus(t("endoPath.made"));
    onExit();
  };

  const onClear = () => {
    const before = getEndoPath().map((p) => [...p] as V3);
    if (!before.length) return;
    commitEndoPath(before, [], t("endoPath.clear"));
    setEndoSelected(null);
  };

  const pathD =
    projected.length && projected.every(Boolean)
      ? projected.map((p, i) => `${i === 0 ? "M" : "L"}${p![0].toFixed(1)} ${p![1].toFixed(1)}`).join(" ")
      : "";

  return (
    <div style={root}>
      <svg ref={svgRef} style={svgEl}>
        {pathD && <path d={pathD} fill="none" stroke="#39d0ff" strokeWidth={1.5} />}
        {projected.map((p, i) =>
          p ? (
            <circle
              key={i}
              data-testid="endopath-marker"
              data-index={i}
              cx={p[0]}
              cy={p[1]}
              r={i === selected ? 6 : 4}
              fill={i === selected ? "#ffd24a" : "#39d0ff"}
              stroke="#0b2230"
              strokeWidth={1}
            />
          ) : null,
        )}
      </svg>

      {active && (
        <div style={bar} data-testid="endopath-bar">
          <span style={barTitle}>{t("endoPath.title")}</span>
          <span style={barCount} data-testid="endopath-count" data-n={points.length}>{t("endoPath.count", { n: String(points.length) })}</span>
          <button style={points.length >= 2 ? primaryBtn : btnDisabled} disabled={points.length < 2} onClick={onMakeCenterline}>
            {t("endoPath.makeCenterline")}
          </button>
          <button style={btn} disabled={!points.length} onClick={onClear}>
            {t("endoPath.clearBtn")}
          </button>
          <button style={btn} onClick={onExit}>
            {t("endoPath.done")}
          </button>
        </div>
      )}

      {active && <div style={hint}>{status || t("endoPath.hint")}</div>}
    </div>
  );
}

// ── styles ────────────────────────────────────────────────────
const root: React.CSSProperties = { position: "absolute", inset: 0, zIndex: 18, pointerEvents: "none" };
const svgEl: React.CSSProperties = {
  position: "absolute",
  inset: 0,
  width: "100%",
  height: "100%",
  pointerEvents: "none",
};
const bar: React.CSSProperties = {
  position: "absolute",
  top: 10,
  left: "50%",
  transform: "translateX(-50%)",
  display: "flex",
  alignItems: "center",
  gap: 8,
  padding: "6px 10px",
  background: "rgba(20,24,28,0.92)",
  border: "1px solid #2c343b",
  borderRadius: 8,
  pointerEvents: "auto",
  fontSize: 12,
  color: "#e6eaee",
};
const barTitle: React.CSSProperties = { fontWeight: 600 };
const barCount: React.CSSProperties = { color: "#9aa6b2", fontVariantNumeric: "tabular-nums" };
const btn: React.CSSProperties = {
  padding: "4px 10px",
  background: "#1b2126",
  color: "#e6eaee",
  border: "1px solid #2c343b",
  borderRadius: 5,
  cursor: "pointer",
  fontSize: 11,
};
const btnDisabled: React.CSSProperties = { ...btn, color: "#5a646e", cursor: "default", opacity: 0.6 };
const primaryBtn: React.CSSProperties = { ...btn, background: "#0b5cad", color: "#fff", border: "1px solid #0b5cad", fontWeight: 600 };
const hint: React.CSSProperties = {
  position: "absolute",
  bottom: 10,
  left: "50%",
  transform: "translateX(-50%)",
  padding: "5px 10px",
  background: "rgba(20,24,28,0.88)",
  border: "1px solid #2c343b",
  borderRadius: 6,
  fontSize: 11,
  color: "#c7d0d8",
  maxWidth: "80%",
  textAlign: "center",
  pointerEvents: "none",
};

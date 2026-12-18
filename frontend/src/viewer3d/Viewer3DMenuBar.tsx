/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 3D Viewer ウィンドウのメニューバー（表示・設定・ウィンドウ）:
 *  - 表示: 平滑化（VR）… / Representation State ▸ 状態を指定して反映… / 回転モード
 *  - 設定: Cinematic レンダリング設定… / VR プリセットで陰影も切り替える（チェック）
 */
import { useEffect, useState } from "react";
import { useI18n } from "../i18n/i18n";
import { useWindowMenu } from "../window/windowMenuItems";

export function Viewer3DMenuBar({
  onOpenCinematic,
  onOpenSmoothing,
  onOpenReprState,
  presetShading,
  onTogglePresetShading,
  rotateMode,
  onSetRotate,
}: {
  onOpenCinematic: () => void;
  onOpenSmoothing: () => void;
  onOpenReprState: () => void;
  presetShading: boolean;
  onTogglePresetShading: () => void;
  rotateMode: "camera" | "actor";
  onSetRotate: (mode: "camera" | "actor") => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [winOpen, setWinOpen] = useState(false);
  const [settingsOpen, setSetOpen] = useState(false);
  const [subOpen, setSubOpen] = useState<"repr" | "rotate" | null>(null);
  const windowItems = useWindowMenu(t);

  useEffect(() => {
    if (!open && !winOpen && !settingsOpen) return;
    const close = () => {
      setOpen(false);
      setWinOpen(false);
      setSetOpen(false);
      setSubOpen(null);
    };
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [open, winOpen, settingsOpen]);

  const run = (fn: () => void) => {
    setOpen(false);
    setWinOpen(false);
    setSetOpen(false);
    setSubOpen(null);
    fn();
  };

  return (
    <div style={bar}>
      <div style={{ position: "relative" }}>
        <button
          style={{ ...menuBtn, background: open ? "#1f2937" : "transparent" }}
          onClick={(e) => {
            e.stopPropagation();
            setWinOpen(false);
            setSetOpen(false);
            setOpen((v) => !v);
          }}
        >
          {t("viewer3d.menu.view")}
        </button>
        {open && (
          <div style={dropdown} onClick={(e) => e.stopPropagation()}>
            <button style={item} onClick={() => run(onOpenSmoothing)} data-testid="viewer3d-menu-smoothing">
              {t("viewer3d.menu.smoothing")}
            </button>
            <div
              style={{ position: "relative" }}
              onMouseEnter={() => setSubOpen("repr")}
              onMouseLeave={() => setSubOpen(null)}
            >
              <button style={{ ...item, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span>{t("viewer3d.menu.reprState")}</span>
                <span style={{ marginLeft: 12, color: "#8a97a4" }}>▸</span>
              </button>
              {subOpen === "repr" && (
                <div style={{ ...dropdown, top: -4, left: "100%" }}>
                  <button style={item} onClick={() => run(onOpenReprState)}>
                    {t("viewer3d.menu.reprStateEdit")}
                  </button>
                </div>
              )}
            </div>
            <div
              style={{ position: "relative" }}
              onMouseEnter={() => setSubOpen("rotate")}
              onMouseLeave={() => setSubOpen(null)}
            >
              <button style={{ ...item, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span>{t("viewer3d.menu.rotate")}</span>
                <span style={{ marginLeft: 12, color: "#8a97a4" }}>▸</span>
              </button>
              {subOpen === "rotate" && (
                <div style={{ ...dropdown, top: -4, left: "100%" }}>
                  {(["actor", "camera"] as const).map((m) => (
                    <button key={m} style={item} onClick={() => run(() => onSetRotate(m))}>
                      {rotateMode === m ? "● " : "　"}
                      {t(`viewer3d.menu.rotate.${m}`)}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
      <div style={{ position: "relative" }}>
        <button
          data-testid="viewer3d-menu-settings"
          style={{ ...menuBtn, background: settingsOpen ? "#1f2937" : "transparent" }}
          onClick={(e) => {
            e.stopPropagation();
            setOpen(false);
            setWinOpen(false);
            setSubOpen(null);
            setSetOpen((v) => !v);
          }}
        >
          {t("viewer3d.menu.settings")}
        </button>
        {settingsOpen && (
          <div style={dropdown} onClick={(e) => e.stopPropagation()}>
            <button style={item} onClick={() => run(onOpenCinematic)} data-testid="viewer3d-menu-cinematic">
              {t("viewer3d.menu.cinematic")}
            </button>
            <button
              style={item}
              role="menuitemcheckbox"
              aria-checked={presetShading}
              onClick={() => run(onTogglePresetShading)}
              data-testid="viewer3d-menu-preset-shading"
            >
              {presetShading ? "✓ " : "　"}
              {t("viewer3d.menu.presetShading")}
            </button>
          </div>
        )}
      </div>
      {windowItems && (
        <div style={{ position: "relative" }}>
          <button
            data-testid="viewer3d-menu-window"
            style={{ ...menuBtn, background: winOpen ? "#1f2937" : "transparent" }}
            onClick={(e) => {
              e.stopPropagation();
              setOpen(false);
              setSetOpen(false);
              setSubOpen(null);
              setWinOpen((v) => !v);
            }}
          >
            {t("main.menu.window")}
          </button>
          {winOpen && (
            <div style={dropdown} onClick={(e) => e.stopPropagation()}>
              {windowItems.map((it) => (
                <button
                  key={it.testId}
                  data-testid={it.testId}
                  disabled={it.disabled}
                  style={it.disabled ? { ...item, color: "#5d6a76", cursor: "default" } : item}
                  onClick={() => run(it.onClick)}
                >
                  {it.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const bar: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  background: "#0d1013",
  borderBottom: "1px solid #23292f",
  padding: "2px 6px",
};
const menuBtn: React.CSSProperties = {
  border: "none",
  borderRadius: 5,
  padding: "3px 12px",
  cursor: "pointer",
  fontSize: 13,
  color: "#e6eaee",
};
const dropdown: React.CSSProperties = {
  position: "absolute",
  top: "100%",
  left: 0,
  minWidth: 220,
  background: "#14181c",
  border: "1px solid #2c343b",
  borderRadius: 6,
  padding: 4,
  zIndex: 1100,
  boxShadow: "0 6px 20px rgba(0,0,0,0.5)",
};
const item: React.CSSProperties = {
  display: "block",
  width: "100%",
  textAlign: "left",
  background: "transparent",
  color: "#e6eaee",
  border: "none",
  borderRadius: 4,
  padding: "6px 10px",
  cursor: "pointer",
  fontSize: 13,
  whiteSpace: "nowrap",
};

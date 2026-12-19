/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 仮想内視鏡ウィンドウのメニューバー（表示・経路・ウィンドウ）。 */
import { useEffect, useState } from "react";
import { useI18n } from "../i18n/i18n";
import { useWindowMenu } from "../window/windowMenuItems";

type MenuId = "view" | "path" | "window";

export interface MenuEntry {
  label: string;
  onClick: () => void;
  testId: string;
  /** チェックつきの項目（undefined は普通の項目）。 */
  checked?: boolean;
  disabled?: boolean;
}

export function VirtualEndoMenuBar({ view, path }: { view: MenuEntry[]; path: MenuEntry[] }) {
  const { t } = useI18n();
  const [open, setOpen] = useState<MenuId | null>(null);
  const windowItems = useWindowMenu(t);

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(null);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [open]);

  const run = (fn: () => void) => {
    setOpen(null);
    fn();
  };
  const menu = (id: MenuId, label: string, entries: MenuEntry[]) => (
    <div style={{ position: "relative" }}>
      <button
        style={{ ...menuBtn, background: open === id ? "#1f2937" : "transparent" }}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => (v === id ? null : id));
        }}
        data-testid={`ve-menu-${id}`}
      >
        {label}
      </button>
      {open === id && (
        <div style={dropdown} onClick={(e) => e.stopPropagation()}>
          {entries.map((it) => (
            <button
              key={it.testId}
              data-testid={it.testId}
              disabled={it.disabled}
              role={it.checked === undefined ? "menuitem" : "menuitemcheckbox"}
              aria-checked={it.checked}
              style={it.disabled ? { ...item, color: "#5d6a76", cursor: "default" } : item}
              onClick={() => run(it.onClick)}
            >
              {it.checked === undefined ? "" : it.checked ? "✓ " : "　"}
              {it.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );

  return (
    <div style={bar}>
      {menu("view", t("viewer3d.menu.view"), view)}
      {menu("path", t("virtualEndo.menu.path"), path)}
      {windowItems && menu("window", t("main.menu.window"), windowItems)}
    </div>
  );
}

const bar: React.CSSProperties = { display: "flex", alignItems: "center", background: "#0d1013", borderBottom: "1px solid #23292f", padding: "2px 6px" };
const menuBtn: React.CSSProperties = { border: "none", borderRadius: 5, padding: "3px 12px", cursor: "pointer", fontSize: 13, color: "#e6eaee" };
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

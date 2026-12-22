/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 仮想内視鏡ウィンドウの左パネルの「経路」。経路の一覧（表示・色・名前・複製・削除）と、選択中の経路の点の一覧。
 * 点のある経路の削除は、対象と点数を示して確かめる（既定は取り消し）。
 * 点の一覧は複数選べる（Ctrl/⌘＋クリック・Shift＋クリック）。一覧の下の削除は、選んだ点だけ／全部選んでいれば経路ごと／選択なしなら確かめてから全部の点。
 */
import { useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n/i18n";
import type { Vec3 } from "../viewer/reslice";
import {
  activePath,
  addPath,
  clearPoints,
  deleteIntent,
  duplicatePath,
  redoPath,
  removePath,
  removePoint,
  renamePath,
  reversePoints,
  selectAllPoints,
  selectPoint,
  selectRange,
  setActivePath,
  setPathColor,
  setPathVisible,
  togglePoint,
  undoPath,
  updatePath,
  updatePaths,
  type PathItem,
  type PathsState,
} from "./pathStore";
import type { PathAutosave } from "./pathAutosave";

export interface PathPanelProps {
  state: PathsState;
  /** 経路ごとの長さ（mm）。2 点未満は 0。 */
  lengthOf: (p: PathItem) => number;
  follow: boolean;
  onFollow: (v: boolean) => void;
  /** 点を選んだとき、3 面をその点へ移す。 */
  onCenter: (p: Vec3) => void;
  save: PathAutosave;
  onMask: () => void;
  onImport: () => void;
  onExport: () => void;
  /** ファイルの読み込み・書き出しの結果（無ければ null）。 */
  notice: { ok: boolean; text: string } | null;
  onDismissNotice: () => void;
  ready: boolean;
  /** 一覧の下の削除ボタンの表示（選択で変わる）。 */
  deleteLabel: string;
  /** 削除ボタンが押された（選んだ点だけならすぐ消え、それ以外は deleteAsk が立つ）。 */
  onRequestDelete: () => void;
  /** 確かめている削除（path＝選択中の経路ごと、all＝選択中の経路の全部の点）。 */
  deleteAsk: "path" | "all" | null;
  onDeleteAsk: (v: "path" | "all" | null) => void;
}

const fmt = (v: number) => v.toFixed(1);

export function PathPanel({ state, lengthOf, follow, onFollow, onCenter, save, onMask, onImport, onExport, notice, onDismissNotice, ready, deleteLabel, onRequestDelete, deleteAsk, onDeleteAsk }: PathPanelProps) {
  const { t } = useI18n();
  const active = activePath(state);
  const nameOf = (p: PathItem) => p.name || t("virtualEndo.paths.defaultName", { n: p.seq });
  const [renaming, setRenaming] = useState<{ id: string; text: string } | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmItem = deleteAsk === "path" ? active : (state.paths.find((p) => p.id === confirmId) ?? null);
  const clearCancelRef = useRef<HTMLButtonElement>(null);
  const askClear = deleteAsk === "all" && active.points.length > 0;
  useEffect(() => {
    if (confirmItem) cancelRef.current?.focus();
  }, [confirmItem]);
  useEffect(() => {
    if (askClear) clearCancelRef.current?.focus();
  }, [askClear]);
  // 確かめている間に選択中の経路が替わったら、確認を取り下げる（別の経路を消さない）。
  const activeId = active.id;
  const askedFor = useRef(activeId);
  useEffect(() => {
    if (deleteAsk === null) askedFor.current = activeId;
    else if (askedFor.current !== activeId) onDeleteAsk(null);
  }, [deleteAsk, activeId, onDeleteAsk]);
  const closeConfirm = () => {
    setConfirmId(null);
    if (deleteAsk === "path") onDeleteAsk(null);
  };

  const commitRename = () => {
    if (renaming) updatePaths((s) => renamePath(s, renaming.id, renaming.text));
    setRenaming(null);
  };
  const askDelete = (p: PathItem) => {
    if (p.points.length === 0) updatePaths((s) => removePath(s, p.id));
    else setConfirmId(p.id);
  };

  return (
    <>
      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <span style={{ ...caption, flex: 1, marginBottom: 0 }} data-testid="ve-paths-count" data-n={state.paths.length}>
          {t("virtualEndo.paths.title", { n: state.paths.length })}
        </span>
        <button style={btn} onClick={() => updatePaths((s) => addPath(s))} data-testid="ve-paths-add">
          {t("virtualEndo.paths.add")}
        </button>
      </div>
      <div style={list} data-testid="ve-paths-list">
        {state.paths.map((p, i) => {
          const isActive = p.id === active.id;
          const len = lengthOf(p);
          return (
            <div
              key={p.id}
              style={isActive ? { ...row, background: "#26323d" } : row}
              onClick={() => updatePaths((s) => setActivePath(s, p.id))}
              data-testid={`ve-paths-row-${i}`}
              data-id={p.id}
              data-active={isActive ? "1" : "0"}
              data-visible={p.visible ? "1" : "0"}
              data-color={p.color}
              data-n={p.points.length}
              aria-selected={isActive}
            >
              <input
                type="checkbox"
                checked={p.visible}
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => updatePaths((s) => setPathVisible(s, p.id, e.target.checked))}
                title={t("virtualEndo.paths.visible")}
                aria-label={`${nameOf(p)}: ${t("virtualEndo.paths.visible")}`}
                data-testid={`ve-paths-visible-${i}`}
              />
              <input
                type="color"
                value={p.color}
                style={swatch}
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => updatePaths((s) => setPathColor(s, p.id, e.target.value))}
                title={t("virtualEndo.paths.color")}
                aria-label={`${nameOf(p)}: ${t("virtualEndo.paths.color")}`}
                data-testid={`ve-paths-color-${i}`}
              />
              {renaming?.id === p.id ? (
                <input
                  autoFocus
                  style={nameInput}
                  value={renaming.text}
                  maxLength={40}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => setRenaming({ id: p.id, text: e.target.value })}
                  onBlur={commitRename}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") commitRename();
                    else if (e.key === "Escape") setRenaming(null);
                    e.stopPropagation();
                  }}
                  aria-label={t("virtualEndo.paths.rename")}
                  data-testid={`ve-paths-name-input-${i}`}
                />
              ) : (
                <span
                  style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: isActive ? 600 : 400 }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    setRenaming({ id: p.id, text: p.name });
                  }}
                  data-testid={`ve-paths-name-${i}`}
                >
                  {nameOf(p)}
                </span>
              )}
              <span style={meta}>{len > 0 ? t("virtualEndo.paths.meta", { n: p.points.length, mm: len.toFixed(1) }) : t("virtualEndo.paths.metaShort", { n: p.points.length })}</span>
              <RowBtn label={t("virtualEndo.paths.rename")} testId={`ve-paths-rename-${i}`} onClick={() => setRenaming({ id: p.id, text: p.name })}>
                ✎
              </RowBtn>
              <RowBtn label={t("virtualEndo.paths.duplicate")} testId={`ve-paths-dup-${i}`} onClick={() => updatePaths((s) => duplicatePath(s, p.id))}>
                ⧉
              </RowBtn>
              <RowBtn label={t("virtualEndo.paths.delete")} testId={`ve-paths-del-${i}`} onClick={() => askDelete(p)}>
                ✕
              </RowBtn>
            </div>
          );
        })}
      </div>
      {confirmItem && (
        <div style={confirmBox} role="alertdialog" aria-label={t("virtualEndo.paths.delete")} data-testid="ve-paths-confirm">
          <div>{t("virtualEndo.paths.confirmDelete", { name: nameOf(confirmItem), n: confirmItem.points.length })}</div>
          <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}>
            <button ref={cancelRef} style={btn} onClick={closeConfirm} data-testid="ve-paths-confirm-cancel">
              {t("virtualEndo.paths.cancel")}
            </button>
            <button
              style={{ ...btn, borderColor: "#a04444", color: "#f0b4b4" }}
              onClick={() => {
                updatePaths((s) => removePath(s, confirmItem.id));
                closeConfirm();
              }}
              data-testid="ve-paths-confirm-ok"
            >
              {t("virtualEndo.paths.deleteOk")}
            </button>
          </div>
        </div>
      )}
      <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
        <button style={btn} onClick={onMask} disabled={!ready} title={t("virtualEndo.mask.hint")} data-testid="ve-paths-mask">
          {t("virtualEndo.mask.open")}
        </button>
        <button style={btn} onClick={onImport} disabled={!ready} data-testid="ve-paths-import">
          {t("virtualEndo.file.import")}
        </button>
        <button style={btn} onClick={onExport} disabled={!ready || !state.paths.some((p) => p.points.length > 0)} data-testid="ve-paths-export">
          {t("virtualEndo.file.export")}
        </button>
      </div>
      {notice && (
        <div style={notice.ok ? hint : warn} role={notice.ok ? "status" : "alert"} data-testid="ve-paths-notice" data-ok={notice.ok ? "1" : "0"}>
          {notice.text}
          <button style={{ ...rowBtn, float: "right" }} onClick={onDismissNotice} title={t("virtualEndo.file.dismiss")} aria-label={t("virtualEndo.file.dismiss")} data-testid="ve-paths-notice-close">
            ✕
          </button>
        </div>
      )}
      <div style={save.status === "conflict" || save.status === "error" || save.status === "unreadable" ? warn : hint} data-testid="ve-paths-save" data-status={save.status} role={save.status === "conflict" || save.status === "error" || save.status === "unreadable" ? "alert" : "status"}>
        {t(`virtualEndo.save.${save.status}`, { detail: save.detail })}
        {(save.status === "conflict" || save.status === "unreadable") && (
          <div style={{ display: "flex", gap: 4, marginTop: 4, flexWrap: "wrap" }}>
            {save.status === "conflict" && (
              <button style={btn} onClick={save.reload} data-testid="ve-paths-save-reload">
                {t("virtualEndo.save.reload")}
              </button>
            )}
            <button style={btn} onClick={save.overwrite} data-testid="ve-paths-save-overwrite">
              {t("virtualEndo.save.overwrite")}
            </button>
          </div>
        )}
        {save.status === "error" && (
          <div style={{ marginTop: 4 }}>
            <button style={btn} onClick={save.retry} data-testid="ve-paths-save-retry">
              {t("virtualEndo.save.retry")}
            </button>
          </div>
        )}
      </div>

      <hr style={rule} />
      <div>
        <div style={caption} data-testid="ve-path-count" data-n={active.points.length}>
          {t("virtualEndo.paths.pointsOf", { name: nameOf(active), n: active.points.length })}
        </div>
        {active.points.length === 0 ? (
          <div style={hint} data-testid="ve-path-empty">
            {t("virtualEndo.path.empty")}
          </div>
        ) : (
          <div style={list} data-testid="ve-path-list">
            {active.points.map((p, i) => (
              <div
                key={i}
                style={active.selected.includes(i) ? { ...pointRow, background: "#26323d" } : pointRow}
                onClick={(e) => {
                  if (e.ctrlKey || e.metaKey) updatePath((s) => togglePoint(s, i));
                  else if (e.shiftKey) updatePath((s) => selectRange(s, i));
                  else {
                    updatePath((s) => selectPoint(s, i));
                    onCenter([p[0], p[1], p[2]]);
                  }
                }}
                data-testid={`ve-path-row-${i}`}
                data-pos={p.map((c) => c.toFixed(3)).join(",")}
                aria-selected={active.selected.includes(i)}
              >
                <span style={{ width: 22, color: active.color }}>{i + 1}</span>
                <span style={{ flex: 1, fontVariantNumeric: "tabular-nums" }}>
                  {fmt(p[0])}, {fmt(p[1])}, {fmt(p[2])}
                </span>
                <RowBtn label={t("virtualEndo.path.delete")} testId={`ve-path-del-${i}`} onClick={() => updatePath((s) => removePoint(s, i))}>
                  ✕
                </RowBtn>
              </div>
            ))}
          </div>
        )}
      </div>
      <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
        <button style={btn} onClick={() => updatePath(undoPath)} disabled={active.undo.length === 0} data-testid="ve-path-undo">
          {t("virtualEndo.path.undo")}
        </button>
        <button style={btn} onClick={() => updatePath(redoPath)} disabled={active.redo.length === 0} data-testid="ve-path-redo">
          {t("virtualEndo.path.redo")}
        </button>
        <button style={btn} onClick={() => updatePath(reversePoints)} disabled={active.points.length < 2} data-testid="ve-path-reverse">
          {t("virtualEndo.path.reverse")}
        </button>
        <button style={btn} onClick={() => updatePath(selectAllPoints)} disabled={active.points.length === 0} data-testid="ve-path-select-all">
          {t("virtualEndo.path.selectAll")}
        </button>
        <button style={btn} onClick={onRequestDelete} disabled={active.points.length === 0} data-testid="ve-path-clear" data-intent={deleteIntent(active)}>
          {deleteLabel}
        </button>
      </div>
      {askClear && (
        <div style={confirmBox} role="alertdialog" aria-label={t("virtualEndo.path.clearAll")} data-testid="ve-path-clear-confirm">
          <div>{t("virtualEndo.path.confirmClear", { name: nameOf(active), n: active.points.length })}</div>
          <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}>
            <button ref={clearCancelRef} style={btn} onClick={() => onDeleteAsk(null)} data-testid="ve-path-clear-cancel">
              {t("virtualEndo.paths.cancel")}
            </button>
            <button
              style={{ ...btn, borderColor: "#a04444", color: "#f0b4b4" }}
              onClick={() => {
                updatePath(clearPoints);
                onDeleteAsk(null);
              }}
              data-testid="ve-path-clear-ok"
            >
              {t("virtualEndo.path.clearOk")}
            </button>
          </div>
        </div>
      )}
      <label style={check}>
        <input type="checkbox" checked={follow} onChange={(e) => onFollow(e.target.checked)} data-testid="ve-follow-check" />
        {t("virtualEndo.path.follow")}
      </label>
      <div style={hint}>{t("virtualEndo.path.hint")}</div>
    </>
  );
}

function RowBtn({ label, testId, onClick, children }: { label: string; testId: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      style={rowBtn}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      title={label}
      aria-label={label}
      data-testid={testId}
    >
      {children}
    </button>
  );
}

const caption: React.CSSProperties = { fontSize: 11, color: "#8b96a1", marginBottom: 2 };
const btn: React.CSSProperties = { background: "#1c2228", color: "#e6eaee", border: "1px solid #3a444e", borderRadius: 5, padding: "4px 10px", cursor: "pointer", fontSize: 12 };
const hint: React.CSSProperties = { fontSize: 11, color: "#8b96a1", lineHeight: 1.5 };
const warn: React.CSSProperties = { fontSize: 11, color: "#e3c27a", lineHeight: 1.5, border: "1px solid #5a4a1e", borderRadius: 4, padding: 6, whiteSpace: "pre-line" };
const list: React.CSSProperties = { maxHeight: 200, overflowY: "auto", border: "1px solid #23292f", borderRadius: 4 };
const row: React.CSSProperties = { display: "flex", alignItems: "center", gap: 4, padding: "2px 6px", cursor: "pointer", fontSize: 11 };
/** 点の行。Shift＋クリックで文字が選択されないようにする。 */
const pointRow: React.CSSProperties = { ...row, userSelect: "none" };
const rowBtn: React.CSSProperties = { background: "transparent", border: "none", color: "#8b96a1", cursor: "pointer", fontSize: 11, padding: "0 2px" };
const meta: React.CSSProperties = { color: "#8b96a1", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" };
const swatch: React.CSSProperties = { width: 16, height: 16, padding: 0, border: "1px solid #3a444e", borderRadius: 3, background: "transparent", cursor: "pointer", flex: "none" };
const nameInput: React.CSSProperties = { flex: 1, minWidth: 0, background: "#1c2228", color: "#e6eaee", border: "1px solid #3a444e", borderRadius: 3, padding: "0 4px", fontSize: 11 };
const confirmBox: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 6, padding: 8, border: "1px solid #a04444", borderRadius: 5, background: "#231a1a", fontSize: 12 };
const rule: React.CSSProperties = { width: "100%", border: "none", borderTop: "1px solid #23292f", margin: 0 };
const check: React.CSSProperties = { display: "flex", alignItems: "center", gap: 6, cursor: "pointer" };

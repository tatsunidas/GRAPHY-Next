/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { useEffect, useRef, useState, useCallback } from "react";
import { fetchLutNames, fetchLutData, type LutData } from "../api";
import { useI18n } from "../i18n/i18n";
import { LutAdvancedPane, type LutAdvancedConfig } from "./LutAdvancedPane";
import { previewRange, resolveForTarget, toLutData, type UserLut } from "./lutProfile";
import { deleteUserLut, useUserLuts } from "./userLutStore";

// ── カラーバーキャンバス ─────────────────────────────────────────

export function ColorBar({ lut }: { lut: LutData }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const imgData = ctx.createImageData(256, 1);
    for (let i = 0; i < 256; i++) {
      imgData.data[i * 4 + 0] = lut.r[i];
      imgData.data[i * 4 + 1] = lut.g[i];
      imgData.data[i * 4 + 2] = lut.b[i];
      imgData.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(imgData, 0, 0);
  }, [lut]);
  return (
    <canvas
      ref={canvasRef}
      width={256}
      height={1}
      style={{ width: "100%", height: 18, display: "block", imageRendering: "pixelated" }}
    />
  );
}

// ── グレースケールダミー LUT ─────────────────────────────────────

const GRAY_LUT: LutData = {
  name: "__gray__",
  r: Array.from({ length: 256 }, (_, i) => i),
  g: Array.from({ length: 256 }, (_, i) => i),
  b: Array.from({ length: 256 }, (_, i) => i),
};

// ── LutDialog ───────────────────────────────────────────────────

/**
 * LUT 選択ダイアログ。
 *
 * - 名前とカラーバーを並列表示したリストから選択する。
 * - 先頭に「グレースケール（リセット）」を常時表示する。
 * - onSelect(null)  → LUT リセット（グレースケール）
 * - onSelect(lut)   → 選択した LUT を適用
 */
export function LutDialog({
  currentLutName,
  onSelect,
  onClose,
  advanced,
  initialTab = "presets",
}: {
  /** 現在適用中の LUT 名（null = グレースケール）。 */
  currentLutName: string | null;
  onSelect: (lut: LutData | null) => void;
  onClose: () => void;
  /** 渡すと「詳細設定」タブと、自作 LUT の一覧が出る（2D・3D の本体の画面だけ。フュージョン等では渡さない）。 */
  advanced?: LutAdvancedConfig;
  /** 最初に開くタブ。advanced が無ければ無視される。 */
  initialTab?: "presets" | "advanced";
}) {
  const { t } = useI18n();
  const [tab, setTab] = useState<"presets" | "advanced">(initialTab);
  const isAdv = !!advanced && tab === "advanced";
  const [selectedUser, setSelectedUser] = useState<string | null>(null);
  const [userError, setUserError] = useState(false);
  const userLuts = useUserLuts(!!advanced);
  // 詳細設定のタブは画像の変化を見ながら使うので、タイトルをつかんで動かせる（画像を覆う位置から退けられる）
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const dragStart = useRef<{ px: number; py: number; ox: number; oy: number } | null>(null);
  const [names, setNames] = useState<string[] | null>(null);
  const [selected, setSelected] = useState<string | null>(currentLutName);
  /** ロード済み LUT データのキャッシュ（ダイアログ内スコープ）。 */
  const [lutCache, setLutCache] = useState<Map<string, LutData>>(new Map());
  const dialogRef = useRef<HTMLDivElement>(null);

  // LUT 名一覧をフェッチ
  useEffect(() => {
    fetchLutNames().then(setNames).catch(() => setNames([]));
  }, []);

  // スクロールして選択アイテムを表示
  useEffect(() => {
    if (selected) {
      const el = dialogRef.current?.querySelector(`[data-lut="${selected}"]`) as HTMLElement | null;
      el?.scrollIntoView({ block: "nearest" });
    }
  }, [names, selected]);

  // LUT データを遅延ロード（スクロール時/選択時）
  const loadLutIfNeeded = useCallback(
    (name: string) => {
      // グレースケール（リセット）行の番兵名はバックエンドに存在しない。
      // IntersectionObserver が data-lut="__gray__" を拾って fetch すると 404 になるため弾く。
      if (name === GRAY_LUT.name) return;
      if (lutCache.has(name)) return;
      fetchLutData(name)
        .then((data) => setLutCache((prev) => new Map(prev).set(name, data)))
        .catch(() => {});
    },
    [lutCache],
  );

  // 可視範囲内のアイテムを先読みロード（IntersectionObserver）
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!listRef.current || !names) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const name = (entry.target as HTMLElement).dataset.lut;
            if (name) loadLutIfNeeded(name);
          }
        }
      },
      { root: listRef.current, threshold: 0 },
    );
    const items = listRef.current.querySelectorAll("[data-lut]");
    items.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
    // isAdv: 詳細設定のタブで開くと一覧が無い。Presets に切り替えて一覧が出たときに張り直す（張らないとカラーバーが空のまま）
  }, [names, loadLutIfNeeded, isAdv]);

  /** 自作 LUT を、適用先の範囲（スライスの最小〜最大）に合わせて当てる。 */
  const applyUser = async (lut: UserLut): Promise<boolean> => {
    if (!advanced) return false;
    const c = await advanced.loadContext("slice");
    if (!c) {
      setUserError(true);
      return false;
    }
    // 単位が同じ絶対値はそのまま、相対値は範囲へ伸ばす。単位が違う絶対値は、相対値として範囲へ伸ばす（数値の意味が変わるため）
    advanced.onApplyUserLut(resolveForTarget(lut, c.lo, c.hi, c.unit).lut, { lo: c.lo, hi: c.hi });
    return true;
  };

  const handleApply = () => {
    if (selectedUser !== null) {
      const u = userLuts.find((l) => l.id === selectedUser);
      if (!u) return;
      void applyUser(u).then((ok) => ok && onClose());
      return;
    }
    if (selected === null) {
      onSelect(null);
    } else {
      const data = lutCache.get(selected) ?? null;
      if (data) {
        onSelect(data);
      } else {
        // まだロードされていなければロードして適用
        fetchLutData(selected)
          .then((d) => onSelect(d))
          .catch(() => onSelect(null));
      }
    }
    onClose();
  };

  // Esc キーで閉じる
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const onTitleDown = (e: React.PointerEvent) => {
    if (!isAdv || (e.target as HTMLElement).closest("button")) return;
    dragStart.current = { px: e.clientX, py: e.clientY, ox: offset.x, oy: offset.y };
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  };
  const onTitleMove = (e: React.PointerEvent) => {
    const d = dragStart.current;
    if (d) setOffset({ x: d.ox + e.clientX - d.px, y: d.oy + e.clientY - d.py });
  };
  const onTitleUp = (e: React.PointerEvent) => {
    dragStart.current = null;
    (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
  };

  return (
    // バックドロップ。詳細設定のタブでは、画像の変化を見ながら調整できるよう、暗くせず・操作も通す。
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 2000,
        display: "flex",
        // 詳細設定は上端に固定する。下端に固定すると、図形の選択（数値欄の出入り）や読み出し欄の行数の変化で、キャンバスの位置が動いてしまう
        alignItems: isAdv ? "flex-start" : "center",
        justifyContent: isAdv ? "flex-end" : "center",
        background: isAdv ? "transparent" : "rgba(0,0,0,0.45)",
        pointerEvents: isAdv ? "none" : "auto",
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {/* ダイアログ本体 */}
      <div
        ref={dialogRef}
        data-testid="lut-dialog"
        style={{
          background: "#1e2530",
          border: "1px solid #3a4252",
          borderRadius: 8,
          padding: "16px 0 12px",
          width: isAdv ? 668 : 360,
          maxHeight: isAdv ? "92vh" : "80vh",
          margin: isAdv ? 12 : 0,
          transform: isAdv ? `translate(${offset.x}px, ${offset.y}px)` : undefined,
          pointerEvents: "auto",
          display: "flex",
          flexDirection: "column",
          boxShadow: "0 8px 32px rgba(0,0,0,0.6)",
          color: "#e0e6f0",
        }}
      >
        {/* タイトル */}
        <div
          style={{
            padding: "0 16px 12px",
            fontWeight: 600,
            fontSize: 13,
            borderBottom: "1px solid #3a4252",
            display: "flex",
            alignItems: "center",
            gap: 8,
            cursor: isAdv ? "move" : undefined,
            userSelect: "none",
          }}
          data-testid="lut-dialog-title"
          onPointerDown={onTitleDown}
          onPointerMove={onTitleMove}
          onPointerUp={onTitleUp}
        >
          <span>{t("viewer.lut.title")}</span>
          {advanced && (
            <>
              <span style={{ flex: 1 }} />
              <button data-testid="lut-tab-presets" style={tab === "presets" ? tabOn : tabOff} onClick={() => setTab("presets")}>
                {t("lutEditor.tabPresets")}
              </button>
              <button data-testid="lut-tab-advanced" style={tab === "advanced" ? tabOn : tabOff} onClick={() => setTab("advanced")}>
                {t("lutEditor.tabAdvanced")}
              </button>
            </>
          )}
        </div>

        {isAdv && advanced ? (
          <>
            <LutAdvancedPane config={advanced} />
            <div style={{ display: "flex", justifyContent: "flex-end", padding: "8px 16px 0", borderTop: "1px solid #3a4252" }}>
              <button data-testid="lut-advanced-close" style={btnStyle} onClick={onClose}>
                {t("lutEditor.close")}
              </button>
            </div>
          </>
        ) : (
          <>
            {/* LUT リスト */}
            <div ref={listRef} style={{ flex: 1, overflowY: "auto", padding: "4px 0" }}>
              {names === null ? (
                <div style={{ padding: "12px 16px", color: "#8a9bb2", fontSize: 12 }}>{t("viewer.lut.loading")}</div>
              ) : (
                <>
                  {/* グレースケール（リセット）行 */}
                  <LutRow
                    name={null}
                    label={t("viewer.lut.none")}
                    lut={GRAY_LUT}
                    selected={selected === null && selectedUser === null}
                    onSelect={() => {
                      setSelected(null);
                      setSelectedUser(null);
                    }}
                    onDoubleClick={() => { setSelected(null); onSelect(null); onClose(); }}
                  />
                  {/* 自作の LUT（2D・3D で共有） */}
                  {advanced && userLuts.length > 0 && (
                    <div data-testid="lut-user-group">
                      <div style={{ padding: "6px 16px 2px", fontSize: 11, color: "#8a9bb2" }}>{t("lutEditor.userGroup")}</div>
                      {userLuts.map((u) => (
                        <div key={u.id} style={{ display: "flex", alignItems: "center" }}>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <LutRow
                              name={u.id}
                              userRow
                              label={`${u.name} · ${u.axis.mode === "absolute" ? (u.axis.unit || t("lutEditor.userNoUnit")) : t("lutEditor.userRelative")}`}
                              lut={toLutData(u, ...previewRange(u))}
                              selected={selectedUser === u.id}
                              onSelect={() => {
                                setSelectedUser(u.id);
                                setSelected(null);
                              }}
                              onDoubleClick={() => void applyUser(u).then((ok) => ok && onClose())}
                            />
                          </div>
                          <button
                            data-testid={`lut-user-delete-${u.id}`}
                            title={t("lutEditor.userDelete")}
                            style={{ ...btnStyle, padding: "1px 7px", marginRight: 10 }}
                            onClick={() => {
                              if (selectedUser === u.id) setSelectedUser(null);
                              void deleteUserLut(u.id);
                            }}
                          >
                            ✕
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  {/* LUT 一覧 */}
                  {names.map((name) => (
                    <LutRow
                      key={name}
                      name={name}
                      label={name.replace(/_/g, " ")}
                      lut={lutCache.get(name) ?? null}
                      selected={selected === name && selectedUser === null}
                      onSelect={() => {
                        setSelected(name);
                        setSelectedUser(null);
                        loadLutIfNeeded(name);
                      }}
                      onDoubleClick={() => {
                        const d = lutCache.get(name);
                        if (d) { onSelect(d); onClose(); }
                        else {
                          fetchLutData(name).then((dd) => { onSelect(dd); onClose(); }).catch(() => {});
                        }
                      }}
                    />
                  ))}
                </>
              )}
            </div>

            {userError && (
              <div data-testid="lut-user-error" style={{ padding: "4px 16px", fontSize: 11, color: "#ff8a80" }}>
                {t("lutEditor.userApplyFailed")}
              </div>
            )}

            {/* ボタン行 */}
            <div
              style={{
                display: "flex",
                justifyContent: "flex-end",
                gap: 8,
                padding: "12px 16px 0",
                borderTop: "1px solid #3a4252",
              }}
            >
              <button data-testid="lut-cancel-button" style={btnStyle} onClick={onClose}>
                {t("common.cancel")}
              </button>
              <button
                data-testid="lut-apply-button"
                style={{ ...btnStyle, background: "#0b5cad", color: "#fff", borderColor: "#0b5cad" }}
                onClick={handleApply}
              >
                {t("viewer.lut.apply")}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// ── 行コンポーネント ─────────────────────────────────────────────

function LutRow({
  name,
  userRow = false,
  label,
  lut,
  selected,
  onSelect,
  onDoubleClick,
}: {
  name: string | null;
  /** 自作 LUT の行。`data-lut`（backend の LUT 名。遅延読み込みと検査が使う）には出さず、`data-user-lut` に id を出す。 */
  userRow?: boolean;
  label: string;
  lut: LutData | null;
  selected: boolean;
  onSelect: () => void;
  onDoubleClick: () => void;
}) {
  return (
    <div
      data-lut={userRow ? undefined : (name ?? "__gray__")}
      data-user-lut={userRow ? (name ?? undefined) : undefined}
      onClick={onSelect}
      onDoubleClick={onDoubleClick}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 10,
        padding: "5px 14px",
        cursor: "pointer",
        background: selected ? "rgba(11,92,173,0.25)" : "transparent",
        borderLeft: selected ? "3px solid #0b5cad" : "3px solid transparent",
        transition: "background 0.1s",
        userSelect: "none",
      }}
    >
      {/* カラーバー */}
      <div
        style={{
          width: 120,
          flexShrink: 0,
          border: "1px solid #3a4252",
          borderRadius: 2,
          overflow: "hidden",
        }}
      >
        {lut ? (
          <ColorBar lut={lut} />
        ) : (
          <div style={{ height: 18, background: "#2a3242" }} />
        )}
      </div>
      {/* 名前 */}
      <span
        style={{
          fontSize: 12,
          color: selected ? "#a8c8ff" : "#c0cad8",
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        }}
      >
        {label}
      </span>
    </div>
  );
}

// ── スタイル定数 ────────────────────────────────────────────────

const tabBase: React.CSSProperties = { padding: "3px 10px", fontSize: 11, borderRadius: 4, border: "1px solid #3a4252", cursor: "pointer" };
const tabOn: React.CSSProperties = { ...tabBase, background: "#0b5cad", border: "1px solid #0b5cad", color: "#fff" };
const tabOff: React.CSSProperties = { ...tabBase, background: "#2a3242", color: "#c0cad8" };

const btnStyle: React.CSSProperties = {
  padding: "5px 16px",
  fontSize: 12,
  borderRadius: 4,
  borderWidth: "1px",
  borderStyle: "solid",
  borderColor: "#3a4252",
  background: "#2a3242",
  color: "#c0cad8",
  cursor: "pointer",
};

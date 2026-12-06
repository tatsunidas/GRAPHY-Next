/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { fetchTagDictionary, type TagDictEntry } from "../api";
import { useI18n } from "../i18n/i18n";
import { Highlight } from "../mainscreen/Highlight";
import { ggggeeee } from "../mainscreen/tagPathUtil";
import { backdropClose } from "../ui/backdropClose";
import { searchTags } from "./overlayTagSearch";

/** 画面に出す最大件数（超える分は絞り込みを促す）。辞書は約 5 千件なので、描画はこの数で足りる。 */
export const PICKER_LIMIT = 200;

/** 辞書は 1 回だけ取得して使い回す（失敗したら次に開いたときに取り直す）。 */
let dictPromise: Promise<TagDictEntry[]> | null = null;
function loadDict(): Promise<TagDictEntry[]> {
  if (!dictPromise) {
    dictPromise = fetchTagDictionary().catch((e) => {
      dictPromise = null;
      throw e;
    });
  }
  return dictPromise;
}

/**
 * 画像オーバーレイの項目を、DICOM の標準辞書（dcm4che）から名前・番号で検索して選ぶ窓。
 * 設定ダイアログの上に重なる。クリック、または検索欄で Enter（先頭の結果）で選び、Esc で閉じる。
 */
export function OverlayTagPicker({ onPick, onClose }: { onPick: (e: TagDictEntry) => void; onClose: () => void }) {
  const { t } = useI18n();
  const [dict, setDict] = useState<TagDictEntry[] | null>(null);
  const [error, setError] = useState(false);
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let alive = true;
    loadDict().then(
      (d) => alive && setDict(d),
      () => alive && setError(true),
    );
    inputRef.current?.focus();
    return () => {
      alive = false;
    };
  }, []);

  const result = useMemo(() => (dict ? searchTags(dict, query, PICKER_LIMIT) : null), [dict, query]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      onClose();
    } else if (e.key === "Enter" && result && result.items.length > 0) {
      e.preventDefault();
      onPick(result.items[0]);
    }
  };

  return (
    <div style={backdrop} {...backdropClose(onClose)} data-testid="overlay-tag-picker" onKeyDown={onKeyDown}>
      <div style={card} role="dialog" aria-label={t("overlay.tagSearch.title")}>
        <div style={head}>
          <strong style={{ fontSize: 14 }}>{t("overlay.tagSearch.title")}</strong>
          <button style={closeBtn} onClick={onClose} aria-label={t("overlay.tagSearch.close")} data-testid="overlay-tag-picker-close">
            ×
          </button>
        </div>
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("overlay.tagSearch.placeholder")}
          spellCheck={false}
          data-testid="overlay-tag-search"
          style={searchInput}
        />
        <div style={hint} data-testid="overlay-tag-picker-count">
          {error
            ? t("overlay.tagSearch.error")
            : !result
              ? t("common.loading")
              : result.total === 0
                ? t("overlay.tagSearch.none")
                : result.total > result.items.length
                  ? t("overlay.tagSearch.more", { shown: result.items.length, total: result.total })
                  : t("overlay.tagSearch.count", { total: result.total })}
        </div>
        <div style={list} data-testid="overlay-tag-picker-list">
          {result?.items.map((e) => (
            <button
              key={e.tag}
              type="button"
              style={row}
              onClick={() => onPick(e)}
              data-testid={`overlay-tag-result-${e.tag}`}
              title={e.tag === "AGE" ? t("overlay.tagSearch.age") : undefined}
            >
              <span style={tagCell}>
                <Highlight text={e.tag === "AGE" ? "AGE" : ggggeeee(e.tag)} q={query} />
              </span>
              <span style={nameCell}>
                <Highlight text={e.keyword} q={query} />
                {e.tag === "AGE" && <span style={note}> {t("overlay.tagSearch.age")}</span>}
              </span>
              <span style={vrCell}>{e.vr}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

const backdrop: React.CSSProperties = {
  position: "fixed",
  inset: 0,
  background: "rgba(0,0,0,0.25)",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  zIndex: 1100, // 設定ダイアログ（1000）の上
};
const card: React.CSSProperties = {
  width: 560,
  maxWidth: "92vw",
  maxHeight: "80vh",
  background: "#fff",
  borderRadius: 8,
  boxShadow: "0 12px 40px rgba(0,0,0,0.35)",
  padding: 14,
  display: "flex",
  flexDirection: "column",
  gap: 8,
  fontFamily: "system-ui, sans-serif",
  color: "#1a1a1a",
};
const head: React.CSSProperties = { display: "flex", justifyContent: "space-between", alignItems: "center" };
const closeBtn: React.CSSProperties = { border: "none", background: "transparent", fontSize: 20, cursor: "pointer", lineHeight: 1 };
const searchInput: React.CSSProperties = { padding: "6px 8px", border: "1px solid #cdd5de", borderRadius: 5, fontSize: 13 };
const hint: React.CSSProperties = { fontSize: 12, color: "#6b7785" };
const list: React.CSSProperties = { overflowY: "auto", minHeight: 160, border: "1px solid #e1e7ee", borderRadius: 5 };
const row: React.CSSProperties = {
  display: "grid",
  gridTemplateColumns: "96px minmax(0, 1fr) 34px",
  gap: 8,
  alignItems: "baseline",
  width: "100%",
  textAlign: "left",
  padding: "4px 8px",
  border: "none",
  borderBottom: "1px solid #f0f3f6",
  background: "#fff",
  cursor: "pointer",
  fontSize: 13,
};
const tagCell: React.CSSProperties = { fontFamily: "monospace", color: "#556", fontSize: 12 };
// 名前は折り返して全文を読めるようにする（省略しない）。
const nameCell: React.CSSProperties = { overflowWrap: "anywhere" };
const vrCell: React.CSSProperties = { fontFamily: "monospace", fontSize: 11, color: "#7a8793" };
const note: React.CSSProperties = { fontSize: 11, color: "#7a8793" };

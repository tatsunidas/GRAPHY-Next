/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { type StudyFilters } from "../api";
import { useI18n } from "../i18n/i18n";
import { toMatchMode, usePatientMatch, withPatientMatch, type MatchMode } from "../patientMatch";
import { MatchModeSelect } from "../ui/MatchModeSelect";
import { useSearchWarnings } from "../searchWarning";
import { fetchSettings, saveSettings } from "../settings/settingsApi";
import {
  buildSavedSearch,
  extractSavedSearches,
  resolveFilters,
  sameFilters,
  SAVED_SEARCH_PREFIX,
  ymd,
  type SavedDateMode,
  type SavedSearch,
} from "./savedSearch";
import { makeRel, rollRel, type RelRange } from "./relativeDateRange";

/** チェックボックスグリッドに出すモダリティ候補（放射線でよく使うもの）。 */
export const MODALITY_OPTIONS = [
  "CT", "MR", "CR", "DX", "DR", "US", "XA", "RF",
  "MG", "NM", "PT", "OT", "SC", "ES", "SM", "PR",
];

/** 検索欄の外から呼ぶ操作。 */
export interface SearchPanelApi {
  /** 「全期間」と同じ（日付の欄を空にして検索し直す）。 */
  clearPeriod: () => void;
}

/** "YYYYMMDD" ⇄ <input type=date> の "YYYY-MM-DD"。 */
const toInputDate = (v: string) => (v.length === 8 ? `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}` : "");
const fromInputDate = (v: string) => v.replace(/-/g, "");

export function SearchPanel({
  onSearch,
  isDemo = false,
  missingSupported = true,
  matchSupported = true,
  footer,
  apiRef,
}: {
  onSearch: (f: StudyFilters) => void;
  apiRef?: React.MutableRefObject<SearchPanelApi | null>;
  /** 検索欄の下に出す節（施設の資料）。 */
  footer?: React.ReactNode;
  /** 「患者ID・氏名が未設定のみ」を出すか。DICOMweb（Web モード）には空を問う手段が無いので false。 */
  missingSupported?: boolean;
  /** 患者の一致の方式を選べるか。Web モードは PACS の照合規則（完全一致と * ?）なので false。 */
  matchSupported?: boolean;
  /** 公開デモ。初期検索条件を「今日のみ」ではなく全期間（1900/01/01〜今日）にする。 */
  isDemo?: boolean;
}) {
  const { t } = useI18n();
  // 「今日」は起動時に固定せず、使う時点の日付から作る（数日起動し続けても、押した日・今日の日付になる）。
  // 初期条件（デモ以外）は今日のみ。触らない間は、日付が変わったら新しい今日へ追従する（relRef）。
  const [initRel] = useState<RelRange | null>(() => (isDemo ? null : makeRel(0, 0, new Date())));
  const relRef = useRef<RelRange | null>(initRel);

  // 初期検索条件は「今日のみ」。ただし公開デモはサンプルデータの撮影日が「今日」ではないため、
  // 全期間（1900/01/01〜今日）をデフォルトにする。
  const [patientId, setPatientId] = useState("");
  const [patientName, setPatientName] = useState("");
  const [dateFrom, setDateFrom] = useState(initRel ? initRel.from : "19000101");
  const [dateTo, setDateTo] = useState(initRel ? initRel.to : ymd(new Date()));
  const [modalities, setModalities] = useState<string[]>([]);
  const [accession, setAccession] = useState("");
  const [onlyMissing, setOnlyMissing] = useState(false);
  const [sex, setSex] = useState("");
  const [birth, setBirth] = useState("");
  const [fuzzy, setFuzzy] = useState(false);
  const searchWarnings = useSearchWarnings();
  const [showModalityGrid, setShowModalityGrid] = useState(false);
  // 患者 ID・氏名の一致の方式（この PC に記憶。「クリア」では変えない）
  const { match, choose, setMatch } = usePatientMatch();

  // 保存した検索（設定ストアの search.saved.<id>）
  const [savedList, setSavedList] = useState<SavedSearch[]>([]);
  const [savedDropped, setSavedDropped] = useState(0);
  const [savedId, setSavedId] = useState("");
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveName, setSaveName] = useState("");
  const [saveMode, setSaveMode] = useState<SavedDateMode>("absolute");
  const [saveError, setSaveError] = useState("");

  const filters: StudyFilters = useMemo(() => {
    const f: StudyFilters = {};
    if (patientId.trim()) f.patientId = patientId.trim();
    if (patientName.trim()) f.patientName = patientName.trim();
    if (dateFrom) f.studyDateFrom = dateFrom;
    if (dateTo) f.studyDateTo = dateTo;
    if (modalities.length) f.modality = modalities.join(",");
    if (accession.trim()) f.accessionNumber = accession.trim();
    if (onlyMissing) f.missingPatientInfo = true;
    if (sex === "M" || sex === "F" || sex === "O") f.patientSex = sex;
    if (/^(\d{8}|\d{8}-\d{8}|\d{8}-|-\d{8})$/.test(birth.trim())) f.patientBirthDate = birth.trim();
    if (fuzzy && f.patientName) f.fuzzyName = true;
    return matchSupported ? withPatientMatch(f, match) : f;
  }, [patientId, patientName, dateFrom, dateTo, modalities, accession, onlyMissing, sex, birth, fuzzy, match, matchSupported]);

  useEffect(() => {
    let alive = true;
    fetchSettings()
      .then((map) => {
        if (!alive) return;
        const { items, dropped } = extractSavedSearches(map);
        setSavedList(items);
        setSavedDropped(dropped);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const isEmpty = Object.keys(filters).length === 0;
  const filterKey = JSON.stringify(filters);
  // 保存した検索を選んだまま、入力欄の条件がその内容から変わったら（「クリア」・手入力・期間ボタンなど）、
  // 選択を「選択してください」に戻す。戻さないと、同じ項目を選び直しても値が変わらず、条件が戻らない。
  useEffect(() => {
    if (!savedId) return;
    const s = savedList.find((x) => x.id === savedId);
    if (!s || !sameFilters(filters, resolveFilters(s, new Date()))) setSavedId("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterKey]);

  // 入力を随時検知してリストを更新（デバウンス）。ただし無条件のときは自動検索しない
  //（無条件検索は明示の「検索」ボタンで確認を取ってから）。
  const onSearchRef = useRef(onSearch);
  onSearchRef.current = onSearch;
  useEffect(() => {
    if (isEmpty) return;
    const id = setTimeout(() => onSearchRef.current(filters), 250);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterKey]);

  // 明示の「検索」: 無条件なら警告して許可を取る。
  const runSearch = () => {
    if (isEmpty) {
      if (!window.confirm(t("main.search.noConditionWarn"))) return;
    }
    onSearchRef.current(filters);
  };

  const setRange = (from: string, to: string, rel: RelRange | null = null) => {
    relRef.current = rel;
    setDateFrom(from);
    setDateTo(to);
    // 期間ボタン押下時は即検索（filters の変化でデバウンス検索も走るが、即時実行で体感を上げる）。
    const f: StudyFilters = { ...filters, studyDateFrom: from, studyDateTo: to };
    onSearchRef.current(f);
  };
  // 「全期間」= 日付条件そのものを外す（1900/01/01〜今日 ではない）。
  // 🔴 StudyDate は Type 2（空を許す）で、範囲を指定すると SQL の NULL 比較により
  // 検査日の無いスタディは必ず除外される。日付欄を空にする経路が無いと、取り込めているのに
  // 一覧から永久に見えない（実際に「インポートに失敗した」と誤読された・2026-08-25）。
  const pickAll = () => {
    relRef.current = null;
    setDateFrom("");
    setDateTo("");
    const f: StudyFilters = { ...filters };
    delete f.studyDateFrom;
    delete f.studyDateTo;
    // 他条件も空なら {} ＝無条件検索。明示操作なので runSearch の確認ダイアログは挟まない。
    onSearchRef.current(f);
  };
  if (apiRef) apiRef.current = { clearPeriod: pickAll };
  const pickRel = (fromOffset: number, toOffset: number) => {
    const r = makeRel(fromOffset, toOffset, new Date());
    setRange(r.from, r.to, r);
  };
  const pickToday = () => pickRel(0, 0);
  const pickYesterday = () => pickRel(-1, -1);
  const pickWeek = () => pickRel(-6, 0);

  // 長く起動したまま日付が変わったとき、期間を触っていなければ新しい今日へ移して検索し直す。
  // 日付が変わった直後に見るため、60 秒ごと・ウィンドウを前面にしたとき・表示に戻ったときに確かめる。
  const rollRef = useRef<() => void>(() => {});
  rollRef.current = () => {
    const next = rollRel(relRef.current, { from: dateFrom, to: dateTo }, new Date());
    if (next) setRange(next.from, next.to, next);
  };
  useEffect(() => {
    const tick = () => rollRef.current();
    const onVisible = () => {
      if (document.visibilityState === "visible") tick();
    };
    const id = setInterval(tick, 60_000);
    window.addEventListener("focus", tick);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(id);
      window.removeEventListener("focus", tick);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  const toggleModality = (m: string) =>
    setModalities((prev) => (prev.includes(m) ? prev.filter((x) => x !== m) : [...prev, m]));

  // 選んだ保存検索の条件で入力欄を全部置き換える（保存に無い項目は空に戻す）。相対の日付は今日を基準にする。
  const applySaved = (id: string) => {
    setSavedId(id);
    const s = savedList.find((x) => x.id === id);
    if (!s) return;
    const now = new Date();
    const f = resolveFilters(s, now);
    const span = s.dateMode === "today" ? 0 : s.dateMode === "last7" ? 6 : s.dateMode === "last30" ? 29 : -1;
    relRef.current = span >= 0 ? makeRel(-span, 0, now) : null;
    setPatientId(f.patientId ?? "");
    setPatientName(f.patientName ?? "");
    // 保存した方式にする（記憶は書き換えない。入力の無い欄の方式は、いまのまま）
    setMatch((cur) => ({
      id: f.patientId ? toMatchMode(f.patientIdMatch) : cur.id,
      name: f.patientName ? toMatchMode(f.patientNameMatch) : cur.name,
    }));
    setDateFrom(f.studyDateFrom ?? "");
    setDateTo(f.studyDateTo ?? "");
    setModalities(f.modality ? f.modality.split(",") : []);
    setAccession(f.accessionNumber ?? "");
    setOnlyMissing(f.missingPatientInfo === true);
    setSex(f.patientSex ?? "");
    setBirth(f.patientBirthDate ?? "");
    setFuzzy(f.fuzzyName === true);
    if (Object.keys(f).length > 0) onSearchRef.current(f);
  };

  const saveCurrent = async () => {
    const r = buildSavedSearch(saveName, saveMode, filters, new Date());
    if (!r.ok) {
      setSaveError(t(r.error === "name" ? "main.search.saved.errName" : "main.search.saved.errTooLong"));
      return;
    }
    try {
      await saveSettings({ [r.key]: r.value });
    } catch {
      setSaveError(t("main.search.saved.errSave"));
      return;
    }
    setSavedList((prev) => [...prev, r.saved].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)));
    setSavedId(r.saved.id);
    setSaveOpen(false);
    setSaveName("");
    setSaveError("");
  };

  const deleteSaved = async () => {
    if (!savedId) return;
    try {
      // 設定ストアに削除 API が無いので、空文字で上書きする（読む側は空を「無い」として扱う）。
      await saveSettings({ [SAVED_SEARCH_PREFIX + savedId]: "" });
    } catch {
      setSaveError(t("main.search.saved.errSave"));
      return;
    }
    setSavedList((prev) => prev.filter((x) => x.id !== savedId));
    setSavedId("");
    setSaveError("");
  };

  const clear = () => {
    relRef.current = null;
    setPatientId("");
    setPatientName("");
    setDateFrom("");
    setDateTo("");
    setModalities([]);
    setAccession("");
    setOnlyMissing(false);
    setSex("");
    setBirth("");
    setFuzzy(false);
  };

  return (
    <div style={panel}>
      <h3 style={{ fontSize: 14, margin: "0 0 10px" }}>{t("main.search.title")}</h3>

      <Field label={t("main.search.saved.title")}>
        <div style={{ display: "flex", gap: 6 }}>
          <select
            data-testid="saved-search-select"
            value={savedId}
            onChange={(e) => applySaved(e.target.value)}
            style={{ ...input, flex: 1, minWidth: 0 }}
          >
            <option value="">{t("main.search.saved.none")}</option>
            {savedList.map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>
          <button
            type="button"
            data-testid="saved-search-delete"
            disabled={!savedId}
            onClick={deleteSaved}
            style={{ ...btn, padding: "6px 8px" }}
          >
            {t("common.delete")}
          </button>
        </div>
        <button
          type="button"
          data-testid="saved-search-save-open"
          onClick={() => {
            setSaveOpen((v) => !v);
            setSaveError("");
          }}
          style={{ ...btn, width: "100%", marginTop: 6 }}
        >
          {t("main.search.saved.save")}
        </button>
        {saveOpen && (
          <div style={saveBox}>
            <input
              data-testid="saved-search-name"
              value={saveName}
              onChange={(e) => setSaveName(e.target.value)}
              placeholder={t("main.search.saved.name")}
              style={input}
            />
            <select
              data-testid="saved-search-mode"
              value={saveMode}
              onChange={(e) => setSaveMode(e.target.value as SavedDateMode)}
              style={{ ...input, marginTop: 6 }}
            >
              <option value="absolute">{t("main.search.saved.mode.absolute")}</option>
              <option value="today">{t("main.search.saved.mode.today")}</option>
              <option value="last7">{t("main.search.saved.mode.last7")}</option>
              <option value="last30">{t("main.search.saved.mode.last30")}</option>
            </select>
            {(filters.patientId || filters.patientName) && (
              <div data-testid="saved-search-phi" style={{ fontSize: 11, color: "#a15c00", marginTop: 6 }}>
                {t("main.search.saved.phi")}
              </div>
            )}
            <div style={{ display: "flex", gap: 6, marginTop: 6 }}>
              <button type="button" data-testid="saved-search-save" onClick={saveCurrent} style={{ ...btn, flex: 1 }}>
                {t("common.save")}
              </button>
              <button type="button" onClick={() => setSaveOpen(false)} style={btn}>
                {t("common.cancel")}
              </button>
            </div>
          </div>
        )}
        {saveError && (
          <div data-testid="saved-search-error" style={{ fontSize: 11, color: "#b42318", marginTop: 6 }}>
            {saveError}
          </div>
        )}
        {savedDropped > 0 && (
          <div data-testid="saved-search-dropped" style={{ fontSize: 11, color: "#a15c00", marginTop: 6 }}>
            {t("main.search.saved.dropped", { n: savedDropped })}
          </div>
        )}
      </Field>

      <PatientField
        label={t("field.patientId")}
        mode={matchSupported ? match.id : undefined}
        onMode={(id) => choose({ id })}
        modeTestId="search-patientid-match"
      >
        <input
          data-testid="search-patientid-input"
          aria-label={t("field.patientId")}
          value={patientId}
          onChange={(e) => setPatientId(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && runSearch()}
          placeholder={matchSupported ? t(`patientMatch.hint.${match.id}`) : t("main.search.webExactHint")}
          style={input}
        />
      </PatientField>
      <PatientField
        label={t("field.patientName")}
        mode={matchSupported ? match.name : undefined}
        onMode={(name) => choose({ name })}
        modeTestId="search-patientname-match"
      >
        <input
          data-testid="search-patientname-input"
          aria-label={t("field.patientName")}
          value={patientName}
          onChange={(e) => setPatientName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && runSearch()}
          placeholder={matchSupported ? t(`patientMatch.hint.${match.name}`) : t("main.search.webExactHint")}
          style={input}
        />
      </PatientField>

      {missingSupported && <label style={{ display: "flex", alignItems: "center", gap: 6, margin: "0 0 10px", fontSize: 12 }}>
        <input
          data-testid="search-only-missing"
          type="checkbox"
          checked={onlyMissing}
          onChange={(e) => {
            setOnlyMissing(e.target.checked);
            // 匿名化で検査日もずれる／空になることがあるので、見つけるときは期間を外す（日付欄も空になる）。
            if (e.target.checked) {
              setDateFrom("");
              setDateTo("");
            }
          }}
        />
        {t("dbadmin.search.onlyMissing")}
      </label>}

      <Field label={t("main.search.studyDate")}>
        {/* ネイティブ日付入力は最小内容幅が広く、狭い検索パネル(250px)で横並びだと右側が
            見切れる。各々フル幅で縦積みにして確実に収める（From 〜 To）。 */}
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <input
            type="date"
            value={toInputDate(dateFrom)}
            onChange={(e) => setDateFrom(fromInputDate(e.target.value))}
            style={{ ...input, padding: "5px 6px" }}
          />
          <span style={{ color: "#9aa6b2", textAlign: "center", fontSize: 11, lineHeight: 1 }}>〜</span>
          <input
            type="date"
            value={toInputDate(dateTo)}
            onChange={(e) => setDateTo(fromInputDate(e.target.value))}
            style={{ ...input, padding: "5px 6px" }}
          />
        </div>
        <div style={{ display: "flex", gap: 6, marginTop: 6 }}>
          <button data-testid="search-allperiod-chip" onClick={pickAll} style={chip}>
            {t("main.search.allPeriod")}
          </button>
          <button onClick={pickToday} style={chip}>{t("main.search.today")}</button>
          <button onClick={pickYesterday} style={chip}>{t("main.search.yesterday")}</button>
          <button onClick={pickWeek} style={chip}>{t("main.search.week")}</button>
        </div>
      </Field>

      <Field label={t("field.modality")}>
        <div style={{ display: "flex", gap: 6 }}>
          <input value={modalities.join(",")} readOnly placeholder="—" style={{ ...input, background: "#f1f4f7" }} />
          <button onClick={() => setShowModalityGrid((v) => !v)} style={{ ...btn, whiteSpace: "nowrap" }}>
            {t("main.search.modalitySelect")}
          </button>
        </div>
        {showModalityGrid && (
          <div style={grid}>
            {MODALITY_OPTIONS.map((m) => (
              <label key={m} style={gridCell}>
                <input type="checkbox" checked={modalities.includes(m)} onChange={() => toggleModality(m)} />
                {m}
              </label>
            ))}
          </div>
        )}
      </Field>

      <Field label={t("main.search.accession")}>
        <input
          value={accession}
          onChange={(e) => setAccession(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && runSearch()}
          style={input}
        />
      </Field>

      <Field label={t("main.search.sex")}>
        <select data-testid="search-sex" value={sex} onChange={(e) => setSex(e.target.value)} style={input}>
          <option value="">{t("main.search.sex.any")}</option>
          <option value="M">M</option>
          <option value="F">F</option>
          <option value="O">O</option>
        </select>
      </Field>

      <Field label={t("main.search.birth")}>
        <input
          data-testid="search-birth"
          value={birth}
          placeholder={t("main.search.birth.hint")}
          onChange={(e) => setBirth(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && runSearch()}
          style={input}
        />
      </Field>

      <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12, marginTop: 8 }}>
        <input data-testid="search-fuzzy" type="checkbox" checked={fuzzy} onChange={(e) => setFuzzy(e.target.checked)} />
        {t("main.search.fuzzy")}
      </label>

      {searchWarnings.length > 0 && (
        <div data-testid="search-warning" role="status" style={{ marginTop: 8, fontSize: 12, color: "#8a5a00" }}>
          {t("main.search.warning")}
          <ul style={{ margin: "4px 0 0 16px", padding: 0 }}>
            {searchWarnings.map((w) => <li key={w}>{w}</li>)}
          </ul>
        </div>
      )}

      <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
        <button
          data-testid="search-submit-button"
          onClick={runSearch}
          style={{ ...btn, background: "#0b5cad", color: "#fff", flex: 1 }}
        >
          {t("common.search")}
        </button>
        <button onClick={clear} style={btn}>
          {t("main.search.clear")}
        </button>
      </div>
      {footer}
    </div>
  );
}

/** 患者の入力欄。見出しの右に一致の方式を置く（全体を label にすると、見出しのクリックが選択に向く）。 */
function PatientField({
  label,
  mode,
  onMode,
  modeTestId,
  children,
}: {
  label: string;
  /** undefined なら方式の選択を出さない。 */
  mode?: MatchMode;
  onMode: (m: MatchMode) => void;
  modeTestId: string;
  children: React.ReactNode;
}) {
  return (
    <div style={{ marginBottom: 10 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 2 }}>
        <span style={{ fontSize: 12, color: "#6b7785" }}>{label}</span>
        {mode && <MatchModeSelect value={mode} onChange={onMode} label={label} testId={modeTestId} />}
      </div>
      {children}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label style={{ display: "block", marginBottom: 10 }}>
      <div style={{ fontSize: 12, color: "#6b7785", marginBottom: 2 }}>{label}</div>
      {children}
    </label>
  );
}

const panel: React.CSSProperties = {
  width: 250,
  flex: "none",
  borderRight: "1px solid #e6eaee",
  padding: 14,
  overflowY: "auto",
  background: "#fafbfc",
};
const input: React.CSSProperties = {
  width: "100%",
  boxSizing: "border-box",
  padding: "6px 8px",
  border: "1px solid #cdd5de",
  borderRadius: 6,
  fontSize: 13,
};
const btn: React.CSSProperties = {
  padding: "7px 12px",
  border: "1px solid #cdd5de",
  borderRadius: 6,
  background: "#fff",
  cursor: "pointer",
  fontSize: 13,
};
const saveBox: React.CSSProperties = {
  marginTop: 6,
  padding: 8,
  border: "1px solid #d6dde4",
  borderRadius: 6,
  background: "#fff",
};
const chip: React.CSSProperties = {
  flex: 1,
  padding: "5px 6px",
  border: "1px solid #cdd5de",
  borderRadius: 6,
  background: "#fff",
  cursor: "pointer",
  fontSize: 12,
};
const grid: React.CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(4, 1fr)",
  gap: 4,
  marginTop: 6,
  padding: 8,
  border: "1px solid #d6dde4",
  borderRadius: 6,
  background: "#fff",
};
const gridCell: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 3,
  fontSize: 12,
  cursor: "pointer",
};
